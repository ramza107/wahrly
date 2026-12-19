# Wahrly — where keys live

Split is intentional: **the iPhone app is the product**.

## 1. iOS / Android app (EAS)

Baked at **build time** via `eas.json` `env` + EAS project env (preview & production).

| Variable | Purpose |
|----------|---------|
| `EXPO_PUBLIC_SUPABASE_URL` | Auth / sync |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Public anon key (safe in client) |
| `EXPO_PUBLIC_API_URL` | Render AI / Calendar API |
| `EXPO_PUBLIC_APP_URL` | Native deep link base (`wahrly://`) |
| `EXPO_PUBLIC_PLATFORM` | `native` |
| `EXPO_PUBLIC_APP_ENV` | `production` |

Optional (off until set): `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_POSTHOG_*`.

Changing these requires a **new EAS build** (TestFlight).

Google / Apple sign-in goes through **Supabase Auth** (providers in the Supabase dashboard). No Google client secret in the app.

## 2. Public site (GitHub Pages) — privacy only

https://ramza107.github.io/wahrly/

Static HTML in `site/` (not the Expo web app). Exists so App Store / Google OAuth have a privacy URL. Deploy workflow: `.github/workflows/deploy-github-pages.yml`.

## 3. API server (Render)

Secrets stay on Render (`render.yaml` / dashboard). Never put these in EAS or the app:

- `GROQ_API_KEY` / `OPENAI_API_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (Calendar OAuth)
- `OAUTH_STATE_SECRET` (optional if Google secret is set; required in production otherwise)
- `APPLE_IAP_ISSUER_ID` / `APPLE_IAP_KEY_ID` / `APPLE_IAP_PRIVATE_KEY` (Pro receipt verify)
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (Android Pro verify)

Health check: `https://threeproxy-x9bi.onrender.com/health`

`SUPABASE_SERVICE_ROLE_KEY` is **required** for JWT auth on AI / Google / Pro routes.

After deploy, run:

- [`supabase/migrations/20261215_security.sql`](../supabase/migrations/20261215_security.sql)
- [`supabase/migrations/20261219_followup.sql`](../supabase/migrations/20261219_followup.sql)

Details: [`security-hardening.md`](security-hardening.md).
