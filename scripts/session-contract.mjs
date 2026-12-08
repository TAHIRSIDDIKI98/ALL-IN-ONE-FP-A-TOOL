#!/usr/bin/env node
/**
 * Multi-Account Continuity & Session Contract Gate (`DEC-041` / MASTER_PROMPT v1.4).
 *
 * Mechanically enforces all 8 continuity checks:
 *  - SC1_SIZE_BUDGET: Hard byte caps on SESSION_START.md (<=4 KB), TASKBOARD.md (<=80 KB),
 *    docs/handover/H-*.md (<=2 KB), and AGENTS.md/GEMINI.md/CLAUDE.md (<=1 KB, identical).
 *  - SC2_STATE_HASH: SESSION_START.md body SHA-256 matches its declared STATE-HASH, and every
 *    docs/SESSION_LOG.md row acks a published SESSION_START hash.
 *  - SC3_HANDOVER: Every SESSION_LOG.md row points to an existing docs/handover/H-<nnn>.md
 *    containing non-empty UNFINISHED and EXACT NEXT STEP sections.
 *  - SC4_CLAIMS: docs/CLAIMS.json enforces <=4h TTL leases, rejects overlapping unexpired claims
 *    on the same WI, and (when --active-wi is provided) requires a valid unexpired claim.
 *  - SC5_COMMIT_WI: Every non-merge, non-docs-only git commit after the enforcement boundary
 *    (SESSION_START.md introduction, or `scripts/commit-baseline.json` ->
 *    `sessionContractEnforcedFrom` when an owner decision re-baselined it) cites a WI id
 *    (WI-####[A-Z]? | WI-D\d+ | WI-R\d+).
 *  - SC6_COMMIT_SESSION_LOG: Every checked feature/code commit has a matching SESSION_LOG.md row
 *    (by commit SHA prefix or WI id).
 *  - SC7_EXECUTOR_FORBIDDEN: Executor diffs (via --role executor --changed-files or executor
 *    commits in SESSION_LOG.md) never touch FORBIDDEN Neon-only files.
 *  - SC8_NEON_AUDIT: Transitioning a WI to VERIFIED (in SESSION_LOG.md or post-contract TASKBOARD
 *    rows) requires a Neon audit record.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SIZE_LIMITS = {
  SESSION_START_BYTES: 4096,
  TASKBOARD_BYTES: 81920,
  HANDOVER_BYTES: 2048,
  CONTRACT_FILE_BYTES: 1024,
};

export const LEASE_MAX_TTL_MS = 4 * 60 * 60 * 1000;

export const EXECUTOR_FORBIDDEN_PATTERNS = [
  /^scripts\//,
  /^SESSION_START\.md$/,
  /^docs\/WORK_PLAN\.(?:md|csv)$/,
  /^docs\/SCOPE_REGISTER\.md$/,
  /^fixtures\/oracles\//,
  /^package(?:-lock)?\.json$/,
  /^\.github\/workflows\//,
  /^(?:AGENTS|GEMINI|CLAUDE)\.md$/,
];

const WI_ID_RE = /\bWI-(?:[A-Z]\d+|\d{4}[A-Z]?|R\d+)\b/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const DOCS_ONLY_FILE_RE = /^(?:docs\/|SESSION_START\.md$|TASKBOARD\.md$|README\.md$|CHANGELOG\.md$|SPEC\.md$|AGENTS\.md$|GEMINI\.md$|CLAUDE\.md$|.*\.md$)/;

const REQUIRED_SESSION_START_MARKERS = [
  'STATE',
  'VERIFY',
  'RATCHET',
  'CLAIMS',
  'OPEN DECISIONS',
  'UNMET OWNER/EXTERNAL GATES',
  'FORBIDDEN THIS WAVE',
  'NEXT PACKET',
  'STATE-HASH',
];

export function isExecutorForbiddenFile(relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return EXECUTOR_FORBIDDEN_PATTERNS.some((re) => re.test(norm));
}

/**
 * Computes the deterministic SHA-256 hash of SESSION_START.md body
 * (all content strictly preceding the `STATE-HASH:` line, normalized with a single trailing LF).
 */
export function computeSessionStartHash(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const idx = normalized.search(/^STATE-HASH:/m);
  const body = idx === -1 ? normalized : normalized.slice(0, idx);
  return createHash('sha256').update(`${body.trimEnd()}\n`, 'utf8').digest('hex');
}

