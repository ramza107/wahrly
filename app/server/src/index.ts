import cors from 'cors'
import crypto from 'crypto'
import dotenv from 'dotenv'
import express from 'express'
import multer from 'multer'
import OpenAI from 'openai'
import { z } from 'zod'
import { demoCalendarEvents, listCalendarEvents } from './google/calendar.js'
import {
  buildAuthUrl,
  exchangeCode,
  googleConfigured,
  resolveAppReturnUrl,
  parseOAuthState,
  revokeGoogleToken,
} from './google/oauth.js'
import { checkChatRateLimit } from './chatGuard.js'
import { deleteConnection, getConnection, saveConnection } from './google/store.js'
import { localAI } from './localAI.js'
import { sanitizeAIActions } from './aiActions.js'
import { SYSTEM_PROMPT } from './prompt.js'
import { toneInstructions } from './tone.js'
import { transcribeAudio } from './transcribe.js'
import {
  assertVoicePayloadSize,
  checkVoiceRateLimit,
  voiceUploadLimits,
} from './voiceGuard.js'
import { fetchQuotes } from './invest/quotes.js'
import { searchInvest } from './invest/search.js'
import { buildYesterdayNews, NEWS_INTERESTS } from './news/yesterday.js'
import { assertUserMatch, requireAuth } from './auth.js'
import {
  clearProEntitlement,
  findUserByTransactionId,
  PRO_MONTHLY_SKU,
  upsertProEntitlement,
  userHasActivePro,
} from './entitlements.js'
import {
  allowUnverifiedClaim,
  storeVerifyConfigured,
  verifyStorePurchase,
} from './storeVerify.js'
import { assertOAuthStateSecret } from './google/oauth.js'

dotenv.config({ path: new URL('../../.env', import.meta.url).pathname })
dotenv.config()

const app = express()

const ALLOWED_ORIGINS = new Set(
  [
    'https://wahrly.com',
    'https://www.wahrly.com',
    'https://ramza107.github.io',
    'http://localhost:8081',
    'http://localhost:19006',
    'http://127.0.0.1:8081',
    'http://127.0.0.1:19006',
    process.env.PUBLIC_APP_URL || '',
    process.env.CORS_ORIGIN || '',
  ]
    .map((s) => s.replace(/\/$/, ''))
    .filter(Boolean),
)

app.use(
  cors({
    origin(origin, cb) {
      // Native apps and same-origin tools often omit Origin.
      if (!origin) return cb(null, true)
      try {
        const normalized = origin.replace(/\/$/, '')
        const host = new URL(origin).host
        if (ALLOWED_ORIGINS.has(normalized) || /\.github\.io$/i.test(host)) {
          return cb(null, true)
        }
      } catch {
        return cb(null, false)
      }
      return cb(null, false)
    },
  }),
)
app.use(express.json({ limit: '256kb' }))

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
})

const uploadVoice = multer({
  storage: multer.memoryStorage(),
  limits: voiceUploadLimits(),
})

const Port = Number(process.env.PORT || 8787)
/** Short-lived OAuth CSRF nonces: nonce → userId */
const oauthNonces = new Map<
  string,
  { userId: string; client: 'web' | 'native'; expires: number; used?: boolean }
>()

const groqKey = process.env.GROQ_API_KEY || ''
const openaiKey = process.env.OPENAI_API_KEY || ''

type Provider = {
  name: 'groq' | 'openai'
  client: OpenAI
  model: string
}

function resolveProvider(): Provider | null {
  // Prefer Groq (free tier) when configured.
  if (groqKey && !groqKey.includes('your-groq')) {
    return {
      name: 'groq',
      client: new OpenAI({
        apiKey: groqKey,
        baseURL: 'https://api.groq.com/openai/v1',
      }),
      // Fast free-tier default; override with GROQ_MODEL if needed.
      model: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
    }
  }

  if (openaiKey && !openaiKey.includes('your-openai')) {
    return {
      name: 'openai',
      client: new OpenAI({ apiKey: openaiKey }),
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    }
  }

  return null
}

const MAX_MESSAGE_CHARS = 4_000
const MAX_HISTORY = 8
const MAX_HISTORY_CHARS = 2_000

