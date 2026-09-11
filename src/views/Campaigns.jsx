import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, can } from '../api.js';
import {
  Badge, Button, Card, Empty, ErrorNote, Field, Input, Loading, Select, StatusBadge,
  Table, duration, money, when,
} from '../ui.jsx';
import { translate as t } from '../i18n.jsx';
import { clearDraft, readDraft, writeDraft } from '../drafts.js';

/**
 * Campaign setup and generation (BRD 7.2, 7.8).
 *
 * The interesting part is the run itself: Generate returns immediately and the
 * job is polled, so finished leads appear while the rest are still processing
 * (FR-GN-04).
 */
export default function Campaigns({ onOpenLeads }) {
  const [campaigns, setCampaigns] = useState(null);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState(null);

  const load = useCallback(async () => {
    try {
      const result = await api.campaigns({ pageSize: 50 });
      setCampaigns(result.data);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (error && !campaigns) return <ErrorNote error={error} />;
  if (!campaigns) return <Loading />;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{t('Campaigns')}</h1>
          <p className="text-sm text-slate-500">{t('BRD 7.2 — targeting, quality mode and the pre-Generate estimate.')}</p>
        </div>
        {can('campaign:create') && (
          <Button onClick={() => setCreating(true)}>{t('New campaign')}</Button>
        )}
      </div>

      <ErrorNote error={error} onDismiss={() => setError(null)} />

      {creating && (
        <CreateCampaign
          onCancel={() => setCreating(false)}
          onCreated={async () => { setCreating(false); await load(); }}
        />
      )}

      <Card title={`${campaigns.length} campaign${campaigns.length === 1 ? '' : 's'}`}>
        {campaigns.length === 0 ? (
          <Empty>{t('No campaigns yet. Create one to generate leads.')}</Empty>
        ) : (
          <Table head={['Name', 'Service', 'Mode', 'Requested', 'Leads', 'Status', '']}>
            {campaigns.map(campaign => (
              <tr key={campaign.id} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-medium text-slate-900">{campaign.name}</td>
                <td className="px-3 py-2 text-slate-600">{campaign.service.name}</td>
                <td className="px-3 py-2"><Badge tone="blue">{campaign.qualityMode.replace(/_/g, ' ').toLowerCase()}</Badge></td>
                <td className="px-3 py-2 tabular-nums text-slate-600">{campaign.requestedLeads}</td>
                <td className="px-3 py-2 tabular-nums text-slate-600">{campaign._count.campaignLeads}</td>
                <td className="px-3 py-2"><StatusBadge value={campaign.status} /></td>
                <td className="px-3 py-2 text-end whitespace-nowrap">
                  <Button variant="ghost" onClick={() => setSelected(campaign.id)}>{t('Open')}</Button>
                  {campaign._count.campaignLeads > 0 && (
                    <Button variant="ghost" onClick={() => onOpenLeads(campaign.id)}>{t('Leads')}</Button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {selected && (
        <CampaignDetail
          campaignId={selected}
          onClose={() => setSelected(null)}
          onChanged={load}
          onOpenLeads={onOpenLeads}
        />
      )}
    </div>
  );
}

function CreateCampaign({ onCancel, onCreated }) {
  const [services, setServices] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const draftRef = useRef(readDraft('campaign'));
  const [form, setForm] = useState(
    () =>
      draftRef.current ?? {
        name: '',
        serviceId: '',
        industries: '',
        locations: '',
        companySizes: '',
        qualityMode: 'BALANCED',
        requestedLeads: 10,
        goal: '',
      },
  );

  // Kept so a reload mid-form does not cost the targeting that was typed.
  useEffect(() => writeDraft('campaign', form), [form]);

  useEffect(() => {
    Promise.all([
      api.services(),
      api.brain().catch(err => (err.status === 404 ? { data: null } : Promise.reject(err))),
    ])
      .then(([serviceResult, brainResult]) => {
        setServices(serviceResult.data);
        const icp = brainResult.data?.icp ?? {};
        const asList = value => (Array.isArray(value) ? value.join(', ') : '');

        setForm(current => ({
          ...current,
          serviceId: current.serviceId || (serviceResult.data[0]?.id ?? ''),
          industries: current.industries || asList(icp.industries),
          locations: current.locations || asList(icp.locations),
          companySizes: current.companySizes || asList(icp.companySizes),
        }));
      })
      .catch(setError);
  }, []);

  const list = value => value.split(',').map(item => item.trim()).filter(Boolean);

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      await api.createCampaign({
        name: form.name,
        serviceId: form.serviceId,
        goal: form.goal || undefined,
        qualityMode: form.qualityMode,
        requestedLeads: Number(form.requestedLeads),
        targetFilters: {
          industries: list(form.industries),
          locations: list(form.locations),
          companySizes: list(form.companySizes),
        },
      });
      // Created: the draft has served its purpose and must not come back the
      // next time the form opens.
      clearDraft('campaign');
      await onCreated();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('New campaign')} subtitle={t('FR-CA-02 — one service per campaign keeps search and scoring sharp.')}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')}>
            <Input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder={t('Q4 retail push')} />
          </Field>
          <Field label={t('Service')}>
            <Select required value={form.serviceId} onChange={e => setForm({ ...form, serviceId: e.target.value })}>
              {services.map(service => <option key={service.id} value={service.id}>{service.name}</option>)}
            </Select>
          </Field>
          <Field label={t('Industries')} hint={t('Comma separated. At least one is required.')}>
            <Input required value={form.industries} onChange={e => setForm({ ...form, industries: e.target.value })} />
          </Field>
          <Field label={t('Locations')} hint={t('Comma separated. At least one is required.')}>
            <Input required value={form.locations} onChange={e => setForm({ ...form, locations: e.target.value })} />
          </Field>
          <Field label={t('Company sizes')} hint={t('Optional in the MVP (FR-CA-02).')}>
            <Input value={form.companySizes} onChange={e => setForm({ ...form, companySizes: e.target.value })} placeholder={t('51-200, 201-500')} />
          </Field>
          <Field label={t('Quality mode')} hint={t('BRD 7.7 — quality against volume and cost.')}>
            <Select value={form.qualityMode} onChange={e => setForm({ ...form, qualityMode: e.target.value })}>
              <option value="HIGH_QUALITY">{t('High quality')}</option>
              <option value="BALANCED">{t('Balanced')}</option>
              <option value="MORE_LEADS">{t('More leads')}</option>
            </Select>
          </Field>
          <Field label={t('Requested leads')}>
            <Input type="number" min="1" max="1000" value={form.requestedLeads} onChange={e => setForm({ ...form, requestedLeads: e.target.value })} />
          </Field>
          <Field label={t('Goal')} hint={t('Optional.')}>
            <Input value={form.goal} onChange={e => setForm({ ...form, goal: e.target.value })} />
          </Field>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onCancel}>{t('Cancel')}</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create'}</Button>
        </div>
      </form>
    </Card>
  );
}

function CampaignDetail({ campaignId, onClose, onChanged, onOpenLeads }) {
  const [campaign, setCampaign] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef(null);

  const refresh = useCallback(async () => {
    const [detail, jobs] = await Promise.all([api.campaign(campaignId), api.jobs(campaignId)]);
    setCampaign(detail.data);
    setJob(jobs.data[0] ?? null);
  }, [campaignId]);

  useEffect(() => {
    refresh().catch(setError);
    api.estimate(campaignId).then(result => setEstimate(result.data)).catch(setError);
  }, [campaignId, refresh]);

  // FR-GN-03/04 — poll while a job runs so progress and finished leads appear.
  useEffect(() => {
    if (!job || (job.status !== 'RUNNING' && job.status !== 'QUEUED')) {
      clearInterval(pollRef.current);
      return undefined;
    }

    pollRef.current = setInterval(async () => {
      try {
        const result = await api.job(job.id);
        setJob(result.data);
        if (result.data.status !== 'RUNNING' && result.data.status !== 'QUEUED') {
          await refresh();
          await onChanged();
        }
      } catch (err) {
        setError(err);
        clearInterval(pollRef.current);
      }
    }, 700);

    return () => clearInterval(pollRef.current);
  }, [job, refresh, onChanged]);

  const run = async (action, id) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action(id);
      setJob(result.data);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!campaign) return <Card title={t('Campaign')}><Loading /></Card>;

  const running = job && (job.status === 'RUNNING' || job.status === 'QUEUED');

  return (
    <Card
      title={campaign.name}
      subtitle={`${campaign.service.name} · ${campaign.qualityMode.replace(/_/g, ' ').toLowerCase()} · ${campaign.requestedLeads} requested`}
      right={<Button variant="secondary" onClick={onClose}>{t('Close')}</Button>}
    >
      <div className="space-y-5">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        {/* FR-CA-04 / AC-03 — what this run costs before anyone presses Generate. */}
        {estimate && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-4">
            <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2 text-sm">
              <div>
                <span className="text-slate-500">Estimated cost </span>
                <span className="font-semibold text-blue-800">{money(estimate.estimatedCost, estimate.budget.currency)}</span>
                <span className="text-xs text-slate-500"> ({estimate.estimatedCostRange.low}–{estimate.estimatedCostRange.high})</span>
              </div>
              <div>
                <span className="text-slate-500">Estimated time </span>
                <span className="font-semibold text-blue-800">{duration(estimate.estimatedSeconds)}</span>
              </div>
              <div>
                <span className="text-slate-500">Basis </span>
                <Badge tone={estimate.rate.basis === 'learned' ? 'green' : 'slate'}>
                  {estimate.rate.basis} · approximate
                </Badge>
              </div>
              {!estimate.budget.allowed && (
                <Badge tone="red">budget would be exceeded ({estimate.budget.reason})</Badge>
              )}
            </div>
          </div>
        )}

        {/* FR-GN-02/03 — stages and the X/Y ready counter. */}
        {job && (
          <div className="rounded-lg border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <StatusBadge value={job.status} />
                <span className="text-sm text-slate-600">stage: <strong>{job.stage.toLowerCase()}</strong></span>
                {job.simulated && <Badge tone="amber">simulated data</Badge>}
              </div>
              <div className="text-sm tabular-nums text-slate-700">
                {job.progress.ready}/{job.progress.total} ready
                {job.estimatedSecondsRemaining !== null && <span className="text-slate-400"> · ~{duration(job.estimatedSecondsRemaining)} left</span>}
              </div>
            </div>

            <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${job.progress.percent}%` }} />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-500">
              <span>discovered {job.progress.discovered}</span>
              <span>qualified {job.progress.qualified}</span>
              <span>failed {job.progress.failed}</span>
              <span>attempt {job.attempt}</span>
              {job.firstLeadReadyAt && <span>first lead {when(job.firstLeadReadyAt)}</span>}
            </div>

            {job.errorMessage && <p className="mt-2 text-xs text-amber-700">{job.errorMessage}</p>}

            <div className="mt-3 flex gap-2">
              {running && <Button variant="secondary" disabled={busy} onClick={() => run(api.stopJob, job.id)}>{t('Stop')}</Button>}
              {job.canRetryRemaining && <Button disabled={busy} onClick={() => run(api.retryJob, job.id)}>{t('Retry remaining')}</Button>}
              {job.progress.ready > 0 && <Button variant="ghost" onClick={() => onOpenLeads(campaignId)}>{t('View leads')}</Button>}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {can('leads:generate') && (
            <Button
              disabled={busy || running}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const result = await api.generate(campaignId);
                  setJob(result.data);
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {running ? 'Generating…' : 'Generate leads'}
            </Button>
          )}
          <span className="text-xs text-slate-400">
            BR-12 — generation only ever starts from this button.
          </span>
        </div>

        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Sources')}</h3>
          <div className="flex flex-wrap gap-1.5">
            {campaign.sources.map(source => (
              <Badge key={source.connector.id} tone={source.connector.status === 'ACTIVE' ? 'blue' : 'slate'}>
                {source.connector.name}
              </Badge>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
