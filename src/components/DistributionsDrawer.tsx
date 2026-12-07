import React, { useEffect, useRef, useState, useTransition, type KeyboardEvent } from 'react';
import type { ApiClient } from '../api/client.js';
import type {
  ReportScheduleRecord,
  AlertRuleRecord,
  ReportKind,
  DistributionChannel,
  AlertOperator,
} from '../../shared/distributions.js';

interface DistributionsDrawerProps {
  readonly companyId: string;
  readonly client: ApiClient;
  readonly onClose: () => void;
}

export const DistributionsDrawer: React.FC<DistributionsDrawerProps> = ({
  companyId,
  client,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'schedules' | 'alerts'>('schedules');
  const [schedules, setSchedules] = useState<readonly ReportScheduleRecord[]>([]);
  const [alerts, setAlerts] = useState<readonly AlertRuleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const scheduleTabRef = useRef<HTMLButtonElement | null>(null);
  const alertTabRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // New Schedule form
  const [schedName, setSchedName] = useState('');
  const [schedReportKind, setSchedReportKind] = useState<ReportKind>('board_pack');
  const [schedCron, setSchedCron] = useState('0 8 * * 1');
  const [schedChannel, setSchedChannel] = useState<DistributionChannel>('email');
  const [schedTarget, setSchedTarget] = useState('finance@example.com');

  // New Alert rule form
  const [alertRuleKey, setAlertRuleKey] = useState('');
  const [alertMetricKey, setAlertMetricKey] = useState('net_burn');
  const [alertOperator, setAlertOperator] = useState<AlertOperator>('gt');
  const [alertThreshold, setAlertThreshold] = useState('50000.00');
  const [alertChannel, setAlertChannel] = useState<DistributionChannel>('slack');
  const [alertTarget, setAlertTarget] = useState('https://hooks.slack.com/services/test');

  const loadData = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [sch, alt] = await Promise.all([
        client.listReportSchedules(companyId),
        client.listAlertRules(companyId),
      ]);
      setSchedules(sch);
      setAlerts(alt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load distributions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [companyId]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previousFocus?.focus?.();
    };
  }, []);

  const handleCreateSchedule = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      try {
        await client.createReportSchedule(companyId, {
          name: schedName,
          reportKind: schedReportKind,
          cronExpression: schedCron,
          channel: schedChannel,
          target: schedTarget,
        });
        setSuccessMsg('Report schedule created successfully.');
        setSchedName('');
        await loadData();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create schedule.');
      }
    });
  };

  const handleToggleScheduleStatus = (scheduleId: string, currentStatus: 'active' | 'paused') => {
    const nextStatus = currentStatus === 'active' ? 'paused' : 'active';
    startTransition(async () => {
      try {
        await client.setReportScheduleStatus(companyId, scheduleId, nextStatus);
        await loadData();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to update schedule status.');
      }
    });
  };

  const handleDispatchSchedule = (scheduleId: string) => {
    startTransition(async () => {
      try {
        const idempotencyKey = `disp-${Date.now()}`;
        const res = await client.dispatchReportSchedule(companyId, scheduleId, idempotencyKey);
        setSuccessMsg(res.dispatched ? 'Schedule dispatched successfully.' : 'Schedule dispatch idempotently replayed.');
        await loadData();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Dispatch failed.');
      }
    });
  };

  const handleCreateAlert = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      try {
        await client.createAlertRule(companyId, {
          ruleKey: alertRuleKey,
          metricKey: alertMetricKey,
          operator: alertOperator,
          thresholdValue: alertThreshold,
          channel: alertChannel,
          target: alertTarget,
        });
        setSuccessMsg('Alert rule created successfully.');
        setAlertRuleKey('');
        await loadData();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create alert rule.');
      }
    });
  };

  const handleToggleAlertStatus = (ruleId: string, currentStatus: 'active' | 'paused') => {
    const nextStatus = currentStatus === 'active' ? 'paused' : 'active';
    startTransition(async () => {
      try {
        await client.setAlertRuleStatus(companyId, ruleId, nextStatus);
        await loadData();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to update alert status.');
      }
    });
  };

  const handleDrawerTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const nextTab: 'schedules' | 'alerts' =
      event.key === 'Home'
        ? 'schedules'
        : event.key === 'End'
          ? 'alerts'
          : activeTab === 'schedules'
            ? 'alerts'
            : 'schedules';
    setActiveTab(nextTab);
    (nextTab === 'schedules' ? scheduleTabRef : alertTabRef).current?.focus();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="distributions-drawer-title"
        className="w-full max-w-xl h-full bg-white shadow-2xl flex flex-col overflow-y-auto p-6"
      >
        <div className="flex items-center justify-between pb-4 border-b border-gray-200">
          <div>
            <h2 id="distributions-drawer-title" className="text-xl font-bold text-gray-900">
              Scheduled Distributions &amp; Alerts
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              SEC10 compliant PII/amount redaction &amp; deep links.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close Scheduled Distributions and Alerts dialog"
            className="px-3 py-1.5 text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-sm"
          >
            Close
          </button>
        </div>

        {errorMsg && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-sm text-sm text-red-700">
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div className="mt-4 p-3 bg-emerald-50 border border-emerald-200 rounded-sm text-sm text-emerald-700">
            {successMsg}
          </div>
        )}

        <div
          role="tablist"
          aria-label="Distribution configuration sections"
          onKeyDown={handleDrawerTabKeyDown}
          className="flex gap-2 mt-4 border-b border-gray-200 pb-2"
        >
          <button
            ref={scheduleTabRef}
            id="dist-tab-schedules"
            type="button"
            role="tab"
            aria-selected={activeTab === 'schedules'}
            aria-controls="dist-panel-schedules"
            tabIndex={activeTab === 'schedules' ? 0 : -1}
            onClick={() => setActiveTab('schedules')}
            className={`px-4 py-2 text-sm font-medium rounded-sm ${
              activeTab === 'schedules'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            Report Schedules ({schedules.length})
          </button>
          <button
            ref={alertTabRef}
            id="dist-tab-alerts"
            type="button"
            role="tab"
            aria-selected={activeTab === 'alerts'}
            aria-controls="dist-panel-alerts"
            tabIndex={activeTab === 'alerts' ? 0 : -1}
            onClick={() => setActiveTab('alerts')}
            className={`px-4 py-2 text-sm font-medium rounded-sm ${
              activeTab === 'alerts'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            Threshold Alerts ({alerts.length})
          </button>
        </div>

        <div
          role="tabpanel"
          id={activeTab === 'schedules' ? 'dist-panel-schedules' : 'dist-panel-alerts'}
          aria-labelledby={activeTab === 'schedules' ? 'dist-tab-schedules' : 'dist-tab-alerts'}
          className="mt-4 flex-1"
        >
          {loading ? (
            <div className="text-center py-10 text-sm text-gray-500">Loading configurations...</div>
          ) : activeTab === 'schedules' ? (
            <div className="space-y-6">
              <form onSubmit={handleCreateSchedule} className="p-4 bg-gray-50 rounded-sm border border-gray-200 space-y-3">
                <h3 className="text-sm font-semibold text-gray-900">Add Report Schedule</h3>
                <div>
                  <label htmlFor="dist-sched-name" className="block text-xs font-medium text-gray-700 mb-1">Schedule Name</label>
                  <input
                    id="dist-sched-name"
                    type="text"
                    required
                    value={schedName}
                    onChange={(e) => setSchedName(e.target.value)}
                    placeholder="Weekly Board Pack"
                    className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="dist-sched-kind" className="block text-xs font-medium text-gray-700 mb-1">Report Kind</label>
                    <select
                      id="dist-sched-kind"
                      value={schedReportKind}
                      onChange={(e) => setSchedReportKind(e.target.value as ReportKind)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    >
                      <option value="board_pack">Board Pack</option>
                      <option value="statements">Financial Statements</option>
                      <option value="bva">Budget vs Actual</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dist-sched-cron" className="block text-xs font-medium text-gray-700 mb-1">Cron Expression</label>
                    <input
                      id="dist-sched-cron"
                      type="text"
                      required
                      value={schedCron}
                      onChange={(e) => setSchedCron(e.target.value)}
                      placeholder="0 8 * * 1"
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="dist-sched-channel" className="block text-xs font-medium text-gray-700 mb-1">Channel</label>
                    <select
                      id="dist-sched-channel"
                      value={schedChannel}
                      onChange={(e) => setSchedChannel(e.target.value as DistributionChannel)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    >
                      <option value="email">Email</option>
                      <option value="slack">Slack Webhook</option>
                      <option value="teams">Teams Webhook</option>
                      <option value="webhook">Generic Webhook</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dist-sched-target" className="block text-xs font-medium text-gray-700 mb-1">Target (Email or https://)</label>
                    <input
                      id="dist-sched-target"
                      type="text"
                      required
                      value={schedTarget}
                      onChange={(e) => setSchedTarget(e.target.value)}
                      placeholder="finance@example.com"
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-sm"
                >
                  Create Schedule
                </button>
              </form>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-gray-900">Active Schedules</h3>
                {schedules.length === 0 ? (
                  <div className="text-sm text-gray-500 italic p-4 text-center bg-gray-50 border border-dashed border-gray-300 rounded-sm">
                    No report schedules configured.
                  </div>
                ) : (
                  schedules.map((sch) => (
                    <div key={sch.id} className="p-4 border border-gray-200 rounded-sm bg-white shadow-xs space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sm text-gray-900">{sch.name}</span>
                        <span className={`px-2 py-0.5 text-xs font-medium border rounded-sm ${sch.status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                          {sch.status}
                        </span>
                      </div>
                      <div className="text-xs text-gray-600 grid grid-cols-2 gap-2">
                        <div>Kind: <span className="font-mono">{sch.reportKind}</span></div>
                        <div>Cron: <span className="font-mono">{sch.cronExpression}</span></div>
                        <div>Channel: <span className="font-mono">{sch.channel}</span></div>
                        <div>Target: <span className="font-mono truncate">{sch.target}</span></div>
                      </div>
                      <div className="flex gap-2 pt-2 border-t border-gray-100">
                        <button
                          type="button"
                          onClick={() => handleToggleScheduleStatus(sch.id, sch.status)}
                          className="px-2.5 py-1 text-xs font-medium border border-gray-300 rounded-sm hover:bg-gray-50"
                        >
                          {sch.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDispatchSchedule(sch.id)}
                          className="px-2.5 py-1 text-xs font-medium bg-gray-900 text-white rounded-sm hover:bg-gray-800"
                        >
                          Test Dispatch
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <form onSubmit={handleCreateAlert} className="p-4 bg-gray-50 rounded-sm border border-gray-200 space-y-3">
                <h3 className="text-sm font-semibold text-gray-900">Add Threshold Alert Rule</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="dist-alert-rule-key" className="block text-xs font-medium text-gray-700 mb-1">Rule Key</label>
                    <input
                      id="dist-alert-rule-key"
                      type="text"
                      required
                      value={alertRuleKey}
                      onChange={(e) => setAlertRuleKey(e.target.value)}
                      placeholder="cash_floor_breach"
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="dist-alert-metric-key" className="block text-xs font-medium text-gray-700 mb-1">Metric Key</label>
                    <input
                      id="dist-alert-metric-key"
                      type="text"
                      required
                      value={alertMetricKey}
                      onChange={(e) => setAlertMetricKey(e.target.value)}
                      placeholder="ending_cash"
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="dist-alert-operator" className="block text-xs font-medium text-gray-700 mb-1">Operator</label>
                    <select
                      id="dist-alert-operator"
                      value={alertOperator}
                      onChange={(e) => setAlertOperator(e.target.value as AlertOperator)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    >
                      <option value="gt">&gt;</option>
                      <option value="lt">&lt;</option>
                      <option value="gte">&ge;</option>
                      <option value="lte">&le;</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label htmlFor="dist-alert-threshold" className="block text-xs font-medium text-gray-700 mb-1">Threshold Value</label>
                    <input
                      id="dist-alert-threshold"
                      type="text"
                      required
                      value={alertThreshold}
                      onChange={(e) => setAlertThreshold(e.target.value)}
                      placeholder="50000.00"
                      className="w-full px-3 py-1.5 text-sm font-mono tabular-nums border border-gray-300 rounded-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="dist-alert-channel" className="block text-xs font-medium text-gray-700 mb-1">Channel</label>
                    <select
                      id="dist-alert-channel"
                      value={alertChannel}
                      onChange={(e) => setAlertChannel(e.target.value as DistributionChannel)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    >
                      <option value="email">Email</option>
                      <option value="slack">Slack Webhook</option>
                      <option value="teams">Teams Webhook</option>
                      <option value="webhook">Generic Webhook</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dist-alert-target" className="block text-xs font-medium text-gray-700 mb-1">Target (https:// or email)</label>
                    <input
                      id="dist-alert-target"
                      type="text"
                      required
                      value={alertTarget}
                      onChange={(e) => setAlertTarget(e.target.value)}
                      placeholder="https://hooks.slack.com/..."
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-sm"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-sm"
                >
                  Create Alert Rule
                </button>
              </form>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-gray-900">Active Alert Rules</h3>
                {alerts.length === 0 ? (
                  <div className="text-sm text-gray-500 italic p-4 text-center bg-gray-50 border border-dashed border-gray-300 rounded-sm">
                    No alert rules configured.
                  </div>
                ) : (
                  alerts.map((alt) => (
                    <div key={alt.id} className="p-4 border border-gray-200 rounded-sm bg-white shadow-xs space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sm text-gray-900">{alt.ruleKey}</span>
                        <span className={`px-2 py-0.5 text-xs font-medium border rounded-sm ${alt.status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                          {alt.status}
                        </span>
                      </div>
                      <div className="text-xs text-gray-600 grid grid-cols-2 gap-2">
                        <div>Metric: <span className="font-mono">{alt.metricKey}</span></div>
                        <div>Condition: <span className="font-mono">{alt.operator} {alt.thresholdValue}</span></div>
                        <div>Channel: <span className="font-mono">{alt.channel}</span></div>
                        <div>Target: <span className="font-mono truncate">{alt.target}</span></div>
                      </div>
                      <div className="flex gap-2 pt-2 border-t border-gray-100">
                        <button
                          type="button"
                          onClick={() => handleToggleAlertStatus(alt.id, alt.status)}
                          className="px-2.5 py-1 text-xs font-medium border border-gray-300 rounded-sm hover:bg-gray-50"
                        >
                          {alt.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        <div className="mt-6 pt-4 border-t border-gray-200 text-xs text-gray-500 text-center">
          Notifications redact raw GL amounts and PII (SEC10); deep links open /board-pack directly.
        </div>
      </div>
    </div>
  );
};
