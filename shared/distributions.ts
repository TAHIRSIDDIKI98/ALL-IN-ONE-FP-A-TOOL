import { z } from 'zod';

export const DistributionChannelSchema = z.enum(['email', 'slack', 'teams', 'webhook']);
export type DistributionChannel = z.infer<typeof DistributionChannelSchema>;

export const DistributionStatusSchema = z.enum(['active', 'paused']);
export type DistributionStatus = z.infer<typeof DistributionStatusSchema>;

export const ReportKindSchema = z.enum(['board_pack', 'statements', 'bva']);
export type ReportKind = z.infer<typeof ReportKindSchema>;

export const AlertOperatorSchema = z.enum(['gt', 'lt', 'gte', 'lte']);
export type AlertOperator = z.infer<typeof AlertOperatorSchema>;

export const CreateReportScheduleRequestSchema = z.object({
  name: z.string().min(1),
  reportKind: ReportKindSchema,
  cronExpression: z.string().min(1),
  channel: DistributionChannelSchema,
  target: z.string().min(1),
});
export type CreateReportScheduleRequest = z.infer<typeof CreateReportScheduleRequestSchema>;

export const ReportScheduleRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  name: z.string(),
  reportKind: ReportKindSchema,
  cronExpression: z.string(),
  channel: DistributionChannelSchema,
  target: z.string(),
  status: DistributionStatusSchema,
  createdBy: z.string().uuid(),
  lastDispatchedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ReportScheduleRecord = z.infer<typeof ReportScheduleRecordSchema>;

export const CreateAlertRuleRequestSchema = z.object({
  ruleKey: z.string().min(1),
  metricKey: z.string().min(1),
  operator: AlertOperatorSchema,
  thresholdValue: z.string().min(1),
  channel: DistributionChannelSchema,
  target: z.string().min(1),
});
export type CreateAlertRuleRequest = z.infer<typeof CreateAlertRuleRequestSchema>;

export const AlertRuleRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  ruleKey: z.string(),
  metricKey: z.string(),
  operator: AlertOperatorSchema,
  thresholdValue: z.string(),
  channel: DistributionChannelSchema,
  target: z.string(),
  status: DistributionStatusSchema,
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AlertRuleRecord = z.infer<typeof AlertRuleRecordSchema>;

export const RedactedNotificationPayloadSchema = z.object({
  channel: DistributionChannelSchema,
  alertCode: z.string(),
  metricKey: z.string(),
  periodCode: z.string(),
  deepLink: z.string(),
  summary: z.string(),
  redactedCount: z.number().int().nonnegative(),
});
export type RedactedNotificationPayload = z.infer<typeof RedactedNotificationPayloadSchema>;

export const EvaluateAlertsRequestSchema = z.object({
  periodCode: z.string().min(1),
  observedMetrics: z.record(z.string(), z.string()),
});
export type EvaluateAlertsRequest = z.infer<typeof EvaluateAlertsRequestSchema>;

export const TriggeredAlertRecordSchema = z.object({
  ruleId: z.string().uuid(),
  ruleKey: z.string(),
  metricKey: z.string(),
  observedValue: z.string(),
  thresholdValue: z.string(),
  redactedPayload: RedactedNotificationPayloadSchema,
});
export type TriggeredAlertRecord = z.infer<typeof TriggeredAlertRecordSchema>;

export const EvaluateAlertsResponseSchema = z.object({
  evaluatedCount: z.number().int().nonnegative(),
  skippedRuleKeys: z.array(z.string()).optional(),
  deliveryStatus: z.enum(['simulated', 'delivered']).optional(),
  triggered: z.array(TriggeredAlertRecordSchema),
});
export type EvaluateAlertsResponse = z.infer<typeof EvaluateAlertsResponseSchema>;
