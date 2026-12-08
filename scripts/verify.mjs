#!/usr/bin/env node
/**
 * Master Sandbox Verification Runner (`npm run verify`)
 * MASTER_PROMPT §3.6, §3.8, §8.7, §10.1.
 *
 * Runs every sandbox gate with zero external secrets and zero network credentials,
 * enforcing STOP-THE-LINE on any failure and asserting total elapsed time < 60s.
 */
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { checkCorePurity } from './core-purity.mjs';
import { runMoneyAstScan } from './money-ast.mjs';
import { scanTautologicalTests } from './tautology.mjs';
import { runFabricationScan } from './fabrication.mjs';
import { runWorkIntegrityCheck } from './work-integrity.mjs';
import { checkSessionContract } from './session-contract.mjs';

const BUDGET_MS = 60_000;
const IS_WIN = process.platform === 'win32';
const binPath = (name) => join(process.cwd(), 'node_modules', '.bin', IS_WIN ? `${name}.cmd` : name);

const IN_PROCESS_GATES = [
  { id: 'core-purity', fn: () => checkCorePurity(process.cwd()).violations },
  { id: 'money-ast', fn: () => runMoneyAstScan(process.cwd()).violations },
  { id: 'tautology', fn: () => scanTautologicalTests(process.cwd()).violations },
  { id: 'fabrication', fn: () => runFabricationScan(process.cwd()).violations },
  { id: 'work-integrity', fn: () => runWorkIntegrityCheck(process.cwd()).violations },
  { id: 'session-contract', fn: () => checkSessionContract(process.cwd()).violations },
];

const STATIC_CLI_STEPS = [
  { id: 'readme-claims', cmd: 'node', args: ['scripts/readme-claims.mjs'] },
  { id: 'constitution', cmd: 'node', args: ['scripts/constitution-check.mjs'] },
  { id: 'licenses', cmd: 'node', args: ['scripts/license-check.mjs'] },
  { id: 'no-native-deps', cmd: 'node', args: ['scripts/no-native-deps.mjs'] },
  { id: 'schema-scope', cmd: 'node', args: ['scripts/schema-scope.mjs'] },
];

const STATIC_ORDER = [
  'core-purity',
  'money-ast',
  'tautology',
  'fabrication',
  'readme-claims',
  'constitution',
  'licenses',
  'work-integrity',
  'session-contract',
  'no-native-deps',
  'schema-scope',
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
      env: step.extraEnv ? { ...cleanEnv, ...step.extraEnv } : cleanEnv,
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

function runInProcessGate(gate) {
  const stepStart = Date.now();
  try {
    const violations = gate.fn();
    const ok = violations.length === 0;
    return {
      id: gate.id,
      ok,
      exitCode: ok ? 0 : 1,
      durationMs: Date.now() - stepStart,
      stdout: '',
      stderr: ok ? '' : `${gate.id.toUpperCase()} FAILED (${violations.length} violation(s)):\n${violations.map((v) => `  ✗ ${v}`).join('\n')}\n`,
    };
  } catch (err) {
    return {
      id: gate.id,
      ok: false,
      exitCode: 1,
      durationMs: Date.now() - stepStart,
      stdout: '',
      stderr: `${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    };
  }
}

function printResult(res) {
  const mark = res.ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${res.id.padEnd(16)} (${res.durationMs}ms)`);
  if (!res.ok) {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
  }
}

const emptyTarballPath = join(tmpdir(), `onefpa-pglite-empty-${process.pid}.tar`);
const migratedTarballPath = join(tmpdir(), `onefpa-pglite-migrated-${process.pid}.tar`);
const summary = [];
let failed = false;

try {
  // Phase 1: run build+bundle-size+secret-scan, typecheck, schema-parity (dumping PGLite tarballs), and static gates.
  const buildPromise = (async () => {
    const out = [];
    for (const step of POST_TEST_STEPS) {
      const res = await runStepAsync(step);
      out.push(res);
      if (!res.ok) break;
    }
    return out;
  })();

  const typecheckPromise = runStepAsync({ id: 'typecheck', cmd: binPath('tsc'), args: ['--noEmit'] });
  const schemaParityPromise = runStepAsync({
    id: 'schema-parity',
    cmd: binPath('tsx'),
    args: ['scripts/schema-parity.ts'],
    extraEnv: {
      ONEFPA_DUMP_EMPTY_TARBALL: emptyTarballPath,
      ONEFPA_DUMP_MIGRATED_TARBALL: migratedTarballPath,
    },
  });

  const staticPromise = (async () => {
    const byId = new Map();
    // Yield once so child processes spawn immediately before synchronous AST scans run on this thread.
    await new Promise((r) => setImmediate(r));
    for (const gate of IN_PROCESS_GATES) {
      byId.set(gate.id, runInProcessGate(gate));
      await new Promise((r) => setImmediate(r));
    }
    for (const step of STATIC_CLI_STEPS) {
      byId.set(step.id, await runStepAsync(step));
    }
    return STATIC_ORDER.map((id) => byId.get(id));
  })();

  const [buildChainResults, typecheckRes, schemaParityRes, staticResults] = await Promise.all([
    buildPromise,
    typecheckPromise,
    schemaParityPromise,
    staticPromise,
  ]);

  const phase1Failed =
    buildChainResults.some((r) => !r.ok) ||
    !schemaParityRes.ok ||
    !typecheckRes.ok ||
    staticResults.some((r) => !r.ok);

  // Phase 2: Vitest runs solo with 100% of all 4 CPU cores (reusing Phase 1 PGLite tarballs).
  const vitestExtraEnv = {};
  if (existsSync(emptyTarballPath)) {
    vitestExtraEnv.ONEFPA_PGLITE_EMPTY_TARBALL = emptyTarballPath;
  }
  if (existsSync(migratedTarballPath)) {
    vitestExtraEnv.ONEFPA_PGLITE_MIGRATED_TARBALL = migratedTarballPath;
  }

  const vitestRes = phase1Failed
    ? { id: 'vitest', ok: true, exitCode: 0, durationMs: 0, stdout: '', stderr: '' }
    : await runStepAsync({
        id: 'vitest',
        cmd: binPath('vitest'),
        args: ['run'],
        extraEnv: Object.keys(vitestExtraEnv).length > 0 ? vitestExtraEnv : undefined,
      });

  const allOrdered = [
    ...staticResults,
    schemaParityRes,
    ...buildChainResults,
    typecheckRes,
    vitestRes,
  ];
  for (const res of allOrdered) {
    summary.push(res);
    printResult(res);
    if (!res.ok) {
      failed = true;
      break;
    }
  }
} finally {
  rmSync(emptyTarballPath, { force: true });
  rmSync(`${emptyTarballPath}.tmp`, { force: true });
  rmSync(migratedTarballPath, { force: true });
  rmSync(`${migratedTarballPath}.tmp`, { force: true });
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
