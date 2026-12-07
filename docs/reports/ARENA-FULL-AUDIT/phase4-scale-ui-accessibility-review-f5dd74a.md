# Phase 4 — Scale, UI, and Accessibility Review (current HEAD)

**Target:** committed HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2` on `arena/1676b81d-all-in-one-fp-a-tool`. Static review only. Shared uncommitted product files were excluded; source references below resolve against `git show HEAD:<path>`.

## Scope and evidence

- Inspected the main application shell and accessibility contract (`src/App.tsx`, `src/styles.css`, `MASTER_PROMPT.md` §9.6), targeted form controls, the Model Grid, and paged trial-balance repository path.
- Inspected the configured bundle-size gate and Vite chunk strategy (`scripts/bundle-size.mjs`, `vite.config.ts`). The gate could not measure a bundle because committed HEAD has no `dist/` output and installed dependencies/build output are unavailable in this continuation. Its direct check reports `dist/ build output not found`; this is an unavailable measurement, not evidence that the budget passes or fails.
- No browser, screen-reader, keyboard-only, contrast, responsive viewport, or performance/load test was run.

## Positive controls observed

- `src/App.tsx` lazy-loads the seven route pages with React `lazy`/`Suspense`; Vite has explicit vendor chunks for React, AG Grid, export libraries, and Firebase.
- Shell contains one skip link to `#main-content`, named primary navigation, banner/main/contentinfo landmarks, `aria-current` on the active route, and a focusable main target.
- `src/styles.css` disables/reduces transitions, animation duration, and smooth scrolling under `prefers-reduced-motion`.
- The actuals grid uses semantic tables with captions and column headers. It requests paged results; `getPagedTrialBalance` validates `limit` to 1..500 and applies SQL `LIMIT`/`OFFSET`. The scale generator documents O(limit) row construction and has a 10-million-cell unit-test case in HEAD, but that test was not rerun here.

## AUD-027 — Several visible form labels are not programmatically associated with their controls

The visual label text is rendered as a standalone `<label>` without `htmlFor`; the corresponding input/select is a sibling, has no `id`, and has no `aria-label`/`aria-labelledby`. Examples in committed HEAD:

- `src/components/BenchmarksPanel.tsx:149-175`: “Vertical”, “Metric Key”, and “Samples” labels precede sibling inputs without association.
- `src/components/PrivacyDsrPanel.tsx:122-139`: “Request Kind” and “Subject Email” labels are not associated with the adjacent select/input.
- `src/pages/SignInPage.tsx:248-278`: SSO “Company UUID”, “Corporate Email”, and “IdP Issuer URL” labels are similarly standalone.

A label that neither wraps its control nor references its `id` does not provide the control's programmatic accessible name; clicking the visible text also does not activate/focus the control. This is a static WCAG 2.1 AA concern (notably info/relationships and name/role/value). Other audited controls do use nested labels, `htmlFor`, or accessible-name attributes, so this finding is scoped to the confirmed examples rather than claiming every form is affected. No automated accessibility scan or assistive-technology test was run.

**Disposition:** associate every label with a unique control ID (`htmlFor`/`id`) or nest the control; use explicit accessible names for dynamic repeated controls; add an accessibility regression scan and keyboard/screen-reader checks. No product changes were made.

## AUD-031 — Scheduled-distributions overlay lacks dialog/focus behavior

`src/components/DistributionsDrawer.tsx:149-166` renders a fixed full-screen backdrop with a foreground panel and close control. The panel is not given dialog semantics (`role="dialog"`, `aria-modal`, or an accessible name); this component also contains no initial-focus placement, focus containment/restoration, or Escape-key close handling. These omissions make the visually modal interaction difficult to discover and operate with keyboard and screen-reader navigation. The finding is based on the committed component source only; parent-level behavior and browser/assistive-technology behavior were not tested.

**Disposition:** use a tested accessible modal/dialog primitive or implement the complete dialog pattern, including accessible naming, modal semantics, focus entry/containment/restoration, Escape handling, and close behavior. Add keyboard and screen-reader regression coverage. No product changes or runtime accessibility tests were performed.

## AUD-032 — Custom tab widgets omit keyboard pattern and tab-panel relationships

Committed `src/pages/ModelGridPage.tsx:1871-1909`, `src/pages/StatementsPage.tsx:414-446`, and `src/components/SpreadsheetAddinPanel.tsx:260-287` use `tablist` and `tab` roles and `aria-selected`, but the rendered patterns contain no arrow-key handling, roving `tabIndex`, or `aria-controls` / reciprocal panel labeling. Model Grid has a `tabpanel` labeled by text rather than linked to the active tab; the other two excerpts do not expose a linked tab panel. This is a static pattern review, not proof of a specific user-agent failure; no keyboard or assistive-technology test was run.

**Disposition:** implement WAI-ARIA tabs keyboard navigation and focus management; associate each tab with its panel and add keyboard-only tests for focus, activation, and relationships. No product changes were made.

## AUD-033 — BI exports materialize unbounded tenant datasets

`server/db/repositories/biServing.ts:32-53` selects all rows for each of the five datasets by `company_id` with no paging or row limit. It holds the complete result, computes `canonicalJson(rows)` to hash it (`:69`), and returns the entire rows array (`:112`) for the route to serialize (`server/app.ts:4597-4609`). Work and response size therefore grow with the full tenant dataset; this handler has no bounded-work mechanism. The code path is statically confirmed, but current data volumes, runtime memory behavior, and operational limits were not measured. This is a scalability risk rather than a claim that current tenants trigger resource exhaustion.

**Disposition:** provide bounded pagination/streamed or asynchronous exports, with explicit quotas/size limits; add large-volume tests for memory, latency, and checksum/response integrity. No load test or product change was performed.

## Performance / visual limits

The inspected Model Grid's primary table is bounded by page size, but the full 250-KB gzip initial bundle budget remains unmeasured because no current-HEAD build artifact was available. There is no current evidence from this pass to certify 10M-cell interactive rendering, 100k-row scroll smoothness, target latency, or UI responsiveness. Those remain runtime/perf gates, not inferred passes from lazy imports or a deterministic scale-core test.
