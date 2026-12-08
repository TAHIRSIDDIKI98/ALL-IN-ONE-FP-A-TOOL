#!/usr/bin/env node
/**
 * Single-Source Work Plan Generator & Drift Gate (K3 Prevention).
 * ADR-0005 / DEC-027 / ORCHESTRATOR PROMPT v2 §A2–§A6:
 *
 * - Reads ONLY `docs/SCOPE_REGISTER.md` (NEVER modifies `TASKBOARD.md`).
 * - Validates all 60 gate families, wave definitions, DAG dependencies,
 *   acceptance criteria, named oracles, and `<= 300` diff budget per AGENT slice.
 * - Deterministically emits byte-identical `docs/WORK_PLAN.md` and `docs/WORK_PLAN.csv`
 *   (zero timestamps or nondeterministic ordering).
 *
 * Usage:
 *   node scripts/generate-work-plan.mjs --write [--root <dir>]
 *   node scripts/generate-work-plan.mjs --check [--root <dir>]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const AUXILIARY_PREFIXES = new Set(['A', 'P', 'K']);
const VALID_EXECUTOR_CLASSES = new Set(['AGENT', 'OWNER', 'EXTERNAL']);
const CSV_COLUMNS = [
  'id',
  'domain',
  'phase',
  'wave',
  'milestone',
  'executor_class',
  'depends_on',
  'gate_ids',
  'spec_refs',
  'mission',
  'acceptance_criteria',
  'paired_tests',
  'oracle',
  'depth_requirement',
  'cut_line_check',
  'forbidden_in_slice',
  'estimated_diff_size',
  'status',
  'evidence',
];

function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function stripBackticks(value) {
  const trimmed = value.trim();
  if (
    trimmed.startsWith('`') &&
    trimmed.endsWith('`') &&
    trimmed.length >= 2 &&
    !trimmed.slice(1, -1).includes('`')
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function splitMarkdownRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  return inner.split('|').map((cell) => stripBackticks(cell));
}

function isSeparatorRow(cells) {
  return cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseMarkdownTable(sectionLines, expectedHeaders) {
  let headerIdx = -1;
  let headers = [];

  for (let i = 0; i < sectionLines.length; i++) {
    const row = splitMarkdownRow(sectionLines[i]);
    if (!row) continue;
    if (
      expectedHeaders.every((h, idx) => row[idx] === h) &&
      i + 1 < sectionLines.length
    ) {
      const nextRow = splitMarkdownRow(sectionLines[i + 1]);
      if (nextRow && isSeparatorRow(nextRow)) {
        headerIdx = i;
        headers = row;
        break;
      }
    }
  }

  if (headerIdx === -1) {
    throw new Error(`Unable to locate table with headers: ${expectedHeaders.join(', ')}`);
  }

  const rows = [];
  for (let i = headerIdx + 2; i < sectionLines.length; i++) {
    const line = sectionLines[i].trim();
    if (!line.startsWith('|')) {
      if (line === '' || line.startsWith('---') || line.startsWith('## ')) break;
      continue;
    }
    const cells = splitMarkdownRow(line);
    if (!cells) continue;
    if (cells.length !== headers.length) {
      throw new Error(
        `Table row width mismatch (expected ${headers.length}, got ${cells.length}) at row: ${line.slice(0, 120)}`,
      );
    }
    const record = {};
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = cells[c];
    }
    rows.push(record);
  }
  return rows;
}

function extractSections(text) {
  const lines = text.split(/\r?\n/);
  const sections = new Map();
  let currentKey = null;
  let currentLines = [];

  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      if (currentKey !== null) {
        sections.set(currentKey, currentLines);
      }
      currentKey = match[1];
      currentLines = [];
    } else if (currentKey !== null) {
      currentLines.push(line);
    }
  }
  if (currentKey !== null) {
    sections.set(currentKey, currentLines);
  }
  return sections;
}

function findSection(sections, prefix) {
  for (const [title, lines] of sections.entries()) {
    if (title.startsWith(prefix)) {
      return lines;
    }
  }
  throw new Error(`Missing required section starting with "${prefix}" in docs/SCOPE_REGISTER.md`);
}

function extractGateFamilyPrefix(token) {
  const cleaned = token.replace(/[`\s]/g, '');
  if (!cleaned) return null;
  if (/^P0[1-4](?:$|–|-)/.test(cleaned)) {
    return 'P0';
  }
  const match = /^([A-Z][A-Z_]*?)(?:\d|$)/.exec(cleaned);
  if (!match) return null;
  return match[1];
}

function validateAndIndex(gates, waves, items) {
  const errors = [];

  if (gates.length !== 60) {
    errors.push(`Expected exactly 60 gate families in §1 Master Gate Registry, found ${gates.length}.`);
  }

  const gateSetNames = new Set();
  for (const g of gates) {
    if (!g.gate_set) {
      errors.push('Blank gate_set encountered in §1.');
      continue;
    }
    if (gateSetNames.has(g.gate_set)) {
      errors.push(`Duplicate gate_set "${g.gate_set}" in §1.`);
    }
    gateSetNames.add(g.gate_set);
  }

  const waveMap = new Map();
  for (const w of waves) {
    if (!w.wave) {
      errors.push('Blank wave id encountered in §2.');
      continue;
    }
    if (waveMap.has(w.wave)) {
      errors.push(`Duplicate wave "${w.wave}" in §2.`);
    }
    waveMap.set(w.wave, w);
  }

  const itemMap = new Map();
  for (const item of items) {
    if (!item.id) {
      errors.push('Blank work-item id encountered in §3.');
      continue;
    }
    if (itemMap.has(item.id)) {
      errors.push(`Duplicate work-item id "${item.id}" in §3.`);
    }
    itemMap.set(item.id, item);
  }

  const coveredGateSets = new Set();

  for (const item of items) {
    if (!VALID_EXECUTOR_CLASSES.has(item.executor_class)) {
      errors.push(`${item.id}: invalid executor_class "${item.executor_class}".`);
    }
    if (!waveMap.has(item.wave)) {
      errors.push(`${item.id}: references undeclared wave "${item.wave}".`);
    }

    const diffNum = Number(item.estimated_diff_size);
    if (!Number.isInteger(diffNum) || diffNum < 0) {
      errors.push(`${item.id}: estimated_diff_size "${item.estimated_diff_size}" must be a non-negative integer.`);
    } else if (item.executor_class === 'AGENT') {
      if (diffNum === 0 || diffNum > 300) {
        errors.push(`${item.id}: AGENT item diff size (${diffNum}) must be 1..300 lines (§A3).`);
      }
    } else if (diffNum !== 0) {
      errors.push(`${item.id}: ${item.executor_class} item must have estimated_diff_size=0, got ${diffNum}.`);
    }
    item._estimatedDiffLines = diffNum;

    if (!item.mission || item.mission === '—') {
      errors.push(`${item.id}: mission is empty.`);
    }
    if (!item.acceptance_criteria || item.acceptance_criteria === '—') {
      errors.push(`${item.id}: acceptance_criteria missing (§A3 dispatch guard).`);
    }
    if (!item.oracle || item.oracle === '—') {
      errors.push(`${item.id}: named oracle missing (§A3 dispatch guard).`);
    }
    if (!item.paired_tests || item.paired_tests === '—') {
      errors.push(`${item.id}: paired_tests missing.`);
    }

    const deps =
      item.depends_on === '—' || item.depends_on === ''
        ? []
        : item.depends_on
            .split(',')
            .map((d) => stripBackticks(d))
            .filter(Boolean);
    item._deps = deps;
    for (const dep of deps) {
      if (!itemMap.has(dep)) {
        errors.push(`${item.id}: depends_on unknown item "${dep}".`);
      }
      if (dep === item.id) {
        errors.push(`${item.id}: cannot depend on itself.`);
      }
    }

    const gateTokens = item.gate_ids
      .split(',')
      .map((t) => stripBackticks(t))
      .filter(Boolean);
    if (gateTokens.length === 0) {
      errors.push(`${item.id}: gate_ids cannot be empty.`);
    }
    item._gateSets = [];
    for (const token of gateTokens) {
      const prefix = extractGateFamilyPrefix(token);
      if (!prefix) {
        errors.push(`${item.id}: unparseable gate token "${token}".`);
        continue;
      }
      if (gateSetNames.has(prefix)) {
        coveredGateSets.add(prefix);
        if (!item._gateSets.includes(prefix)) {
          item._gateSets.push(prefix);
        }
      } else if (!AUXILIARY_PREFIXES.has(prefix)) {
        errors.push(`${item.id}: gate token "${token}" uses unregistered gate family "${prefix}".`);
      }
    }
  }

  for (const g of gates) {
    if (!coveredGateSets.has(g.gate_set)) {
      errors.push(`Gate family "${g.gate_set}" in §1 has zero work items assigned in §3.`);
    }
  }

  // Cycle detection on dependency graph
  const visitState = new Map(); // 0=unvisited, 1=visiting, 2=done
  function dfs(id, trail) {
    const state = visitState.get(id) ?? 0;
    if (state === 1) {
      errors.push(`Dependency cycle detected: ${[...trail, id].join(' -> ')}`);
      return;
    }
    if (state === 2) return;
    visitState.set(id, 1);
    const node = itemMap.get(id);
    if (node) {
      for (const dep of node._deps) {
        dfs(dep, [...trail, id]);
      }
    }
    visitState.set(id, 2);
  }
  for (const item of items) {
    dfs(item.id, []);
  }

  if (errors.length > 0) {
    throw new Error(`SCOPE_REGISTER validation failed (${errors.length} error(s)):\n  - ${errors.join('\n  - ')}`);
  }
}

function csvEscape(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function mdEscape(value) {
  return String(value ?? '').replace(/\|/g, '\\|');
}

export function buildWorkPlanArtifacts(rootDir = process.cwd()) {
  const registerPath = join(rootDir, 'docs', 'SCOPE_REGISTER.md');
  if (!existsSync(registerPath)) {
    throw new Error(`Missing docs/SCOPE_REGISTER.md at ${registerPath}`);
  }
  const registerText = readFileSync(registerPath, 'utf8');
  const registerSha = sha256(registerText);
  const sections = extractSections(registerText);

  const gates = parseMarkdownTable(findSection(sections, '§1'), [
    'gate_set',
    'gate_ids',
    'phase',
    'tier',
    'authority',
    'description',
  ]);
  const waves = parseMarkdownTable(findSection(sections, '§2'), [
    'wave',
    'milestone',
    'name',
    'execution_mode',
    'checkpoint_gate',
  ]);
  const items = parseMarkdownTable(findSection(sections, '§3'), CSV_COLUMNS);

  validateAndIndex(gates, waves, items);

  const byExecutor = new Map([
    ['AGENT', 0],
    ['OWNER', 0],
    ['EXTERNAL', 0],
  ]);
  const byStatus = new Map();
  const byMilestone = new Map();

  for (const item of items) {
    byExecutor.set(item.executor_class, (byExecutor.get(item.executor_class) ?? 0) + 1);
    byStatus.set(item.status, (byStatus.get(item.status) ?? 0) + 1);
    byMilestone.set(item.phase, (byMilestone.get(item.phase) ?? 0) + 1);
  }

  const gateToItems = new Map();
  for (const g of gates) {
    gateToItems.set(g.gate_set, []);
  }
  for (const item of items) {
    for (const gs of item._gateSets) {
      gateToItems.get(gs).push(item.id);
    }
  }

  const ownerAndExternal = items.filter(
    (item) => item.executor_class === 'OWNER' || item.executor_class === 'EXTERNAL',
  );

  // Build deterministic CSV
  const csvLines = [
    CSV_COLUMNS.join(','),
    ...items.map((item) => CSV_COLUMNS.map((col) => csvEscape(item[col])).join(',')),
  ];
  const csvContent = `${csvLines.join('\n')}\n`;

  // Build deterministic WORK_PLAN.md
  const md = [
    '# OneFP&A — Complete Work Plan of Record (Generated)',
    '',
    '<!-- AUTO-GENERATED by scripts/generate-work-plan.mjs — NEVER HAND-EDIT THIS FILE. -->',
    `> Source Register: \`docs/SCOPE_REGISTER.md\` (SHA-256: \`${registerSha}\`)`,
    '> Generator: `scripts/generate-work-plan.mjs` · Regeneration is strictly byte-deterministic.',
    '> Scope Law: Every Vision Ledger item, gate family (`60` total), repair (`R1–R7`), milestone (`M0–M6`), desktop (`WAVE-10`), cloud (`WAVE-11`), and Wave 12 (`WAVE-12`) item is scheduled.',
    '',
    '---',
    '',
    '## 1. Portfolio Summary Metrics',
    '',
    `- **Total Work Items**: \`${items.length}\``,
    `- **Master Gate Families Covered**: \`${gates.length} / 60\` (52 constitutional + 8 extended enterprise/desktop)`,
    `- **Execution Waves**: \`${waves.length}\` (\`BASELINE\` + \`WAVE-0\`..\`WAVE-12\`)`,
    `- **By Executor Class**: \`AGENT=${byExecutor.get('AGENT')}\` · \`OWNER=${byExecutor.get('OWNER')}\` · \`EXTERNAL=${byExecutor.get('EXTERNAL')}\``,
    `- **By Milestone Phase**: ${Array.from(byMilestone.entries())
      .map(([k, v]) => `\`${k}=${v}\``)
      .join(' · ')}`,
    `- **By Status**: ${Array.from(byStatus.entries())
      .map(([k, v]) => `\`${k}=${v}\``)
      .join(' · ')}`,
    '',
    '---',
    '',
    '## 2. Dependency Wave Graph & Milestone Exit Checkpoints',
    '',
    '```text',
    'BASELINE (M0–M3 Verified Core: WI-0001..WI-0048A)',
    '   │',
    '   ▼',
    'WAVE-0 (M3 Stop-the-Line Repairs R1–R7 & WI-0048B/C Closure)',
    '   │',
    '   ▼',
    'WAVE-1 (M3 Operating Modules Part 1: WI-0049A/B/C CapEx · WI-0050A/B/C Cash/Treasury)',
    '   │',
    '   ▼',
    'WAVE-2 (M3 Commercial & LRP: WI-0051 Sales · WI-0052 SaaS · WI-0053 Profitability · WI-0054 LRP)',
    '   │',
    '   ▼',
    'WAVE-3 (M3 ERPs, Lineage & Add-ins: WI-0055 NetSuite/D365 · WI-0056 Lineage · WI-0057 Excel · WI-0058 Sheets)',
    '   ├──── [CHECKPOINT: WI-0059 M3 Deep Audit + WI-0059-OWN Sign-off · WI-0057-EXT / WI-0058-EXT Store Reviews]',
    '   ▼',
    'WAVE-4 (M4 Launch Scale: WI-0060 Monte Carlo · WI-0061 10M Archive · WI-0062 12 Packs · WI-0063 Alerts)',
    '   │',
    '   ▼',
    'WAVE-5 (M4 Enterprise Security & SOX: WI-0064 Dim RBAC · WI-0065 SSO · WI-0066 SOX · WI-0067 Privacy/DSR · WI-0068 Obs/STRIDE)',
    '   │',
    '   ▼',
    'WAVE-6 (M4 Launch Readiness: WI-0069 Billing · WI-0070 Public API v1 · WI-0071 PWA · WI-0072 Chaos · WI-0073 Taste/A11y/Mutation)',
    '   ├──── [CHECKPOINT: WI-0074 M4 Deep Audit + WI-0075-EXT SOC2 + WI-0076-EXT PenTest + WI-0077-OWN PITR + WI-0078-OWN Legal/GA]',
    '   ▼',
    'WAVE-7 (M5 Connectors & BI: WI-0079 HRIS/CRM/Billing/Bank · WI-0080 SAP/Oracle · WI-0081 Warehouses · WI-0082 BI Serving · WI-0083 Slack/Teams)',
    '   │',
    '   ▼',
    'WAVE-8 (M5 Surface Governance: WI-0084 Residency · WI-0085 Benchmarks v1 · WI-0086 Marketplace · WI-0087 Mobile)',
    '   ├──── [CHECKPOINT: WI-0088 M5 Deep Audit + WI-0088-OWN Sign-off · WI-0080-EXT SAP/Oracle · WI-0087-EXT App Stores]',
    '   ▼',
    'WAVE-9 (M6 Category Leader: WI-0089 M&A/Dilution · WI-0090 Plugin VM · WI-0091 AI Copilot · WI-0092 Ecosystem Billing · WI-0093 Partner Benchmarks)',
    '   ├──── [CHECKPOINT: WI-0094 BUILD-COMPLETE Audit ──▶ WI-0094-OWN PRODUCT-COMPLETE GA]',
    '   ▼',
    'WAVE-10 (Windows 11 Desktop & Hybrid .NET 9: WI-0095 Local Spine/Workers · WI-0096 Live XLSX/C# OpenXML · WI-0097 WebView2/Excel Sideloader · WI-0098 Sync/MSIX)',
    '   ├──── [CHECKPOINT: WI-0098B / WI-0106 Desktop Exit Audit ──▶ WI-0098-OWN Authenticode Signing & Enterprise Rollout]',
    '   ▼',
    'WAVE-11 (Google Workspace, 3-Layer Sync & AI Suite: WI-0099 Auth/AI · WI-0100 Sync Kernel/0043 · WI-0101 IDB/Cloud · WI-0102 Drive · WI-0103 Picker/Sheets/UI · WI-0104 Vercel)',
    '   │',
    '   ▼',
    'WAVE-12 (Wave 11 Remediation, Windows 11 PC Readiness & All-in-One FP&A Polish: WI-0105 W11 Fixes · WI-0106 Win11 Agent Kit · WI-0107 Budget Extract / Sensitivity Sliders / Formula KPIs)',
    '   └──── [AUDIT CLOSE: WI-0108 Full Gate & Master Report Audit ──▶ OWNER Settlement & Physical Win11 QA]',
    '```',
    '',
    '| Wave | Milestone | Name | Items (`AGENT` / `OWN` / `EXT`) | Verified / Total | Checkpoint Gate |',
    '|---|---|---|---|---|---|',
  ];

  for (const w of waves) {
    const waveItems = items.filter((i) => i.wave === w.wave);
    const ag = waveItems.filter((i) => i.executor_class === 'AGENT').length;
    const ow = waveItems.filter((i) => i.executor_class === 'OWNER').length;
    const ex = waveItems.filter((i) => i.executor_class === 'EXTERNAL').length;
    const ver = waveItems.filter((i) => i.status === 'VERIFIED').length;
    md.push(
      `| \`${w.wave}\` | ${mdEscape(w.milestone)} | ${mdEscape(w.name)} | ${ag} / ${ow} / ${ex} | ${ver} / ${waveItems.length} | ${mdEscape(w.checkpoint_gate)} |`,
    );
  }

  md.push(
    '',
    '---',
    '',
    '## 3. Owner & External Blockers Register (Never Auto-Closed by Agents)',
    '',
    '| ID | Wave | Class | Gate IDs | Depends On | Mission | Blocker / Lead Time | Status |',
    '|---|---|---|---|---|---|---|---|',
  );

  for (const oe of ownerAndExternal) {
    md.push(
      `| \`${oe.id}\` | \`${oe.wave}\` | \`${oe.executor_class}\` | \`${mdEscape(oe.gate_ids)}\` | \`${mdEscape(oe.depends_on)}\` | ${mdEscape(oe.mission)} | ${mdEscape(oe.evidence)} | \`${oe.status}\` |`,
    );
  }

  md.push(
    '',
    '---',
    '',
    '## 4. Master 60-Gate Registry Coverage Matrix',
    '',
    '| Gate Family | Gate IDs | Phase | Tier | Assigned Work Items |',
    '|---|---|---|---|---|',
  );

  for (const g of gates) {
    const assigned = gateToItems.get(g.gate_set) ?? [];
    md.push(
      `| \`${g.gate_set}\` | \`${mdEscape(g.gate_ids)}\` | ${mdEscape(g.phase)} | ${mdEscape(g.tier)} | ${assigned.map((id) => `\`${id}\``).join(', ')} |`,
    );
  }

  md.push(
    '',
    '---',
    '',
    '## 5. Wave-Ordered Work-Item Dispatch Plan (`§A3` Full Schema)',
    '',
  );

  for (const w of waves) {
    const waveItems = items.filter((i) => i.wave === w.wave);
    md.push(
      `### ${w.wave} — ${w.name} (\`${w.milestone}\`)`,
      '',
      `> Execution Mode: ${w.execution_mode} · Checkpoint: ${w.checkpoint_gate}`,
      '',
      '| ID | Exec | Depends On | Gates | Spec Refs | Mission | Acceptance Criteria | Paired Tests | Oracle | Depth | Cut-Line | Forbidden | Max Diff | Status |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---:|---|',
    );
    for (const item of waveItems) {
      md.push(
        `| \`${item.id}\` | \`${item.executor_class}\` | ${mdEscape(item.depends_on)} | \`${mdEscape(item.gate_ids)}\` | ${mdEscape(item.spec_refs)} | ${mdEscape(item.mission)} | ${mdEscape(item.acceptance_criteria)} | ${mdEscape(item.paired_tests)} | ${mdEscape(item.oracle)} | ${mdEscape(item.depth_requirement)} | ${mdEscape(item.cut_line_check)} | ${mdEscape(item.forbidden_in_slice)} | ${item._estimatedDiffLines} | \`${item.status}\` |`,
      );
    }
    md.push('');
  }

  const mdContent = `${md.join('\n')}\n`;

  return {
    files: {
      'docs/WORK_PLAN.md': mdContent,
      'docs/WORK_PLAN.csv': csvContent,
    },
    registerSha,
    itemCount: items.length,
    gateCount: gates.length,
    waveCount: waves.length,
    digests: {
      'docs/WORK_PLAN.md': sha256(mdContent),
      'docs/WORK_PLAN.csv': sha256(csvContent),
    },
  };
}

export function checkOrWriteWorkPlan(rootDir = process.cwd(), mode = 'check') {
  const { files, registerSha, itemCount, gateCount, waveCount, digests } =
    buildWorkPlanArtifacts(rootDir);
  const drifts = [];

  if (mode === 'write') {
    mkdirSync(join(rootDir, 'docs'), { recursive: true });
    for (const [relPath, expected] of Object.entries(files)) {
      writeFileSync(join(rootDir, relPath), expected, 'utf8');
    }
    return {
      ok: true,
      drifts: [],
      registerSha,
      itemCount,
      gateCount,
      waveCount,
      digests,
      written: Object.keys(files).length,
    };
  }

  for (const [relPath, expected] of Object.entries(files)) {
    const absPath = join(rootDir, relPath);
    if (!existsSync(absPath)) {
      drifts.push(
        `${relPath}: missing generated file (run node scripts/generate-work-plan.mjs --write)`,
      );
      continue;
    }
    const actual = readFileSync(absPath, 'utf8');
    if (actual !== expected) {
      drifts.push(
        `${relPath}: drifted from docs/SCOPE_REGISTER.md (run node scripts/generate-work-plan.mjs --write)`,
      );
    }
  }

  return {
    ok: drifts.length === 0,
    drifts,
    registerSha,
    itemCount,
    gateCount,
    waveCount,
    digests,
    written: 0,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx !== -1 && args[rootIdx + 1] ? args[rootIdx + 1] : process.cwd();
  const mode = args.includes('--write') ? 'write' : 'check';

  const res = checkOrWriteWorkPlan(root, mode);
  if (!res.ok) {
    console.error(`WORK-PLAN SYNC GATE FAILED (${res.drifts.length} drift(s)):`);
    for (const d of res.drifts) console.error(`  ✗ ${d}`);
    process.exit(1);
  }
  if (mode === 'write') {
    console.log(
      `✓ generated ${res.written} work-plan artifact(s) (${res.itemCount} items, ${res.gateCount} gates, ${res.waveCount} waves, md=${res.digests['docs/WORK_PLAN.md'].slice(0, 12)}, csv=${res.digests['docs/WORK_PLAN.csv'].slice(0, 12)}).`,
    );
  } else {
    console.log(
      `✓ plan-check green (${res.itemCount} items across ${res.waveCount} waves and ${res.gateCount} gate families match docs/WORK_PLAN.{md,csv}).`,
    );
  }
}
