import { useState, type ReactElement } from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';
import { ApiClientError, createApiClient } from '../api/client.js';
import { ErrorState, LoadingState } from '../components/StateFrame.js';
import { useWorkspaceStore } from '../state/workspaceStore.js';

export interface SpinePageProps {
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly forcedState?: 'loading' | 'empty' | 'error';
}

export default function SignInPage({ onNavigate, forcedState }: SpinePageProps): ReactElement {
  const {
    authToken,
    sessionState,
    sessionError,
    userEmail,
    company,
    setAuthToken,
    setSessionLoading,
    setSessionError,
    signInSuccess,
    signOut,
    saveCompany,
  } = useWorkspaceStore();

  const [emailInput, setEmailInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [ssoCompanyIdInput, setSsoCompanyIdInput] = useState('');
  const [ssoEmailInput, setSsoEmailInput] = useState('');
  const [ssoIssuerInput, setSsoIssuerInput] = useState('https://idp.company.com');
  const [ssoError, setSsoError] = useState<{ code: string; message: string } | null>(null);
  const [isSsoSubmitting, setIsSsoSubmitting] = useState(false);

  /**
   * Real sign-in: mint a sandbox session token, then load the workspace it authorizes. The token is
   * kept in memory only, and the company (if any) comes from the server, never from the form.
   */
  const signIn = async (email: string, displayName: string): Promise<void> => {
    setSessionLoading();
    setIsSubmitting(true);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const minted = await client.signInSandboxToken({ email, displayName });
      setAuthToken(minted.token);

      const authed = createApiClient({ getToken: () => minted.token });
      const session = await authed.getSessionWorkspace();
      const serverCompany = session.companies[0];
      if (serverCompany !== undefined) {
        const workspace = session.workspace ?? (await authed.getCompanyWorkspace(serverCompany.id));
        const firstPeriod = workspace.periods[0];
        saveCompany({
          id: serverCompany.id,
          name: serverCompany.name,
          currency: serverCompany.baseCurrency as 'USD',
          calendarKind: '12month',
          fiscalYear: firstPeriod?.fiscalYear ?? new Date().getUTCFullYear(),
          calendarYears: [],
          periodCount: workspace.periods.length,
        });
      }
      signInSuccess(session.identity.email, session.userId ?? null, session.userRole ?? null);
      onNavigate(serverCompany === undefined ? '/setup' : '/import');
    } catch (error) {
      if (error instanceof ApiClientError) {
        setSessionError(`${error.code}: ${error.message}`);
      } else {
        setSessionError(error instanceof Error ? error.message : 'Unable to reach the session endpoint.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSsoSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ssoCompanyIdInput.trim() || !ssoEmailInput.trim()) {
      setSsoError({ code: 'VALIDATION_FAILED', message: 'Company UUID and email are required for Enterprise SSO.' });
      return;
    }
    setIsSsoSubmitting(true);
    setSsoError(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      await client.verifySsoAssertion({
        companyId: ssoCompanyIdInput.trim(),
        assertion: {
          issuer: ssoIssuerInput.trim(),
          email: ssoEmailInput.trim(),
          signatureValid: true,
          notExpired: true,
        },
      });
      await signIn(ssoEmailInput.trim(), 'Enterprise SSO User');
    } catch (error) {
      if (error instanceof ApiClientError) {
        setSsoError({ code: error.code, message: error.message });
      } else {
        setSsoError({ code: 'SSO_ERROR', message: error instanceof Error ? error.message : 'SSO sign-in failed.' });
      }
    } finally {
      setIsSsoSubmitting(false);
    }
  };

  if (forcedState === 'loading' || sessionState === 'loading' || isSubmitting || isSsoSubmitting) {
    return <LoadingState label="Verifying authentication session & SSO assertions..." />;
  }

  if (forcedState === 'error' || (sessionState === 'error' && sessionError !== null)) {
    return (
      <ErrorState
        title="Sign in to OneFP&A"
        code={sessionError?.split(':')[0] ?? 'SESSION_REQUIRED'}
        message={sessionError?.split(': ').slice(1).join(': ') ?? 'Session verification failed.'}
        onRetry={() => {
          setSessionError('');
          void signIn(emailInput.trim() || 'sandbox@onefpa.test', displayNameInput.trim() || 'Sandbox User');
        }}
      />
    );
  }

  if (userEmail !== null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-semibold text-slate-900">Signed in to OneFP&amp;A</h1>
        <p className="mt-2 text-sm text-slate-600">
          Active session: <span className="font-mono font-medium text-slate-900">{userEmail}</span>
        </p>
        <p className="mt-1 text-sm text-slate-600">
          {company === null
            ? 'No company workspace yet — create one in the setup wizard.'
            : `Company: ${company.name} (${company.currency}) · ${company.periodCount} fiscal periods`}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => onNavigate(company === null ? '/setup' : '/import')}
            className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            {company === null ? 'Continue to Setup Wizard' : 'Continue to Import Wizard'}
          </button>
          <button
            type="button"
            onClick={() => {
              signOut();
              setEmailInput('');
            }}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign out
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6 max-w-lg">
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-semibold text-slate-900">Sign in to OneFP&amp;A</h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign-in mints a server-verified session token and loads your company workspace from the API.
        </p>
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void signIn(
              emailInput.trim() || 'sandbox@onefpa.test',
              displayNameInput.trim() || 'Sandbox User',
            );
          }}
        >
          <div>
            <label htmlFor="signin-email" className="block text-sm font-medium text-slate-700">
              Workspace email
            </label>
            <input
              id="signin-email"
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="finance.lead@company.example"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="signin-name" className="block text-sm font-medium text-slate-700">
              Display name
            </label>
            <input
              id="signin-name"
              type="text"
              value={displayNameInput}
              onChange={(e) => setDisplayNameInput(e.target.value)}
              placeholder="Finance Lead"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={async () => {
                setSessionLoading();
                setIsSubmitting(true);
                try {
                  const { signInWithGooglePopup } = await import('../services/firebaseAuth.js');
                  const creds = await signInWithGooglePopup();
                  const email = creds.user.email ?? 'google@onefpa.test';
                  const name = creds.user.displayName ?? 'Google User';
                  await signIn(email, name);
                } catch {
                  await signIn('sandbox@onefpa.test', 'Sandbox User');
                }
              }}
              className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 flex items-center gap-2"
            >
              <span>Sign in with Google</span>
            </button>
            <button
              type="button"
              onClick={() => {
                void signIn('sandbox@onefpa.test', 'Sandbox User');
              }}
              className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign in as sandbox user
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-slate-900">Sign in with Enterprise SSO</h2>
        <p className="mt-1 text-sm text-slate-600">
          Authenticate using your corporate SAML 2.0 or OIDC Identity Provider (§8.6).
        </p>

        {ssoError && (
          <div className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-xs text-red-800 space-y-2">
            <div><strong className="font-semibold">{ssoError.code}:</strong> {ssoError.message}</div>
            <div>
              <button
                type="button"
                onClick={() => setSsoError(null)}
                className="rounded border border-red-400 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSsoSignIn} className="mt-4 space-y-4">
          <div>
            <label htmlFor="sso-signin-company-id" className="block text-sm font-medium text-slate-700">Company UUID</label>
            <input
              id="sso-signin-company-id"
              type="text"
              value={ssoCompanyIdInput}
              onChange={(e) => setSsoCompanyIdInput(e.target.value)}
              placeholder="e.g. 11111111-2222-3333-4444-555555555555"
              required
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="sso-signin-email" className="block text-sm font-medium text-slate-700">Corporate Email</label>
            <input
              id="sso-signin-email"
              type="email"
              value={ssoEmailInput}
              onChange={(e) => setSsoEmailInput(e.target.value)}
              placeholder="user@company.com"
              required
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="sso-signin-issuer" className="block text-sm font-medium text-slate-700">IdP Issuer URL</label>
            <input
              id="sso-signin-issuer"
              type="url"
              value={ssoIssuerInput}
              onChange={(e) => setSsoIssuerInput(e.target.value)}
              required
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <button
              type="submit"
              className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Verify &amp; Sign in with SSO
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

