import { getSupabase, isSupabaseConfigured } from './supabase'

/** Bearer header from the current Supabase session (empty when demo / logged out). */
export async function authHeaders(): Promise<Record<string, string>> {
  if (!isSupabaseConfigured) return {}
  const supabase = getSupabase()
  if (!supabase) return {}
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export async function requireAccessToken(): Promise<string> {
  const headers = await authHeaders()
  const auth = headers.Authorization
  if (!auth?.startsWith('Bearer ')) {
    throw new Error('Sign in required')
  }
  return auth.slice(7)
}
