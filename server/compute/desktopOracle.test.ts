import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { allocate } from '../../core/money/allocate.js';

/**
 * Desktop compute parity (`WI-0096B`, `DESK3`, `E1`, `E3`, `E10`, `E11`).
 *
 * The Windows edition ships a C# `.NET 9` compute core (`desktop-win/OneFPA.Compute`). This sandbox
 * has no .NET SDK, so the C# cannot be compiled here. Two things ARE verifiable from Node, and both
 * are asserted below:
 *
 * 1. **Behavioural parity** — the money rules the C# implements (half-up rounding, largest-remainder
 *    allocation, string account codes, exact debit/credit balance) reproduce every recorded oracle
 *    expectation, exercised here through the *server* engine (`core/money/allocate`).
 * 2. **Invariant pinning** — the C# sources keep the invariants the parity depends on: `decimal`
 *    totals, `MidpointRounding.AwayFromZero`, string account codes, and no `double`/`float` money.
 */

interface AllocationVector {
  readonly id: string;
  readonly currency: string;
  readonly scale: number;
  readonly total: string;
  readonly weights: readonly string[];
  readonly expectedAllocated: readonly string[];
  readonly expectedSum: string;
}

interface GlStreamingCase {
  readonly currency: string;
  readonly rows: readonly {
    readonly entryRef: string;
    readonly postingDate: string;
    readonly accountCode: string;
    readonly debit: string;
    readonly credit: string;
  }[];
  readonly expectedRowCount: number;
  readonly expectedTotalDebit: string;
  readonly expectedTotalCredit: string;
  readonly expectedBalanced: boolean;
  readonly preservedLeadingZeroCodes: readonly string[];
}

interface DesktopOracle {
  readonly allocationParityVectors: readonly AllocationVector[];
  readonly openXmlGlStreamingCase: GlStreamingCase;
}

const oracle = JSON.parse(
  readFileSync(resolve(process.cwd(), 'fixtures/oracles/desktop/desktop_parity_oracle.json'), 'utf8'),
) as DesktopOracle;

const computeDir = resolve(process.cwd(), 'desktop-win/OneFPA.Compute');
const readSource = (name: string): string => readFileSync(resolve(computeDir, name), 'utf8');

