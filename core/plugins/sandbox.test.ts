import { describe, expect, it } from 'vitest';
import pluginOracle from '../../fixtures/oracles/plugins/plugin_vm_oracle.json' with { type: 'json' };
import {
  FORBIDDEN_IDENTIFIERS,
  MAX_PLUGIN_FUEL,
  evaluatePluginAst,
  type PluginExprNode,
} from './sandbox.js';

/**
 * `WI-0090A` sandboxed deterministic plugin VM oracle (`EXT2`).
 * Asserted against `fixtures/oracles/plugins/plugin_vm_oracle.json`.
 */
describe('WI-0090A sandboxed deterministic plugin VM core', () => {
  type OracleCase = {
    readonly id: string;
    readonly program?: unknown;
    readonly inputs?: Record<string, string>;
    readonly fuelLimit?: number;
    readonly expected?: { readonly status: string; readonly value?: string | null; readonly maxFuelUsed?: number; readonly errorCode?: string };
    readonly forbiddenIdentifiers?: readonly string[];
    readonly expectedErrorCode?: string;
  };
  /**
   * Structural guard mirroring the shared `PluginExprNodeSchema` contract, kept local because
   * `/core` must not import `/shared` (`core-purity`). It rejects any node shape the interpreter
   * could not evaluate, so the oracle can never smuggle in an unexpected operator.
   */
  const asNode = (value: unknown): PluginExprNode => {
    if (typeof value !== 'object' || value === null) throw new Error('plugin node must be an object');
    const node = value as Record<string, unknown>;
    if (typeof node['lit'] === 'string') return { lit: node['lit'] };
    if (typeof node['var'] === 'string') return { var: node['var'] };
    if (node['op'] === 'repeat') {
      return { op: 'repeat', count: Number(node['count']), body: asNode(node['body']) };
    }
    if (node['op'] === 'add' || node['op'] === 'sub' || node['op'] === 'mul' || node['op'] === 'div') {
      return { op: node['op'], left: asNode(node['left']), right: asNode(node['right']) };
    }
    throw new Error(`unsupported plugin node: ${JSON.stringify(value)}`);
  };

  const cases = (pluginOracle.cases as unknown as readonly OracleCase[]).map((c) => ({
    ...c,
    // The forbidden-identifier case carries no program; it only enumerates banned names.
    program: c.program === undefined ? null : asNode(c.program),
    inputs: c.inputs ?? {},
    fuelLimit: c.fuelLimit ?? MAX_PLUGIN_FUEL,
    expected: c.expected ?? { status: 'ok' },
    forbiddenIdentifiers: c.forbiddenIdentifiers ?? [],
    expectedErrorCode: c.expectedErrorCode ?? 'PLUGIN_SANDBOX_VIOLATION',
  }));
  const grossMargin = cases[0]!;
  const divByZero = cases[1]!;
  const fuelExhaustion = cases[2]!;
  const sandboxEscape = cases[3]!;
  const programOf = (entry: (typeof cases)[number]): PluginExprNode => {
    if (entry.program === null) throw new Error(`Oracle case ${entry.id} has no program`);
    return entry.program;
  };

  it('evaluates the gross-margin expression exactly as the oracle records', () => {
    const program = programOf(grossMargin);
    const result = evaluatePluginAst({
      program,
      inputs: grossMargin.inputs,
      fuelLimit: grossMargin.fuelLimit,
    });
    expect(result.status).toBe(grossMargin.expected.status);
    if (result.status !== 'ok') throw new Error('expected an ok evaluation');
    expect(result.value).toBe(grossMargin.expected.value);
    expect(result.fuelUsed).toBeLessThanOrEqual(grossMargin.expected.maxFuelUsed ?? 10);
  });

  it('returns a safe null (never Infinity/NaN) when a plugin divides by zero', () => {
    const program = programOf(divByZero);
    const result = evaluatePluginAst({ program, inputs: {}, fuelLimit: divByZero.fuelLimit });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected an ok evaluation');
    expect(result.value).toBeNull();
    expect(result.value).not.toBe('Infinity');
  });

  it('aborts a looping plugin once fuel is exhausted, reporting the fuel actually burned', () => {
    const program = programOf(fuelExhaustion);
    const result = evaluatePluginAst({ program, inputs: {}, fuelLimit: fuelExhaustion.fuelLimit });
    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('expected a fuel abort');
    expect(result.errorCode).toBe(fuelExhaustion.expected.errorCode);
    expect(result.fuelUsed).toBeGreaterThan(0);
    expect(result.fuelUsed).toBeLessThanOrEqual(fuelExhaustion.fuelLimit);
  });

  it('rejects every forbidden identifier that would escape the sandbox', () => {
    const declared = new Set<string>(sandboxEscape.forbiddenIdentifiers);
    for (const identifier of declared) {
      expect(FORBIDDEN_IDENTIFIERS.has(identifier), identifier).toBe(true);
      const result = evaluatePluginAst({
        program: { var: identifier },
        inputs: { [identifier]: '1.00' },
      });
      expect(result.status, identifier).toBe('error');
      if (result.status !== 'error') throw new Error('expected a sandbox violation');
      expect(result.errorCode, identifier).toBe(sandboxEscape.expectedErrorCode);
    }

    // The static ban list is a superset of the six identifiers the oracle exercises.
    for (const extra of ['window', 'document', 'constructor', '__proto__', 'prototype']) {
      expect(FORBIDDEN_IDENTIFIERS.has(extra)).toBe(true);
    }
  });

  it('clamps the fuel ceiling to the 500-step hard maximum and flags unknown variables', () => {
    expect(MAX_PLUGIN_FUEL).toBe(pluginOracle.maxFuelLimit);

    const deepRepeat: PluginExprNode = {
      op: 'repeat',
      count: 500,
      body: { op: 'repeat', count: 500, body: { lit: '1.00' } },
    };
    const clamped = evaluatePluginAst({ program: deepRepeat, fuelLimit: 100_000 });
    expect(clamped.status).toBe('error');
    if (clamped.status !== 'error') throw new Error('expected a fuel abort');
    expect(clamped.errorCode).toBe('PLUGIN_FUEL_EXCEEDED');
    expect(clamped.fuelUsed).toBeLessThanOrEqual(MAX_PLUGIN_FUEL);

    const unknown = evaluatePluginAst({ program: { var: 'ebitda' }, inputs: {} });
    expect(unknown.status).toBe('error');
    if (unknown.status !== 'error') throw new Error('expected an unknown-variable error');
    expect(unknown.errorCode).toBe('PLUGIN_UNKNOWN_VARIABLE');
  });

  it('propagates a null through arithmetic instead of resurrecting a number', () => {
    const program: PluginExprNode = {
      op: 'add',
      left: { op: 'div', left: { lit: '100.00' }, right: { lit: '0.00' } },
      right: { lit: '5.00' },
    };
    const result = evaluatePluginAst({ program, inputs: {} });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected an ok evaluation');
    expect(result.value).toBeNull();
  });

  it('FIX-08: blocks Object.prototype property lookups such as toString and valueOf cleanly', () => {
    for (const protoKey of ['toString', 'valueOf', 'hasOwnProperty']) {
      const result = evaluatePluginAst({
        program: { var: protoKey },
        inputs: {},
      });
      expect(result.status, protoKey).toBe('error');
      if (result.status !== 'error') throw new Error('expected error');
      expect(result.errorCode, protoKey).toBe('PLUGIN_UNKNOWN_VARIABLE');
    }
  });
});
