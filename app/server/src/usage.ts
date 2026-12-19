/**
 * Durable-ish daily usage counters.
 * Prefer Supabase when service role is configured; fall back to memory
 * (lost on Render sleep — still better than trusting spoofable IPs alone).
 */
import { getSupabaseAdmin } from './supabaseAdmin.js'

type Kind = 'chat' | 'voice'

type MemBucket = { day: string; count: number; lastAt: number }
const memory = new Map<string, MemBucket>()

function todayUTC() {
  return new Date().toISOString().slice(0, 10)
}

function memKey(userId: string, kind: Kind) {
  return `${kind}:${userId}`
}

export async function getUsageCount(userId: string, kind: Kind): Promise<number> {
  const day = todayUTC()
  const fromDb = await getFromDb(userId, kind, day)
  if (fromDb !== null) return fromDb
  const m = memory.get(memKey(userId, kind))
  if (!m || m.day !== day) return 0
  return m.count
}

export async function bumpUsage(
  userId: string,
  kind: Kind,
  opts: { minGapMs: number; softCap: number; hardCap: number },
): Promise<string | null> {
  const day = todayUTC()
  const now = Date.now()

  const current = await getUsageCount(userId, kind)
  const lastAt = memory.get(memKey(userId, kind))?.lastAt || 0
  if (lastAt && now - lastAt < opts.minGapMs) {
    return kind === 'chat'
      ? 'Too many chat requests — wait a moment'
      : 'Too many voice requests — wait a few seconds'
  }
  if (current >= opts.hardCap || current >= opts.softCap) {
    return kind === 'chat'
      ? 'Pro daily chat fair-use reached — try again tomorrow'
      : 'Daily voice limit reached — try again tomorrow'
  }

  const next = current + 1
  memory.set(memKey(userId, kind), { day, count: next, lastAt: now })
  await saveToDb(userId, kind, day, next).catch((e) => {
    console.warn('usage bump supabase failed:', e)
  })
  return null
}

async function getFromDb(userId: string, kind: Kind, day: string): Promise<number | null> {
  try {
    const sb = await getSupabaseAdmin()
    if (!sb) return null
    const col = kind === 'chat' ? 'chat_count' : 'voice_count'
    const { data, error } = await sb
      .from('api_usage_daily')
      .select(col)
      .eq('user_id', userId)
      .eq('day', day)
      .maybeSingle()
    if (error || !data) return null
    const raw = (data as Record<string, unknown>)[col]
    return typeof raw === 'number' ? raw : Number(raw) || 0
  } catch {
    return null
  }
}

async function saveToDb(userId: string, kind: Kind, day: string, count: number): Promise<void> {
  const sb = await getSupabaseAdmin()
  if (!sb) return
  const patch: {
    user_id: string
    day: string
    chat_count?: number
    voice_count?: number
    updated_at: string
  } =
    kind === 'chat'
      ? { user_id: userId, day, chat_count: count, updated_at: new Date().toISOString() }
      : { user_id: userId, day, voice_count: count, updated_at: new Date().toISOString() }
  const { error } = await sb.from('api_usage_daily').upsert(patch, { onConflict: 'user_id,day' })
  if (error) throw new Error(error.message)
}
