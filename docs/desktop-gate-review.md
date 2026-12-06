# Wave 10 — Windows 11 Desktop: Gate Review & Honest Status

> Authority: `DEC-047`, `ADR-0006`, `MASTER_PROMPT.md` v1.5 (`§14.10`), `SPEC.md §11`.
> Scope: `WI-0095A` → `WI-0098B` (`8` Agent WIs) plus the sealed `WI-0098-OWN` gate.
> Written `S-024` from real command output in this checkout. Nothing here is a forward-looking claim.

---

## §0 · Read this first: what "done" does and does not mean

- **`BUILD-COMPLETE` (sandbox) — yes.** All `8` Wave 10 Agent WIs exist on disk with real, passing
  Vitest output. `7` are logged `EXISTS_UNVERIFIED`; `WI-0098B` is complete except for the two
  sub-deliverables listed in §4.
- **`PRODUCT-COMPLETE` — no.** Not claimed and not claimable here. `15` `OWNER`/`EXTERNAL` gates are
  `UNMET` (§2), including `WI-0098-OWN`: no Authenticode EV certificate, no SmartScreen reputation, no
  physical Windows 11 hardware QA, and **no .NET SDK in this sandbox** — so no line of the C# has been
  compiled, and none of the xUnit suites has ever run.
- **Banned phrasing respected**: this document never says "Feature Complete", "Production-Ready", or
  "SOC 2 Type II Certified", because none of those is true.

---

## §1 · Real verification output (`S-024`)

| Command | Real result |
|---|---|
| `npx tsc --noEmit` | exit `0` (no output) |
| `npx vitest run` (full) | `519 passed / 3 failed` across `71` files — all `3` environmental (see below) |
| `npm run verify` | `8/9` gates PASS in `~9 s`: `core-purity`, `money-ast`, `tautology`, `fabrication`, `readme-claims`, `constitution`, `licenses`, `vitest:fast`, `typecheck`; **`work-integrity` FAIL** |
| `node scripts/session-contract.mjs` | green — `SC1–SC8` across `23` sessions |
| `npx tsx scripts/schema-parity.ts --update` | `83 tables, 944 columns` (`0001`–`0038`) |

