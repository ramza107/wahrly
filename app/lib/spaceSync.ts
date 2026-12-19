/**
 * Cloud backup for Pro spaces (bills / shopping / investments / body).
 * Uses Supabase RLS table `user_space` — not the AI server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import { getSupabase, isSupabaseConfigured } from './supabase'
import { useNovaStore } from './store'

type SpacePayload = {
  bills: unknown[]
  shopping: unknown[]
  investments: unknown[]
  body_entries: unknown[]
  updated_at?: string
}

const STAMP_KEY = 'wahrly.space.localUpdatedAt'
const PUSH_DEBOUNCE_MS = 800

let pullReady = false
let pullInFlight: Promise<boolean> | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null
let applyingRemote = false
let localUpdatedAt = 0

async function readLocalStamp(): Promise<number> {
  if (localUpdatedAt) return localUpdatedAt
  try {
    const raw = await AsyncStorage.getItem(STAMP_KEY)
    localUpdatedAt = raw ? Number(raw) || 0 : 0
  } catch {
    localUpdatedAt = 0
  }
  return localUpdatedAt
}

async function writeLocalStamp(ms: number): Promise<void> {
  localUpdatedAt = ms
  try {
    await AsyncStorage.setItem(STAMP_KEY, String(ms))
  } catch {
    // ignore
  }
}

function applyRemote(remote: SpacePayload) {
  const store = useNovaStore.getState()
  applyingRemote = true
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
  applyingRemote = false
}

export function isApplyingRemoteSpace(): boolean {
  return applyingRemote
}

export async function pullUserSpace(): Promise<boolean> {
  if (pullInFlight) return pullInFlight
  pullInFlight = doPull().finally(() => {
    pullInFlight = null
  })
  return pullInFlight
}

async function doPull(): Promise<boolean> {
  pullReady = false
  if (!isSupabaseConfigured) {
    pullReady = true
    return false
  }
  const supabase = getSupabase()
  if (!supabase) {
    pullReady = true
    return false
  }
  const { data: session } = await supabase.auth.getSession()
  const userId = session.session?.user?.id
  if (!userId) {
    pullReady = true
    return false
  }

  const { data, error } = await supabase
    .from('user_space')
    .select('bills, shopping, investments, body_entries, updated_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    pullReady = true
    return false
  }

  const remote = (data || null) as SpacePayload | null
  const remoteMs = remote?.updated_at ? Date.parse(remote.updated_at) : 0
  const localMs = await readLocalStamp()
  const hasRemote =
    remote &&
    ((Array.isArray(remote.bills) && remote.bills.length > 0) ||
      (Array.isArray(remote.shopping) && remote.shopping.length > 0) ||
      (Array.isArray(remote.investments) && remote.investments.length > 0) ||
      (Array.isArray(remote.body_entries) && remote.body_entries.length > 0))

  if (!hasRemote) {
    pullReady = true
    await pushUserSpace(true)
    return true
  }

  // Local edits that never reached the cloud must win over a stale backup.
  if (localMs && remoteMs && localMs > remoteMs + 500) {
    pullReady = true
    await pushUserSpace(true)
    return true
  }

  applyRemote(remote!)
  if (remoteMs) await writeLocalStamp(remoteMs)
  pullReady = true
  return true
}

export function scheduleSpacePush(): void {
  if (applyingRemote) return
  void writeLocalStamp(Date.now())
  if (!pullReady) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushUserSpace(true)
  }, PUSH_DEBOUNCE_MS)
}

export async function pushUserSpace(force = false): Promise<void> {
  if (!isSupabaseConfigured) return
  if (!force && !pullReady) return
  if (!pullReady) return

  const supabase = getSupabase()
  if (!supabase) return
  const { data: session } = await supabase.auth.getSession()
  const userId = session.session?.user?.id
  if (!userId) return

  const store = useNovaStore.getState()
  const stamp = new Date().toISOString()
  const { error } = await supabase.from('user_space').upsert(
    {
      user_id: userId,
      bills: store.bills,
      shopping: store.shopping,
      investments: store.investments,
      body_entries: store.bodyEntries,
      updated_at: stamp,
    },
    { onConflict: 'user_id' },
  )
  if (error) {
    console.warn('user_space push failed:', error.message)
    return
  }
  await writeLocalStamp(Date.parse(stamp))
}