const bodySchema = z.object({
  message: z.string().min(1).max(MAX_MESSAGE_CHARS),
  user_id: z.string().min(1),
  user_name: z.string().nullable().optional(),
  current_date: z.string().optional(),
  timezone: z.string().optional(),
  weekday: z.string().optional(),
  ai_tone: z.enum(['friendly', 'concise', 'coach']).optional(),
  /** Ignored — Pro comes from server entitlement only. */
  is_pro: z.boolean().optional(),
  tasks: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        date: z.string().nullable().optional(),
        time: z.string().nullable().optional(),
        priority: z.enum(['low', 'medium', 'high']).optional(),
        completed: z.boolean().optional(),
      }),
    )
    .optional()
    .default([]),
  bills: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        amount: z.number().optional(),
        currency: z.string().optional(),
        dayOfMonth: z.number().optional(),
        category: z.string().optional(),
        lastPaidMonth: z.string().nullable().optional(),
        active: z.boolean().optional(),
      }),
    )
    .optional()
    .default([]),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(MAX_HISTORY_CHARS),
      }),
    )
    .max(MAX_HISTORY)
    .optional()
    .default([]),
})

function buildContext(input: z.infer<typeof bodySchema>) {
  const today = input.current_date || new Date().toISOString().slice(0, 10)
  const month = today.slice(0, 7)
  const tz = input.timezone || 'local'
  const weekday = input.weekday || ''
  const open = input.tasks.filter((t) => !t.completed)
  const todayTasks = open.filter((t) => t.date === today)
  const upcoming = open
    .filter((t) => t.date && t.date > today)
    .slice(0, 8)
    .map((t) => `- ${t.title}${t.date ? ` (${t.date}${t.time ? ` ${t.time}` : ''})` : ''} [id:${t.id}]`)
    .join('\n')

  const activeBills = (input.bills || []).filter((b) => b.active !== false)
  const unpaid = activeBills.filter((b) => !b.lastPaidMonth || b.lastPaidMonth < month)
  const billsBlock = unpaid.length
    ? unpaid
        .slice(0, 12)
        .map(
          (b) =>
            `- ${b.title} ${b.amount ?? '?'} ${b.currency || ''} due day ${b.dayOfMonth ?? '?'} [id:${b.id}]`,
        )
        .join('\n')
    : '- none unpaid'

  return `Current date (user local calendar — NOT UTC):
${today}${weekday ? ` (${weekday})` : ''}
Timezone: ${tz}
Tomorrow is the next calendar day after Current date.

User:
${input.user_name || 'Friend'}

Today's tasks:
${
  todayTasks.length
    ? todayTasks
        .map(
          (t) =>
            `- ${t.title}${t.time ? ` at ${t.time}` : ''} (${t.priority || 'medium'}) [id:${t.id}]`,
        )
        .join('\n')
    : '- none'
}

Upcoming:
${upcoming || '- none'}

Unpaid bills this month (use ids for mark_bill_paid):
${billsBlock}

All open tasks with ids (use these ids for update/complete/delete):
${
  open.length
    ? open
        .map(
          (t) =>
            `- ${t.title} | date:${t.date || 'null'} time:${t.time || 'null'} priority:${t.priority || 'medium'} id:${t.id}`,
        )
        .join('\n')
    : '- none'
}`
}

function safeParseModelJson(raw: string) {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidate = fenced ? fenced[1].trim() : trimmed
  return JSON.parse(candidate)
}

app.get('/health', (_req, res) => {
  const provider = resolveProvider()
  res.json({
    ok: true,
    provider: provider?.name || 'local',
    model: provider?.model || null,
    groq: Boolean(groqKey && !groqKey.includes('your-groq')),
    openai: Boolean(openaiKey && !openaiKey.includes('your-openai')),
    google: googleConfigured(),
  })
})

const publicHits = new Map<string, { n: number; reset: number }>()

function hitLimit(userId: string, maxPerMin: number): boolean {
  const now = Date.now()
  const prev = publicHits.get(userId)
  if (!prev || prev.reset < now) {
    publicHits.set(userId, { n: 1, reset: now + 60_000 })
    return false
  }
  prev.n += 1
  return prev.n > maxPerMin
}