**The `work-integrity` failure is environmental, and is not being hidden.** It reports `7` `S-COMMIT`
violations (`a7132db`, `c713abe`, `5de1884`, `4506652`, `ee68b20`, `2eeb1d6`, `4b69865` "is not an
ancestor of HEAD"): this clone's history is squashed to a single base commit, so the published
`enforcement boundary` and `exemptCommits` are not ancestors. `scripts/*` is `SC7`-locked to the
executor, so it cannot be repaired from here.

**The `3` Vitest failures** are equally environmental: `2` × `scripts/repo-layout.test.ts` PR5 (this
checkout has no `.github/workflows/ci.yml`) and `1` × `scripts/gates.test.ts` `SC6`/`SC7` (same squash
effect). They are pre-existing on this branch and are unrelated to Wave 10 code.

**Ratchet** (`scripts/integrity-ratchet.json`): `73` files / `526` cases / `5190` assertions — up
from `56` / `405` / `4294` at session start.

---

## §2 · `UNMET` `OWNER` / `EXTERNAL` gates (`15` total)

| Gate | What it needs | Status |
|---|---|---|
| `WI-0057-EXT` | Microsoft AppSource listing approval | **UNMET** |
| `WI-0058-EXT` | Google Workspace Marketplace review | **UNMET** |
| `WI-0059-OWN` | Multi-entity consolidation owner sign-off | **UNMET** |
| `WI-0065-EXT`, `WI-0069-OWN` | Bank-feed partner certification / owner attestation | **UNMET** |
| `WI-0075-EXT`, `WI-0076-EXT` | Warehouse partner credentials / enterprise contracts | **UNMET** |
| `WI-0077-OWN`, `WI-0078-OWN` | Data-residency legal review / DSR process attestation | **UNMET** |
| `WI-0080-EXT` | SAP/Oracle sandbox credentials | **UNMET** |
| `WI-0087-EXT` | Apple App Store / Google Play submission | **UNMET** |
| `WI-0088-OWN` | M5 exit owner sign-off | **UNMET** |
| `WI-0093-OWN` | Licensed benchmark partner contracts | **UNMET** |
| `WI-0094-OWN` | M6 exit owner sign-off | **UNMET** |
| **`WI-0098-OWN`** | **Authenticode EV code-signing certificate, SmartScreen reputation, physical Win11 hardware QA, `dotnet build`/`dotnet test` on Windows, Excel sideload acceptance, MSIX Store submission** | **UNMET — sealed** |

---

## §3 · Deliverable matrix (`WI-0095A` → `WI-0098B`)

| WI | Deliverable on disk | Real evidence | Status |
|---|---|---|---|
| `WI-0095A` | `shared/desktop.ts`, loopback auth, persistent PGlite, backup/restore routes, graceful shutdown | `session` 15/15 · `db/client` 3/3 · `desktop` 5/5 | `EXISTS_UNVERIFIED` |
| `WI-0095B` | `server/workers/{tasks,computeWorker,pool}.ts` | `pool` 5/5; pooled checksum == persisted HTTP checksum | `EXISTS_UNVERIFIED` |
| `WI-0096A` | `Model Formulas` sheet in `server/export/boardPack.ts` | `boardPack` 9/9 (`155000.00`, `72500.00`, `25000.00`, `0.2500`) | `EXISTS_UNVERIFIED` |
| `WI-0096B` | `desktop-win/` `.NET 9` compute PoC + xUnit suites | `desktopOracle` 5/5 (behaviour + invariants; **C# uncompiled**) | `EXISTS_UNVERIFIED` |
| `WI-0097A` | `OneFPA.Host` WebView2 shell, DPAPI vault, single-instance, sidecar, token→session exchange | `desktop` 5/5 · `session` 15/15 | `EXISTS_UNVERIFIED` |
| `WI-0097B` | Loopback Excel manifest, `desktop-manifest` route, `HKCU` sideloader, panel section | `spreadsheets` 5/5 · `client` 54 · `planning` 34 | `EXISTS_UNVERIFIED` |
| `WI-0098A` | `0038 desktop_sync_checkpoint` (`83` tables / `944` cols), `core/ops/desktopSync.ts`, status/push/pull, `DesktopSyncPanel` | `desktopSync` 4/4 (5/5 oracle vectors) · `schema` 38/38 · `desktop` 5/5 | `EXISTS_UNVERIFIED` |
| `WI-0098B` | `server/compute/dotnetBridge.ts` (`ts_fallback` ↔ `dotnet_native`), `desktop-win/packaging/{Package.appxmanifest,build-windows-bundle.ps1}` | `dotnetBridge` 5/5 (vector parity + mock NDJSON + float rejection) | **partially complete** — see §4 |

Every row is `EXISTS_UNVERIFIED` because promotion to `VERIFIED` is Neon-only (`SC8`). The executor
does not self-promote.

---

## §4 · What is explicitly *not* delivered in `WI-0098B`

Two packet items are deliberately deferred rather than faked. Both are recorded in
`docs/EXECUTOR_LOG.md` and `docs/handover/H-024.md`:

1. **`roundHalfUp` and `summarizeGlRows` have no native (C#) path yet.** The bridge exposes them and
   they are covered by `server/compute/dotnetBridge.test.ts`, but only the TypeScript implementation
   exists. `allocateLargestRemainder` **does** have full parity — every recorded
   `allocationParityVectors` case ties out through the bridge.
2. **Nothing is compiled, packaged, or signed.** `dotnet publish`, `MakeAppx pack` and `signtool sign`
   are all gated behind `WI-0098-OWN`. The packaging script prints those exact commands and states
   `STATUS=BUILT_UNSIGNED`; it never claims a signature it did not produce.

Consequences, stated plainly: the desktop edition **has never run on Windows** in this checkout, the
WebView2 host has never opened a window, and the Excel add-in has never been sideloaded into Excel.

---

## §5 · What *is* proven from this sandbox

- **Security boundaries** (live HTTP, not asserted by inspection): loopback-only gating `403
  DESKTOP_LOOPBACK_ONLY` (probed with `node:http` because `fetch` rewrites `Host`), token
  `401`/`403`/`200` matrix, desktop token → session exchange with no Firebase credential, backup
  envelope checksum (`422 SNAPSHOT_CHECKSUM_MISMATCH`), foreign-company envelope (`422`), viewer
  (`403`), Excel manifest refusing `http://evil.example.com` / `https://127.0.0.1` / `localhost`.
- **Decimal integrity**: no float enters any money path — TypeScript uses `Decimal`, the C# sources are
  statically pinned to `System.Decimal` + `MidpointRounding.AwayFromZero`, and the NDJSON bridge
  *rejects* a native response that contains a JSON number instead of a string.
- **Sync safety**: all `5` `syncCheckpointVectors` match; divergence is `409
  SYNC_CONFLICT_MANUAL_REVIEW` unless an operator resolves it; a broken audit chain blocks sync; the
  database itself refuses a `last_write_wins` policy.
- **Determinism**: Monte Carlo through the worker pool is byte-identical to the direct engine call and
  to the persisted HTTP run checksum.

---

## §6 · Exact next steps

1. `WI-0098-OWN` (owner): Windows runner with `.NET 9` SDK → `dotnet build`, `dotnet test` (host +
   compute), `build-windows-bundle.ps1`, `MakeAppx pack`, `signtool sign`, install on physical Win11,
   sideload the Excel add-in, run the online/offline smoke path.
2. Neon (audit): review `WI-0095A`–`WI-0098B`, then promote or reject each row in §3.
3. Executor (next session): port `roundHalfUp`/`summarizeGlRows` into `OneFPA.Compute` with new oracle
   vectors in `fixtures/oracles/desktop/` (owner-approved, `SC7`), then re-run the bridge parity suite.
