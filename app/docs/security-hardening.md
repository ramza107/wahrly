# Security hardening (Dec 2026)

## Apply on Supabase (required)

1. [`supabase/migrations/20261215_security.sql`](../supabase/migrations/20261215_security.sql)
2. [`supabase/migrations/20261219_followup.sql`](../supabase/migrations/20261219_followup.sql)

## Server behavior

- JWT on Google / calendar / AI / Pro / news / invest
- Pro only from `pro_entitlements` after **store verification**
- `/api/pro/claim` calls App Store Server API (iOS) or Play Developer API (Android)
- Production will not start without `OAUTH_STATE_SECRET` or `GOOGLE_CLIENT_SECRET`
- News / invest require Pro + per-user rate limit

## Render secrets for Pro verify

- `APPLE_IAP_ISSUER_ID`, `APPLE_IAP_KEY_ID`, `APPLE_IAP_PRIVATE_KEY` (App Store Connect In-App Purchase key)
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (Play Console API access)

Without these, production claim returns **503** and does not grant Pro.

## Client

- UI Pro unlocks only after `/api/pro/claim` and `/api/pro/status` succeed
- `user_space` push is debounced and waits for the first pull; newer local edits are not overwritten by a stale backup

## Git history

The deleted root `proxy` script contained `3proxypas`. Removing the file does not erase git history. If that password was ever used on a live 3proxy host, rotate it. Rewriting public history is a separate owner action.

## Still later

- Deduplicate diverged `localAI` / sanitize client↔server (quality, not a gate)
