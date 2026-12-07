export interface OmniApprovalAction {
  readonly companyId: string;
  readonly taskId: string;
  readonly actorId: string;
  readonly decision: 'approve' | 'reject';
  readonly comment?: string;
}

export interface OmniNotificationPayload {
  readonly channel: string;
  readonly taskId: string;
  readonly status: 'approved' | 'rejected' | 'pending';
  readonly deepLinkPath: string;
  readonly summary: string;
}

export function buildSlackSignatureBaseString(timestamp: string, rawBody: string): string {
  return `v0:${timestamp}:${rawBody}`;
}

export function isSlackTimestampFresh(
  timestamp: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000),
  maxSkewSeconds: number = 300,
): boolean {
  if (!/^\d+$/.test(timestamp.trim())) {
    return false;
  }
  const ts = Number.parseInt(timestamp.trim(), 10);
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    return false;
  }
  const skew = nowEpochSeconds >= ts ? nowEpochSeconds - ts : ts - nowEpochSeconds;
  return skew <= maxSkewSeconds;
}

export function parseOmniApprovalAction(payload: unknown): OmniApprovalAction {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Invalid omni approval action payload');
  }
  const obj = payload as Record<string, unknown>;
  if (typeof obj['companyId'] !== 'string' || typeof obj['taskId'] !== 'string' || typeof obj['actorId'] !== 'string') {
    throw new Error('Invalid IDs in omni approval action');
  }
  if (obj['decision'] !== 'approve' && obj['decision'] !== 'reject') {
    throw new Error('Invalid decision in omni approval action');
  }
  return {
    companyId: obj['companyId'],
    taskId: obj['taskId'],
    actorId: obj['actorId'],
    decision: obj['decision'],
    comment: typeof obj['comment'] === 'string' ? obj['comment'] : '',
  };
}

export function buildOmniNotificationPayload(params: {
  readonly channel: string;
  readonly taskId: string;
  readonly status: 'approved' | 'rejected' | 'pending';
  readonly deepLinkPath: string;
  readonly summary: string;
}): OmniNotificationPayload {
  if (typeof params.channel !== 'string' || typeof params.taskId !== 'string' || typeof params.status !== 'string') {
    throw new Error('Invalid notification payload parameters');
  }
  return {
    channel: params.channel,
    taskId: params.taskId,
    status: params.status,
    deepLinkPath: params.deepLinkPath,
    summary: params.summary,
  };
}
