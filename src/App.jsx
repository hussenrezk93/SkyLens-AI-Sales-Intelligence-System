import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { api, getSession, login, logout, onSessionChange } from './api.js';
import { LANGUAGES, adoptLanguage, setLanguage, useLanguage, useT } from './i18n.jsx';
import { Badge, Button, ErrorNote, Field, Input } from './ui.jsx';
import Brain from './views/Brain.jsx';
import Dashboard from './views/Dashboard.jsx';
import Campaigns from './views/Campaigns.jsx';
import Leads from './views/Leads.jsx';
import Learning from './views/Learning.jsx';
import Budget from './views/Budget.jsx';

/**
 * Preview UI for the SkyLens AI Sales Intelligence backend.
 *
 * Built to make what the API does visible, in white and blue, and expected to
 * be replaced once a real design arrives — so it is deliberately plain. What it
 * does take seriously is the rules the backend enforces: simulated leads are
 * labelled, actions the role cannot perform are hidden rather than failing, and
 * inferences are shown as inferences.
 */

const NAV = [
  { id: 'dashboard', label: 'Dashboard', permission: 'dashboard:view' },
  { id: 'brain', label: 'Company Brain', permission: 'brain:view' },
  { id: 'campaigns', label: 'Campaigns', permission: 'campaign:view' },
  { id: 'leads', label: 'Leads', permission: 'lead:view' },
  { id: 'learning', label: 'Learning', permission: 'learning:view' },
  { id: 'budget', label: 'Budget', permission: 'budget:view-summary' },
];

/** EN / العربية, with the page direction following the choice. */
function LanguageToggle() {
  const language = useLanguage();

  return (
    <div className="flex overflow-hidden rounded-lg border border-slate-200 text-xs">
      {[LANGUAGES.EN, LANGUAGES.AR].map(option => (
        <button
          key={option}
          type="button"
          onClick={() => setLanguage(option)}
          className={`px-2 py-1 font-medium transition ${
            language === option ? 'bg-blue-600 text-white' : 'bg-white text-slate-500 hover:text-slate-800'
          }`}
        >
          {option === LANGUAGES.AR ? 'العربية' : 'EN'}
        </button>
      ))}
    </div>
  );
}

function App() {
  const [session, setSession] = useState(getSession());
  const [view, setView] = useState('dashboard');
  const [campaignFilter, setCampaignFilter] = useState(null);
  const t = useT();
  const language = useLanguage();

  useEffect(() => onSessionChange(setSession), []);

  // The account carries a language (BRD 7.2); honour it until the user picks.
  useEffect(() => {
    if (session?.user?.language) adoptLanguage(session.user.language);
  }, [session?.user?.language]);

  if (!session) return <SignIn />;

  const allowed = NAV.filter(item => session.user.permissions.includes(item.permission));

  const openLeads = campaignId => {
    setCampaignFilter(campaignId);
    setView('leads');
  };

  return (
    // Keyed by language so a toggle remounts the tree: the views translate at
    // render through a module-level function rather than each subscribing.
    <div key={language} className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-6 py-3">
          <div className="flex items-center gap-3">
            <div className="flex size-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">S</div>
            <div>
              <div className="text-sm font-semibold text-slate-900">{t('SkyLens AI Sales Intelligence')}</div>
              <div className="text-xs text-slate-500">{session.user.company.name}</div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <LanguageToggle />
            <div className="text-end">
              <div className="text-sm font-medium text-slate-800">{session.user.name}</div>
              <div className="text-xs text-slate-500">{session.user.role.toLowerCase()}</div>
            </div>
            <Button variant="secondary" onClick={logout}>{t('Sign out')}</Button>
          </div>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 px-6">
          {allowed.map(item => (
            <button
              key={item.id}
              onClick={() => { setView(item.id); if (item.id !== 'leads') setCampaignFilter(null); }}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition ${
                view === item.id
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t(item.label)}
            </button>
          ))}
        </nav>
      </header>

      <SimulationNotice />

      <main className="mx-auto max-w-7xl px-6 py-6">
        {view === 'dashboard' && <Dashboard />}
        {view === 'brain' && <Brain />}
        {view === 'campaigns' && <Campaigns onOpenLeads={openLeads} />}
        {view === 'leads' && <Leads campaignId={campaignFilter} onClearCampaign={() => setCampaignFilter(null)} />}
        {view === 'learning' && <Learning />}
        {view === 'budget' && <Budget />}
      </main>
    </div>
  );
}

/**
 * BR-05 — the product must never let fabricated data pass as real.
 *
 * Shown site-wide when the AI provider is the mock, because that is a property
 * of the whole session rather than of one screen.
 */
function SimulationNotice() {
  const [simulated, setSimulated] = useState(false);
  const t = useT();

  useEffect(() => {
    api.readiness()
      .then(result => setSimulated(Boolean(result.data.aiSimulated)))
      .catch(() => setSimulated(false));
  }, []);

  if (!simulated) return null;

  return (
    <div className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-xs text-amber-900">
      <strong>{t('Simulated mode.')}</strong>{' '}
      {t('No AI key is configured, and no real source connector is registered — companies named')}{' '}
      <code>[SIMULATED]</code> {t('are fabricated and can never reach Qualified.')}
    </div>
  );
}

function SignIn() {
  const t = useT();
  const [email, setEmail] = useState('admin@skylens.local');
  const [password, setPassword] = useState('Admin!2345');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex justify-center"><LanguageToggle /></div>
        <div className="text-center">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-xl bg-blue-600 text-lg font-bold text-white">S</div>
          <h1 className="text-base font-semibold text-slate-900">{t('SkyLens AI Sales Intelligence')}</h1>
          <p className="mt-1 text-xs text-slate-500">{t('Sign in to continue')}</p>
        </div>

        <ErrorNote error={error} onDismiss={() => setError(null)} />

        <Field label={t('Email')}>
          <Input type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" />
        </Field>
        <Field label={t('Password')}>
          <Input type="password" required value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
        </Field>

        <Button type="submit" disabled={busy} className="w-full">{busy ? t('Signing in…') : t('Sign in')}</Button>

        <div className="border-t border-slate-100 pt-3 text-center text-xs text-slate-400">
          {t('Seeded accounts')}
          <div className="mt-1 flex justify-center gap-2">
            <Badge tone="blue">admin@skylens.local</Badge>
            <Badge tone="slate">sales@skylens.local</Badge>
          </div>
          <div className="mt-1">Admin!2345 · Sales!2345</div>
        </div>
      </form>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