describe('WI-0096B desktop .NET compute parity', () => {
  it('reproduces every allocationParityVector through the server engine', () => {
    expect(oracle.allocationParityVectors.length).toBe(3);
    for (const vector of oracle.allocationParityVectors) {
      const shares = allocate(
        new Decimal(vector.total),
        vector.weights.map((weight, index) => ({ key: `bucket-${String(index)}`, weight })),
        vector.scale,
      );
      const allocated = shares.map((share) => share.amount.toFixed(vector.scale));
      expect(allocated, `vector ${vector.id}`).toEqual([...vector.expectedAllocated]);
      const sum = shares.reduce((acc, share) => acc.plus(share.amount), new Decimal(0));
      expect(sum.toFixed(vector.scale), `vector ${vector.id} sum`).toBe(vector.expectedSum);
      // Zero drift: the parts always reconstruct the requested total exactly.
      expect(sum.toFixed(vector.scale), `vector ${vector.id} total`).toBe(
        new Decimal(vector.total).toFixed(vector.scale),
      );
    }
  });

  it('reproduces the OpenXML GL streaming case totals and leading-zero codes', () => {
    const gl = oracle.openXmlGlStreamingCase;
    expect(gl.rows.length).toBe(gl.expectedRowCount);

    const totalDebit = gl.rows.reduce((acc, row) => acc.plus(new Decimal(row.debit)), new Decimal(0));
    const totalCredit = gl.rows.reduce((acc, row) => acc.plus(new Decimal(row.credit)), new Decimal(0));
    expect(totalDebit.toFixed(2)).toBe(gl.expectedTotalDebit);
    expect(totalCredit.toFixed(2)).toBe(gl.expectedTotalCredit);
    expect(totalDebit.equals(totalCredit)).toBe(gl.expectedBalanced);

    // Account codes are strings everywhere, so leading zeros survive.
    const codes = [...new Set(gl.rows.map((row) => row.accountCode))];
    expect(codes.sort()).toEqual([...gl.preservedLeadingZeroCodes].sort());
    for (const code of codes) {
      expect(typeof code).toBe('string');
      expect(/^\d+$/.test(code)).toBe(true);
    }
  });

  it('pins the C# invariants the parity depends on', () => {
    const engine = readSource('DecimalEngine.cs');
    const reader = readSource('GlStreamReader.cs');

    // Money is 128-bit decimal, never a binary float.
    expect(engine).toContain('MidpointRounding.AwayFromZero');
    expect(engine).toMatch(/decimal\.Parse\(/);
    // Strip comments first so the doctrine text ("no double or float") is not itself a violation.
    const stripComments = (source: string): string =>
      source.replace(/\/\/\/.*$/gm, '').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(stripComments(engine)).not.toMatch(/\b(double|float)\b/);
    expect(stripComments(reader)).not.toMatch(/\b(double|float)\b/);

    // Account codes are strings end-to-end (leading zeros preserved).
    expect(reader).toContain('string AccountCode');
    expect(reader).toContain('accountCode');

    // The bridge carries every monetary value as a canonical decimal string.
    const program = readSource('Program.cs');
    expect(program).toContain('"allocated"');
    expect(program).toMatch(/WriteStringValue\(part\)/);
    expect(program).toContain('BRIDGE_UNKNOWN_OP');

    // Streaming, not materialising: the reader uses forward-only OpenXmlReader SAX streaming and the writer appends per row.
    expect(reader).toContain('OpenXmlReader.Create(worksheetPart)');
    expect(reader).not.toContain('Descendants<Row>');
    expect(reader).not.toContain('Descendants<DocumentFormat.OpenXml.Spreadsheet.Row>');
    expect(reader).toContain('WriteSummaryWorkbook');

    // The project really targets .NET 9 and has a test project that consumes this oracle.
    const csproj = readSource('OneFPA.Compute.csproj');
    expect(csproj).toContain('<TargetFramework>net9.0</TargetFramework>');
    const testsProj = readFileSync(
      resolve(process.cwd(), 'desktop-win/OneFPA.Compute.Tests/OneFPA.Compute.Tests.csproj'),
      'utf8',
    );
    expect(testsProj).toContain('<TargetFramework>net9.0</TargetFramework>');
    expect(testsProj).toContain('ProjectReference');
  });
});

describe('WI-0097A .NET 9 Win11 WebView2 host + DPAPI vault', () => {
  const hostDir = resolve(process.cwd(), 'desktop-win/OneFPA.Host');
  const hostTestDir = resolve(process.cwd(), 'desktop-win/OneFPA.Host.Tests');
  const read = (dir: string, name: string): string => readFileSync(resolve(dir, name), 'utf8');

  it('declares the WinForms/WebView2 host project with the required packages', () => {
    const csproj = read(hostDir, 'OneFPA.Host.csproj');
    expect(csproj).toContain('<TargetFramework>net9.0-windows</TargetFramework>');
    expect(csproj).toContain('<OutputType>WinExe</OutputType>');
    expect(csproj).toContain('<UseWindowsForms>true</UseWindowsForms>');
    expect(csproj).toContain('<EnableWindowsTargeting>true</EnableWindowsTargeting>');
    expect(csproj).toContain('Microsoft.Web.WebView2');
    expect(csproj).toContain('System.Security.Cryptography.ProtectedData');

    const testsCsproj = read(hostTestDir, 'OneFPA.Host.Tests.csproj');
    expect(testsCsproj).toContain('<TargetFramework>net9.0-windows</TargetFramework>');
    expect(testsCsproj).toContain('ProjectReference');

    const solution = readFileSync(resolve(process.cwd(), 'desktop-win/OneFPA.Desktop.sln'), 'utf8');
    expect(solution).toContain('OneFPA.Host\\OneFPA.Host.csproj');
    expect(solution).toContain('OneFPA.Host.Tests\\OneFPA.Host.Tests.csproj');
  });

  it('pins the host security invariants: CSPRNG token, loopback-only origin, DPAPI, sidecar env', () => {
    const loopback = read(hostDir, 'LoopbackSecurity.cs');
    expect(loopback).toContain('RandomNumberGenerator.GetBytes(32)');
    expect(loopback).toContain('http://127.0.0.1');
    expect(loopback).toContain('FixedTimeEquals');
    expect(loopback).not.toMatch(/Guid\.NewGuid\(\).*token/i);

    const vault = read(hostDir, 'DpapiSecretVault.cs');
    expect(vault).toContain('ProtectedData.Protect');
    expect(vault).toContain('ProtectedData.Unprotect');
    expect(vault).toContain('DataProtectionScope.CurrentUser');
    expect(vault).toContain('Convert.ToBase64String');
    expect(vault).not.toContain('File.WriteAllText(vaultPath, value)');

    const sidecar = read(hostDir, 'NodeSidecarSupervisor.cs');
    expect(sidecar).toContain('ONEFPA_READY_URL=');
    expect(sidecar).toContain('startInfo.Environment["ONEFPA_DESKTOP_MODE"] = "1"');
    expect(sidecar).toContain('startInfo.Environment["ONEFPA_DESKTOP_TOKEN"] = desktopToken');
    expect(sidecar).toContain('startInfo.Environment["ONEFPA_DATA_DIR"] = dataDir');
    expect(sidecar).toContain('Kill(entireProcessTree: true)');
    // The token must never travel on the command line.
    expect(sidecar).not.toContain('ArgumentList.Add(desktopToken)');

    const window = read(hostDir, 'MainWindow.cs');
    expect(window).toContain('AddWebResourceRequestedFilter("http://127.0.0.1:*/*"');
    expect(window).toContain('X-OneFPA-Desktop-Token');
    expect(window).toContain('args.Cancel = true');

    const program = read(hostDir, 'Program.cs');
    expect(program).toContain('SingleInstanceGuard');
    expect(program).toContain('DpapiSecretVault');
    expect(program).toContain('Application.Run(window)');

    const tests = read(hostTestDir, 'HostSecurityTests.cs');
    expect(tests).toContain('IsLoopbackOrigin_OnlyAcceptsExactLoopbackHttpPort');
    expect(tests).toContain('DpapiVault_EncryptsAtRest_AndRoundTrips');
    expect(tests).toContain('SingleInstanceGuard_SecondLockIsRefused');
    expect(tests).toContain('http://192.168.1.50:43123');
  });
});
