import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type { SubscriptionState, Tier } from '../../shared/billing.js';

interface BillingPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
}

export function BillingPanel({ client, companyId, isOwner }: BillingPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionState | null>(null);
  const [aiCalls, setAiCalls] = useState<number>(0);
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBilling = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await client.getBillingOverview(companyId);
      setSubscription(res.subscription);
      setAiCalls(res.usage.aiCallsLastHour);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load billing overview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBilling();
  }, [companyId]);

  const handleTierChange = async (tier: Tier) => {
    if (!isOwner) return;
    try {
      setUpdating(true);
      setError(null);
      const updated = await client.updateBillingSubscription(companyId, {
        tier,
        status: 'active',
        cancelAtPeriodEnd: false,
      });
      setSubscription(updated);
      setNotice(`Successfully updated subscription tier to ${tier.toUpperCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update subscription.');
    } finally {
      setUpdating(false);
    }
  };

  const handleCancelSubscription = async () => {
    if (!isOwner || !subscription) return;
    try {
      setUpdating(true);
      setError(null);
      const updated = await client.updateBillingSubscription(companyId, {
        tier: subscription.tier,
        status: subscription.status,
        cancelAtPeriodEnd: true,
      });
      setSubscription(updated);
      setNotice('Subscription scheduled for cancellation at period end.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel subscription.');
    } finally {
      setUpdating(false);
    }
  };

  const handleOpenPortal = async () => {
    try {
      const portal = await client.createBillingPortalSession(companyId);
      setNotice(`Sandbox portal session ready. Mode: ${portal.mode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open billing portal.');
    }
  };

  if (loading) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600">
        Loading billing & subscription overview...
      </div>
    );
  }

  const currentTier = subscription?.tier ?? 'starter';
  const currentStatus = subscription?.status ?? 'active';

  return (
    <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-6">
      <div className="flex items-center justify-between border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Billing & Entitlements</h2>
          <p className="text-sm text-slate-500">Manage subscription tiers, usage meters, and billing policies.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-3 py-1 bg-indigo-50 text-indigo-700 text-xs font-medium uppercase tracking-wider rounded border border-indigo-200">
            Tier: {currentTier}
          </span>
          <span className="px-3 py-1 bg-emerald-50 text-emerald-700 text-xs font-medium uppercase tracking-wider rounded border border-emerald-200">
            Status: {currentStatus}
          </span>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded">
          {error}
        </div>
      )}

      {notice && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
          <h3 className="text-sm font-medium text-slate-800">Usage Meters</h3>
          <div className="flex justify-between text-sm text-slate-600">
            <span>AI Egress Calls (Last Hour):</span>
            <span className="font-mono tabular-nums font-semibold text-slate-900">{aiCalls}</span>
          </div>
          <div className="flex justify-between text-sm text-slate-600">
            <span>Current Subscription ID:</span>
            <span className="font-mono text-xs text-slate-500">{subscription?.stripeSubscriptionId ?? 'Sandbox-Active'}</span>
          </div>
        </div>

        <div className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
          <h3 className="text-sm font-medium text-slate-800">Policy & Compliance Notice (L5)</h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            All subscriptions renew automatically unless canceled before the billing period end. Prorated refunds are issued in accordance with enterprise agreement terms. Zero fake credit card inputs or unauthorized charges are processed in sandbox mode.
          </p>
        </div>
      </div>

      {isOwner ? (
        <div className="space-y-4 pt-4 border-t border-slate-100">
          <h3 className="text-sm font-medium text-slate-800">Subscription Tier Management</h3>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={updating || currentTier === 'starter'}
              onClick={() => handleTierChange('starter')}
              className="px-4 py-2 bg-white border border-slate-300 text-slate-700 text-sm font-medium rounded hover:bg-slate-50 disabled:opacity-50"
            >
              Starter Tier
            </button>
            <button
              type="button"
              disabled={updating || currentTier === 'growth'}
              onClick={() => handleTierChange('growth')}
              className="px-4 py-2 bg-white border border-slate-300 text-slate-700 text-sm font-medium rounded hover:bg-slate-50 disabled:opacity-50"
            >
              Growth Tier
            </button>
            <button
              type="button"
              disabled={updating || currentTier === 'enterprise'}
              onClick={() => handleTierChange('enterprise')}
              className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded hover:bg-indigo-700 disabled:opacity-50"
            >
              Enterprise Tier
            </button>
            <button
              type="button"
              disabled={updating}
              onClick={handleOpenPortal}
              className="px-4 py-2 bg-slate-800 text-white text-sm font-medium rounded hover:bg-slate-900"
            >
              Open Sandbox Portal
            </button>
            {!subscription?.cancelAtPeriodEnd && (
              <button
                type="button"
                disabled={updating}
                onClick={handleCancelSubscription}
                className="px-4 py-2 bg-red-50 border border-red-200 text-red-700 text-sm font-medium rounded hover:bg-red-100"
              >
                Cancel at Period End
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="text-xs text-slate-500 italic pt-2">
          Subscription management is restricted to company owners.
        </div>
      )}
    </div>
  );
}
