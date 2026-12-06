#!/usr/bin/env node
/**
 * Fast Pre-Flight Verification Runner (`npm run verify:fast`)
 * ADR-0005 / DEC-027 / MASTER_PROMPT §14.5:
 *
 * Runs < 15s static gates + typecheck + pure `/core` & `/shared` unit tests
 * during active slice iteration, BEFORE running full 16-gate `npm run verify`.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const BUDGET_MS = 20_000;
const IS_WIN = process.platform === 'win32';
const binPath = (name) => join(process.cwd(), 'node_modules', '.bin', IS_WIN ? `${name}.cmd` : name);

const STATIC_STEPS = [
  { id: 'core-purity', cmd: 'node', args: ['scripts/core-purity.mjs'] },
  { id: 'money-ast', cmd: 'node', args: ['scripts/money-ast.mjs'] },
  { id: 'tautology', cmd: 'node', args: ['scripts/tautology.mjs'] },
  { id: 'fabrication', cmd: 'node', args: ['scripts/fabrication.mjs'] },
  { id: 'readme-claims', cmd: 'node', args: ['scripts/readme-claims.mjs'] },
  { id: 'constitution', cmd: 'node', args: ['scripts/constitution-check.mjs'] },
  { id: 'licenses', cmd: 'node', args: ['scripts/license-check.mjs'] },
  { id: 'work-integrity', cmd: 'node', args: ['scripts/work-integrity.mjs'] },
  { id: 'session-contract', cmd: 'node', args: ['scripts/session-contract.mjs'] },
  { id: 'no-native-deps', cmd: 'node', args: ['scripts/no-native-deps.mjs'] },
  { id: 'schema-scope', cmd: 'node', args: ['scripts/schema-scope.mjs'] },
  { id: 'docs-sync', cmd: 'node', args: ['scripts/generate-docs.mjs', '--check'] },
  { id: 'plan-check', cmd: 'node', args: ['scripts/generate-work-plan.mjs', '--check'] },
];

const startedAt = Date.now();
const cleanEnv = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? process.env.USERPROFILE ?? '/home/user',
  NODE_ENV: 'test',
  CI: 'true',
  ...(IS_WIN
    ? {
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
        PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
        TEMP: process.env.TEMP ?? '',
        TMP: process.env.TMP ?? '',
        USERPROFILE: process.env.USERPROFILE ?? '',
      }
    : {}),
};

function runStepAsync(step) {
  return new Promise((resolve) => {
    const stepStart = Date.now();
    const child = spawn(step.cmd, step.args, {
      cwd: process.cwd(),
      env: cleanEnv,
      shell: IS_WIN && step.cmd.endsWith('.cmd'),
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
      resolve({
        id: step.id,
        ok: code === 0,
        exitCode: code ?? 1,
        durationMs: Date.now() - stepStart,
        stdout,
        stderr,
      });
    });
  });
}

function printResult(res) {
  const mark = res.ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${res.id.padEnd(16)} (${res.durationMs}ms)`);
  if (!res.ok) {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
  }
}

// Run core/shared unit tests cleanly first so micro-benchmarks (<50ms in money.test.ts)
// never contend with tsc --noEmit or TS AST scanners on <4 vCPU hosts.
const fastVitestRes = await runStepAsync({
  id: 'vitest:fast',
  cmd: binPath('vitest'),
  args: ['run', 'core', 'shared'],
});

const staticPromise = (async () => {
  const out = [];
  for (const step of STATIC_STEPS) {
    const res = await runStepAsync(step);
    out.push(res);
    if (!res.ok) break;
  }
  return out;
})();

const typecheckPromise = runStepAsync({
  id: 'typecheck',
  cmd: binPath('tsc'),
  args: ['--noEmit'],
});

const [typecheckRes, staticResults] = await Promise.all([
  typecheckPromise,
  staticPromise,
]);

const ordered = [fastVitestRes, typecheckRes, ...staticResults];
let failed = false;
for (const res of ordered) {
  printResult(res);
  if (!res.ok) {
    failed = true;
    break;
  }
}

const totalMs = Date.now() - startedAt;
if (failed) {
  console.error(`\nVERIFY:FAST FAILED after ${totalMs}ms — STOP-THE-LINE (§8.7).`);
  process.exit(1);
}
if (totalMs > BUDGET_MS) {
  console.warn(`VERIFY:FAST WATCH: ${totalMs}ms exceeded ${BUDGET_MS}ms soft target.`);
}
console.log(`\nVERIFY:FAST GREEN: ${ordered.length}/${ordered.length} fast checks passed in ${totalMs}ms (zero secrets; run \`npm run verify\` for full 17-gate proof).`);
