import { describe, it, expect } from 'vitest';
import {
  buildSlackSignatureBaseString,
  parseOmniApprovalAction,
  buildOmniNotificationPayload,
} from './omniActions.js';

describe('Omni Actions Core (WI-0083)', () => {
  it('builds Slack signature base string correctly', () => {
    const base = buildSlackSignatureBaseString('1600000000', 'token=xyz');
    expect(base).toBe('v0:1600000000:token=xyz');
  });

  it('parses valid omni approval action', () => {
    const parsed = parseOmniApprovalAction({
      companyId: '11111111-2222-3333-4444-555555555555',
      taskId: '22222222-3333-4444-5555-666666666666',
      actorId: '33333333-4444-5555-6666-777777777777',
      decision: 'approve',
      comment: 'Looks good',
    });
    expect(parsed.decision).toBe('approve');
    expect(parsed.comment).toBe('Looks good');
  });

  it('rejects invalid omni approval action', () => {
    expect(() =>
      parseOmniApprovalAction({
        companyId: 'invalid',
      }),
    ).toThrow();
  });

  it('builds omni notification payload', () => {
    const payload = buildOmniNotificationPayload({
      channel: '#finance-approvals',
      taskId: '22222222-3333-4444-5555-666666666666',
      status: 'approved',
      deepLinkPath: '/board-pack',
      summary: 'Task approved by reviewer',
    });
    expect(payload.status).toBe('approved');
    expect(payload.channel).toBe('#finance-approvals');
  });
});
