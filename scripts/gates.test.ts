import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { checkCorePurity } from './core-purity.mjs';
import { runFabricationScan } from './fabrication.mjs';
import { checkOrWriteUserGuide } from './generate-docs.mjs';
import { checkOrWriteWorkPlan } from './generate-work-plan.mjs';
import { runMoneyAstScan } from './money-ast.mjs';
import { checkSessionContract, computeSessionStartHash } from './session-contract.mjs';
import { scanTautologicalTests } from './tautology.mjs';
import { runWorkIntegrityCheck } from './work-integrity.mjs';

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'onefpa-gate-test-'));
  tempDirs.push(dir);
  return dir;
}

function runGate(scriptRelPath: string, rootDir: string) {
  return spawnSync('node', [join(process.cwd(), scriptRelPath), '--root', rootDir], {
    encoding: 'utf8',
  });
}

function runGateAsync(
  scriptRelPath: string,
  rootDir: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('node', [join(process.cwd(), scriptRelPath), '--root', rootDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (code) => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

async function withTempWorkspace<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'onefpa-gate-test-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('WI-0002 Gate Integrity & Salvage Ports P01–P04 (PR3, P5, S4, S8)', () => {
  it.concurrent('core-purity fails on node:fs import or `any` in /core and passes on pure Decimal code', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'core'), { recursive: true });
      writeFileSync(
        join(ws, 'core', 'bad.ts'),
        `import { readFileSync } from 'node:fs';\nexport const leak: any = readFileSync;\n`,
      );
      const red = await runGateAsync('scripts/core-purity.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('forbidden import in /core: "node:fs"');
      expect(red.stderr).toContain('banned `any` type in /core');

      rmSync(join(ws, 'core', 'bad.ts'));
      writeFileSync(
        join(ws, 'core', 'good.ts'),
        `import Decimal from 'decimal.js';\nexport const zero = new Decimal('0');\n`,
      );
      expect(checkCorePurity(ws).violations).toEqual([]);
    });
  });

  it('verify log digest surfaces the failing gate before passing gates', () => {
    const ws = makeTempWorkspace();
    const log = join(ws, 'verify-output.log');
    writeFileSync(
      log,
      [
        '[PASS] typecheck (100ms)',
        '[FAIL] work-integrity (200ms)',
        ' FAIL  src/example.test.tsx > renders the page',
        'WORK-INTEGRITY GATE FAILED (1 violation(s)):',
        '  ✗ S-COMMIT abc1234: commit body must cite its single WI-#### work item',
        'VERIFY RED: 15/16 gates passed',
        '[PASS] build (300ms)',
      ].join('\n'),
    );
    const digest = spawnSync('node', [join(process.cwd(), 'scripts/publish-e2e-failure.mjs'), log, 'Sandbox verify'], {
      encoding: 'utf8',
    });
    expect(digest.status).toBe(0);
    expect(digest.stdout).toContain('::error title=Sandbox verify::[FAIL] work-integrity (200ms)');
    expect(digest.stdout).toContain('commit body must cite its single WI-#### work item');
    expect(digest.stdout.indexOf('[FAIL] work-integrity')).toBeLessThan(digest.stdout.indexOf('[PASS] typecheck'));
    expect(digest.stdout).toContain('renders the page');
  });

  it.concurrent('P01 money-ast fails on raw float arithmetic, Math.abs, Number(), and .toFixed() on money', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'core', 'statements'), { recursive: true });
      writeFileSync(
        join(ws, 'core', 'statements', 'bad.ts'),
        [
          'export function badCalc(revenueAmount: number, expenseAmount: number) {',
          '  const netIncome = revenueAmount - expenseAmount;',
          '  const flipped = Math.abs(netIncome);',
          '  const coerced = Number(revenueAmount);',
          '  return flipped.toFixed(2) + String(coerced);',
          '}',
        ].join('\n'),
      );
      const red = await runGateAsync('scripts/money-ast.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('arithmetic -');
      expect(red.stderr).toContain('math-abs-banned');
      expect(red.stderr).toContain('float-coercion');

      rmSync(join(ws, 'core', 'statements', 'bad.ts'));
      writeFileSync(
        join(ws, 'core', 'statements', 'good.ts'),
        `import Decimal from 'decimal.js';\nexport function goodCalc(a: Decimal, b: Decimal) { return a.minus(b); }\n`,
      );
      expect(runMoneyAstScan(ws).violations).toEqual([]);
    });
  });

  it.concurrent('P02 tautology fails on constant tautology and self-recomputing engine expectations', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'core'), { recursive: true });
      // Build test content via charCode/concat so our own gate test file does not match literal tautology regex
      const fnCall = String.fromCharCode(101, 120, 112, 101, 99, 116);
      const constTaut = `${fnCall}(true).toBe(true);`;
      const selfRecompute = `${fnCall}(computeVariance(100, 80)).toEqual(computeVariance(100, 80));`;
      writeFileSync(
        join(ws, 'core', 'planted.test.ts'),
        `function computeVariance(a: number, b: number) { return a - b; }\n${constTaut}\n${selfRecompute}\n`,
      );

      const red = await runGateAsync('scripts/tautology.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('self-recomputing assertion');

      rmSync(join(ws, 'core', 'planted.test.ts'));
      writeFileSync(
        join(ws, 'core', 'clean.test.ts'),
        `function computeVariance(a: number, b: number) { return a - b; }\n${fnCall}(computeVariance(100, 80)).toBe(20);\n`,
      );
      expect(scanTautologicalTests(ws).violations).toEqual([]);
    });
  });

  it.concurrent('P03 fabrication fails on hardcoded currency KPI, coming-soon chrome, and banned seed names', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'src', 'pages'), { recursive: true });
      const fakeDollar = '$' + '12.4M';
      const comingSoon = 'Coming' + ' soon';
      writeFileSync(
        join(ws, 'src', 'pages', 'FakeBoard.tsx'),
        `export const kpi = { revenue: '${fakeDollar}' };\nexport const label = '${comingSoon}';\n`,
      );
      const red = await runGateAsync('scripts/fabrication.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('currency-literal');
      expect(red.stderr).toContain('coming-soon-chrome');

      rmSync(join(ws, 'src', 'pages', 'FakeBoard.tsx'));
      writeFileSync(
        join(ws, 'src', 'pages', 'CleanBoard.tsx'),
        `export function CleanBoard({ revenue }: { revenue: string }) { return revenue; }\n`,
      );
      expect(runFabricationScan(ws).violations).toEqual([]);
    });
  });

  it.concurrent('P04 readme-claims fails on planted "Feature Complete v1.0.0-rc2" claim', async () => {
    await withTempWorkspace(async (ws) => {
      writeFileSync(join(ws, 'TASKBOARD.md'), '**Current Milestone**: `M0 FOUNDATION`\n');
      writeFileSync(join(ws, 'README.md'), '# OneFP&A\nStatus: Feature Complete v1.0.0-rc2 (M0)\n');
      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/readme-claims.mjs', ws),
        runGateAsync('scripts/readme-claims.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('Feature Complete');
      expect(cleanRepo.status).toBe(0);
    });
  });

  it.concurrent('secret-scan fails on committed .env or leaked GEMINI_API_KEY in client src/', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'src'), { recursive: true });
      writeFileSync(join(ws, '.env.example'), 'PORT=3001\n');
      writeFileSync(join(ws, '.gitignore'), '.env\n');
      const keyName = 'GEMINI_' + 'API_KEY';
      writeFileSync(join(ws, 'src', 'leak.ts'), `export const k = process.env.${keyName};\n`);

      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/secret-scan.mjs', ws),
        runGateAsync('scripts/secret-scan.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('server-only secret identifier');
      expect(cleanRepo.status).toBe(0);
    });
  });

  it.concurrent('no-native-deps fails on bcrypt / caret version range and passes on clean repo', async () => {
    await withTempWorkspace(async (ws) => {
      writeFileSync(
        join(ws, 'package.json'),
        JSON.stringify({ dependencies: { bcrypt: '^5.1.0' } }),
      );
      writeFileSync(join(ws, 'package-lock.json'), JSON.stringify({ packages: {} }));
      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/no-native-deps.mjs', ws),
        runGateAsync('scripts/no-native-deps.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('bcrypt');
      expect(cleanRepo.status).toBe(0);
    });
  });

  it.concurrent('schema-scope fails on unapproved M2/M3 table or float8 column', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'db', 'migrations'), { recursive: true });
      writeFileSync(
        join(ws, 'db', 'migrations', '0001_bad.sql'),
        'CREATE TABLE employee (id uuid PRIMARY KEY, salary float8);\n',
      );
      const red = await runGateAsync('scripts/schema-scope.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('unapproved table "employee"');
      expect(red.stderr).toContain('floating-point SQL column type');
    });
  });

  it.concurrent('GOV1-GOV3 / VER1 / VER3 constitution-check fails on dangling § reference or missing ADR and passes on clean repo', async () => {
    await withTempWorkspace(async (ws) => {
      writeFileSync(
        join(ws, 'MASTER_PROMPT.md'),
        '> Version 1.3\nMASTER PROMPT CHANGELOG (DEC-004)\n## PART 1 / 13\n### 1.1 Intro\nSee §99.99 for missing ref.\n',
      );
      writeFileSync(join(ws, 'TASKBOARD.md'), 'DEC-004\n');
      writeFileSync(join(ws, 'package.json'), JSON.stringify({ version: '0.1.0' }));
      writeFileSync(join(ws, 'CHANGELOG.md'), '## [0.1.0]\n');

      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/constitution-check.mjs', ws),
        runGateAsync('scripts/constitution-check.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('Dangling section reference §99.99');
      expect(cleanRepo.status).toBe(0);
    });
  });

  it.concurrent('WI-0047A GOV2 constitution-check enforces PART 14 heading, zero dangling §14.x refs, and DEC-025 linkage', async () => {
    await withTempWorkspace(async (ws) => {
      const parts1To13 = Array.from({ length: 13 }, (_, idx) => `## PART ${idx + 1} / 14\n### ${idx + 1}.1 Section\n`).join('\n');
      writeFileSync(
        join(ws, 'MASTER_PROMPT.md'),
        `> Version 1.4\nMASTER PROMPT CHANGELOG (DEC-025)\n${parts1To13}\nSee §14.99 for missing section.\n`,
      );
      writeFileSync(join(ws, 'TASKBOARD.md'), 'DEC-025\n');
      writeFileSync(join(ws, 'package.json'), JSON.stringify({ version: '0.1.0' }));
      writeFileSync(join(ws, 'CHANGELOG.md'), '## [0.1.0]\n');
      mkdirSync(join(ws, 'docs', 'adr'), { recursive: true });
      writeFileSync(
        join(ws, 'docs', 'adr', '0004-planner-executor-model-split.md'),
        '# ADR-0004\n## Context\nx\n## Decision\ny\n## Consequences\nz\n',
      );

      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/constitution-check.mjs', ws),
        runGateAsync('scripts/constitution-check.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('missing heading for PART 14');
      expect(red.stderr).toContain('Dangling section reference §14.99');
      expect(cleanRepo.status).toBe(0);
      expect(cleanRepo.stdout).toContain('constitution-check green');
    });
  });

  it.concurrent('LIC1-LIC3 license-check fails on disallowed AGPL-3.0 dependency and passes on clean repo', async () => {
    await withTempWorkspace(async (ws) => {
      writeFileSync(join(ws, 'LICENSE'), 'Proprietary\n');
      writeFileSync(
        join(ws, 'package-lock.json'),
        JSON.stringify({
          packages: {
            'node_modules/copyleft-pkg': { version: '1.0.0', license: 'AGPL-3.0-only' },
          },
        }),
      );
      const [red, cleanRepo] = await Promise.all([
        runGateAsync('scripts/license-check.mjs', ws),
        runGateAsync('scripts/license-check.mjs', process.cwd()),
      ]);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('AGPL-3.0-only');
      expect(cleanRepo.status).toBe(0);
    });
  });

  it('S-COMMIT enforces conventional subjects + WI citation after the recorded boundary and rejects a boundary that hides a violation', () => {
    const repo = (
      commits: readonly { readonly subject: string; readonly body?: string }[],
    ): { readonly ws: string; readonly hashes: readonly string[] } => {
      const ws = makeTempWorkspace();
      writeFileSync(
        join(ws, 'TASKBOARD.md'),
        '## \u00a7Decisions\n| DEC-007 | 2026-11-25 | s-commit enforcement boundary | ratified | \u2014 | Y |\n',
      );
      const run = (args: string[]) => spawnSync('git', args, { cwd: ws, encoding: 'utf8' });
      expect(run(['init', '-q']).status).toBe(0);
      const hashes: string[] = [];
      for (const commit of commits) {
        const args = [
          '-c',
          'user.email=gate@test.local',
          '-c',
          'user.name=Gate Test',
          'commit',
          '--allow-empty',
          '-m',
          commit.subject,
        ];
        if (commit.body !== undefined) args.push('-m', commit.body);
        expect(run(args).status).toBe(0);
        hashes.push(run(['rev-parse', 'HEAD']).stdout.trim());
      }
      return { ws, hashes };
    };
    const writeBaseline = (ws: string, body: unknown): void => {
      mkdirSync(join(ws, 'scripts'), { recursive: true });
      writeFileSync(join(ws, 'scripts', 'commit-baseline.json'), JSON.stringify(body));
    };
    const BOUNDARY_REASON =
      'Pre-codex history predates S-COMMIT and is published history that \u00a78.9 forbids rewriting.';

    // 1. A compliant history with a compliant boundary is green.
    const clean = repo([
      { subject: 'chore(integrity): enforce the work-integrity codex', body: 'WI-0005C evidence' },
      { subject: 'feat(spine): add persistence', body: 'WI-0012 evidence' },
    ]);
    writeBaseline(clean.ws, {
      decision: 'DEC-007',
      enforcedFrom: clean.hashes[0],
      note: BOUNDARY_REASON,
    });
    expect(runWorkIntegrityCheck(clean.ws).violations).toEqual([]);

    // 2. A commit AFTER the boundary that breaks either rule is red (real CLI exit 1 check).
    const dirty = repo([
      { subject: 'chore(integrity): enforce the work-integrity codex', body: 'WI-0005C evidence' },
      { subject: 'REFRESH' },
    ]);
    writeBaseline(dirty.ws, {
      decision: 'DEC-007',
      enforcedFrom: dirty.hashes[0],
      note: BOUNDARY_REASON,
    });
    const red = runGate('scripts/work-integrity.mjs', dirty.ws);
    expect(red.status).toBe(1);
    expect(red.stderr).toContain('commit subject must follow conventional format');
    expect(red.stderr).toContain('commit body must cite its single WI-#### work item');

    // 3. Pointing the boundary AT the violating commit cannot hide it: the boundary must comply.
    writeBaseline(dirty.ws, {
      decision: 'DEC-007',
      enforcedFrom: dirty.hashes[1],
      note: BOUNDARY_REASON,
    });
    const selfBoundary = runWorkIntegrityCheck(dirty.ws);
    expect(selfBoundary.violations.length).toBeGreaterThan(0);
    expect(selfBoundary.violations.join('\n')).toContain('S-COMMIT boundary');
    expect(selfBoundary.violations.join('\n')).toContain('commit subject must follow conventional format');

    // 4. A boundary that is not an ancestor of HEAD is red (history rewritten under the gate).
    writeBaseline(clean.ws, {
      decision: 'DEC-007',
      enforcedFrom: 'f'.repeat(40),
      note: BOUNDARY_REASON,
    });
    const stale = runWorkIntegrityCheck(clean.ws);
    expect(stale.violations.length).toBeGreaterThan(0);
    expect(stale.violations.join('\n')).toContain('is not an ancestor of HEAD');

    // 5. A malformed boundary hash, a missing rationale, or an undecided boundary are all red.
    writeBaseline(clean.ws, { decision: 'DEC-007', enforcedFrom: 'abc', note: BOUNDARY_REASON });
    expect(runWorkIntegrityCheck(clean.ws).violations.join('\n')).toContain(
      'must declare a full 40-character lowercase enforcedFrom commit hash',
    );
    writeBaseline(clean.ws, { decision: 'DEC-007', enforcedFrom: clean.hashes[0], note: 'short' });
    expect(runWorkIntegrityCheck(clean.ws).violations.join('\n')).toContain(
      'must record why the enforcement boundary starts there',
    );

    // 6. A boundary citing a decision that is absent from TASKBOARD.md is red.
    const undecided = repo([
      { subject: 'chore(integrity): enforce the work-integrity codex', body: 'WI-0005C evidence' },
    ]);
    writeBaseline(undecided.ws, {
      decision: 'DEC-777',
      enforcedFrom: undecided.hashes[0],
      note: BOUNDARY_REASON,
    });
    const unknownDecision = runWorkIntegrityCheck(undecided.ws);
    expect(unknownDecision.violations.length).toBeGreaterThan(0);
    expect(unknownDecision.violations.join('\n')).toContain('does not appear in TASKBOARD.md');

    // 7. A GitHub pull-request merge commit is platform-generated and out of scope; a hand-made
    //    merge commit is authored and must still comply.
    const mergeRepo = (mergeMessage: string): string => {
      const ws = makeTempWorkspace();
      writeFileSync(
        join(ws, 'TASKBOARD.md'),
        '## \u00a7Decisions\n| DEC-007 | 2026-11-25 | s-commit enforcement boundary | ratified | \u2014 | Y |\n',
      );
      const run = (args: string[]) => spawnSync('git', args, { cwd: ws, encoding: 'utf8' });
      expect(run(['init', '-q']).status).toBe(0);
      const commit = (subject: string) =>
        run([
          '-c',
          'user.email=gate@test.local',
          '-c',
          'user.name=Gate Test',
          'commit',
          '--allow-empty',
          '-m',
          subject,
          '-m',
          'WI-0005C evidence',
        ]);
      expect(commit('chore(integrity): enforce the work-integrity codex').status).toBe(0);
      const boundary = run(['rev-parse', 'HEAD']).stdout.trim();
      expect(run(['checkout', '-q', '-b', 'topic']).status).toBe(0);
      expect(commit('feat(spine): add a topic branch').status).toBe(0);
      expect(run(['checkout', '-q', '-']).status).toBe(0);
      expect(
        run([
          '-c',
          'user.email=gate@test.local',
          '-c',
          'user.name=Gate Test',
          'merge',
          '--no-ff',
          '-q',
          '-m',
          mergeMessage,
          'topic',
        ]).status,
      ).toBe(0);
      mkdirSync(join(ws, 'scripts'), { recursive: true });
      writeFileSync(
        join(ws, 'scripts', 'commit-baseline.json'),
        JSON.stringify({ decision: 'DEC-007', enforcedFrom: boundary, note: BOUNDARY_REASON }),
      );
      return ws;
    };
    expect(runWorkIntegrityCheck(mergeRepo('Merge pull request #7 from owner/topic')).violations).toEqual([]);
    // GitHub's PR check run checks out a synthetic `Merge <sha> into <sha>` commit; it is
    // platform-generated in exactly the same way as the `Merge pull request #N` commit.
    expect(
      runWorkIntegrityCheck(mergeRepo(`Merge ${'a'.repeat(40)} into ${'b'.repeat(40)}`)).violations,
    ).toEqual([]);

    const authoredMerge = runWorkIntegrityCheck(mergeRepo('Merge branch topic'));
    expect(authoredMerge.violations.length).toBeGreaterThan(0);
    expect(authoredMerge.violations.join('\n')).toContain('commit subject must follow conventional format');

    // 8. In a repository whose entire history is compliant, no baseline is needed and the gate is green.
    const cleanWs = makeTempWorkspace();
    writeFileSync(join(cleanWs, 'TASKBOARD.md'), '## \u00a7Decisions\n| DEC-007 | 2026-11-25 | s-commit enforcement boundary | ratified | \u2014 | Y |\n');
    const cleanGit = (args: string[]) => {
      const res = spawnSync('git', args, { cwd: cleanWs, encoding: 'utf8' });
      expect(res.status).toBe(0);
    };
    cleanGit(['init', '-q']);
    cleanGit(['-c', 'user.email=gate@test.local', '-c', 'user.name=Gate Test', 'commit', '--allow-empty', '-m', 'feat(spine): add persistence', '-m', 'WI-0012 evidence']);
    const cleanHistory = runWorkIntegrityCheck(cleanWs);
    expect(cleanHistory.violations).toEqual([]);

    // 9. Explicit exemptCommits only exempt the named ancestor SHA with a decided DEC-### and rationale;
    //    unlisted violating commits, undecided DECs, short reasons, duplicate SHAs, and non-ancestors still fail.
    const exRepo = repo([
      { subject: 'chore(integrity): enforce the work-integrity codex', body: 'WI-0005C evidence' },
      { subject: 'feat: published commit without scope' },
      { subject: 'feat(gates): subsequent compliant commit', body: 'WI-0044 evidence' },
    ]);
    writeFileSync(
      join(exRepo.ws, 'TASKBOARD.md'),
      '## \u00a7Decisions\n| DEC-007 | 2026-11-25 | boundary | ratified | \u2014 | Y |\n| DEC-021 | 2026-11-26 | exempt published commits | ratified | \u2014 | Y |\n',
    );
    writeBaseline(exRepo.ws, {
      decision: 'DEC-007',
      enforcedFrom: exRepo.hashes[0],
      note: BOUNDARY_REASON,
      exemptCommits: [
        {
          sha: exRepo.hashes[1],
          decision: 'DEC-021',
          reason: 'Published commit on main predates DEC-021 repair and cannot be rewritten.',
        },
      ],
    });
    expect(runWorkIntegrityCheck(exRepo.ws).violations).toEqual([]);

    // Unlisted violating commit after an exempted commit still fails S-COMMIT.
    const exDirty = repo([
      { subject: 'chore(integrity): enforce the work-integrity codex', body: 'WI-0005C evidence' },
      { subject: 'feat: published commit without scope' },
      { subject: 'feat: unlisted bad commit' },
    ]);
    writeFileSync(
      join(exDirty.ws, 'TASKBOARD.md'),
      '## \u00a7Decisions\n| DEC-007 | 2026-11-25 | boundary | ratified | \u2014 | Y |\n| DEC-021 | 2026-11-26 | exempt published commits | ratified | \u2014 | Y |\n',
    );
    writeBaseline(exDirty.ws, {
      decision: 'DEC-007',
      enforcedFrom: exDirty.hashes[0],
      note: BOUNDARY_REASON,
      exemptCommits: [
        {
          sha: exDirty.hashes[1],
          decision: 'DEC-021',
          reason: 'Published commit on main predates DEC-021 repair and cannot be rewritten.',
        },
      ],
    });
    const unlistedRed = runWorkIntegrityCheck(exDirty.ws);
    expect(unlistedRed.violations.length).toBeGreaterThan(0);
    const badHash = exDirty.hashes[2] ?? '';
    expect(badHash.length).toBe(40);
    expect(unlistedRed.violations.join('\n')).toContain(badHash.slice(0, 7));

    // Bad exemptCommits metadata (unknown DEC, non-ancestor SHA, short reason) fails closed.
    writeBaseline(exRepo.ws, {
      decision: 'DEC-007',
      enforcedFrom: exRepo.hashes[0],
      note: BOUNDARY_REASON,
      exemptCommits: [
        {
          sha: exRepo.hashes[1],
          decision: 'DEC-999',
          reason: 'Published commit on main predates DEC-021 repair and cannot be rewritten.',
        },
      ],
    });
    expect(runWorkIntegrityCheck(exRepo.ws).violations.join('\n')).toContain('DEC-999');

    writeBaseline(exRepo.ws, {
      decision: 'DEC-007',
      enforcedFrom: exRepo.hashes[0],
      note: BOUNDARY_REASON,
      exemptCommits: [
        {
          sha: 'e'.repeat(40),
          decision: 'DEC-021',
          reason: 'Published commit on main predates DEC-021 repair and cannot be rewritten.',
        },
      ],
    });
    expect(runWorkIntegrityCheck(exRepo.ws).violations.join('\n')).toContain('is not an ancestor of HEAD');

    writeBaseline(exRepo.ws, {
      decision: 'DEC-007',
      enforcedFrom: exRepo.hashes[0],
      note: BOUNDARY_REASON,
      exemptCommits: [
        {
          sha: exRepo.hashes[1],
          decision: 'DEC-021',
          reason: 'too short',
        },
      ],
    });
    expect(runWorkIntegrityCheck(exRepo.ws).violations.join('\n')).toContain('must record a rationale');
  });

  it.concurrent('INT1-INT13 work-integrity fails on TODO placeholder, dead button, empty catch, console.(log|error|warn|debug), assertionless test, cut-line breach, or missing attestation', async () => {
    await withTempWorkspace(async (ws) => {
      mkdirSync(join(ws, 'src', 'pages'), { recursive: true });
      mkdirSync(join(ws, 'server'), { recursive: true });
      writeFileSync(join(ws, 'src', 'pages', 'AIChatPage.tsx'), 'export default function AIChatPage() { return null; }\n');

      // Construct tokens dynamically so our test file stays clean
      const todoWord = 'TO' + 'DO';
      const consoleLog = 'console.' + 'log("leak")';
      const consoleErr = 'console.' + 'error("secret leak")';
      const consoleWarn = 'console.' + 'warn("test leak")';
      const emptyCatch = 'try { JSON.parse("{}"); } catch {}';
      const deadBtn = 'export function Btn() { return <button>Dead</button>; }';
      writeFileSync(
        join(ws, 'src', 'Bad.tsx'),
        `// ${todoWord}: finish\n${consoleLog};\n${emptyCatch}\n${deadBtn}\n`,
      );
      writeFileSync(join(ws, 'server', 'leak.ts'), `export function leak() { ${consoleErr}; }\n`);

      const testCall = 'i' + 't';
      writeFileSync(
        join(ws, 'src', 'bad.test.ts'),
        `${testCall}('asserts nothing', () => { ${consoleWarn}; const x = 1 + 1; void x; });\n`,
      );
      writeFileSync(
        join(ws, 'TASKBOARD.md'),
        '## §Work Items\n| WI-9999 | M0 | x | — | §1 | 1. ok [x] | x | x | Y | VERIFIED | verified output tail here |\n## §Attestations\n',
      );

      const red = await runGateAsync('scripts/work-integrity.mjs', ws);
      expect(red.status).toBe(1);
      expect(red.stderr).toContain('S-PLACEHOLDER');
      expect(red.stderr).toContain('S-DEBUG src/Bad.tsx:2 banned `console.log` in product code');
      expect(red.stderr).toContain('S-DEBUG server/leak.ts:1 banned `console.error` in product code');
      expect(red.stderr).toContain('S-DEBUG src/bad.test.ts:1 banned `console.warn` in test file');
      expect(red.stderr).toContain('S-SWALLOW');
      expect(red.stderr).toContain('S-DEAD-CONTROL');
      expect(red.stderr).toContain('S-TEST-INTEGRITY');
      expect(red.stderr).toContain('S-CUTLINE');
      expect(red.stderr).toContain('INT1: WI-9999');

      // Clean synthetic workspace passes in-process
      await withTempWorkspace((cleanWs) => {
        mkdirSync(join(cleanWs, 'core'), { recursive: true });
        writeFileSync(join(cleanWs, 'core', 'clean.ts'), 'export const ok = 1;\n');
        writeFileSync(join(cleanWs, 'TASKBOARD.md'), '## §Work Items\n## §Attestations\n');
        expect(runWorkIntegrityCheck(cleanWs).violations).toEqual([]);
      });
    });
  });

  it.concurrent('WI-0043 DOC2 docs-sync gate passes on repo and fails red on drifted user guide; TMP1 verifies timestamptz-only migrations', async () => {
    await withTempWorkspace(async (ws) => {
      const cleanDocs = checkOrWriteUserGuide(process.cwd(), 'check');
      expect(cleanDocs.ok).toBe(true);
      expect(cleanDocs.drifts).toEqual([]);

      cpSync(join(process.cwd(), 'SPEC.md'), join(ws, 'SPEC.md'));
      checkOrWriteUserGuide(ws, 'write');
      expect(checkOrWriteUserGuide(ws, 'check').ok).toBe(true);

      writeFileSync(join(ws, 'docs', 'user-guide', 'README.md'), '# Drifted manually\n');
      const redDocs = await runGateAsync('scripts/generate-docs.mjs', ws);
      expect(redDocs.status).toBe(1);
      expect(redDocs.stderr).toContain('DOCS-SYNC GATE FAILED');

      // TMP1: all SQL migrations must use timestamptz and never WITHOUT TIME ZONE / LOCALTIME / LOCALTIMESTAMP
      const migrationFiles = readdirSync(join(process.cwd(), 'db', 'migrations')).filter((f) =>
        f.endsWith('.sql'),
      );
      expect(migrationFiles.length).toBeGreaterThanOrEqual(4);
      for (const mf of migrationFiles) {
        const sql = readFileSync(join(process.cwd(), 'db', 'migrations', mf), 'utf8');
        expect(/\bwithout\s+time\s+zone\b/i.test(sql)).toBe(false);
        expect(/\blocaltime(?:stamp)?\b/i.test(sql)).toBe(false);
        expect(/\btimestamp\b(?!tz)/i.test(sql)).toBe(false);
      }
    });
  });

  it.concurrent('DEC-027/DEC-047/DEC-048/DEC-049 K3 work-plan generator is byte-deterministic across 60 gates and 14 waves and fails red on manual drift', async () => {
    await withTempWorkspace(async (ws) => {
      const cleanPlan = checkOrWriteWorkPlan(process.cwd(), 'check');
      expect(cleanPlan.ok).toBe(true);
      expect(cleanPlan.gateCount).toBe(60);
      expect(cleanPlan.waveCount).toBe(14);
      expect(cleanPlan.itemCount).toBeGreaterThanOrEqual(191);
      expect(cleanPlan.drifts).toEqual([]);

      mkdirSync(join(ws, 'docs'), { recursive: true });
      cpSync(join(process.cwd(), 'docs', 'SCOPE_REGISTER.md'), join(ws, 'docs', 'SCOPE_REGISTER.md'));
      const pass1 = checkOrWriteWorkPlan(ws, 'write');
      const pass2 = checkOrWriteWorkPlan(ws, 'write');
      expect(pass1.digests['docs/WORK_PLAN.md']).toBe(pass2.digests['docs/WORK_PLAN.md']);
      expect(pass1.digests['docs/WORK_PLAN.csv']).toBe(pass2.digests['docs/WORK_PLAN.csv']);
      expect(checkOrWriteWorkPlan(ws, 'check').ok).toBe(true);

      writeFileSync(join(ws, 'docs', 'WORK_PLAN.md'), '# Hand-edited drift\n');
      const redPlan = await runGateAsync('scripts/generate-work-plan.mjs', ws);
      expect(redPlan.status).toBe(1);
      expect(redPlan.stderr).toContain('WORK-PLAN SYNC GATE FAILED');
    });
  });

// Builds a clean minimal continuity workspace with optional git history (SC1-SC8 fixtures).
function buildCleanContinuityWs(opts?: { withGit?: boolean }) {
  const ws = makeTempWorkspace();
  mkdirSync(join(ws, 'docs', 'handover'), { recursive: true });
  const contract =
    '# Contract\nRead SESSION_START.md first. ACK STATE-HASH=<sha256>. docs/CLAIMS.json docs/SESSION_LOG.md MASTER_PROMPT.md\n';
  for (const f of ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md']) {
    writeFileSync(join(ws, f), contract);
  }
  writeFileSync(join(ws, 'TASKBOARD.md'), '# TASKBOARD\n\n## §Work Items\n');
  const body = [
    '# SESSION_START',
    '## STATE',
    'M4 conditional',
    '## VERIFY',
    'green',
    '## RATCHET',
    '45/365/4007/0/0',
    '## CLAIMS',
    'none',
    '## OPEN DECISIONS',
    'DEC-041',
    '## UNMET OWNER/EXTERNAL GATES',
    'WI-0059-OWN',
    '## FORBIDDEN THIS WAVE',
    'scripts/*',
    '## NEXT PACKET',
    'docs/packets/D1.md',
    '',
  ].join('\n');
  const hash = computeSessionStartHash(body);
  writeFileSync(join(ws, 'SESSION_START.md'), `${body}STATE-HASH: ${hash}\n`);
  writeFileSync(join(ws, 'docs', 'CLAIMS.json'), '{}\n');
  writeFileSync(
    join(ws, 'docs', 'handover', 'H-001.md'),
    '# Handover H-001\n\n## DID\nBootstrapped continuity.\n\n## EVIDENCE\nverify green.\n\n## UNFINISHED\nD1-D8 pending.\n\n## EXACT NEXT STEP\nRun docs/packets/D1.md.\n',
  );
  writeFileSync(
    join(ws, 'docs', 'SESSION_LOG.md'),
    [
      '# Session Log',
      '| session_id | account_label | model | start_utc | end_utc | WI claimed | commits | verify result | status transition | handover path | state_hash acked |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
      `| S-001 | A | Gemini 4 Neon | 2026-12-04T20:00:00Z | 2026-12-04T21:00:00Z | DEC-041 | — | PASS | continuity active | docs/handover/H-001.md | ${hash} |`,
      '',
    ].join('\n'),
  );

  if (opts?.withGit) {
    const git = (args: string[]) => {
      const res = spawnSync('git', args, { cwd: ws, encoding: 'utf8' });
      expect(res.status).toBe(0);
      return res.stdout.trim();
    };
    git(['init', '-q']);
    git(['add', '.']);
    git(['-c', 'user.email=neon@test.local', '-c', 'user.name=Neon', 'commit', '-q', '-m', 'docs(continuity): add SESSION_START', '-m', 'WI-D8 bootstrap']);
  }
  return { ws, hash };
}
  it('DEC-041 session-contract gate passes on repo and fires exit 1 on every planted SC1-SC8 violation', () => {

    // Baseline: clean temp workspace and real repo both exit 0
    const clean = buildCleanContinuityWs({ withGit: true });
    expect(runGate('scripts/session-contract.mjs', clean.ws).status).toBe(0);
    expect(runGate('scripts/session-contract.mjs', process.cwd()).status).toBe(0);

    // SC1: Hard size limits (>4KB SESSION_START, >80KB TASKBOARD, >2KB handover, >1KB AGENTS)
    const sizeWs = buildCleanContinuityWs();
    const bigBody = `${readFileSync(join(sizeWs.ws, 'SESSION_START.md'), 'utf8').split('STATE-HASH:')[0]}\n${'x'.repeat(4200)}\n`;
    writeFileSync(join(sizeWs.ws, 'SESSION_START.md'), `${bigBody}STATE-HASH: ${computeSessionStartHash(bigBody)}\n`);
    writeFileSync(join(sizeWs.ws, 'TASKBOARD.md'), 't'.repeat(82000));
    writeFileSync(join(sizeWs.ws, 'docs', 'handover', 'H-001.md'), `## UNFINISHED\nx\n## EXACT NEXT STEP\ny\n${'z'.repeat(2100)}`);
    writeFileSync(join(sizeWs.ws, 'AGENTS.md'), 'a'.repeat(1100));
    const sc1 = runGate('scripts/session-contract.mjs', sizeWs.ws);
    expect(sc1.status).toBe(1);
    expect(sc1.stderr).toContain('SC1_SIZE_BUDGET: SESSION_START.md');
    expect(sc1.stderr).toContain('SC1_SIZE_BUDGET: TASKBOARD.md');
    expect(sc1.stderr).toContain('SC1_SIZE_BUDGET: docs/handover/H-001.md');
    expect(sc1.stderr).toContain('SC1_SIZE_BUDGET: AGENTS.md');

    // SC2: Bogus / mismatched acked STATE-HASH in SESSION_LOG.md
    const hashWs = buildCleanContinuityWs();
    writeFileSync(
      join(hashWs.ws, 'docs', 'SESSION_LOG.md'),
      readFileSync(join(hashWs.ws, 'docs', 'SESSION_LOG.md'), 'utf8').replace(hashWs.hash, '0'.repeat(64)),
    );
    const sc2 = checkSessionContract(hashWs.ws);
    expect(sc2.violations.length).toBeGreaterThan(0);
    expect(sc2.violations.join('\n')).toContain('SC2_STATE_HASH');

    // SC3: Missing handover file OR handover lacking UNFINISHED + EXACT NEXT STEP
    const hoMissingWs = buildCleanContinuityWs();
    rmSync(join(hoMissingWs.ws, 'docs', 'handover', 'H-001.md'));
    const sc3Missing = checkSessionContract(hoMissingWs.ws);
    expect(sc3Missing.violations.length).toBeGreaterThan(0);
    expect(sc3Missing.violations.join('\n')).toContain('SC3_HANDOVER');

    const hoIncompleteWs = buildCleanContinuityWs();
    writeFileSync(join(hoIncompleteWs.ws, 'docs', 'handover', 'H-001.md'), '# H-001\n\n## DID\nStuff.\n');
    const sc3Incomplete = checkSessionContract(hoIncompleteWs.ws);
    expect(sc3Incomplete.violations.length).toBeGreaterThan(0);
    expect(sc3Incomplete.violations.join('\n')).toContain('missing non-empty UNFINISHED');
    expect(sc3Incomplete.violations.join('\n')).toContain('missing non-empty EXACT NEXT STEP');

    // SC4: WI worked without active claim & overlapping unexpired claims on one WI
    const claimWs = buildCleanContinuityWs();
    const now = Date.now();
    const t0 = new Date(now - 60_000).toISOString();
    const t1 = new Date(now + 3_600_000).toISOString();
    const noClaimRes = checkSessionContract(claimWs.ws, { activeWi: 'WI-D1', nowMs: now });
    expect(noClaimRes.violations.join('\n')).toContain('SC4_CLAIMS: WI WI-D1 worked without an active unexpired claim');

    writeFileSync(
      join(claimWs.ws, 'docs', 'CLAIMS.json'),
      JSON.stringify({
        'WI-D1': [
          { session_id: 'S-002', account: 'A', model: 'Flash-Lite', claimed_at: t0, expires_at: t1 },
          { session_id: 'S-003', account: 'B', model: 'Flash-Lite', claimed_at: t0, expires_at: t1 },
        ],
      }),
    );
    const overlapRes = checkSessionContract(claimWs.ws);
    expect(overlapRes.violations.length).toBeGreaterThan(0);
    expect(overlapRes.violations.join('\n')).toContain('SC4_CLAIMS: Overlapping unexpired leases on WI-D1');

    // SC5 & SC6: Feature commit missing WI id and missing SESSION_LOG row
    const gitWs = buildCleanContinuityWs({ withGit: true });
    mkdirSync(join(gitWs.ws, 'core'), { recursive: true });
    writeFileSync(join(gitWs.ws, 'core', 'feature.ts'), 'export const x = 1;\n');
    spawnSync('git', ['add', 'core/feature.ts'], { cwd: gitWs.ws });
    spawnSync(
      'git',
      ['-c', 'user.email=exec@test.local', '-c', 'user.name=Exec', 'commit', '-q', '-m', 'feat(core): stray edit without id'],
      { cwd: gitWs.ws },
    );
    const sc56 = checkSessionContract(gitWs.ws);
    expect(sc56.violations.length).toBeGreaterThan(0);
    expect(sc56.violations.join('\n')).toContain('SC5_COMMIT_WI');
    expect(sc56.violations.join('\n')).toContain('SC6_COMMIT_SESSION_LOG');

    // SC7: Executor diff touching a FORBIDDEN file (CLI flag + git commit check)
    const forbWs = buildCleanContinuityWs({ withGit: true });
    const sc7Flag = checkSessionContract(forbWs.ws, {
      role: 'executor',
      changedFiles: ['scripts/verify.mjs', 'SESSION_START.md'],
    });
    expect(sc7Flag.violations.join('\n')).toContain('SC7_EXECUTOR_FORBIDDEN: Executor diff touches forbidden file "scripts/verify.mjs"');
    expect(sc7Flag.violations.join('\n')).toContain('SC7_EXECUTOR_FORBIDDEN: Executor diff touches forbidden file "SESSION_START.md"');

    mkdirSync(join(forbWs.ws, 'scripts'), { recursive: true });
    writeFileSync(join(forbWs.ws, 'scripts', 'tautology.mjs'), '// tampered\n');
    spawnSync('git', ['add', 'scripts/tautology.mjs'], { cwd: forbWs.ws });
    spawnSync(
      'git',
      ['-c', 'user.email=exec@test.local', '-c', 'user.name=Exec', 'commit', '-q', '-m', 'fix(gates): weaken check', '-m', 'WI-D1'],
      { cwd: forbWs.ws },
    );
    const badSha = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: forbWs.ws, encoding: 'utf8' }).stdout.trim();
    writeFileSync(
      join(forbWs.ws, 'docs', 'SESSION_LOG.md'),
      `${readFileSync(join(forbWs.ws, 'docs', 'SESSION_LOG.md'), 'utf8')}| S-002 | B | Gemini 3.5 Flash-Lite | 2026-12-04T21:10:00Z | 2026-12-04T21:20:00Z | WI-D1 | ${badSha} | PASS | IN_PROGRESS | docs/handover/H-001.md | ${forbWs.hash} |\n`,
    );
    const sc7Git = checkSessionContract(forbWs.ws);
    expect(sc7Git.violations.length).toBeGreaterThan(0);
    expect(sc7Git.violations.join('\n')).toContain('SC7_EXECUTOR_FORBIDDEN');

    // SC8: Status VERIFIED without a Neon audit record (in SESSION_LOG and in TASKBOARD)
    const auditWs = buildCleanContinuityWs();
    writeFileSync(
      join(auditWs.ws, 'docs', 'SESSION_LOG.md'),
      `${readFileSync(join(auditWs.ws, 'docs', 'SESSION_LOG.md'), 'utf8')}| S-002 | B | Gemini 3.5 Flash-Lite | 2026-12-04T21:10:00Z | 2026-12-04T21:20:00Z | WI-D1 | — | PASS | IN_PROGRESS -> VERIFIED | docs/handover/H-001.md | ${auditWs.hash} |\n`,
    );
    writeFileSync(
      join(auditWs.ws, 'TASKBOARD.md'),
      '# TASKBOARD\n\n## §Work Items\n| WI-D1 | Repair | x | — | §1 | 1. ok [x] | x | x | Y | VERIFIED | evidence here |\n',
    );
    const sc8 = checkSessionContract(auditWs.ws);
    expect(sc8.violations.length).toBeGreaterThan(0);
    expect(sc8.violations.join('\n')).toContain('SC8_NEON_AUDIT: Session S-002');
    expect(sc8.violations.join('\n')).toContain('SC8_NEON_AUDIT: TASKBOARD.md marks WI-D1 as VERIFIED without a Neon audit record');
  });

  it('SC6 attributes a commit to the row that records its SHA before any WI-id fallback', () => {
    const { ws, hash } = buildCleanContinuityWs({ withGit: true });
    const git = (args: string[]) => {
      const res = spawnSync('git', args, { cwd: ws, encoding: 'utf8' });
      expect(res.status).toBe(0);
      return res.stdout.trim();
    };
    const logPath = join(ws, 'docs', 'SESSION_LOG.md');
    const executorRow = `| S-002 | B | Gemini 3.5 Flash-Lite | 2026-12-04T21:10:00Z | 2026-12-04T21:20:00Z | WI-D7 | — | PASS | IN_PROGRESS | docs/handover/H-001.md | ${hash} |\n`;
    const neonRow = (sha: string) =>
      `| S-003 | A | Gemini 4 Neon | 2026-12-05T21:10:00Z | 2026-12-05T21:20:00Z | WI-D7 | ${sha} | PASS | IN_PROGRESS | docs/handover/H-001.md | ${hash} |\n`;

    mkdirSync(join(ws, 'scripts'), { recursive: true });
    writeFileSync(join(ws, 'scripts', 'ratchet.json'), '{}\n');
    git(['add', 'scripts/ratchet.json']);
    git([
      '-c',
      'user.email=owner@test.local',
      '-c',
      'user.name=Owner',
      'commit',
      '-q',
      '-m',
      'chore(gates): refresh ratchet',
      '-m',
      'WI-D7',
    ]);
    const sha = git(['rev-parse', '--short=7', 'HEAD']);
    const baseLog = readFileSync(logPath, 'utf8');

    // An earlier executor row claims the same WI but never recorded this SHA; a later Neon row does.
    writeFileSync(logPath, `${baseLog}${executorRow}${neonRow(sha)}`);
    const attributed = checkSessionContract(ws).violations.join('\n');
    expect(attributed).not.toContain('SC7_EXECUTOR_FORBIDDEN');
    expect(attributed).not.toContain('SC6_COMMIT_SESSION_LOG');

    // Without the SHA anywhere, the WI fallback still attributes the commit to the executor row.
    writeFileSync(logPath, `${baseLog}${executorRow}`);
    expect(checkSessionContract(ws).violations.join('\n')).toContain('SC7_EXECUTOR_FORBIDDEN');
  });

  it('DEC-050 session-contract re-baseline grandfathers pre-boundary commits and still fails post-boundary ones', () => {
    const { ws } = buildCleanContinuityWs({ withGit: true });
    const git = (args: string[]) => {
      const res = spawnSync('git', args, { cwd: ws, encoding: 'utf8' });
      expect(res.status).toBe(0);
      return res.stdout.trim();
    };

    // Pre-boundary feature commit without a WI id or SESSION_LOG row (published history).
    mkdirSync(join(ws, 'core'), { recursive: true });
    writeFileSync(join(ws, 'core', 'legacy.ts'), 'export const legacy = 1;\n');
    git(['add', 'core/legacy.ts']);
    git([
      '-c',
      'user.email=legacy@test.local',
      '-c',
      'user.name=Legacy',
      'commit',
      '-q',
      '-m',
      'feat(core): legacy work without id',
    ]);
    const boundary = git(['rev-parse', 'HEAD']);

    // Without a baseline the gate fails on the legacy commit.
    expect(checkSessionContract(ws).violations.join('\n')).toContain('SC5_COMMIT_WI');

    // Owner-decided re-baseline: the legacy commit becomes grandfathered.
    mkdirSync(join(ws, 'scripts'), { recursive: true });
    const writeBaseline = (value: unknown) =>
      writeFileSync(join(ws, 'scripts', 'commit-baseline.json'), JSON.stringify(value));
    writeBaseline({
      decision: 'DEC-050',
      enforcedFrom: boundary,
      sessionContractEnforcedFrom: boundary,
      note: 're-baselined at the first compliant commit after the audit HEAD',
    });
    expect(checkSessionContract(ws).violations).toEqual([]);

    // A new violating commit after the boundary still fails SC5 and SC6.
    writeFileSync(join(ws, 'core', 'stray.ts'), 'export const stray = 2;\n');
    git(['add', 'core/stray.ts']);
    git([
      '-c',
      'user.email=exec@test.local',
      '-c',
      'user.name=Exec',
      'commit',
      '-q',
      '-m',
      'feat(core): stray edit without id',
    ]);
    const after = checkSessionContract(ws).violations.join('\n');
    expect(after).toContain('SC5_COMMIT_WI');
    expect(after).toContain('SC6_COMMIT_SESSION_LOG');
    expect(after).not.toContain('legacy work without id');

    // --all-commits still audits the entire history.
    const all = checkSessionContract(ws, { allCommits: true }).violations.join('\n');
    expect(all).toContain('legacy work without id');

    // Malformed and non-ancestor boundaries fail closed.
    writeBaseline({ decision: 'DEC-050', sessionContractEnforcedFrom: 'abc', note: 'x'.repeat(30) });
    expect(checkSessionContract(ws).violations.join('\n')).toContain(
      'sessionContractEnforcedFrom must be a full 40-character',
    );
    writeBaseline({ decision: 'DEC-050', sessionContractEnforcedFrom: 'a'.repeat(40), note: 'x'.repeat(30) });
    expect(checkSessionContract(ws).violations.join('\n')).toContain('is not an ancestor of HEAD');
  });
});



