# Security hardening (Dec 2026)

## Apply on Supabase (required)

Run in the SQL editor:

[`supabase/migrations/20261215_security.sql`](../supabase/migrations/20261215_security.sql)

This:

- Allows `provider = 'google'` on `email_connections`
- Removes client SELECT of raw OAuth tokens
- Adds `pro_entitlements`, `api_usage_daily`, `user_space`

## Server behavior

- All `/api/google/*` (except OAuth callback), `/api/calendar/events`, `/api/ai/*`, `/api/pro/*` require `Authorization: Bearer <supabase_jwt>`
- `user_id` in body/query must match JWT `sub`
- Cloud chat / voice Pro is decided only from `pro_entitlements` — request `is_pro` is ignored
- OAuth `state` must be HMAC-signed; legacy unsigned state is rejected
- Google disconnect revokes tokens at Google
- Rate limits key by authenticated `user_id` (Supabase counters when configured)

## Client

- After IAP / restore → `POST /api/pro/claim`
- Store says no purchase → clear local Pro + `POST /api/pro/clear`
- Pro spaces (bills / shopping / invest / body) sync via Supabase `user_space`

## Still recommended later

- App Store Server API / Play Developer API cryptographic receipt verify (claim currently requires auth + exact SKU + transaction id)
- Redis for multi-instance rate limits
- Deduplicate `localAI` / `sanitizeActions` client↔server
