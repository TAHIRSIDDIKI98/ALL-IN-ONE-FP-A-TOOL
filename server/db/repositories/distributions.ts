import { randomUUID } from 'node:crypto';
import { appendAuditLog } from '../../audit/index.js';
import { money, serialize, STORAGE_SCALE } from '../../../core/money/index.js';
import {
  validateCronExpression,
  validateChannelTarget,
  evaluateAlertRule,
  buildRedactedNotificationPayload,
} from '../../../core/ops/distributions.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  CreateReportScheduleRequest,
  ReportScheduleRecord,
  CreateAlertRuleRequest,
  AlertRuleRecord,
  EvaluateAlertsRequest,
  EvaluateAlertsResponse,
  ReportKind,
  DistributionChannel,
  DistributionStatus,
  AlertOperator,
  TriggeredAlertRecord,
} from '../../../shared/distributions.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import type { SqlExecutor } from '../migrate.js';

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface ScheduleDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  name: string;
  report_kind: string;
  cron_expression: string;
  channel: string;
  target: string;
  status: string;
  created_by: string;
  last_dispatched_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AlertDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  rule_key: string;
  metric_key: string;
  operator: string;
  threshold_value: string | number;
  channel: string;
  target: string;
  status: string;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapSchedule(row: ScheduleDbRow): ReportScheduleRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    name: row.name,
    reportKind: row.report_kind as ReportKind,
    cronExpression: row.cron_expression,
    channel: row.channel as DistributionChannel,
    target: row.target,
    status: row.status as DistributionStatus,
    createdBy: row.created_by,
    lastDispatchedAt: row.last_dispatched_at ? toIso(row.last_dispatched_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapAlert(row: AlertDbRow): AlertRuleRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    ruleKey: row.rule_key,
    metricKey: row.metric_key,
    operator: row.operator as AlertOperator,
    thresholdValue: serialize(money(String(row.threshold_value)), STORAGE_SCALE),
    channel: row.channel as DistributionChannel,
    target: row.target,
    status: row.status as DistributionStatus,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listReportSchedules(db: SqlExecutor, companyId: string): Promise<readonly ReportScheduleRecord[]> {
  const res = await db.query<ScheduleDbRow>(
    `SELECT id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at
       FROM report_schedule
      WHERE company_id = $1
      ORDER BY created_at DESC`,
    [companyId],
  );
  return res.rows.map(mapSchedule);
}

export async function createReportSchedule(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  req: CreateReportScheduleRequest,
  occurredAt: string,
): Promise<ReportScheduleRecord> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can manage report schedules.' });
  }

  try {
    validateCronExpression(req.cronExpression);
  } catch {
    throw new AppError('VALIDATION_FAILED', { userMessage: 'Invalid cron expression.' });
  }

  try {
    validateChannelTarget(req.channel, req.target);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'INVALID_TARGET';
    throw new AppError('VALIDATION_FAILED', { userMessage: msg });
  }

  const scheduleId = randomUUID();
  const res = await tx.query<ScheduleDbRow>(
    `INSERT INTO report_schedule (id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9::timestamptz, $9::timestamptz)
     RETURNING id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at`,
    [scheduleId, companyId, req.name, req.reportKind, req.cronExpression, req.channel, req.target, actorId, occurredAt],
  );
  const row = res.rows[0]!;

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'report_schedule.create',
    targetTable: 'report_schedule',
    targetId: row.id,
    oldPayload: null,
    newPayload: mapSchedule(row),
    occurredAt,
  });

  return mapSchedule(row);
}

