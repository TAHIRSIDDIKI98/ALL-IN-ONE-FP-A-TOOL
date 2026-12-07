# Phase 6 — Dream-Gap and Persona Review (current HEAD)

**Target:** committed HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2`. This is a source-and-governance comparison, not customer research. Persona descriptions below are hypotheses inferred from the product mission and workflow contracts; no interviews, production telemetry, or external customer evidence were available.

## Product promise and verification boundary

`MASTER_PROMPT.md` §1.2–1.3 promises an end-to-end finance workflow from accounting imports through balanced books, statements, budgets/forecasts, variance analysis, and board-ready packs, with every number drillable. The seven routes in `shared/spine.ts` / `src/App.tsx` provide the named shell surfaces; additional M3–M6 modules are embedded inside those screens. HEAD contains code for many advanced domains, and the generated plan lists 172 work items, but source presence is not equivalent to released behavior. The plan says 123 `VERIFIED`, 13 `IN_PROGRESS`, 21 `NOT_STARTED`, and 15 deferred; separate task/executor ledgers disagree with it on 34 M5/M6/desktop rows (AUD-004). The milestone and active-phase guidance also conflicts (AUD-028). No persona journey was exercised end-to-end in a browser in this audit.

## Persona / promise gap matrix

| Persona hypothesis | Intended job / promise | Current-HEAD evidence and gap | Confidence / user impact |
|---|---|---|---|
| Controller / accounting lead | Import source data, preserve balanced journals, close periods, tie statements, trace figures to source | Import, paged TB, statements, close, lineage and board-pack code paths exist. AUD-006/007 describe static import-collision/grouping risks; AUD-010/011 describe concurrency risks in audit chain and hard-close posting. Full tests, source-system reconciliation, and close-season load are not freshly validated. | High impact to financial integrity; implementation and runtime behavior need adversarial evidence. |
| FP&A analyst | Build plans, compare actuals to budget, forecast scenarios, explain variance, distribute packs | Planning/scenario/workforce/SaaS/driver modules and seven-screen shell are present. AUD-021 identifies a product-token redaction gap in AI egress; performance budget and responsive/keyboard journeys were not measured. No user study establishes that workflow composition or terminology fits analyst practice. | Core feature breadth is present on disk; usability and AI data-protection quality remain unverified. |
| Finance owner / system administrator | Configure identity, roles, integrations, billing, privacy requests, and approvals | SSO, dimension RBAC, API keys, DSR, billing and webhook code exist. AUD-013/018/020/023/024/025/027 identify static security/privacy/functionality or accessibility issues. The status of production secret configuration and deployment exposure is unknown. | Elevated account, privacy, and entitlement risk; no production-readiness conclusion can be positive. |
| Reviewer / approver | Review and approve financial actions with separation of duties and reliable evidence | Workflow and callback paths exist; AUD-013 indicates callback authentication depends on defaultable secrets and caller-supplied actor IDs. No external Slack/Teams receiver or complete SoD adversarial journey was run. | Approval integrity depends on configuration and runtime behavior not established here. |
| Data / integration partner | Use scoped APIs, certified connectors, reproducible BI exports, privacy-safe benchmarks | Connector, `/v1`, BI and benchmark implementation paths exist. AUD-018 indicates four API routes do not enforce declared scopes; AUD-026 allows caller-lowered cohort threshold; AUD-008 notes BI expected totals are not consumed by tests. OpenAPI path coverage is 5/5 but semantic response/authorization parity was not established. | Partner trust and cross-tenant privacy are not demonstrated despite API surface presence. |
| Desktop / offline finance user | Work locally, sync safely, open formula-rich exports, use Windows-native distribution | Wave 10 source and plans exist, but current environment lacks Windows/.NET runtime and packaged release validation. AUD-002 reports expected CI workflow absence; AUD-005 finds a stale paired-test path; AUD-004 records status disagreement. Shared working-tree desktop edits were excluded because this audit targets committed HEAD. | No claim of Windows, offline-sync, packaging, or Excel compatibility can be made from this sandbox review. |

## Highest-value gaps against the stated dream

1. **Trust before breadth:** high-impact financial correctness risks (AUD-006/007/010/011) remain statically identified but dynamically unreproduced. A finance team needs supported-currency duplicate handling, journal boundaries, close serialization, and an unbroken audit chain before relying on statements.
2. **Privacy and access control:** the k=5 contract can be bypassed (AUD-026), declared API scopes are incompletely enforced (AUD-018), integration defaults and sandbox-mode assumptions are deployment-sensitive (AUD-013/020/025), and some DSR outcomes are not fulfilled (AUD-016/017). The existence of enterprise modules does not satisfy enterprise assurances.
3. **Truthful operational status:** AUD-004 and AUD-028 show that the authoritative execution story is not consistently represented across the plan, taskboard, executor log, and mandatory prompt. This weakens the user's ability to know what is actually ready.
4. **Evidence and access:** there is no current-HEAD full test/build/browser/native/remote-database package in this continuation. Keyboard/screen-reader accessibility, page-load budget, scale latency, and actual partner workflow are not validated.
5. **Customer discovery:** there is no user-research artifact in this audit scope. Persona fit, terminology, onboarding friction, and willingness to replace existing accounting/FP&A systems remain unanswered business questions rather than code findings.

## Recommendations (not product changes)

- Sequence remediation around a trustworthy one-company close-to-board-pack path before treating advanced modules as launch evidence.
- Resolve high-impact findings and rerun adversarial tests; restore authoritative, reproducible CI and owner/remote gates before changing any WI state.
- Validate the finance-user workflows with representative controller, analyst, approver, and partner users; record task completion, errors, assistive-technology barriers, and financial tie-outs.
- Treat native desktop and external integrations as unverified until Windows runner, receiver/provider, and remote database evidence is attached to the exact HEAD under audit.

**Disposition:** Phase 6 static gap mapping completed provisionally. No source change, WI promotion, external claim, or customer validation is implied.
