# HEOS Voice AI: discovery report and implementation plan

## 1. Verified current architecture

- **Application:** React 19, TypeScript, TanStack Router/Start, Vite and Tailwind 4 (`package.json`). Server functions use `createServerFn`; external HTTP endpoints use file routes. Deployment is Cloudflare Workers. No Supabase Edge Functions are present; `supabase/` contains migrations.
- **Authentication:** Supabase Auth with username/email + password in `src/routes/login.tsx` and session handling in `src/lib/auth.tsx`. `src/routes/_authenticated.tsx` gates staff UI. Server auth uses `requireSupabaseAuth`; public routes require independent caller verification.
- **Roles and permissions:** `public.user_roles`, `roles`, `permissions`, `role_permissions`, `user_permission_overrides`; helpers include `has_role`, `is_admin`, `my_permissions`, `can_access_frontdesk_data`. UI uses `src/components/permission-gate.tsx`, `src/hooks/use-permissions.ts`, and `src/components/app-sidebar.tsx`. No voice/call permissions exist.
- **Multi-property:** live `public.properties` contains exactly `hotel-excella` (Hotel Excella) and `hotel-the-sunrise-inn` (Hotel The Sunrise Inn), both active with phone/address populated. `src/context/property-context.tsx` locks non-admin staff to `profiles.assigned_property_id`; `has_property_access(property_id)` enforces this in RLS. `src/lib/property-domain.ts` handles public host/property resolution and scoped settings.
- **Bookings/inventory:** canonical tables are `bookings`, `booking_items`, `booking_room_assignments`, `rooms`, `room_rates`, `rate_overrides`, `room_maintenance`. Reuse `src/lib/room-inventory.ts`, `room-type-availability-core.ts`, `pricing.ts`, `booking-create.ts`, `booking-stay.ts`, `booking-status.ts`, and `booking-search.ts`.
- **Public booking:** `src/lib/booking-engine.functions.ts` exposes configuration, availability/rates and 15-minute drafts. `create_whatsapp_room_draft()` locks inventory and validates every night atomically. It currently hardcodes `BookingEngine`/`WhatsApp`, so voice needs a backward-compatible generalization or canonical wrapper, not a parallel transaction.
- **Payments:** Razorpay orders, payment links, signed webhook and shared capture exist in `src/lib/payment-links.functions.ts`, `portal.functions.ts`, `razorpay-completion.server.ts`, and `src/routes/api/public/razorpay-webhook.ts`. Confirmation is driven by verified capture and database triggers, not client success.
- **Guest service:** `src/lib/guest-service-desk.ts` maps requests into `hk_restock_requests`, `housekeeping_tasks`, or `complaints`, with SLA and notification routing. `submitRoomServiceRequest` in `src/lib/portal.functions.ts` resolves room and active stay from a QR token server-side. Staff voice intake is in `src/lib/guest-concierge.functions.ts`; operations UI is `/operations/service-desk`.
- **Current Copilot/voice:** staff Copilot uses Gemini 3.8 Flash through the AI Gateway and canonical booking/stay operations (`src/lib/copilot.functions.ts`, `copilot-booking.ts`, `copilot-update.ts`, `copilot-stay-ops.ts`). `src/hooks/use-copilot-chat.ts` uses browser SpeechRecognition and speechSynthesis. The room concierge also uses browser speech plus `guestConciergeTurn`; its persona prompt is Excella-specific and must not be reused unchanged. There is no continuous telephony call, SIP, realtime media relay, or outbound call engine.
- **Messaging/audit:** WhatsApp currently builds `wa.me` links (`src/lib/whatsapp-pitch.ts`), not automated Business API sending. Notifications use `public.notifications` plus push/email (`src/lib/notification-engine.ts`); Resend is connected. Audit surfaces include `activity_log`, booking/payment/complaint activity tables, and admin-only `copilot_interactions`.
- **Verified absent:** no voice/call/recording/transcript tables, voice permissions, Exotel/OpenAI/Verloop connections or credentials. Existing integrations are OTA email sync, Gmail, Razorpay, Resend, push and MCP. `docs/ai-readiness.md` also records that there is no external event bus and user-facing writes lack universal idempotency keys.

## 2. Reuse boundaries