async function requireProUser(req: express.Request, res: express.Response): Promise<string | null> {
  const userId = req.authUser!.id
  const pro = await userHasActivePro(userId)
  if (!pro) {
    res.status(402).json({ error: 'Wahrly Pro required', code: 'pro_required' })
    return null
  }
  if (hitLimit(userId, 40)) {
    res.status(429).json({ error: 'Too many requests — wait a minute' })
    return null
  }
  return userId
}

/** Yesterday’s headlines for selected interest filters (RSS, no API key). */
app.get('/api/news/yesterday', requireAuth, async (req, res) => {
  try {
    const userId = await requireProUser(req, res)
    if (!userId) return
    const interestsRaw = String(req.query.interests || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const digest = await buildYesterdayNews({
      interests: interestsRaw,
      timeZone: String(req.query.timezone || req.query.tz || 'UTC'),
      language: String(req.query.lang || req.query.language || 'en'),
      demo: String(req.query.demo || '') === '1' || String(req.query.demo || '') === 'true',
      refresh: String(req.query.refresh || '') === '1',
    })
    return res.json(digest)
  } catch (error) {
    console.error('news/yesterday', error)
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'news failed',
      interests: NEWS_INTERESTS,
    })
  }
})

app.get('/api/news/interests', requireAuth, async (req, res) => {
  const userId = await requireProUser(req, res)
  if (!userId) return
  res.json({ interests: NEWS_INTERESTS })
})

/** Live / delayed market quotes for Invest (Pro) — Yahoo + Coinbase, no API key. */
app.get('/api/invest/quotes', requireAuth, async (req, res) => {
  try {
    const userId = await requireProUser(req, res)
    if (!userId) return
    const symbols = String(req.query.symbols || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!symbols.length) {
      return res.status(400).json({ error: 'symbols required', quotes: [] })
    }
    const forceDemo =
      String(req.query.demo || '') === '1' || String(req.query.demo || '') === 'true'
    // Never pass demo:false — that used to disable curated fallbacks for SI=F etc.
    const result = await fetchQuotes(symbols, forceDemo ? { forceDemo: true } : undefined)
    return res.json({
      quotes: result.quotes,
      demo: result.demo,
      generatedAt: new Date().toISOString(),
    })
  } catch (error) {
    console.error('invest/quotes', error)
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'quotes failed',
      quotes: [],
    })
  }
})

/** Symbol / name search for Invest editor (gold → GC=F, apple → AAPL, …). */
app.get('/api/invest/search', requireAuth, async (req, res) => {
  try {
    const userId = await requireProUser(req, res)
    if (!userId) return
    const q = String(req.query.q || req.query.query || '')
    const results = await searchInvest(q)
    return res.json({ results, query: q, generatedAt: new Date().toISOString() })
  } catch (error) {
    console.error('invest/search', error)
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'search failed',
      results: [],
    })
  }
})

app.get('/api/google/status', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    if (!assertUserMatch(req, String(req.query.user_id || '') || null)) {
      return res.status(403).json({ error: 'user_id mismatch' })
    }
    const conn = await getConnection(userId)
    return res.json({
      configured: googleConfigured(),
      connected: Boolean(conn),
      email: conn?.email || null,
      provider: conn?.provider || null,
    })
  } catch (error) {
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'status failed',
    })
  }
})

app.get('/api/google/connect', requireAuth, (req, res) => {
  const userId = req.authUser!.id
  if (!assertUserMatch(req, String(req.query.user_id || '') || null)) {
    return res.status(403).json({ error: 'user_id mismatch' })
  }
  if (!googleConfigured()) {
    return res.status(503).json({
      error: 'Google OAuth not configured',
      hint: 'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI on the AI server (one-time). Users then only tap Allow.',
    })
  }
  const clientRaw = String(req.query.client || req.query.return || 'web').toLowerCase()
  const client: 'web' | 'native' = clientRaw === 'native' || clientRaw === 'mobile' ? 'native' : 'web'
  const nonce = crypto.randomBytes(16).toString('hex')
  oauthNonces.set(nonce, { userId, client, expires: Date.now() + 15 * 60 * 1000 })
  const url = buildAuthUrl(userId, nonce, client)
  // Always JSON for authenticated clients (Bearer cannot survive a browser redirect).
  return res.json({ url })
})

