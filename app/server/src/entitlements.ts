import { getSupabaseAdmin } from './supabaseAdmin.js'

/** Must match client `lib/iap.ts` PRO_MONTHLY_SKU. */
export const PRO_MONTHLY_SKU = 'com.wahrly.assistant.pro.monthly'

export type ProEntitlement = {
  userId: string
  productId: string
  active: boolean
  source: string
  transactionId: string | null
  expiresAt: string | null
  updatedAt: string
}

/** In-memory fallback when Supabase is not configured (local/dev only). */
const memory = new Map<string, ProEntitlement>()

export async function getProEntitlement(userId: string): Promise<ProEntitlement | null> {
  const fromDb = await getFromSupabase(userId)
  if (fromDb) return fromDb
  return memory.get(userId) || null
}

/** Another account already holds this store transaction. */
export async function findUserByTransactionId(transactionId: string): Promise<string | null> {
  for (const row of memory.values()) {
    if (row.transactionId === transactionId && row.active) return row.userId
  }
  try {
    const sb = await getSupabaseAdmin()
    if (!sb) return null
    const { data, error } = await sb
      .from('pro_entitlements')
      .select('user_id')
      .eq('transaction_id', transactionId)
      .eq('active', true)
      .maybeSingle()
    if (error || !data) return null
    return String(data.user_id)
  } catch {
    return null
  }
}

/** True when the user has an active, non-expired Pro entitlement. */
export async function userHasActivePro(userId: string): Promise<boolean> {
  const row = await getProEntitlement(userId)
  if (!row?.active) return false
  if (row.expiresAt && Date.parse(row.expiresAt) < Date.now()) return false
  if (row.productId !== PRO_MONTHLY_SKU) return false
  return true
}

export async function upsertProEntitlement(input: {
  userId: string
  productId: string
  active: boolean
  source: string
  transactionId?: string | null
  expiresAt?: string | null
}): Promise<ProEntitlement> {
  if (input.productId !== PRO_MONTHLY_SKU) {
    throw new Error(`Invalid productId — expected ${PRO_MONTHLY_SKU}`)
  }
  const row: ProEntitlement = {
    userId: input.userId,
    productId: input.productId,
    active: input.active,
    source: input.source,
    transactionId: input.transactionId || null,
    expiresAt: input.expiresAt || null,
    updatedAt: new Date().toISOString(),
  }
  memory.set(input.userId, row)
  await saveToSupabase(row)
  return row
}

export async function clearProEntitlement(userId: string): Promise<void> {
  const row: ProEntitlement = {
    userId,
    productId: PRO_MONTHLY_SKU,
    active: false,
    source: 'cleared',
    transactionId: null,
    expiresAt: null,
    updatedAt: new Date().toISOString(),
  }
  memory.set(userId, row)
  await saveToSupabase(row)
}

async function getFromSupabase(userId: string): Promise<ProEntitlement | null> {
  try {
    const sb = await getSupabaseAdmin()
    if (!sb) return null
    const { data, error } = await sb
      .from('pro_entitlements')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (error || !data) return null
    return {
      userId: data.user_id,
      productId: data.product_id,
      active: Boolean(data.active),
      source: data.source || 'unknown',
      transactionId: data.transaction_id || null,
      expiresAt: data.expires_at || null,
      updatedAt: data.updated_at,
    }
  } catch {
    return null
  }
}

async function saveToSupabase(row: ProEntitlement): Promise<void> {
  const sb = await getSupabaseAdmin()
  if (!sb) return
  const { error } = await sb.from('pro_entitlements').upsert(
    {
      user_id: row.userId,
      product_id: row.productId,
      active: row.active,
      source: row.source,
      transaction_id: row.transactionId,
      expires_at: row.expiresAt,
      updated_at: row.updatedAt,
    },
    { onConflict: 'user_id' },
  )
  if (error) {
    throw new Error(`pro_entitlements upsert failed: ${error.message}`)
  }
}
