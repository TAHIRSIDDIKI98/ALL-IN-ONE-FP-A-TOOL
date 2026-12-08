import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { pseudonymiseAuditPayload } from './index.js';

const digest = (value: string): string => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;

describe('WI-0067B audit ledger pseudonymisation', () => {
  it('replaces e-mail and name fields with a stable pseudonym at any depth', () => {
    const payload = {
      userId: '11111111-1111-4111-8111-111111111111',
      email: '  Carol@Probe.Test ',
      displayName: 'Carol Probe',
      nested: [{ invitedEmail: 'carol@probe.test', display_name: 'Carol Probe', role: 'editor' }],
      subjectEmailHash: 'f'.repeat(64),
      scenarioName: 'FY26 Base',
    };
    const out = pseudonymiseAuditPayload(payload) as typeof payload;
    expect(out.userId).toBe(payload.userId);
    // An existing digest is left as it is.
    expect(out.subjectEmailHash).toBe(payload.subjectEmailHash);
    expect(out.email).toBe(digest('carol@probe.test'));
    expect(out.displayName).toBe(digest('Carol Probe'));
    expect(out.nested[0]?.invitedEmail).toBe(digest('carol@probe.test'));
    expect(out.nested[0]?.display_name).toBe(digest('Carol Probe'));
    expect(out.nested[0]?.role).toBe('editor');
    // A business object name is not an identifier and stays readable.
    expect(out.scenarioName).toBe('FY26 Base');
    expect(JSON.stringify(out)).not.toContain('Carol');
  });

  it('pseudonymises e-mail addresses inside other text and digests user-authored free text', () => {
    const payload = {
      note: 'escalation from carol@probe.test, please review',
      title: 'Sign-off for Carol Probe',
      decisionReason: 'approved by Carol Probe',
      summary: 'carol@probe.test was mentioned in the thread',
      tags: ['contact: Carol@Probe.Test'],
      plain: 'no identifier here',
    };
    const out = pseudonymiseAuditPayload(payload) as typeof payload;
    // Declared free text keeps no copy at all: only its digest.
    expect(out.note).toBe(`text-${digest('escalation from carol@probe.test, please review')}`);
    expect(out.title).toBe(`text-${digest('Sign-off for Carol Probe')}`);
    expect(out.decisionReason).toBe(`text-${digest('approved by Carol Probe')}`);
    // Any other string keeps its text, with every e-mail address replaced by its pseudonym.
    expect(out.summary).toBe(`${digest('carol@probe.test')} was mentioned in the thread`);
    expect(out.tags).toEqual([`contact: ${digest('carol@probe.test')}`]);
    expect(out.plain).toBe('no identifier here');
    expect(JSON.stringify(out)).not.toContain('carol@probe.test');
    expect(JSON.stringify(out)).not.toContain('Carol');
  });

  it('leaves null, arrays, dates and non-identifier fields alone', () => {
    const when = new Date('2026-12-08T00:00:00.000Z');
    expect(pseudonymiseAuditPayload(null)).toBeNull();
    expect(pseudonymiseAuditPayload('plain')).toBe('plain');
    expect(pseudonymiseAuditPayload([1, 'two', null])).toEqual([1, 'two', null]);
    const out = pseudonymiseAuditPayload({ when, count: 3, flag: true, emptyEmail: '' }) as {
      when: Date;
      count: number;
      flag: true;
      emptyEmail: string;
    };
    expect(out.when).toBe(when);
    expect(out.count).toBe(3);
    expect(out.flag).toBe(true);
    expect(out.emptyEmail).toBe('');
  });
});