| Capability | Reuse directly | Required addition |
|---|---|---|
| Property/FAQs | `properties`, scoped branding/ops settings, room guides | Verified, versioned property knowledge and dynamic persona |
| Availability/rates | `getAvailability`, room inventory and pricing helpers | Trusted voice wrapper injecting DID-resolved property |
| Booking lookup | `searchBookings(..., { propertyId })` | Caller-ID + booking-reference/date verification and minimal disclosure |
| Booking writes | canonical allocation/pricing, draft lock, `submitNewBooking`, `updateBookingStay` | Server-only voice adapter, idempotency and commit-time revalidation; never pass model property IDs |
| Guest requests | catalog, SLA targets, notification payloads and service tables | Extract a phone-call context variant; QR token functions cannot be called unchanged |
| Payments/messages | Razorpay capture/payment-link and notification workflows | Authorized booking-associated sending channel; payment confirmation remains webhook-led |
| Administration | existing Operations navigation, roles, property context, audit patterns | Voice-specific permissions, admin screens, call/action analytics |

## 3. Target architecture and call sequence

```text
Caller -> property DID -> telephony provider
       -> signed inbound webhook / authenticated media session
       -> HEOS Voice Router: verify provider + normalize destination DID
       -> active voice_phone_numbers -> property + agent + immutable config version
       -> create voice_call with trusted property context
       -> provider-native SIP session OR isolated media relay
       -> property-scoped prompt + verified knowledge
       -> narrow HEOS voice tool -> canonical HEOS engine
       -> voice_actions idempotency + activity/audit -> structured result -> speech
       -> property-only transfer contacts -> transfer log / fallback notification
```

- The model and media relay never receive database credentials and never choose `property_id`.
- Unknown, disabled, inactive or agent-less DIDs fail closed with a neutral message; never route to Excella by default.
- Exotel AgentStream requires a public bidirectional WebSocket bot endpoint. Treat a small always-on media relay as a separate transport component unless the hosting path passes a real WSS test; HEOS Workers routes remain the control plane and business-tool boundary.
- OpenAI SIP can carry audio directly between a SIP trunk and the realtime model while HEOS accepts/configures calls and executes tools. It is not a substitute for an Indian DID/trunk provider.
- Tools are server functions under a new `src/lib/voice-*` module. Public provider callbacks belong under `src/routes/api/public/voice-*`; recording objects use private storage and short signed URLs.

## 4. Migration plan only — no execution

**Migration A: configuration and routing**
- `voice_agents`: UUID PK, `property_id text NOT NULL REFERENCES properties(id)`, name/persona, provider key, enabled, active config ID, timestamps; `UNIQUE(property_id)` enforces one logical agent per property.
- `voice_agent_configs`: agent FK, monotonic version, languages/fallback, voice, greeting, prompt/policy JSON, enabled tools, booking/outbound flags, max duration, recording/disclosure settings, creator; `UNIQUE(agent_id, version)`. Activated versions are immutable.
- `voice_phone_numbers`: property/agent composite scope, E.164 DID, provider and provider reference, active/routing state; globally unique DID and provider reference, one active DID per property, agent-property consistency enforced with composite FKs.
- `voice_transfer_contacts`: property FK, label, destination E.164, priority, hours, active/fallback settings.
- `voice_knowledge_sources`: property FK, type/reference, title/content, language, version/status, hash, verifier and verification timestamp. Start with property-filtered retrieval; any later embeddings remain property-scoped.

**Migration B: calls and audit**
- `voice_calls`: property/agent/config/number FKs, provider call ID, direction/status, language, timestamps/duration, resolution and summary; `UNIQUE(provider, provider_call_id)`.
- `voice_call_private`: one-to-one call FK, raw caller/callee and restricted provider metadata; separate because access is narrower than operational call history.
- `voice_call_artifacts`: transcript, private recording reference, disclosure/consent state and expiry; separate recording/transcript permission.
- `voice_actions`: call/property, action type, HEOS entity reference, sanitized request/result, status/error and idempotency key; unique action idempotency and entity indexes.
- `voice_transfer_logs`, `voice_usage`, `voice_webhook_events`: property-scoped destination/outcome, provider/model meters and cost-card version, and unique provider event IDs respectively.

**Migration C: outbound only**
- `voice_outbound_jobs`: property/agent, booking/lead reference, purpose, consent basis, schedule, quiet-hour rule, attempts/status and unique event idempotency.
- `voice_contact_preferences`: normalized phone, property or global scope, transactional/promotional permission, opt-out source/time. Suppression records are retained as needed to honor opt-outs.

