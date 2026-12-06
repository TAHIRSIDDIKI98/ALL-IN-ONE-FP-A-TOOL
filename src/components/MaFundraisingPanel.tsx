import { useEffect, useState, type ReactElement } from 'react';
import type { ApiClient } from '../api/client.js';
import type {
  EquityRoundRecord,
  MaTransactionRecord,
} from '../../shared/ma.js';

type PanelState = 'loading' | 'empty' | 'error' | 'populated';

interface MaFundraisingPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
}

/**
 * M&A accretion/dilution waterfall & cap-table ownership panel (`WI-0089C`, `/statements?tab=ma`).
 *
 * Every figure is rendered verbatim from the server's canonical decimal strings — the browser never
 * performs money arithmetic (`TASTE2`), the panel is a `<section>` so the page keeps its single
 * `<h1>` (`U1`), and no `.rounded-full` status pills are used (`TASTE1`).
 */
export function MaFundraisingPanel({ client, companyId, isOwner }: MaFundraisingPanelProps): ReactElement {
  const [state, setState] = useState<PanelState>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transactions, setTransactions] = useState<readonly MaTransactionRecord[]>([]);
  const [rounds, setRounds] = useState<readonly EquityRoundRecord[]>([]);

  useEffect(() => {
    let active = true;
    async function load(): Promise<void> {
      setState('loading');
      setErrorMessage(null);
      try {
        const [txRes, roundRes] = await Promise.all([
          client.listMaTransactions(companyId),
          client.listEquityRounds(companyId),
        ]);
        if (!active) return;
        setTransactions(txRes);
        setRounds(roundRes);
        setState(txRes.length === 0 && roundRes.length === 0 ? 'empty' : 'populated');
      } catch (error) {
        if (!active) return;
        setErrorMessage(error instanceof Error ? error.message : 'Failed to load M&A and cap-table analytics.');
        setState('error');
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [client, companyId]);

  if (state === 'loading') {
    return (
      <section
        aria-labelledby="ma-panel-heading"
        className="rounded border border-slate-200 bg-white p-4"
      >
        <h2 id="ma-panel-heading" className="text-base font-semibold text-slate-900">
          M&amp;A Purchase Accounting &amp; Cap Table
        </h2>
        <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-600">
          Loading M&amp;A accretion analysis and cap-table instruments...
        </p>
      </section>
    );
  }

  if (state === 'error') {
    return (
      <section
        aria-labelledby="ma-panel-heading"
        className="rounded border border-red-200 bg-red-50 p-4"
      >
        <h2 id="ma-panel-heading" className="text-base font-semibold text-red-900">
          M&amp;A Purchase Accounting &amp; Cap Table
        </h2>
        <div role="alert" className="mt-2 text-sm text-red-800">
          {errorMessage ?? 'M&A analytics could not be loaded.'}
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="ma-panel-heading"
      className="space-y-4 rounded border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="ma-panel-heading" className="text-base font-semibold text-slate-900">
            M&amp;A Purchase Accounting &amp; Cap Table
          </h2>
          <p className="text-xs text-slate-600">
            ASC 805 pro-forma consolidation, EPS accretion/dilution bridge, and priced-round + SAFE
            ownership. Analytical scenario only — nothing here posts to closed GL actuals.
          </p>
        </div>
        <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
          {isOwner ? 'Owner write access' : 'Read-only'}
        </span>
      </div>

      {state === 'empty' ? (
        <p className="rounded border border-dashed border-slate-300 px-3 py-4 text-sm text-slate-600">
          No acquisition scenarios or fundraising rounds have been recorded for this company yet.
        </p>
      ) : (
        <>
          <div>
            <h3 className="text-sm font-semibold text-slate-800">Acquisition accretion / dilution</h3>
            {transactions.length === 0 ? (
              <p className="mt-1 text-xs text-slate-600">No acquisition scenarios recorded yet.</p>
            ) : (
              <table className="mt-2 w-full text-left text-xs">
                <caption className="sr-only">Acquisition scenarios with goodwill and EPS bridge</caption>
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th scope="col" className="py-1 pr-2 font-medium">Deal</th>
                    <th scope="col" className="py-1 pr-2 font-medium">Consideration</th>
                    <th scope="col" className="py-1 pr-2 font-medium">Goodwill</th>
                    <th scope="col" className="py-1 pr-2 font-medium">Pro-forma EPS</th>
                    <th scope="col" className="py-1 font-medium">Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => (
                    <tr key={tx.id} className="border-b border-slate-100">
                      <td className="py-1 pr-2 text-slate-900">{tx.dealName}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{tx.purchasePrice}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{tx.goodwill}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{tx.proFormaEps}</td>
                      <td className="py-1">
                        <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          {tx.accretionStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800">Cap-table ownership</h3>
            {rounds.length === 0 ? (
              <p className="mt-1 text-xs text-slate-600">No fundraising rounds recorded yet.</p>
            ) : (
              <table className="mt-2 w-full text-left text-xs">
                <caption className="sr-only">Fundraising rounds with post-round share counts</caption>
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th scope="col" className="py-1 pr-2 font-medium">Round</th>
                    <th scope="col" className="py-1 pr-2 font-medium">Pre-money</th>
                    <th scope="col" className="py-1 pr-2 font-medium">New money</th>
                    <th scope="col" className="py-1 pr-2 font-medium">Post-round shares</th>
                    <th scope="col" className="py-1 font-medium">Founder %</th>
                  </tr>
                </thead>
                <tbody>
                  {rounds.map((round) => (
                    <tr key={round.id} className="border-b border-slate-100">
                      <td className="py-1 pr-2 text-slate-900">{round.roundName}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{round.preMoneyValuation}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{round.newMoneyInvested}</td>
                      <td className="py-1 pr-2 font-mono tabular-nums text-slate-700">{round.postRoundTotalShares}</td>
                      <td className="py-1 font-mono tabular-nums text-slate-700">{round.founderOwnershipPct}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
}
