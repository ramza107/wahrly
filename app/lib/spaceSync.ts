/**
 * Cloud backup for Pro spaces (bills / shopping / investments / body).
 * Uses Supabase RLS table `user_space` — not the AI server.
 */
import { getSupabase, isSupabaseConfigured } from './supabase'
import { useNovaStore } from './store'

type SpacePayload = {
  bills: unknown[]
  shopping: unknown[]
  investments: unknown[]
  body_entries: unknown[]
  updated_at?: string
}

let lastPushAt = 0
const PUSH_MIN_GAP_MS = 2_500

export async function pullUserSpace(): Promise<boolean> {
  if (!isSupabaseConfigured) return false
  const supabase = getSupabase()
  if (!supabase) return false
  const { data: session } = await supabase.auth.getSession()
  const userId = session.session?.user?.id
  if (!userId) return false

  const { data, error } = await supabase
    .from('user_space')
    .select('bills, shopping, investments, body_entries, updated_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error || !data) return false

  const store = useNovaStore.getState()
  const remote = data as SpacePayload
  const hasRemote =
    (Array.isArray(remote.bills) && remote.bills.length > 0) ||
    (Array.isArray(remote.shopping) && remote.shopping.length > 0) ||
    (Array.isArray(remote.investments) && remote.investments.length > 0) ||
    (Array.isArray(remote.body_entries) && remote.body_entries.length > 0)

  if (!hasRemote) {
    // Seed cloud from local once.
    await pushUserSpace(true)
    return true
  }

  useNovaStore.setState({
    bills: Array.isArray(remote.bills) ? (remote.bills as typeof store.bills) : store.bills,
    shopping: Array.isArray(remote.shopping)
      ? (remote.shopping as typeof store.shopping)
      : store.shopping,
    investments: Array.isArray(remote.investments)
      ? (remote.investments as typeof store.investments)
      : store.investments,
    bodyEntries: Array.isArray(remote.body_entries)
      ? (remote.body_entries as typeof store.bodyEntries)
      : store.bodyEntries,
  })
  return true
}

export async function pushUserSpace(force = false): Promise<void> {
  if (!isSupabaseConfigured) return
  const now = Date.now()
  if (!force && now - lastPushAt < PUSH_MIN_GAP_MS) return
  lastPushAt = now

  const supabase = getSupabase()
  if (!supabase) return
  const { data: session } = await supabase.auth.getSession()
  const userId = session.session?.user?.id
  if (!userId) return

  const store = useNovaStore.getState()
  const { error } = await supabase.from('user_space').upsert(
    {
      user_id: userId,
      bills: store.bills,
      shopping: store.shopping,
      investments: store.investments,
      body_entries: store.bodyEntries,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  )
  if (error) {
    console.warn('user_space push failed:', error.message)
  }
}
