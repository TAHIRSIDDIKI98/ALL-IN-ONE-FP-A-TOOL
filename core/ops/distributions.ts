import { compare, money } from '../money/index.js';

export function validateCronExpression(cron: string): void {
  const trimmed = cron.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error('INVALID_CRON_EXPRESSION');
  }
  for (const field of fields) {
    if (!/^[\d*/,-]+$/.test(field)) {
      throw new Error('INVALID_CRON_EXPRESSION');
    }
  }
}

export function validateChannelTarget(channel: string, target: string): void {
  const trimmedTarget = target.trim();
  if (channel === 'email') {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmedTarget)) {
      throw new Error('INVALID_EMAIL_TARGET');
    }
  } else if (channel === 'slack' || channel === 'teams' || channel === 'webhook') {
    if (!trimmedTarget.startsWith('https://')) {
      throw new Error('INVALID_WEBHOOK_URL');
    }
  } else {
    throw new Error('INVALID_CHANNEL');
  }
}

export interface RuleInput {
  readonly operator: 'gt' | 'lt' | 'gte' | 'lte';
  readonly thresholdValue: string;
  readonly status: 'active' | 'paused';
}

export function evaluateAlertRule(rule: RuleInput, observedValue: string): boolean {
  if (rule.status === 'paused') {
    return false;
  }
  const obs = money(observedValue);
  const thresh = money(rule.thresholdValue);
  const cmp = compare(obs, thresh);

  switch (rule.operator) {
    case 'gt':
      return cmp === 1;
    case 'lt':
      return cmp === -1;
    case 'gte':
      return cmp >= 0;
    case 'lte':
      return cmp <= 0;
    default:
      return false;
  }
}

export interface RedactOptions {
  readonly channel: 'email' | 'slack' | 'teams' | 'webhook';
  readonly periodCode: string;
  readonly alertCode: string;
  readonly metricKey: string;
  readonly rawNote: string;
}

export interface RedactedPayloadResult {
  readonly channel: 'email' | 'slack' | 'teams' | 'webhook';
  readonly alertCode: string;
  readonly metricKey: string;
  readonly periodCode: string;
  readonly deepLink: string;
  readonly summary: string;
  readonly redactedCount: number;
}

export function buildRedactedNotificationPayload(options: RedactOptions): RedactedPayloadResult {
  let redactedCount = 0;
  let redactedNote = options.rawNote;

  // 1. Redact emails
  const emailRegex = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g;
  redactedNote = redactedNote.replace(emailRegex, () => {
    redactedCount += 1;
    return '[REDACTED]';
  });

  // 2. Redact SSNs
  const ssnRegex = /\b\d{3}-\d{2}-\d{4}\b/g;
  redactedNote = redactedNote.replace(ssnRegex, () => {
    redactedCount += 1;
    return '[REDACTED]';
  });

  // 3. Redact currency / numeric amounts (e.g. $99,999.99 or 1,250,000.00 or 99999.99)
  const currencyOrAmountRegex = /(?:[$€£¥]\s*)?\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d{2}\b/g;
  redactedNote = redactedNote.replace(currencyOrAmountRegex, () => {
    redactedCount += 1;
    return '[REDACTED]';
  });

  const deepLink = `/board-pack?period=${encodeURIComponent(options.periodCode)}&alert=${encodeURIComponent(options.alertCode)}`;
  const summary = `Alert ${options.alertCode} on metric ${options.metricKey}: ${redactedNote}`;

  return {
    channel: options.channel,
    alertCode: options.alertCode,
    metricKey: options.metricKey,
    periodCode: options.periodCode,
    deepLink,
    summary,
    redactedCount,
  };
}
