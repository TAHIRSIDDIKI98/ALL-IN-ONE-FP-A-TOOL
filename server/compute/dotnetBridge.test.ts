import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BridgeInvalidResponseError, createDotnetComputeBridge, parseBridgeResponseLine, roundHalfUpTs } from './dotnetBridge.js';

/**
 * NDJSON bridge to the `.NET` accelerator (`WI-0098B`).
 */

interface AllocationVector {
  readonly id: string;
  readonly scale: number;
  readonly total: string;
  readonly weights: readonly string[];
  readonly expectedAllocated: readonly string[];
  readonly expectedSum: string;
}

const oracle = JSON.parse(
  readFileSync(resolve(process.cwd(), 'fixtures/oracles/desktop/desktop_parity_oracle.json'), 'utf8'),
) as { readonly allocationParityVectors: readonly AllocationVector[] };

let workDir = '';

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'onefpa-bridge-'));
});
afterAll(() => {
  if (workDir.length > 0) rmSync(workDir, { recursive: true, force: true });
});

/** Writes an executable mock "binary" that answers NDJSON exactly like `OneFPA.Compute` would. */
function mockBinary(name: string, body: string): string {
  const path = join(workDir, name);
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

describe('WI-0098B dotnet bridge', () => {
  it('falls back to the TypeScript engine and still ties every allocation vector exactly', async () => {
    const bridge = createDotnetComputeBridge({ binaryPath: null });
    expect(bridge.engine).toBe('ts_fallback');
    expect(bridge.binaryPath).toBeNull();

    for (const vector of oracle.allocationParityVectors) {
      const result = await bridge.allocateLargestRemainder(vector.total, vector.weights, vector.scale);
      expect(result.engine, vector.id).toBe('ts_fallback');
      expect(result.allocated, vector.id).toEqual([...vector.expectedAllocated]);
      expect(result.sum, vector.id).toBe(vector.expectedSum);
    }

    // A binary path that does not exist is also a clean fallback, never a crash.
    const missing = createDotnetComputeBridge({ binaryPath: join(workDir, 'does-not-exist') });
    expect(missing.engine).toBe('ts_fallback');
    const round = await missing.roundHalfUp('2.345', 2);
    expect(round).toEqual({ engine: 'ts_fallback', value: '2.35' });
  });

  it('uses a responsive native binary and reports the native engine for allocate, round_half_up, and summarize_gl_rows', async () => {
    const binary = mockBinary(
      'mock-compute-native',
      `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.op === 'allocate') {
          process.stdout.write(JSON.stringify({ id: request.id, ok: true, allocated: ['33.34', '33.33', '33.33'], sum: '100.00' }) + '\\n');
        } else if (request.op === 'round_half_up' || request.op === 'round') {
          process.stdout.write(JSON.stringify({ id: request.id, ok: true, value: '2.35' }) + '\\n');
        } else if (request.op === 'summarize_gl_rows') {
          process.stdout.write(JSON.stringify({ id: request.id, ok: true, totalDebit: '192500.50', totalCredit: '192500.50', balanced: true }) + '\\n');
        } else {
          process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: 'BRIDGE_UNKNOWN_OP' }) + '\\n');
        }
      });
      `,
    );

    const bridge = createDotnetComputeBridge({ binaryPath: binary });
    expect(bridge.engine).toBe('dotnet_native');

    const allocation = await bridge.allocateLargestRemainder('100.00', ['1', '1', '1'], 2);
    expect(allocation).toEqual({
      engine: 'dotnet_native',
      allocated: ['33.34', '33.33', '33.33'],
      sum: '100.00',
    });

    const rounding = await bridge.roundHalfUp('2.345', 2);
    expect(rounding).toEqual({ engine: 'dotnet_native', value: '2.35' });

    const glSummary = await bridge.summarizeGlRows(
      [
        { debit: '192500.50', credit: '0.00' },
        { debit: '0.00', credit: '192500.50' },
      ],
      2,
    );
    expect(glSummary).toEqual({
      engine: 'dotnet_native',
      totalDebit: '192500.50',
      totalCredit: '192500.50',
      balanced: true,
    });
  });

  it('rejects a malformed, non-JSON, or float-bearing native response instead of crashing or trusting it', async () => {
    expect(() => parseBridgeResponseLine('not-valid-json')).toThrow(BridgeInvalidResponseError);
    expect(() => parseBridgeResponseLine('not-valid-json')).toThrow(/BRIDGE_INVALID_RESPONSE/);

    const nonJsonBinary = mockBinary(
      'mock-compute-garbage',
      `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', () => {
        process.stdout.write('CORRUPT_NON_JSON_OUTPUT\\n');
      });
      `,
    );
    const nonJsonBridge = createDotnetComputeBridge({ binaryPath: nonJsonBinary });
    const recovered = await nonJsonBridge.roundHalfUp('2.345', 2);
    expect(recovered).toEqual({ engine: 'ts_fallback', value: '2.35' });

    const floatBinary = mockBinary(
      'mock-compute-float',
      `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', () => {
        process.stdout.write(JSON.stringify({ id: '1', ok: true, allocated: [33.34, 33.33, 33.33], sum: 100 }) + '\\n');
      });
      `,
    );
    const floatBridge = createDotnetComputeBridge({ binaryPath: floatBinary });
    expect(floatBridge.engine).toBe('dotnet_native');
    const result = await floatBridge.allocateLargestRemainder('100.00', ['1', '1', '1'], 2);
    // The numeric payload fails Zod, so the bridge falls back rather than propagating a float.
    expect(result.engine).toBe('ts_fallback');
    expect(result.allocated).toEqual(['33.34', '33.33', '33.33']);

    const failingBinary = mockBinary(
      'mock-compute-failing',
      `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', () => { process.exit(3); });
      `,
    );
    const failingBridge = createDotnetComputeBridge({ binaryPath: failingBinary });
    const fallback = await failingBridge.allocateLargestRemainder('1000', ['1', '2', '3'], 0);
    expect(fallback.engine).toBe('ts_fallback');
    expect(fallback.allocated).toEqual(['167', '333', '500']);
  });

  it('ships an unsigned MSIX manifest and a packaging script that refuses to fake signing', () => {
    const manifestPath = resolve(process.cwd(), 'desktop-win/packaging/Package.appxmanifest');
    const scriptPath = resolve(process.cwd(), 'desktop-win/packaging/build-windows-bundle.ps1');
    const manifest = readFileSync(manifestPath, 'utf8');
    const script = readFileSync(scriptPath, 'utf8');

    expect(manifest).toContain('MaxVersionTested="10.0.22621.0"');
    expect(manifest).toContain('<rescap:Capability Name="runFullTrust" />');
    expect(manifest).toContain('Executable="OneFPA.Host.exe"');
    // The publisher is an explicit, honest placeholder, not a plausible-looking real identity.
    expect(manifest).toContain('CN=PENDING WI-0098-OWN AUTHENTICODE SIGNING');
    // The packaged shell declares no outbound internet capability (only loopback is allowed).
    expect(manifest).not.toMatch(/<Capability\s+Name="internetClient"/);

    expect(script).toContain('dotnet publish');
    expect(script).toContain('npm ci');
    expect(script).toContain('SHASUMS256.txt');
    expect(script).toContain('STATUS=BUILT_UNSIGNED');
    expect(script).toContain('signtool sign');
    expect(script).toContain('This script has NOT signed anything');
    // The signing commands only ever appear inside the printed NEXT instructions.
    const signLines = script
      .split('\n')
      .filter((line) => /signtool\s+sign/.test(line) || /MakeAppx\s+pack/.test(line));
    expect(signLines.length).toBeGreaterThan(0);
    for (const line of signLines) {
      expect(line).toContain('Write-Output');
      expect(line).toContain('NEXT (WI-0098-OWN)');
    }
  });

  it('summarizes GL rows with exact decimal strings and never a float', async () => {
    const bridge = createDotnetComputeBridge({ binaryPath: null });
    const summary = await bridge.summarizeGlRows(
      [
        { debit: '150000.00', credit: '0.00' },
        { debit: '0.00', credit: '150000.00' },
        { debit: '42500.50', credit: '0.00' },
        { debit: '0.00', credit: '42500.50' },
      ],
      2,
    );
    expect(summary).toEqual({
      engine: 'ts_fallback',
      totalDebit: '192500.50',
      totalCredit: '192500.50',
      balanced: true,
    });

    // The rounding helper is the documented half-up rule, at every supported scale boundary.
    expect(roundHalfUpTs('2.345', 2)).toBe('2.35');
    expect(roundHalfUpTs('-2.345', 2)).toBe('-2.35');
    expect(roundHalfUpTs('166.5', 0)).toBe('167');
    expect(() => roundHalfUpTs('1.5', 7)).toThrow(/INVALID_ROUNDING_SCALE/);
  });

  it('WI-0106 pins valid 4 MSIX PNG assets, Host entrypoint/CWD fixes, package.json bundle copy, and Win11 agent test kit', () => {
    const assetsDir = resolve(process.cwd(), 'desktop-win/packaging/Assets');
    const expectedAssets = [
      { file: 'StoreLogo.png', width: 50, height: 50 },
      { file: 'Square150x150Logo.png', width: 150, height: 150 },
      { file: 'Square44x44Logo.png', width: 44, height: 44 },
      { file: 'Wide310x150Logo.png', width: 310, height: 150 },
    ] as const;

    for (const asset of expectedAssets) {
      const png = readFileSync(join(assetsDir, asset.file));
      expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), asset.file).toBe(true);
      expect(png.subarray(12, 16).toString('ascii'), asset.file).toBe('IHDR');
      expect(png.readUInt32BE(16), `${asset.file} width`).toBe(asset.width);
      expect(png.readUInt32BE(20), `${asset.file} height`).toBe(asset.height);
    }

    const hostProgram = readFileSync(resolve(process.cwd(), 'desktop-win/OneFPA.Host/Program.cs'), 'utf8');
    expect(hostProgram).toContain('"server", "server", "index.js"');
    expect(hostProgram).toContain('workingDirectory: baseDir');

    const supervisor = readFileSync(resolve(process.cwd(), 'desktop-win/OneFPA.Host/NodeSidecarSupervisor.cs'), 'utf8');
    expect(supervisor).toContain('string? workingDirectory = null');
    expect(supervisor).toContain('AppContext.BaseDirectory');

    const packScript = readFileSync(resolve(process.cwd(), 'desktop-win/packaging/build-windows-bundle.ps1'), 'utf8');
    expect(packScript).toContain("Join-Path $root 'package.json'");
    expect(packScript).toContain('$OutDir');

    const agentScript = readFileSync(resolve(process.cwd(), 'desktop-win/packaging/test-windows11-agent.ps1'), 'utf8');
    expect(agentScript).toContain('ONEFPA_DOTNET_BRIDGE');
    expect(agentScript).toContain('ONEFPA_DESKTOP_MODE');
    expect(agentScript).toContain('win11-verification-report.md');

    const playbook = readFileSync(resolve(process.cwd(), 'desktop-win/WINDOWS11-TEST-PLAYBOOK.md'), 'utf8');
    expect(playbook).toContain('test-windows11-agent.ps1');
  });
});