async function handleGoogleOAuthCallback(req: express.Request, res: express.Response) {
  const code = String(req.query.code || '')
  const state = String(req.query.state || '')
  const parsed = parseOAuthState(state)
  const client = parsed?.client || 'web'
  const appUrl = resolveAppReturnUrl(client)

  const fail = () => res.redirect(`${appUrl}settings?google=error`)

  try {
    if (!code || !parsed) return fail()

    // Optional one-time nonce (best-effort); signed state alone is enough after Render sleep
    if (parsed.nonce) {
      const seen = oauthNonces.get(parsed.nonce)
      if (seen?.used) return fail()
      oauthNonces.set(parsed.nonce, {
        userId: parsed.userId,
        client: parsed.client,
        expires: Date.now() + 10 * 60 * 1000,
        used: true,
      })
    }

    const tokens = await exchangeCode(code)
    const existing = await getConnection(parsed.userId)
    await saveConnection({
      userId: parsed.userId,
      provider: 'google',
      email: tokens.email,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || existing?.refreshToken || '',
      expiryDate: tokens.expiryDate,
      updatedAt: new Date().toISOString(),
    })
    return res.redirect(`${appUrl}settings?google=connected`)
  } catch (error) {
    console.error('google oauth callback', error)
    return fail()
  }
}

app.get('/api/google/callback', handleGoogleOAuthCallback)
/** Legacy redirect URI still registered in some Google Cloud consoles / Render envs. */
app.get('/api/email/callback', handleGoogleOAuthCallback)

app.post('/api/google/disconnect', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    if (!assertUserMatch(req, String(req.body?.user_id || '') || null)) {
      return res.status(403).json({ error: 'user_id mismatch' })
    }
    const existing = await deleteConnection(userId)
    if (existing?.accessToken) await revokeGoogleToken(existing.accessToken)
    if (existing?.refreshToken) await revokeGoogleToken(existing.refreshToken)
    return res.json({ ok: true })
  } catch (error) {
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'disconnect failed',
    })
  }
})

/** Claim / refresh Pro after a StoreKit / Play purchase (authenticated + store-verified). */
app.post('/api/pro/claim', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    const productId = String(req.body?.product_id || '')
    const transactionId = String(req.body?.transaction_id || '') || null
    const purchaseToken = String(req.body?.purchase_token || '') || null
    const source = String(req.body?.source || 'store')
    const platform = String(req.body?.platform || '')
    if (productId !== PRO_MONTHLY_SKU) {
      return res.status(400).json({ error: `product_id must be ${PRO_MONTHLY_SKU}` })
    }
    if (!transactionId || transactionId.length < 6) {
      return res.status(400).json({ error: 'transaction_id required' })
    }

    let verifiedTx = transactionId
    let expiresAt: string | null = new Date(Date.now() + 35 * 24 * 3600_000).toISOString()
    let verifiedSource = `${source}:${platform || 'unknown'}`

    if (storeVerifyConfigured(platform || 'ios')) {
      const verified = await verifyStorePurchase({
        platform: platform || 'ios',
        transactionId,
        purchaseToken,
      })
      verifiedTx = verified.transactionId
      expiresAt = verified.expiresAt
      verifiedSource = `verified:${verified.environment}`
    } else if (!allowUnverifiedClaim()) {
      return res.status(503).json({
        error: 'Store verification is not configured — Pro cannot be granted',
        code: 'verify_unconfigured',
      })
    }

    const owner = await findUserByTransactionId(verifiedTx)
    if (owner && owner !== userId) {
      return res.status(409).json({ error: 'This purchase is already linked to another account' })
    }

    const row = await upsertProEntitlement({
      userId,
      productId: PRO_MONTHLY_SKU,
      active: true,
      source: verifiedSource,
      transactionId: verifiedTx,
      expiresAt,
    })
    return res.json({ ok: true, active: true, expires_at: row.expiresAt })
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'claim failed'
    const status = /not found|not Wahrly|expired|revoked|mismatch|not active/i.test(msg) ? 402 : 500
    return res.status(status).json({ error: msg })
  }
})

/** Clear Pro when the store reports no active subscription. */
app.post('/api/pro/clear', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    await clearProEntitlement(userId)
    return res.json({ ok: true, active: false })
  } catch (error) {
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'clear failed',
    })
  }
})

