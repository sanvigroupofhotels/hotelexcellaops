# HEOS — Remote DEV Hosting Readiness & Deployment Runbook

> **Audit Date:** 2026-12-27 | **Baseline Commit:** `704f05fc` (`main`) | **DEV Supabase:** `ggfkhtmwiozknbfugdtj`

## 1. Current Architecture & Gap Assessment
- **Persistent remote DEV environment:** **Does not exist.**
  - Local development (`bun run dev`) runs Vite on localhost pinned via `.env.development.local` to DEV Supabase `ggfkhtmwiozknbfugdtj`.
  - `.github/workflows/dev-browser-uat.yml` runs ephemeral Playwright UAT against `vite dev --mode development --host 127.0.0.1 --port 4173` on `ubuntu-latest` and tears down afterward.
  - `wrangler.jsonc` targets Cloudflare Workers (`name: "tanstack-start-app"`, `main: "src/server.ts"`, `compatibility_date: "2025-09-24"`, `compatibility_flags: ["nodejs_compat"]`).
  - `supabase/config.toml` points to Production (`zkvstlhjrzvdsllasvsx`), and `.github/workflows/conversion-outbox-dispatch.yml` targets `https://ops.hotelexcella.in/api/public/conversion-outbox-dispatch`.
  - No `deploy` script in `package.json`, no `env.dev` in `wrangler.jsonc`, and no GitHub Actions deployment workflow exist.

## 2. Environment Isolation & Guardrails
`src/lib/supabase-project-guard.ts` (`assertSafeSupabaseProjectConfig`, `isDevModeEnforced`) fails closed if `MODE === "development"`, `HEOS_DEV_ONLY === "true"`, or `VITE_HEOS_DEV_ONLY === "true"` is paired with Production Supabase (`zkvstlhjrzvdsllasvsx`).
- **Mandatory remote DEV variables (build-time `VITE_*` + Worker `vars`):**
  - `HEOS_DEV_ONLY=true`, `VITE_HEOS_DEV_ONLY=true`
  - `EXPECTED_SUPABASE_PROJECT_REF=ggfkhtmwiozknbfugdtj`, `VITE_EXPECTED_SUPABASE_PROJECT_REF=ggfkhtmwiozknbfugdtj`
  - `SUPABASE_URL=https://ggfkhtmwiozknbfugdtj.supabase.co`, `VITE_SUPABASE_URL=https://ggfkhtmwiozknbfugdtj.supabase.co`
  - `SUPABASE_PROJECT_ID=ggfkhtmwiozknbfugdtj`, `VITE_SUPABASE_PROJECT_ID=ggfkhtmwiozknbfugdtj`
  - `SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PUBLISHABLE_KEY` (DEV anon/publishable key)
- **Mandatory Worker runtime secrets (`wrangler secret put --env dev`):**
  - `SUPABASE_SERVICE_ROLE_KEY` (DEV)
  - `WEBSITE_ORDER_API_KEY` (required by `/api/public/food-menu` and `/api/public/food-orders` via `isWebsiteBridgeAuthorized`; endpoints fail closed with `401` if missing and explicitly reject `SUPABASE_PUBLISHABLE_KEY`)
  - Optional feature secrets for DEV testing: `EXOTEL_CALLBACK_TOKEN`, `EXOTEL_WEBHOOK_SECRET`, `EXOTEL_ALLOWED_IPS`, `OPENAI_WEBHOOK_SECRET`, `VOICE_WEBHOOK_SECRET`, `CONVERSION_DISPATCH_SECRET`, `CONVERSION_OUTBOX_DISPATCH_ENABLED`, `GA4_MEASUREMENT_ID`, `GA4_API_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`, `GOOGLE_MAIL_API_KEY`, `LOVABLE_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_DISPATCH_SECRET`.

## 3. Auth, Storage & Domain Requirements
- **Auth:** Staff login (`src/routes/login.tsx`) uses `signInWithPassword` (`resolve_username_to_email` RPC). On non-Lovable hosts, `previewAuthStorage.ts` uses `localStorage`. Add the remote DEV Worker URL (e.g., `https://heos-dev.<subdomain>.workers.dev`) to DEV Supabase Auth **Site URL** / **Redirect URLs** if OAuth/email links are enabled.
- **Storage:** All uploads (`payment-screenshots`, `guest-documents`, `staff-documents`, `cash-tx-attachments`, `laundry-slips`, `inventory-photos`, `hk-issue-photos`) use Supabase Storage in `ggfkhtmwiozknbfugdtj` (no Cloudflare R2 bindings required). Currently only `guest-documents` and `payment-screenshots` (plus legacy `laundry-photos`) exist on DEV; the remaining 5 buckets (`cash-tx-attachments`, `staff-documents`, `inventory-photos`, `laundry-slips`, `hk-issue-photos`) must be created on DEV before/alongside `0102`.
- **SSL / Preview:** Cloudflare Workers `*.workers.dev` or a custom `dev-ops.hotelexcella.in` DNS CNAME provides automatic TLS.

## 4. Deployment & Rollback Runbook (When Approved)
1. **Configure `wrangler.jsonc`:** Add `env.dev` with `name = "heos-dev"` and non-secret DEV `vars` (`HEOS_DEV_ONLY`, `EXPECTED_SUPABASE_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_PROJECT_ID`).
2. **Apply pending DEV migrations:** With explicit owner approval, create missing storage buckets/default property as needed and apply `0098`, `0100` (missing restrictive policies only after `pg_policies` inspection), `0101`, `0102`, and `0103` to `ggfkhtmwiozknbfugdtj`.
3. **Provision Worker secrets:** Run `npx wrangler secret put <KEY> --env dev` (or `bunx wrangler secret put <KEY> --env dev`, without assuming a global `wrangler` install) for DEV `SUPABASE_SERVICE_ROLE_KEY` and needed integration secrets.
4. **Build & Deploy (Ubuntu):** Export `VITE_*` env vars, set `CLOUDFLARE_ENV=dev` at build time so `@cloudflare/vite-plugin` targets the `dev` Worker environment using the repository's package-manager scripts (`CLOUDFLARE_ENV=dev bun run build:dev` or `CLOUDFLARE_ENV=dev bun run build` with `VITE_HEOS_DEV_ONLY=true`, which resolve local `./node_modules/.bin/vite` without assuming a global `vite` binary and do not trigger deployment), and deploy separately via `npx wrangler deploy --env dev` (or `bunx wrangler deploy --env dev`) only when authorized.
5. **Smoke Verify:** Hit `/login`, `/api/public/voice-inbound` (expect `401`/`405` fail-closed), and confirm `assertSafeSupabaseProjectConfig` allows DEV and rejects Production.
6. **Rollback:** `npx wrangler rollback --env dev` (initiates a new deployment targeting the prior Worker version; global edge propagation takes time rather than being instantaneous).