function parseSessionStartHashes(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const declaredMatch = normalized.match(/^STATE-HASH:\s*`?([0-9a-f]{64})`?/m);
  const declaredHash = declaredMatch ? declaredMatch[1] : null;
  const published = new Set();
  if (declaredHash) published.add(declaredHash);
  const prevMatch = normalized.match(/^PREVIOUS-STATE-HASHES:\s*(.+)$/m);
  if (prevMatch) {
    for (const m of prevMatch[1].matchAll(/\b([0-9a-f]{64})\b/g)) {
      published.add(m[1]);
    }
  }
  return { declaredHash, published };
}

function parseSessionLog(markdown) {
  const rows = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed
      .slice(1, trimmed.endsWith('|') ? -1 : undefined)
      .split('|')
      .map((c) => c.trim().replace(/^`([^`]+)`$/, '$1'));
    if (cols.length < 11) continue;
    if (cols[0].toLowerCase() === 'session_id' || /^:?-{3,}:?$/.test(cols[0])) continue;
    rows.push({
      lineNo: i + 1,
      sessionId: cols[0],
      accountLabel: cols[1],
      model: cols[2],
      startUtc: cols[3],
      endUtc: cols[4],
      wiClaimed: cols[5],
      commits: cols[6],
      verifyResult: cols[7],
      statusTransition: cols[8],
      handoverPath: cols[9],
      stateHashAcked: cols[10],
    });
  }
  return rows;
}

function hasDuplicateTopLevelKeys(rawJson) {
  const duplicates = [];
  const seen = new Set();
  let depth = 0;
  let inString = false;
  let escaped = false;
  let strBuf = '';
  let readingKey = false;

  for (let i = 0; i < rawJson.length; i++) {
    const ch = rawJson[i];
    if (inString) {
      if (escaped) {
        strBuf += ch;
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        if (readingKey) {
          let j = i + 1;
          while (j < rawJson.length && /\s/.test(rawJson[j])) j++;
          if (rawJson[j] === ':' && depth === 1) {
            if (seen.has(strBuf)) duplicates.push(strBuf);
            seen.add(strBuf);
          }
          readingKey = false;
        }
      } else {
        strBuf += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      strBuf = '';
      readingKey = depth === 1;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    }
  }
  return duplicates;
}

function isNeonModel(modelText) {
  return /\bneon\b/i.test(modelText);
}

function isExecutorModel(modelText) {
  return /\b(?:flash-lite|executor)\b/i.test(modelText) && !isNeonModel(modelText);
}

function sectionHasContent(markdown, headingName) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const target = headingName.trim().toLowerCase();
  let collecting = false;
  const bodyLines = [];
  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (headingMatch) {
      if (collecting) break;
      if (headingMatch[1].trim().toLowerCase().startsWith(target)) {
        collecting = true;
      }
      continue;
    }
    if (collecting) {
      bodyLines.push(line);
    }
  }
  return collecting && bodyLines.join('\n').trim().length >= 3;
}

function checkClaims(rootDir, opts, violations) {
  const claimsPath = join(rootDir, 'docs', 'CLAIMS.json');
  if (!existsSync(claimsPath)) {
    violations.push('SC4_CLAIMS: Missing docs/CLAIMS.json');
    return;
  }

  const raw = readFileSync(claimsPath, 'utf8');
  const dupKeys = hasDuplicateTopLevelKeys(raw);
  for (const key of dupKeys) {
    violations.push(`SC4_CLAIMS: Overlapping duplicate lease key "${key}" in docs/CLAIMS.json`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    violations.push('SC4_CLAIMS: docs/CLAIMS.json is not valid JSON');
    return;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    violations.push('SC4_CLAIMS: docs/CLAIMS.json must be a JSON object mapping WI-ID -> lease');
    return;
  }

  const nowMs = opts.nowMs ?? Date.now();
  const activeLeasesByWi = new Map();

  for (const [wiId, value] of Object.entries(parsed)) {
    const entries = Array.isArray(value) ? value : [value];
    const unexpired = [];
    for (const lease of entries) {
      if (!lease || typeof lease !== 'object') {
        violations.push(`SC4_CLAIMS: Malformed lease for ${wiId}`);
        continue;
      }
      const { session_id: sessionId, account, model, claimed_at: claimedAt, expires_at: expiresAt } = lease;
      if (!sessionId || typeof sessionId !== 'string') {
        violations.push(`SC4_CLAIMS: Lease for ${wiId} missing session_id`);
      }
      if (!['A', 'B', 'C'].includes(account)) {
        violations.push(`SC4_CLAIMS: Lease for ${wiId} must have account A, B, or C`);
      }
      if (!model || typeof model !== 'string') {
        violations.push(`SC4_CLAIMS: Lease for ${wiId} missing model`);
      }
      const startMs = Date.parse(claimedAt ?? '');
      const endMs = Date.parse(expiresAt ?? '');
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
        violations.push(`SC4_CLAIMS: Lease for ${wiId} has invalid ISO timestamps`);
        continue;
      }
      const ttlMs = endMs - startMs;
      if (ttlMs <= 0 || ttlMs > LEASE_MAX_TTL_MS) {
        violations.push(`SC4_CLAIMS: Lease for ${wiId} exceeds 4-hour TTL (${ttlMs}ms)`);
      }
      if (endMs > nowMs) {
        unexpired.push(lease);
      }
    }
    if (unexpired.length > 1) {
      violations.push(
        `SC4_CLAIMS: Overlapping unexpired leases on ${wiId} (${unexpired.map((l) => l.session_id).join(', ')})`,
      );
    }
    if (unexpired.length === 1) {
      activeLeasesByWi.set(wiId, unexpired[0]);
    }
  }

  if (opts.activeWi) {
    if (!activeLeasesByWi.has(opts.activeWi)) {
      violations.push(`SC4_CLAIMS: WI ${opts.activeWi} worked without an active unexpired claim in docs/CLAIMS.json`);
    }
  }
}

/**
 * Resolves the SC5/SC6 enforcement boundary.
 *
 * Default boundary: the first commit that introduced SESSION_START.md.
 * Owner-decided re-baseline: `scripts/commit-baseline.json` may declare
 * `sessionContractEnforcedFrom` (full 40-hex sha, same commit as the S-COMMIT
 * `enforcedFrom` boundary). Commits at or before that boundary are grandfathered
 * published history; every commit after it is checked.
 */
export function resolveSessionContractBoundary(rootDir, runGit, opts, violations) {
  if (opts.allCommits) return null;

  const baselinePath = join(rootDir, 'scripts', 'commit-baseline.json');
  if (existsSync(baselinePath)) {
    let declared = null;
    try {
      const parsed = JSON.parse(readFileSync(baselinePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.sessionContractEnforcedFrom !== undefined) {
        declared = parsed.sessionContractEnforcedFrom;
      }
    } catch {
      violations.push('SC5_COMMIT_WI: scripts/commit-baseline.json is not valid JSON');
      return null;
    }
    if (declared !== null) {
      if (typeof declared !== 'string' || !/^[0-9a-f]{40}$/.test(declared)) {
        violations.push(
          'SC5_COMMIT_WI: scripts/commit-baseline.json sessionContractEnforcedFrom must be a full 40-character lowercase commit hash',
        );
        return null;
      }
      const ancestry = runGit(['merge-base', '--is-ancestor', declared, 'HEAD']);
      if (ancestry.status !== 0) {
        violations.push(
          `SC5_COMMIT_WI: session-contract enforcement boundary ${declared.slice(0, 7)} is not an ancestor of HEAD — restore the published baseline`,
        );
        return null;
      }
      return declared;
    }
  }

  const intro = runGit(['log', '--diff-filter=A', '--reverse', '--format=%H', '--', 'SESSION_START.md']);
  const firstSha = (intro.stdout ?? '').trim().split('\n')[0]?.trim();
  if (firstSha && /^[0-9a-f]{40}$/.test(firstSha)) {
    return firstSha;
  }
  return null;
}

function checkGitCommitsAndAuthority(rootDir, sessionRows, opts, violations) {
  if (opts.role === 'executor' && Array.isArray(opts.changedFiles)) {
    for (const file of opts.changedFiles) {
      if (isExecutorForbiddenFile(file)) {
        violations.push(`SC7_EXECUTOR_FORBIDDEN: Executor diff touches forbidden file "${file}"`);
      }
    }
  }

  if (!existsSync(join(rootDir, '.git'))) return;

  const runGit = (args) =>
    spawnSync('git', args, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

  // Determine enforcement boundary (owner-decided re-baseline, else SESSION_START.md introduction)
  const boundary = resolveSessionContractBoundary(rootDir, runGit, opts, violations);
  const rangeArg = boundary === null ? null : `${boundary}..HEAD`;

  const format = '--format=%H|||%P|||%s|||%b===END===';
  const logArgs = rangeArg ? ['log', format, rangeArg] : ['log', format];
  const logRes = runGit(logArgs);
  const records = (logRes.stdout ?? '').split('===END===').map((s) => s.trim()).filter(Boolean);

  for (const rec of records) {
    const [hash = '', parents = '', subject = '', body = ''] = rec.split('|||');
    if (!/^[0-9a-f]{40}$/.test(hash)) continue;
    const parentCount = parents.trim() === '' ? 0 : parents.trim().split(/\s+/).length;
    if (parentCount > 1) continue; // exclude merge commits

    const filesRes = runGit(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', hash]);
    const files = (filesRes.stdout ?? '').split('\n').map((f) => f.trim()).filter(Boolean);
    const isDocsOnly = files.length > 0 && files.every((f) => DOCS_ONLY_FILE_RE.test(f));
    if (isDocsOnly) continue;

    const fullMsg = `${subject}\n${body}`;
    const wiMatch = fullMsg.match(WI_ID_RE);
    if (!wiMatch) {
      violations.push(
        `SC5_COMMIT_WI: Commit ${hash.slice(0, 7)} ("${subject}") lacks a WI id (WI-#### / WI-D#)`,
      );
    }

    // SC6: Feature commit must map to a SESSION_LOG.md row (by SHA prefix or cited WI id).
    // A row that records the commit SHA is authoritative: several sessions can claim the same WI,
    // so falling back to the first WI match would attribute a later session's commit to an earlier
    // (possibly executor) session and fire SC7 against the wrong author.
    const short7 = hash.slice(0, 7);
    const shaRow = sessionRows.find((row) => row.commits.includes(short7) || row.commits.includes(hash));
    const wiRow = wiMatch ? sessionRows.find((row) => row.wiClaimed.includes(wiMatch[0])) : undefined;
    const matchedRow = shaRow ?? wiRow;
    if (!matchedRow) {
      violations.push(
        `SC6_COMMIT_SESSION_LOG: Feature commit ${short7} ("${subject}") has no corresponding docs/SESSION_LOG.md row`,
      );
    } else if (isExecutorModel(matchedRow.model)) {
      // SC7: Executor commits must never touch FORBIDDEN files
      for (const file of files) {
        if (isExecutorForbiddenFile(file)) {
          violations.push(
            `SC7_EXECUTOR_FORBIDDEN: Executor session ${matchedRow.sessionId} commit ${short7} touches forbidden file "${file}"`,
          );
        }
      }
    }
  }
}

