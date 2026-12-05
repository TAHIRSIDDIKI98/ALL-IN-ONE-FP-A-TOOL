import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRedactedNotificationPayload,
  evaluateAlertRule,
  validateChannelTarget,
  validateCronExpression,
} from './distributions.js';

interface OracleFile {
  readonly thresholdCases: readonly {
    readonly id: string;
    readonly rule: {
      readonly ruleKey: string;
      readonly metricKey: string;
      readonly operator: 'gt' | 'lt' | 'gte' | 'lte';
      readonly threshold: string;
      readonly status: 'active' | 'paused';
    };
    readonly observedValue: string;
    readonly expectedTriggered: boolean;
  }[];
  readonly redactionCases: readonly {
    readonly id: string;
    readonly channel: 'email' | 'slack' | 'teams' | 'webhook';
    readonly periodCode: string;
    readonly alertCode: string;
    readonly metricKey: string;
    readonly rawNote: string;
    readonly expectedDeepLink: string;
    readonly forbiddenSubstrings: readonly string[];
    readonly requiredSubstrings: readonly string[];
  }[];
  readonly validationNegativeCases: readonly {
    readonly id: string;
    readonly channel: 'email' | 'slack' | 'teams' | 'webhook';
    readonly target: string;
    readonly cronExpression: string;
    readonly expectedError: string;
  }[];
}

const oracleRaw = readFileSync(
  join(process.cwd(), 'fixtures/oracles/ops/alert_payload_oracle.json'),
  'utf8',
);
const oracle: OracleFile = JSON.parse(oracleRaw);

describe('M4 Distributions & Alerts Core (WI-0063A)', () => {
  it('passes all threshold oracle cases', () => {
    for (const tc of oracle.thresholdCases) {
      const triggered = evaluateAlertRule(
        {
          operator: tc.rule.operator,
          thresholdValue: tc.rule.threshold,
          status: tc.rule.status,
        },
        tc.observedValue,
      );
      expect(triggered, `Case ${tc.id} failed`).toBe(tc.expectedTriggered);
    }
  });

  it('passes all SEC10 redaction oracle cases', () => {
    for (const rc of oracle.redactionCases) {
      const res = buildRedactedNotificationPayload({
        channel: rc.channel,
        periodCode: rc.periodCode,
        alertCode: rc.alertCode,
        metricKey: rc.metricKey,
        rawNote: rc.rawNote,
      });

      expect(res.deepLink).toBe(rc.expectedDeepLink);
      expect(res.channel).toBe(rc.channel);
      expect(res.alertCode).toBe(rc.alertCode);

      for (const forbidden of rc.forbiddenSubstrings) {
        expect(res.summary.includes(forbidden), `Summary should not contain forbidden PII/amount "${forbidden}" in case ${rc.id}`).toBe(false);
      }

      for (const required of rc.requiredSubstrings) {
        expect(res.summary.includes(required) || res.deepLink.includes(required), `Summary/link should contain required substring "${required}" in case ${rc.id}`).toBe(true);
      }
    }
  });

  it('passes all validation negative oracle cases', () => {
    for (const nc of oracle.validationNegativeCases) {
      let cronError: string | null = null;
      try {
        validateCronExpression(nc.cronExpression);
      } catch (err) {
        cronError = err instanceof Error ? err.message : String(err);
      }

      let targetError: string | null = null;
      try {
        validateChannelTarget(nc.channel, nc.target);
      } catch (err) {
        targetError = err instanceof Error ? err.message : String(err);
      }

      const caught = cronError ?? targetError;
      expect(caught, `Case ${nc.id} expected error ${nc.expectedError}`).toBe(nc.expectedError);
    }
  });
});
