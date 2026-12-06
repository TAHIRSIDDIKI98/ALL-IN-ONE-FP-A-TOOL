export type DsrStatus = 'submitted' | 'in_review' | 'completed' | 'rejected';

export function computeDsrDueDateIso(submittedAtIso: string, slaDays = 30): string {
  const dt = new Date(submittedAtIso);
  if (isNaN(dt.getTime())) {
    throw new Error('DSR_INVALID_SUBMITTED_DATE');
  }
  dt.setUTCDate(dt.getUTCDate() + slaDays);
  return dt.toISOString();
}

export function transitionDsrStatus(currentStatus: DsrStatus, targetStatus: DsrStatus): DsrStatus {
  if (currentStatus === 'completed' || currentStatus === 'rejected') {
    throw new Error('DSR_INVALID_TRANSITION: Cannot transition terminal state');
  }
  if (currentStatus === 'submitted') {
    if (targetStatus === 'in_review' || targetStatus === 'rejected' || targetStatus === 'completed') {
      return targetStatus;
    }
  }
  if (currentStatus === 'in_review') {
    if (targetStatus === 'completed' || targetStatus === 'rejected') {
      return targetStatus;
    }
  }
  throw new Error(`DSR_INVALID_TRANSITION: Cannot transition from ${currentStatus} to ${targetStatus}`);
}