app.get('/api/pro/status', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    const active = await userHasActivePro(userId)
    return res.json({ active, product_id: PRO_MONTHLY_SKU })
  } catch (error) {
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'status failed',
    })
  }
})

/**
 * App Store 5.1.1(v) account deletion.
 * Client JS has no auth.deleteUser() — only admin API with service role.
 * Verifies the caller's Supabase access token, then deletes that user only.
 */
app.post('/api/account/delete', async (req, res) => {
  try {
    const auth = String(req.headers.authorization || '')
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (!token) return res.status(401).json({ error: 'missing bearer token' })

    const { getSupabaseAdmin } = await import('./supabaseAdmin.js')
    const admin = await getSupabaseAdmin()
    if (!admin) {
      return res.status(503).json({ error: 'account deletion unavailable' })
    }

    const { data: userData, error: userError } = await admin.auth.getUser(token)
    if (userError || !userData.user?.id) {
      return res.status(401).json({ error: 'invalid session' })
    }
    const userId = userData.user.id

    const google = await deleteConnection(userId).catch(() => null)
    if (google?.accessToken) await revokeGoogleToken(google.accessToken)
    if (google?.refreshToken) await revokeGoogleToken(google.refreshToken)
    await clearProEntitlement(userId).catch(() => undefined)

    const { error: deleteError } = await admin.auth.admin.deleteUser(userId)
    if (deleteError) {
      return res.status(500).json({ error: deleteError.message || 'delete failed' })
    }

    return res.json({ ok: true, user_id: userId })
  } catch (error) {
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'delete failed',
    })
  }
})

/** Google Calendar events (primary) for a time range. */
app.get('/api/calendar/events', requireAuth, async (req, res) => {
  try {
    const userId = req.authUser!.id
    if (!assertUserMatch(req, String(req.query.user_id || '') || null)) {
      return res.status(403).json({ error: 'user_id mismatch' })
    }
    const allowDemo = String(req.query.demo || '') === '1'
    const from = String(req.query.from || '')
    const to = String(req.query.to || '')

    const day =
      from && /^\d{4}-\d{2}-\d{2}/.test(from)
        ? from.slice(0, 10)
        : new Date().toISOString().slice(0, 10)

    const conn = await getConnection(userId)
    if (!conn) {
      if (allowDemo) {
        return res.json({
          connected: false,
          email: null,
          demo: true,
          events: demoCalendarEvents(day),
          generatedAt: new Date().toISOString(),
        })
      }
      return res.json({
        connected: false,
        email: null,
        demo: false,
        events: [],
        generatedAt: new Date().toISOString(),
      })
    }

    const timeMin = from || `${day}T00:00:00.000Z`
    const timeMax = to || `${day}T23:59:59.999Z`
    const { email, events } = await listCalendarEvents(userId, { from: timeMin, to: timeMax })
    return res.json({
      connected: true,
      email,
      demo: false,
      events,
      generatedAt: new Date().toISOString(),
    })
  } catch (error) {
    console.error('calendar', error)
    const msg = error instanceof Error ? error.message : 'calendar failed'
    const needsReconnect = /permission missing|reconnect/i.test(msg)
    return res.status(needsReconnect ? 403 : 500).json({ error: msg })
  }
})

/** Speech → text via Groq/OpenAI Whisper (+ optional LLM polish). */
app.post(
  '/api/ai/transcribe',
  requireAuth,
  (req, res, next) => {
    uploadVoice.single('audio')(req, res, (err) => {
      if (err) {
        const msg =
          err instanceof Error && /File too large|LIMIT_FILE_SIZE/i.test(err.message)
            ? 'Audio too long — keep under ~60 seconds'
            : err instanceof Error
              ? err.message
              : 'Upload failed'
        return res.status(413).json({ error: msg })
      }
      next()
    })
  },
  async (req, res) => {
    try {
      const userId = req.authUser!.id
      if (!assertUserMatch(req, String(req.body?.user_id || '') || null)) {
        return res.status(403).json({ error: 'user_id mismatch' })
      }

      const file = req.file
      if (!file?.buffer?.length) {
        return res.status(400).json({ error: 'audio file required (field: audio)' })
      }
      try {
        assertVoicePayloadSize(file.buffer.length)
      } catch (e) {
        return res.status(413).json({
          error: e instanceof Error ? e.message : 'Audio rejected',
        })
      }

      const isPro = await userHasActivePro(userId)
      if (!isPro) {
        return res.status(402).json({
          error: 'Voice is Wahrly Pro — turn on Pro in Settings',
          code: 'pro_required',
        })
      }
      const limited = await checkVoiceRateLimit({ userId, isPro })
      if (limited) {
        return res.status(429).json({ error: limited })
      }

      const language = String(req.body?.language || req.query.language || '') || null
      const result = await transcribeAudio({
        buffer: file.buffer,
        filename: file.originalname || 'voice.m4a',
        mimeType: file.mimetype,
        language,
        groqKey,
        openaiKey,
        polishClient: null,
        polishModel: null,
      })
      if (!result.text) {
        return res.status(422).json({ error: 'Could not hear speech — try again closer to the mic' })
      }
      return res.json(result)
    } catch (error) {
      console.error('transcribe', error)
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'transcribe failed',
      })
    }
  },
)

