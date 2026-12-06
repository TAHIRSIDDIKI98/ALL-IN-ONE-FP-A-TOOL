#!/usr/bin/env node
/**
 * Master Sandbox Verification Runner (`npm run verify`)
 * MASTER_PROMPT §3.6, §3.8, §8.7, §10.1.
 *
 * Runs every sandbox gate with zero external secrets and zero network credentials,
 * enforcing STOP-THE-LINE on any failure and asserting total elapsed time < 60s.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const BUDGET_MS = 60_000;
const IS_WIN = process.platform === 'win32';
const binPath = (name) => join(process.cwd(), 'node_modules', '.bin', IS_WIN ? `${name}.cmd` : name);

const STATIC_READONLY_STEPS = [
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
];

const POST_TEST_STEPS = [
  { id: 'build', cmd: binPath('vite'), args: ['build'] },
  { id: 'bundle-size', cmd: 'node', args: ['scripts/bundle-size.mjs'] },
  { id: 'secret-scan', cmd: 'node', args: ['scripts/secret-scan.mjs'] },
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

const summary = [];
let failed = false;

// Phase 1: run read-only static AST checks, schema-parity, build -> bundle-size -> secret-scan
// before Vitest starts so dist/ is quiescent, while launching typecheck from t=0 so it overlaps cleanly.
const typecheckPromise = runStepAsync({
  id: 'typecheck',
  cmd: binPath('tsc'),
  args: ['--noEmit'],
});

const [schemaParityRes, staticResults, buildChainResults] = await Promise.all([
  runStepAsync({ id: 'schema-parity', cmd: binPath('tsx'), args: ['scripts/schema-parity.ts'] }),
  Promise.all(STATIC_READONLY_STEPS.map(runStepAsync)),
  (async () => {
    const out = [];
    for (const step of POST_TEST_STEPS) {
      const res = await runStepAsync(step);
      out.push(res);
      if (!res.ok) break;
    }
    return out;
  })(),
]);

const phase1Ordered = [...staticResults, schemaParityRes, ...buildChainResults];
for (const res of phase1Ordered) {
  summary.push(res);
  printResult(res);
  if (!res.ok) {
    failed = true;
    break;
  }
}

// Phase 2: Vitest starts immediately once dist/ is built & quiescent; collect typecheck cleanly alongside it.
if (!failed) {
  const [typecheckRes, vitestRes] = await Promise.all([
    typecheckPromise,
    runStepAsync({ id: 'vitest', cmd: binPath('vitest'), args: ['run'] }),
  ]);
  for (const res of [typecheckRes, vitestRes]) {
    summary.push(res);
    printResult(res);
    if (!res.ok) {
      failed = true;
      break;
    }
  }
} else {
  const typecheckRes = await typecheckPromise;
  summary.push(typecheckRes);
  printResult(typecheckRes);
}

const totalMs = Date.now() - startedAt;
if (!failed && totalMs > BUDGET_MS) {
  console.error(`VERIFY BUDGET EXCEEDED: ${totalMs}ms > ${BUDGET_MS}ms (§3.8)`);
  process.exit(1);
}

if (failed) {
  console.error(`\nVERIFY FAILED after ${totalMs}ms — STOP-THE-LINE (§8.7).`);
  process.exit(1);
}

console.log(`\nVERIFY GREEN: ${summary.length}/17 gates passed in ${totalMs}ms (<60000ms budget, 0 secrets).`);