export function checkSessionContract(rootDir = process.cwd(), opts = {}) {
  const violations = [];

  // 1. SC1_SIZE_BUDGET & SC2_STATE_HASH: SESSION_START.md
  const sessionStartPath = join(rootDir, 'SESSION_START.md');
  let publishedHashes = new Set();
  if (!existsSync(sessionStartPath)) {
    violations.push('SC1_SIZE_BUDGET: Missing SESSION_START.md at repo root');
  } else {
    const raw = readFileSync(sessionStartPath, 'utf8');
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (bytes > SIZE_LIMITS.SESSION_START_BYTES) {
      violations.push(
        `SC1_SIZE_BUDGET: SESSION_START.md is ${bytes} bytes (> ${SIZE_LIMITS.SESSION_START_BYTES} byte 4 KB limit)`,
      );
    }
    for (const marker of REQUIRED_SESSION_START_MARKERS) {
      if (!raw.includes(marker)) {
        violations.push(`SC1_SIZE_BUDGET: SESSION_START.md missing required section "${marker}"`);
      }
    }
    const computed = computeSessionStartHash(raw);
    const { declaredHash, published } = parseSessionStartHashes(raw);
    publishedHashes = published;
    if (!declaredHash) {
      violations.push('SC2_STATE_HASH: SESSION_START.md missing 64-hex `STATE-HASH: <sha256>` line');
    } else if (declaredHash !== computed) {
      violations.push(
        `SC2_STATE_HASH: SESSION_START.md STATE-HASH mismatch (declared ${declaredHash.slice(0, 12)}, computed ${computed.slice(0, 12)})`,
      );
    }
  }

  // Optional historical hash ledger if present
  const hashLedgerPath = join(rootDir, 'docs', 'SESSION_HASHES.txt');
  if (existsSync(hashLedgerPath)) {
    for (const line of readFileSync(hashLedgerPath, 'utf8').split('\n')) {
      const h = line.trim();
      if (SHA256_RE.test(h)) publishedHashes.add(h);
    }
  }

  // SC1: TASKBOARD.md <= 80 KB
  const taskboardPath = join(rootDir, 'TASKBOARD.md');
  let taskboardText = '';
  if (!existsSync(taskboardPath)) {
    violations.push('SC1_SIZE_BUDGET: Missing TASKBOARD.md at repo root');
  } else {
    taskboardText = readFileSync(taskboardPath, 'utf8');
    const tbBytes = Buffer.byteLength(taskboardText, 'utf8');
    if (tbBytes > SIZE_LIMITS.TASKBOARD_BYTES) {
      violations.push(
        `SC1_SIZE_BUDGET: TASKBOARD.md is ${tbBytes} bytes (> ${SIZE_LIMITS.TASKBOARD_BYTES} byte 80 KB limit)`,
      );
    }
  }

  // SC1: AGENTS.md, GEMINI.md, CLAUDE.md <= 1 KB & identical
  const contractTexts = [];
  for (const file of ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md']) {
    const p = join(rootDir, file);
    if (!existsSync(p)) {
      violations.push(`SC1_SIZE_BUDGET: Missing ${file}`);
    } else {
      const txt = readFileSync(p, 'utf8');
      contractTexts.push({ file, txt });
      const b = Buffer.byteLength(txt, 'utf8');
      if (b > SIZE_LIMITS.CONTRACT_FILE_BYTES) {
        violations.push(
          `SC1_SIZE_BUDGET: ${file} is ${b} bytes (> ${SIZE_LIMITS.CONTRACT_FILE_BYTES} byte 1 KB limit)`,
        );
      }
    }
  }
  if (contractTexts.length === 3) {
    if (contractTexts[0].txt !== contractTexts[1].txt || contractTexts[1].txt !== contractTexts[2].txt) {
      violations.push('SC1_SIZE_BUDGET: AGENTS.md, GEMINI.md, and CLAUDE.md must contain identical §2 Session Contract');
    }
  }

  // SC1: Every docs/handover/H-*.md <= 2 KB
  const handoverDir = join(rootDir, 'docs', 'handover');
  if (existsSync(handoverDir)) {
    for (const file of readdirSync(handoverDir)) {
      if (!/^H-\d+\.md$/.test(file)) continue;
      const full = join(handoverDir, file);
      const b = Buffer.byteLength(readFileSync(full, 'utf8'), 'utf8');
      if (b > SIZE_LIMITS.HANDOVER_BYTES) {
        violations.push(
          `SC1_SIZE_BUDGET: docs/handover/${file} is ${b} bytes (> ${SIZE_LIMITS.HANDOVER_BYTES} byte 2 KB limit)`,
        );
      }
    }
  }

  // 2 & 3. SC2_STATE_HASH, SC3_HANDOVER, SC8_NEON_AUDIT: docs/SESSION_LOG.md
  const sessionLogPath = join(rootDir, 'docs', 'SESSION_LOG.md');
  let sessionRows = [];
  if (!existsSync(sessionLogPath)) {
    violations.push('SC3_HANDOVER: Missing docs/SESSION_LOG.md');
  } else {
    sessionRows = parseSessionLog(readFileSync(sessionLogPath, 'utf8'));
    if (sessionRows.length === 0) {
      violations.push('SC3_HANDOVER: docs/SESSION_LOG.md must contain at least one session row');
    }

    const neonAuditedWis = new Set();
    for (const row of sessionRows) {
      if (isNeonModel(row.model)) {
        for (const m of row.wiClaimed.matchAll(/\bWI-(?:[A-Z]\d+|\d{4}[A-Z]?|R\d+)\b/g)) {
          neonAuditedWis.add(m[0]);
        }
        for (const m of row.statusTransition.matchAll(/\bWI-(?:[A-Z]\d+|\d{4}[A-Z]?|R\d+)\b/g)) {
          neonAuditedWis.add(m[0]);
        }
      }
    }

    for (const row of sessionRows) {
      if (!['A', 'B', 'C'].includes(row.accountLabel)) {
        violations.push(
          `SC3_HANDOVER: SESSION_LOG line ${row.lineNo} (${row.sessionId}) account_label must be A, B, or C`,
        );
      }
      // SC2: Acked state hash must match a published SESSION_START hash
      if (!SHA256_RE.test(row.stateHashAcked) || !publishedHashes.has(row.stateHashAcked)) {
        violations.push(
          `SC2_STATE_HASH: SESSION_LOG ${row.sessionId} acked STATE-HASH "${row.stateHashAcked}" does not match any published SESSION_START.md hash`,
        );
      }

      // SC3: Handover file exists, <= 2 KB, contains UNFINISHED + EXACT NEXT STEP
      if (!/^docs\/handover\/H-\d+\.md$/.test(row.handoverPath)) {
        violations.push(
          `SC3_HANDOVER: SESSION_LOG ${row.sessionId} handover path "${row.handoverPath}" must match docs/handover/H-<nnn>.md`,
        );
      } else {
        const hFull = join(rootDir, row.handoverPath);
        if (!existsSync(hFull)) {
          violations.push(`SC3_HANDOVER: SESSION_LOG ${row.sessionId} missing handover file ${row.handoverPath}`);
        } else {
          const hText = readFileSync(hFull, 'utf8');
          const hBytes = Buffer.byteLength(hText, 'utf8');
          if (hBytes > SIZE_LIMITS.HANDOVER_BYTES) {
            violations.push(
              `SC1_SIZE_BUDGET: ${row.handoverPath} is ${hBytes} bytes (> ${SIZE_LIMITS.HANDOVER_BYTES} byte 2 KB limit)`,
            );
          }
          if (!sectionHasContent(hText, 'UNFINISHED')) {
            violations.push(`SC3_HANDOVER: ${row.handoverPath} missing non-empty UNFINISHED section`);
          }
          if (!sectionHasContent(hText, 'EXACT NEXT STEP')) {
            violations.push(`SC3_HANDOVER: ${row.handoverPath} missing non-empty EXACT NEXT STEP section`);
          }
        }
      }

      // SC8: An executor session cannot self-mark VERIFIED without a Neon audit record
      if (/\bVERIFIED\b/.test(row.statusTransition) && !isNeonModel(row.model)) {
        const claimedWis = [...row.wiClaimed.matchAll(/\bWI-(?:[A-Z]\d+|\d{4}[A-Z]?|R\d+)\b/g)].map((m) => m[0]);
        const missingAudit = claimedWis.length === 0 || claimedWis.some((w) => !neonAuditedWis.has(w));
        if (missingAudit) {
          violations.push(
            `SC8_NEON_AUDIT: Session ${row.sessionId} (${row.model}) transitions ${row.wiClaimed} to VERIFIED without a Neon audit record`,
          );
        }
      }
    }

    // SC8: Post-contract WIs (WI-D1..WI-D8, WI-0061+) marked VERIFIED in TASKBOARD.md require a Neon audit record in SESSION_LOG.md
    if (taskboardText) {
      const workItemsSection = taskboardText.split('## §Work Items')[1]?.split('## §')[0] ?? '';
      for (const line of workItemsSection.split('\n')) {
        if (!line.startsWith('| WI-')) continue;
        const cols = line.split('|').map((c) => c.trim());
        const wiId = cols[1] ?? '';
        const status = cols[10] ?? '';
        const isPostContractWi = /^WI-D\d+$/.test(wiId) || /^WI-(?:00(?:6[1-9]|[7-9]\d)|01\d{2})[A-Z]?$/.test(wiId);
        if (status === 'VERIFIED' && (isPostContractWi || opts.requireNeonAuditForAllVerified)) {
          if (!neonAuditedWis.has(wiId)) {
            violations.push(
              `SC8_NEON_AUDIT: TASKBOARD.md marks ${wiId} as VERIFIED without a Neon audit record in docs/SESSION_LOG.md`,
            );
          }
        }
      }
    }
  }

  // 4. SC4_CLAIMS
  checkClaims(rootDir, opts, violations);

  // 5, 6, 7. SC5_COMMIT_WI, SC6_COMMIT_SESSION_LOG, SC7_EXECUTOR_FORBIDDEN
  checkGitCommitsAndAuthority(rootDir, sessionRows, opts, violations);

  return { violations, sessionCount: sessionRows.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const getFlag = (name) => {
    const idx = args.indexOf(name);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
  };
  const root = getFlag('--root') ?? process.cwd();
  const role = getFlag('--role');
  const activeWi = getFlag('--active-wi');
  const changedFilesRaw = getFlag('--changed-files');
  const allCommits = args.includes('--all-commits');
  const changedFiles = changedFilesRaw ? changedFilesRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;

  const { violations, sessionCount } = checkSessionContract(root, {
    role,
    activeWi,
    changedFiles,
    allCommits,
  });

  if (violations.length > 0) {
    console.error(`SESSION-CONTRACT GATE FAILED (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  ✗ ${v}`);
    process.exit(1);
  }
  console.log(
    `✓ session-contract green (SC1–SC8 verified across ${sessionCount} session(s), size caps & STATE-HASH exact).`,
  );
}