export async function updateScheduleStatus(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  scheduleId: string,
  status: 'active' | 'paused',
  occurredAt: string,
): Promise<ReportScheduleRecord> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can update report schedules.' });
  }

  const oldRes = await tx.query<ScheduleDbRow>(
    `SELECT id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at
       FROM report_schedule WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, scheduleId],
  );
  const oldRow = oldRes.rows[0];
  if (!oldRow) {
    throw new AppError('NOT_FOUND', { userMessage: 'Report schedule not found.' });
  }

  const res = await tx.query<ScheduleDbRow>(
    `UPDATE report_schedule
        SET status = $3, updated_at = $4::timestamptz
      WHERE company_id = $1 AND id = $2
      RETURNING id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at`,
    [companyId, scheduleId, status, occurredAt],
  );
  const row = res.rows[0]!;

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'report_schedule.update_status',
    targetTable: 'report_schedule',
    targetId: scheduleId,
    oldPayload: mapSchedule(oldRow),
    newPayload: mapSchedule(row),
    occurredAt,
  });

  return mapSchedule(row);
}

export async function dispatchSchedule(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  scheduleId: string,
  idempotencyKey: string,
  occurredAt: string,
): Promise<{ readonly schedule: ReportScheduleRecord; readonly dispatched: boolean }> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can dispatch report schedules.' });
  }

  const trimmedKey = idempotencyKey.trim();
  if (!trimmedKey) {
    throw new AppError('VALIDATION_FAILED', { userMessage: 'Idempotency-Key header required for dispatch.' });
  }

  const schedRes = await tx.query<ScheduleDbRow>(
    `SELECT id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at
       FROM report_schedule WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, scheduleId],
  );
  const schedRow = schedRes.rows[0];
  if (!schedRow) {
    throw new AppError('NOT_FOUND', { userMessage: 'Report schedule not found.' });
  }

  const namespacedJobKey = `dist:${scheduleId}:${trimmedKey}`;
  const existingJobRes = await tx.query<{ id: string }>(
    `SELECT id FROM job WHERE company_id = $1 AND kind = 'export.board_pack' AND idempotency_key = $2 LIMIT 1`,
    [companyId, namespacedJobKey],
  );

  if (existingJobRes.rows.length > 0) {
    return { schedule: mapSchedule(schedRow), dispatched: false };
  }

  const jobRes = await tx.query<{ id: string }>(
    `INSERT INTO job (company_id, kind, idempotency_key, status, attempts, payload, created_by, created_at, completed_at)
     VALUES ($1, 'export.board_pack', $2, 'completed', 1, $3::jsonb, $4, $5::timestamptz, $5::timestamptz)
     RETURNING id`,
    [companyId, namespacedJobKey, JSON.stringify({ scheduleId, reportKind: schedRow.report_kind }), actorId, occurredAt],
  );
  const jobId = jobRes.rows[0]!.id;

  const redacted = buildRedactedNotificationPayload({
    channel: schedRow.channel as DistributionChannel,
    periodCode: '2026-P01',
    alertCode: `schedule_${schedRow.report_kind}`,
    metricKey: schedRow.report_kind,
    rawNote: `Scheduled report dispatch for ${schedRow.name} to ${schedRow.target} by user ${actorId}`,
  });

  await tx.query(
    `UPDATE report_schedule
        SET last_dispatched_at = $3::timestamptz, updated_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [companyId, scheduleId, occurredAt],
  );

  const updatedSchedRes = await tx.query<ScheduleDbRow>(
    `SELECT id, company_id, name, report_kind, cron_expression, channel, target, status, created_by, last_dispatched_at, created_at, updated_at
       FROM report_schedule WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, scheduleId],
  );

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'report_schedule.dispatch',
    targetTable: 'report_schedule',
    targetId: scheduleId,
    oldPayload: null,
    newPayload: { jobId, scheduleId, redactedPayload: redacted },
    occurredAt,
  });

  return { schedule: mapSchedule(updatedSchedRes.rows[0]!), dispatched: true };
}

export async function listAlertRules(db: SqlExecutor, companyId: string): Promise<readonly AlertRuleRecord[]> {
  const res = await db.query<AlertDbRow>(
    `SELECT id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at
       FROM alert_rule
      WHERE company_id = $1
      ORDER BY created_at DESC`,
    [companyId],
  );
  return res.rows.map(mapAlert);
}

