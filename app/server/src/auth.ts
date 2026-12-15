import type { Request, Response, NextFunction } from 'express'
import { getSupabaseAdmin } from './supabaseAdmin.js'

export type AuthUser = {
  id: string
  email?: string | null
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser
    }
  }
}

export function readBearerToken(req: Request): string | null {
  const auth = String(req.headers.authorization || '')
  if (!auth.startsWith('Bearer ')) return null
  const token = auth.slice(7).trim()
  return token || null
}

/** Verify Supabase JWT. Returns null when missing/invalid. */
export async function resolveAuthUser(req: Request): Promise<AuthUser | null> {
  const token = readBearerToken(req)
  if (!token) return null
  const admin = await getSupabaseAdmin()
  if (!admin) return null
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data.user?.id) return null
  return { id: data.user.id, email: data.user.email }
}

/**
 * Require a valid Supabase access token.
 * 503 when service role is not configured (cannot verify).
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const admin = await getSupabaseAdmin()
    if (!admin) {
      return res.status(503).json({ error: 'auth unavailable — configure SUPABASE_SERVICE_ROLE_KEY' })
    }
    const token = readBearerToken(req)
    if (!token) return res.status(401).json({ error: 'missing bearer token' })
    const { data, error } = await admin.auth.getUser(token)
    if (error || !data.user?.id) {
      return res.status(401).json({ error: 'invalid session' })
    }
    req.authUser = { id: data.user.id, email: data.user.email }
    return next()
  } catch (e) {
    return res.status(401).json({
      error: e instanceof Error ? e.message : 'auth failed',
    })
  }
}

/** After requireAuth — ensure body/query user_id (if present) matches JWT sub. */
export function assertUserMatch(req: Request, claimedUserId: string | null | undefined): boolean {
  if (!req.authUser?.id) return false
  if (!claimedUserId) return true
  return claimedUserId === req.authUser.id
}
