# OneFP&A — M4 Nonstop Execution Queue (`WI-0062A` -> `WI-0074` · `DEC-043` · `DEC-044`)

> **All 13 remaining M4 DB tables (`#54`–`#66`), all 3 M4 golden oracles, and all `SPEC.md §8.3–§8.14` blueprints are ALREADY unlocked & pre-staged by Neon (`S-007`).**
> **Executor Rule**: Open `docs/EXECUTOR_LOG.md` (§1) first! Pick the FIRST WI whose Status is `IN_PROGRESS_PARTIAL` or `NOT_STARTED`. Execute WIs in strict order nonstop (`3–4` WIs per session, or until context limits approach). After EVERY WI, update `docs/EXECUTOR_LOG.md` (§1 status -> `EXISTS_UNVERIFIED` + §2 audit entry) and `TASKBOARD.md`. Never mark `VERIFIED` (`SC8`).

---

## Batch 1 — Wave 4: 12 Vertical Packs & Distributions/Alerts (4 WIs)
1. **`WI-0062A`** — 9 Remaining Data-Only Vertical Packs (`12` total) -> Packet: `docs/packets/WI-0062A.md`
2. **`WI-0062B`** — Template Library Filter & Preview UI (`/coa-mapper`) -> Packet: `docs/packets/WI-0062B.md`
3. **`WI-0063A`** — Scheduled Distributions & Alerts API (`0019`, oracle ready) -> Packet: `docs/packets/WI-0063A.md`
4. **`WI-0063B`** — Distributions & Alerts Drawer UI (`/board-pack`) -> Packet: `docs/packets/WI-0063B.md`

## Batch 2 — Wave 5: Dimension RBAC & SSO SAML/OIDC (4 WIs)
5. **`WI-0064A`** — Dimension RBAC Core & API (`0020`) -> Packet: `docs/packets/M4-BATCH-2.md` (§WI-0064A)
6. **`WI-0064B`** — Dimension RBAC UI (`/setup` + `/statements` banner) -> Packet: `docs/packets/M4-BATCH-2.md` (§WI-0064B)
7. **`WI-0065A`** — SSO SAML/OIDC Core & API (`0021`) -> Packet: `docs/packets/M4-BATCH-2.md` (§WI-0065A)
8. **`WI-0065B`** — SSO Sign-In & Setup UI (`/sign-in` + `/setup`) -> Packet: `docs/packets/M4-BATCH-2.md` (§WI-0065B)
*(Skip `WI-0065-EXT` — `OWNER` gate, never self-marked!)*

## Batch 3 — Wave 5: SOX/ICFR & Privacy/DSR (6 WIs -> split across 1–2 sessions)
9. **`WI-0066A`** — SOX SoD & Threshold Core (oracle ready) -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0066A)
10. **`WI-0066B`** — SOX API (`0022`) & Approval SoD Enforcement -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0066B)
11. **`WI-0066C`** — SOX Controls UI (`/model-grid?tab=close`) -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0066C)
12. **`WI-0067A`** — Privacy Data Map (`shared/privacy.ts`) & DSR Core -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0067A)
13. **`WI-0067B`** — DSR Erasure Cascade API (`0023`) -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0067B)
14. **`WI-0067C`** — Privacy & DSR Portal UI (`/setup`) -> Packet: `docs/packets/M4-BATCH-3.md` (§WI-0067C)

## Batch 4 — Wave 5–6: Observability, Key Rotation & Billing (5 WIs)
15. **`WI-0068A`** — Structured `request_id` Tracing & FinOps Core -> Packet: `docs/packets/M4-BATCH-4.md` (§WI-0068A)
16. **`WI-0068B`** — Dual-Key JWT Rotation Rehearsal (`session.ts`) -> Packet: `docs/packets/M4-BATCH-4.md` (§WI-0068B)
17. **`WI-0069A`** — Billing & Entitlements API (`0024`, oracle ready) -> Packet: `docs/packets/M4-BATCH-4.md` (§WI-0069A)
18. **`WI-0069B`** — Signed Stripe Webhook & Portal API -> Packet: `docs/packets/M4-BATCH-4.md` (§WI-0069B)
19. **`WI-0069C`** — Billing & Usage UI (`/setup`) -> Packet: `docs/packets/M4-BATCH-4.md` (§WI-0069C)
*(Skip `WI-0069-OWN` — `OWNER` gate, never self-marked!)*

## Batch 5 — Wave 6: Public API v1, PWA Offline & Chaos Suite (4 WIs)
20. **`WI-0070A`** — Public API v1, HMAC Webhooks & Flags (`0025` + `openapi/v1.json`) -> Packet: `docs/packets/M4-BATCH-5.md` (§WI-0070A)
21. **`WI-0070B`** — API Keys, Webhooks & Flags UI (`/setup`) -> Packet: `docs/packets/M4-BATCH-5.md` (§WI-0070B)
22. **`WI-0071`** — PWA Read-Only Offline Cache & Conflict Rollback (`STATE3`) -> Packet: `docs/packets/M4-BATCH-5.md` (§WI-0071)
23. **`WI-0072`** — Chaos Failure-Injection Suite & Incident Drill Runbook -> Packet: `docs/packets/M4-BATCH-5.md` (§WI-0072)

## Batch 6 — Wave 6: Taste/Mutation & M4 Launch Deep Audit (2 WIs)
24. **`WI-0073`** — `/core` Boundary/Mutation Suite, A11y/RTL/375px & Export Tie-Out -> Packet: `docs/packets/M4-BATCH-6.md` (§WI-0073)
25. **`WI-0074`** — M4 Launch Deep Audit (`docs/m4-gate-review.md`) -> Packet: `docs/packets/M4-BATCH-6.md` (§WI-0074)
*(STOP after `WI-0074`! `WI-0075-EXT`..`WI-0078-OWN` are `EXTERNAL`/`OWNER` gates, and M5 opens only after Neon audits `WI-0074`.)*
