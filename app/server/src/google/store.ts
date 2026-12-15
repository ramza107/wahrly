export type GoogleConnection = {
  userId: string
  provider: 'google'
  email: string
  accessToken: string
  refreshToken: string
  expiryDate: number | null
  updatedAt: string
}

/** In-memory fallback when Supabase service role is not configured. */
const memory = new Map<string, GoogleConnection>()

export async function getConnection(userId: string): Promise<GoogleConnection | null> {
  const fromDb = await getFromSupabase(userId)
  if (fromDb) return fromDb
  return memory.get(userId) || null
}

export async function saveConnection(conn: GoogleConnection): Promise<void> {
  memory.set(conn.userId, conn)
  await saveToSupabase(conn)
}

export async function deleteConnection(userId: string): Promise<GoogleConnection | null> {
  const existing = (await getFromSupabase(userId)) || memory.get(userId) || null
  memory.delete(userId)
  await deleteFromSupabase(userId)
  return existing
}

async function getSupabaseAdmin() {
  const { getSupabaseAdmin: admin } = await import('../supabaseAdmin.js')
  return admin()
}

async function getFromSupabase(userId: string): Promise<GoogleConnection | null> {
  try {
    const sb = await getSupabaseAdmin()
    if (!sb) return null
    // Table name kept for existing deployments (tokens are calendar-only now).
    const { data, error } = await sb
      .from('email_connections')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (error || !data) return null
    const provider = data.provider === 'google' || data.provider === 'gmail' ? 'google' : 'google'
    return {
      userId: data.user_id,
      provider,
      email: data.email,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiryDate: data.expiry_date ? Number(data.expiry_date) : null,
      updatedAt: data.updated_at,
    }
  } catch {
    return null
  }
}

async function saveToSupabase(conn: GoogleConnection): Promise<void> {
  const sb = await getSupabaseAdmin()
  if (!sb) {
    console.warn('google_connections: Supabase admin missing — token kept in memory only')
    return
  }
  const { error } = await sb.from('email_connections').upsert(
    {
      user_id: conn.userId,
      provider: 'google',
      email: conn.email,
      access_token: conn.accessToken,
      refresh_token: conn.refreshToken,
      expiry_date: conn.expiryDate,
      updated_at: conn.updatedAt,
    },
    { onConflict: 'user_id' },
  )
  if (error) {
    // Surface schema mismatches (e.g. provider check still only allows 'gmail').
    throw new Error(`email_connections upsert failed: ${error.message}`)
  }
}

async function deleteFromSupabase(userId: string): Promise<void> {
  try {
    const sb = await getSupabaseAdmin()
    if (!sb) return
    const { error } = await sb.from('email_connections').delete().eq('user_id', userId)
    if (error) {
      console.warn('email_connections delete failed:', error.message)
    }
  } catch (e) {
    console.warn('email_connections delete error:', e)
  }
}