**RLS/indexes/retention:** enable RLS on every table, grant no `anon` access, and permit no direct public writes. Authenticated reads use `has_property_access(property_id)` plus voice permissions; config writes are admin-only. Artifact/private tables additionally require their sensitive-data permission. Backend service writes occur only after provider/call-context verification. Index every FK and `(property_id, created_at DESC)`; retain the unique constraints above. Recommended defaults subject to legal approval: recording off initially; if enabled, recordings 30 days, transcripts 90 days, raw webhook payloads 30 days, operational/action/usage metadata 24 months. Add a signed cleanup route and private-storage deletion. Never place recordings, full transcripts or secrets in `activity_log`.

## 5. Provider evaluation matrix

| Dimension | Exotel AgentStream | OpenAI Realtime over SIP | Verloop managed voice |
|---|---|---|---|
| Indian DID / inbound / outbound | ExoPhone and both directions documented; confirm availability, porting and registration [1](https://developer.exotel.com/docs/agentstream/overview) | Both directions documented, but DID/PSTN comes from a separate SIP trunk [2](https://developers.openai.com/api/docs/guides/voice-sip) | Inbound/outbound and optional leased line described; confirm Indian number ownership [3](https://www.verloop.io/solutions/voice-ai/) |
| Media / integration | Bidirectional WSS with 20 ms audio; relay required unless hosting proves compatible [4](https://developer.exotel.com/docs/agentstream/websocket-protocol) | SIP TLS/SRTP plus webhook/session sideband; no Exotel-style WSS assumption [2](https://developers.openai.com/api/docs/guides/voice-sip) | Managed integration; exact custom tool/session contract needs demonstration |
| Trusted DID routing | Passthru metadata includes `To`, `From`, `CallSid`, `StreamSid`, direction [5](https://developer.exotel.com/docs/agentstream/passthru-applet) | Map trunk DID from verified incoming webhook/provider metadata; test payload | Must demonstrate independent DID-to-agent mapping |
| Transfer / recording | Flow/applet handoff and recording options; test no-answer fallback | SIP REFER supports `tel:`/`sip:` targets [6](https://developers.openai.com/api/reference/resources/realtime/subresources/calls/methods/refer) | Transfer, recordings and dashboards documented [7](https://help.verloop.io/knowledge-base/verloop-io-voice-ai-walkthrough-2/) |
| Tools / webhooks | Telephony/status APIs; HEOS/model owns tools | Function tools and incoming-call webhooks documented [8](https://developers.openai.com/api/docs/guides/realtime-mcp) | APIs/recipes exist; exact authenticated synchronous HEOS tool support unknown |
| Telugu / code-switch / barge-in / latency | Entirely model/relay dependent; test | Realtime is designed for barge-in/tools, but Telugu quality and latency remain unverified [9](https://developers.openai.com/api/docs/guides/realtime) | Barge-in setting and Indian-language claims documented, not accepted without spoken tests [10](https://docs.verloop.io/build/recipe-builder/recipe-blocks) |
| Concurrency / uptime / data / regulatory / cost | Require quote, SLA, DPA, residency/retention and Indian compliance evidence; include relay cost | Require trunk + model pricing, SLAs and data review | Require quote, SLA, DPA, data export/deletion and lock-in review |

Recommended evaluation order: OpenAI SIP with an India-capable trunk for the shortest control path; Exotel plus a dedicated relay for India telephony flexibility; Verloop if it proves stronger isolation, tools and commercial terms. This is an evaluation order, not vendor selection.

## 6. Security, privacy and compliance controls

- Verify raw webhook signatures before parsing; authenticate media sessions, provider account and call IDs; deduplicate events. Never put credentials in `integrations.config` or browser code.
- Keep call context server-side and bind every tool to call ID, property, agent config version and enabled capability. Use per-write idempotency, confirmation prompts and outcome checks.
- Verify guests using caller-ID/booking phone match plus booking reference and stay date; disclose minimal data. Use OTP for sensitive self-service changes if introduced. Cancellation/modification beyond safe rules goes to authorized humans.
- Suppress prompt-injected cross-property requests, unknown rates/policies, payment claims and unverified staff contacts. Low confidence, timeouts and provider failures trigger clarification, transfer or callback—not invented answers.
- Default outbound and promotions off. Enforce purpose, consent, opt-out, quiet hours, retry caps, caller ID and disclosures. TRAI’s TCCCPR framework governs commercial communication preferences [11](https://www.trai.gov.in/tcccpr); the 2026 amendment explicitly addresses application-to-person calls [12](https://trai.gov.in/sites/default/files/2026-09/Regulation_18092026.pdf). Obtain provider/legal signoff before live outbound rather than assuming transactional exemption or calling hours.
- Define access, retention/deletion, breach handling, vendor subprocessors and monitoring before production. Never store card data.

## 7. HEOS admin experience

Add an Operations **Voice AI** area using current navigation/property/design patterns: Overview, Agent & Languages, Numbers & Routing, Knowledge, Transfers & Fallback, Inbound/Outbound Permissions, Call History/Detail, Analytics, Usage & Cost, and Test Console. Central admins may switch properties; property staff remain locked. Add `voice_ai.manage`, `voice_ai.calls.view`, `voice_ai.artifacts.view`, and `voice_ai.outbound.manage` permissions, preserving Super Admin inheritance. Every configuration/number change is versioned and audited.

## 8. Phased backlog and acceptance

| Phase | Dependency and effort | Deliverable / acceptance |
|---|---|---|
| 0. Provider proof | Owner accounts/test DIDs; 3–5 days | Two DIDs, WSS/SIP demos, Telugu/English/Hindi test recordings, latency/transfer results, full commercial matrix |
| 1. Routing + read-only POC | Phase 0; 7–10 days | Two independent agents, 100% DID mapping, zero leakage, live availability/rate parity, property-only transfer, call/audit logs |
| 2. Guest-service writes | Phase 1; 3–5 days | Verified room/stay, idempotent requests in existing queues, notification and failure/no-confirmation tests |
| 3. Booking writes | Phases 1–2; 5–8 days | Verification, commit revalidation, duplicate/race tests, payment-link truthfulness, owner/admin cancellation boundary |
| 4. Multilingual + resilience QA | Provider POC; 5–8 days | Scripted conversations >=90%, transfer >=95%, measured first-response latency, noise/barge-in/outage/fallback evidence |
| 5. Admin analytics/cost | Call data stable; 5–8 days | Authorized call/artifact views, conversion/resolution/language/error/usage dashboards and config audit |
| 6. Transactional outbound | Legal/provider approval; 4–6 days | Authorized events only, idempotency, consent/opt-out/quiet hours/retry caps; promotions remain off |
| 7. Controlled pilot | All relevant gates; 5–10 days | Excella then Sunrise, monitored rollout, measured acceptance report and rollback drill |

Indicative total is 6–9 weeks after provider/test-number access, not a commitment. Acceptance targets include 100% routing, zero leakage, 100% rate/availability and booking/payment integrity, >=95% successful transfer, and first response under two seconds only where measured network/provider conditions permit.

## 9. Owner decisions required before enablement

1. **Accounts and budget:** are there existing Exotel, SIP/trunk, OpenAI or Verloop accounts and a POC spending cap? Recommendation: evaluate all three with two test DIDs and no long-term commitment.
2. **Numbers and transfers:** for each property, retain/port/forward which existing number, and which reception/after-hours destinations are approved? Recommendation: test forwarding first where lawful; avoid porting during the pilot.
3. **Recording/retention:** approve recording off for the initial POC and legal review of the proposed retention defaults before enabling it.
4. **Verified property content:** supply each agent’s name/persona, greeting/fallback language, FAQs, policies, booking rules and transfer hours. No Excella content may be copied into Sunrise.
5. **Outbound scope:** approve specific transactional events and consent evidence later; promotional calling remains off by default.

## 10. Recommended first milestone

Build **M1: two-number inbound read-only POC** after Phase 0: core config/routing schema, signed provider callbacks, trusted DID resolver, two versioned agents, property FAQs, live availability/rates, property-only transfer/fallback, minimal admin call log and automated isolation/race tests.

M1 explicitly **does not** create/modify/cancel bookings, create payments or claim payment, create guest requests, send automated WhatsApp/SMS, make outbound/promotional calls, enable recording by default, certify any language, purchase/port numbers, or switch live hotel traffic. Production enablement waits for owner approval and measured acceptance evidence.
