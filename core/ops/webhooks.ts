export function buildCanonicalWebhookMessage(timestamp: number, payloadJson: string): string {
  return `${timestamp}.${payloadJson}`;
}

export function evaluateFeatureFlag(
  flags: Readonly<Record<string, boolean>>,
  key: string,
  defaultValue = false,
): boolean {
  if (flags[key] === undefined || flags[key] === null) {
    return defaultValue;
  }
  return flags[key]!;
}