export async function createAlertRule(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  req: CreateAlertRuleRequest,
  occurredAt: string,
): Promise<AlertRuleRecord> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can create alert rules.' });
  }

  try {
    validateChannelTarget(req.channel, req.target);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'INVALID_TARGET';
    throw new AppError('VALIDATION_FAILED', { userMessage: msg });
  }

  let validatedThreshold: string;
  try {
    validatedThreshold = serialize(money(req.thresholdValue), STORAGE_SCALE);
  } catch {
    throw new AppError('VALIDATION_FAILED', { userMessage: 'Invalid threshold value.' });
  }

  const ruleId = randomUUID();
  const res = await tx.query<AlertDbRow>(
    `INSERT INTO alert_rule (id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9, $10::timestamptz, $10::timestamptz)
     RETURNING id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at`,
    [ruleId, companyId, req.ruleKey, req.metricKey, req.operator, validatedThreshold, req.channel, req.target, actorId, occurredAt],
  );
  const row = res.rows[0]!;

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'alert_rule.create',
    targetTable: 'alert_rule',
    targetId: row.id,
    oldPayload: null,
    newPayload: mapAlert(row),
    occurredAt,
  });

  return mapAlert(row);
}

export async function updateAlertRuleStatus(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  ruleId: string,
  status: 'active' | 'paused',
  occurredAt: string,
): Promise<AlertRuleRecord> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can update alert rules.' });
  }

  const oldRes = await tx.query<AlertDbRow>(
    `SELECT id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at
       FROM alert_rule WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, ruleId],
  );
  const oldRow = oldRes.rows[0];
  if (!oldRow) {
    throw new AppError('NOT_FOUND', { userMessage: 'Alert rule not found.' });
  }

  const res = await tx.query<AlertDbRow>(
    `UPDATE alert_rule
        SET status = $3, updated_at = $4::timestamptz
      WHERE company_id = $1 AND id = $2
      RETURNING id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at`,
    [companyId, ruleId, status, occurredAt],
  );
  const row = res.rows[0]!;

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'alert_rule.update_status',
    targetTable: 'alert_rule',
    targetId: ruleId,
    oldPayload: mapAlert(oldRow),
    newPayload: mapAlert(row),
    occurredAt,
  });

  return mapAlert(row);
}

export async function evaluateCompanyAlerts(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  req: EvaluateAlertsRequest,
  occurredAt: string,
): Promise<EvaluateAlertsResponse> {
  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [companyId, actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only owners or editors can evaluate alert rules.' });
  }

  const rulesRes = await tx.query<AlertDbRow>(
    `SELECT id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, status, created_by, created_at, updated_at
       FROM alert_rule WHERE company_id = $1`,
    [companyId],
  );

  const triggered: TriggeredAlertRecord[] = [];
  for (const dbRule of rulesRes.rows) {
    const rule = mapAlert(dbRule);
    const observedValue = req.observedMetrics[rule.metricKey];
    if (observedValue === undefined) {
      continue;
    }
    const isTriggered = evaluateAlertRule(
      {
        operator: rule.operator,
        thresholdValue: rule.thresholdValue,
        status: rule.status,
      },
      observedValue,
    );
    if (isTriggered) {
      const redacted = buildRedactedNotificationPayload({
        channel: rule.channel,
        periodCode: req.periodCode,
        alertCode: rule.ruleKey,
        metricKey: rule.metricKey,
        rawNote: `Alert triggered for ${rule.ruleKey} (${rule.metricKey} = ${observedValue} vs threshold ${rule.thresholdValue})`,
      });
      triggered.push({
        ruleId: rule.id,
        ruleKey: rule.ruleKey,
        metricKey: rule.metricKey,
        observedValue,
        thresholdValue: rule.thresholdValue,
        redactedPayload: redacted,
      });
    }
  }

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'alert_rule.evaluate',
    targetTable: 'alert_rule',
    targetId: companyId,
    oldPayload: null,
    newPayload: { periodCode: req.periodCode, evaluatedCount: rulesRes.rows.length, triggeredCount: triggered.length, triggered },
    occurredAt,
  });

  return {
    evaluatedCount: rulesRes.rows.length,
    triggered,
  };
}
