/**
 * Verify Wahrly Pro with Apple App Store Server API and Google Play.
 * Client-supplied transaction ids are never trusted on their own.
 */
import crypto from 'crypto'
import { PRO_MONTHLY_SKU } from './entitlements.js'

export type VerifiedPurchase = {
  productId: string
  transactionId: string
  expiresAt: string | null
  environment: 'production' | 'sandbox' | 'play'
}

const BUNDLE_ID = process.env.APPLE_BUNDLE_ID || 'com.wahrly.assistant'
const PLAY_PACKAGE = process.env.GOOGLE_PLAY_PACKAGE || 'com.wahrly.assistant'

function pemFromEnv(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw
}

export function appleIapConfigured(): boolean {
  return Boolean(
    process.env.APPLE_IAP_ISSUER_ID &&
      process.env.APPLE_IAP_KEY_ID &&
      process.env.APPLE_IAP_PRIVATE_KEY &&
      !String(process.env.APPLE_IAP_PRIVATE_KEY).includes('your-'),
  )
}

export function playIapConfigured(): boolean {
  const json = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || ''
  return Boolean(json && json.includes('private_key') && !json.includes('your-'))
}

export function storeVerifyConfigured(platform: string): boolean {
  if (platform === 'android') return playIapConfigured()
  return appleIapConfigured()
}

/** Production refuses unverified claims. Local/dev may set ALLOW_UNVERIFIED_PRO_CLAIM=1. */
export function allowUnverifiedClaim(): boolean {
  if (process.env.NODE_ENV === 'production') return false
  return process.env.ALLOW_UNVERIFIED_PRO_CLAIM === '1'
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function appleJwt(): string {
  const issuer = process.env.APPLE_IAP_ISSUER_ID || ''
  const kid = process.env.APPLE_IAP_KEY_ID || ''
  const pem = pemFromEnv(process.env.APPLE_IAP_PRIVATE_KEY || '')
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }))
  const payload = b64url(
    JSON.stringify({
      iss: issuer,
      iat: now,
      exp: now + 15 * 60,
      aud: 'appstoreconnect-v1',
      bid: BUNDLE_ID,
    }),
  )
  const data = `${header}.${payload}`
  const key = crypto.createPrivateKey(pem)
  const sig = crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' })
  return `${data}.${sig.toString('base64url')}`
}

function decodeJwsPayload(jws: string): Record<string, unknown> {
  const parts = jws.split('.')
  if (parts.length < 2) throw new Error('Malformed Apple signed transaction')
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
}

async function appleGetTransaction(transactionId: string, sandbox: boolean): Promise<Record<string, unknown>> {
  const host = sandbox
    ? 'https://api.storekit-sandbox.itunes.apple.com'
    : 'https://api.storekit.itunes.apple.com'
  const res = await fetch(`${host}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, {
    headers: { Authorization: `Bearer ${appleJwt()}` },
  })
  if (res.status === 404) {
    const err = new Error('Apple transaction not found') as Error & { status?: number }
    err.status = 404
    throw err
  }
  if (!res.ok) {
    throw new Error(`Apple transaction lookup failed (${res.status})`)
  }
  const body = (await res.json()) as { signedTransactionInfo?: string }
  if (!body.signedTransactionInfo) throw new Error('Apple response missing signedTransactionInfo')
  return decodeJwsPayload(body.signedTransactionInfo)
}

export async function verifyAppleTransaction(transactionId: string): Promise<VerifiedPurchase> {
  if (!appleIapConfigured()) {
    throw new Error('Apple IAP verification is not configured')
  }
  let info: Record<string, unknown>
  let environment: 'production' | 'sandbox' = 'production'
  try {
    info = await appleGetTransaction(transactionId, false)
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status !== 404) throw e
    info = await appleGetTransaction(transactionId, true)
    environment = 'sandbox'
  }

  const productId = String(info.productId || '')
  const bundleId = String(info.bundleId || '')
  const tx = String(info.transactionId || info.originalTransactionId || transactionId)
  if (bundleId && bundleId !== BUNDLE_ID) {
    throw new Error('Apple transaction bundle mismatch')
  }
  if (productId !== PRO_MONTHLY_SKU) {
    throw new Error('Apple transaction is not Wahrly Pro')
  }
  if (info.revocationDate) {
    throw new Error('Apple transaction was revoked')
  }
  const expiresMs = Number(info.expiresDate || 0)
  if (expiresMs && expiresMs < Date.now()) {
    throw new Error('Apple subscription expired')
  }
  return {
    productId,
    transactionId: tx,
    expiresAt: expiresMs ? new Date(expiresMs).toISOString() : null,
    environment,
  }
}

type ServiceAccount = {
  client_email: string
  private_key: string
  token_uri?: string
}

async function googleAccessToken(): Promise<string> {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || ''
  const sa = JSON.parse(raw) as ServiceAccount
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  )
  const data = `${header}.${payload}`
  const key = crypto.createPrivateKey(pemFromEnv(sa.private_key))
  const sig = crypto.sign('RSA-SHA256', Buffer.from(data), key)
  const assertion = `${data}.${sig.toString('base64url')}`
  const tokenRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })
  if (!tokenRes.ok) throw new Error(`Google Play auth failed (${tokenRes.status})`)
  const json = (await tokenRes.json()) as { access_token?: string }
  if (!json.access_token) throw new Error('Google Play auth missing access_token')
  return json.access_token
}

export async function verifyPlayPurchase(purchaseToken: string): Promise<VerifiedPurchase> {
  if (!playIapConfigured()) {
    throw new Error('Google Play verification is not configured')
  }
  const token = await googleAccessToken()
  const url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
    `${encodeURIComponent(PLAY_PACKAGE)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!res.ok) throw new Error(`Google Play purchase lookup failed (${res.status})`)
  const body = (await res.json()) as {
    subscriptionState?: string
    lineItems?: { productId?: string; expiryTime?: string }[]
  }
  const state = String(body.subscriptionState || '')
  if (state && !/ACTIVE|IN_GRACE_PERIOD|ON_HOLD/i.test(state) && state !== 'SUBSCRIPTION_STATE_ACTIVE') {
    // Play uses SUBSCRIPTION_STATE_ACTIVE etc.
    if (!state.includes('ACTIVE') && !state.includes('GRACE')) {
      throw new Error(`Google Play subscription not active (${state})`)
    }
  }
  const item = (body.lineItems || []).find((l) => l.productId === PRO_MONTHLY_SKU) || body.lineItems?.[0]
  if (!item || item.productId !== PRO_MONTHLY_SKU) {
    throw new Error('Google Play purchase is not Wahrly Pro')
  }
  if (item.expiryTime && Date.parse(item.expiryTime) < Date.now()) {
    throw new Error('Google Play subscription expired')
  }
  return {
    productId: PRO_MONTHLY_SKU,
    transactionId: purchaseToken,
    expiresAt: item.expiryTime || null,
    environment: 'play',
  }
}

export async function verifyStorePurchase(params: {
  platform: string
  transactionId: string
  purchaseToken?: string | null
}): Promise<VerifiedPurchase> {
  const platform = params.platform.toLowerCase()
  if (platform === 'android') {
    const token = params.purchaseToken || params.transactionId
    return verifyPlayPurchase(token)
  }
  return verifyAppleTransaction(params.transactionId)
}