app.post('/api/ai/chat', requireAuth, async (req, res) => {
  try {
    const parsed = bodySchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() })
    }

    const input = parsed.data
    const userId = req.authUser!.id
    if (input.user_id !== userId) {
      return res.status(403).json({ error: 'user_id mismatch' })
    }

    const isPro = await userHasActivePro(userId)
    const chatLimit = await checkChatRateLimit({ userId, isPro })
    if (chatLimit) {
      const status = /Wahrly Pro/i.test(chatLimit) ? 402 : 429
      return res.status(status).json({ error: chatLimit, code: 'chat_limit' })
    }

    const context = buildContext(input)
    const today = input.current_date || new Date().toISOString().slice(0, 10)
    const provider = resolveProvider()

    if (!provider) {
      const local = localAI(input.message, input.tasks, today, input.bills)
      const knownTasks = new Set(input.tasks.map((t) => t.id))
      const knownBills = new Set(input.bills.map((b) => b.id))
      const { actions } = sanitizeAIActions(local.actions, knownTasks, knownBills)
      return res.json({ reply: local.reply, actions, provider: 'local' })
    }

    try {
      const completion = await provider.client.chat.completions.create({
        model: provider.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'system', content: toneInstructions(input.ai_tone) },
          { role: 'system', content: context },
          ...input.history.map((h) => ({ role: h.role, content: h.content })),
          { role: 'user', content: input.message },
        ],
      })

      const content =
        completion.choices[0]?.message?.content ||
        '{"reply":"I could not process that.","actions":[]}'
      const json = safeParseModelJson(content)
      if (!json.reply || !Array.isArray(json.actions)) {
        return res.status(502).json({ error: 'Malformed AI response', raw: json })
      }
      const knownTasks = new Set(input.tasks.map((t) => t.id))
      const knownBills = new Set(input.bills.map((b) => b.id))
      const { actions, dropped } = sanitizeAIActions(json.actions, knownTasks, knownBills)
      let reply = String(json.reply)
      if (dropped > 0 && actions.length === 0) {
        reply =
          /[а-яё]/i.test(input.message)
            ? `${reply}\n\nНе смог применить действие — уточни задачу или скажи иначе.`
            : `${reply}\n\nI couldn’t apply that action — name the task more clearly?`
      }
      return res.json({ reply, actions, provider: provider.name, dropped })
    } catch (providerError) {
      console.warn(`${provider.name} unavailable, using local AI:`, providerError)
      const local = localAI(input.message, input.tasks, today, input.bills)
      const knownTasks = new Set(input.tasks.map((t) => t.id))
      const knownBills = new Set(input.bills.map((b) => b.id))
      const { actions } = sanitizeAIActions(local.actions, knownTasks, knownBills)
      return res.json({ reply: local.reply, actions, fallback: true, provider: 'local' })
    }
  } catch (error) {
    console.error(error)
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'AI failed',
    })
  }
})

try {
  assertOAuthStateSecret()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}

app.listen(Port, '0.0.0.0', () => {
  const provider = resolveProvider()
  console.log(`Wahrly AI server listening on http://0.0.0.0:${Port}`)
  console.log(`Provider: ${provider?.name || 'local'} ${provider?.model || ''}`.trim())
})
