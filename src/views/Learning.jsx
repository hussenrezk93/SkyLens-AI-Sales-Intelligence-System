import React, { useCallback, useEffect, useState } from 'react';
import { api, can } from '../api.js';
import { Badge, Button, Card, Empty, ErrorNote, Loading, Stat, Table, percent, when } from '../ui.jsx';
import { translate as t } from '../i18n.jsx';

/**
 * The learning engine (BRD 7.13).
 *
 * The governance is the feature: a pattern climbs a ladder, only a confirmed
 * insight reaches an admin, and only what the admin accepts changes anything.
 */
export default function Learning() {
  const [summary, setSummary] = useState(null);
  const [insights, setInsights] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const [summaryResult, insightsResult] = await Promise.all([
        api.learningSummary(),
        api.insights({ pageSize: 50 }),
      ]);
      setSummary(summaryResult.data);
      setInsights(insightsResult.data);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (error && !summary) return <ErrorNote error={error} />;
  if (!summary) return <Loading />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">{t('Learning')}</h1>
        <p className="text-sm text-slate-500">
          {t('BRD 7.13 — one piece of feedback is a signal, never a rule. Only an admin turns a pattern into one.')}
        </p>
      </div>

      <ErrorNote error={error} onDismiss={() => setError(null)} />

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label={t('Signals')} value={summary.signals.total} sub={`${summary.signals.last30Days} in 30 days`} />
        <Stat label={t('New')} value={summary.patterns.newSignal} />
        <Stat label={t('Emerging')} value={summary.patterns.emerging} />
        <Stat label={t('Strong')} value={summary.patterns.strong} />
        <Stat label={t('Confirmed')} value={summary.patterns.confirmed} tone="blue" />
        <Stat label={t('Awaiting you')} value={summary.decisions.pendingAdminReview} tone={summary.decisions.pendingAdminReview > 0 ? 'blue' : 'slate'} />
      </div>

      <Card title={t('The ladder')} subtitle={t('Both repetition and confidence are required — volume alone never promotes.')}>
        <Table head={['Stage', 'Signals needed', 'Confidence needed']}>
          {Object.entries(summary.thresholds).map(([stage, threshold]) => (
            <tr key={stage}>
              <td className="px-3 py-2 font-medium text-slate-800">{stage.replace(/_/g, ' ').toLowerCase()}</td>
              <td className="px-3 py-2 tabular-nums text-slate-600">{threshold.minSignals}</td>
              <td className="px-3 py-2 tabular-nums text-slate-600">{percent(threshold.minConfidence)}</td>
            </tr>
          ))}
        </Table>
        <p className="mt-3 text-xs text-slate-500">
          Only a <strong>confirmed insight</strong> can be accepted (BR-11). An admin can ignore at any stage —
          refusing advice needs no evidence.
        </p>
      </Card>

      <Card title={`${insights?.length ?? 0} pattern${insights?.length === 1 ? '' : 's'}`}>
        {!insights ? (
          <Loading />
        ) : insights.length === 0 ? (
          <Empty>{t('No patterns yet. They appear once feedback starts producing signals.')}</Empty>
        ) : (
          <Table head={['Pattern', 'Stage', 'Signals', 'Confidence', 'Status', '']}>
            {insights.map(insight => (
              <tr key={insight.id} className="hover:bg-slate-50">
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-900">{insight.patternKey}</div>
                  <div className="mt-0.5 max-w-xl text-xs text-slate-500">{insight.summary}</div>
                </td>
                <td className="px-3 py-2">
                  <Badge tone={insight.stage === 'CONFIRMED_INSIGHT' ? 'blue' : 'slate'}>
                    {insight.stage.replace(/_/g, ' ').toLowerCase()}
                  </Badge>
                </td>
                <td className="px-3 py-2 tabular-nums text-slate-600">{insight.signalCount}</td>
                <td className="px-3 py-2 text-slate-600">{insight.confidenceLevel.toLowerCase()}</td>
                <td className="px-3 py-2">
                  <Badge tone={insight.status === 'ACCEPTED' ? 'green' : insight.status === 'IGNORED' ? 'slate' : 'blue'}>
                    {insight.acceptedAutomatically ? t('Learned automatically') : insight.status.toLowerCase()}
                  </Badge>
                </td>
                <td className="px-3 py-2 text-end">
                  <Button variant="ghost" onClick={() => setOpen(insight.id)}>{t('Open')}</Button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {open && <InsightDetail insightId={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function InsightDetail({ insightId, onClose, onChanged }) {
  const [insight, setInsight] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.insight(insightId).then(result => setInsight(result.data)).catch(setError);
  }, [insightId]);

  const revert = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.revertInsight(insightId);
      const refreshed = await api.insight(insightId);
      setInsight(refreshed.data);
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const decide = async decision => {
    setBusy(true);
    setError(null);
    try {
      await api.decideInsight(insightId, { decision });
      const refreshed = await api.insight(insightId);
      setInsight(refreshed.data);
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!insight) return <Card title={t('Pattern')}><Loading /></Card>;

  return (
    <Card
      title={insight.patternKey}
      subtitle={`${insight.signalCount} signals · ${insight.stage.replace(/_/g, ' ').toLowerCase()}`}
      right={<Button variant="secondary" onClick={onClose}>{t('Close')}</Button>}
    >
      <div className="space-y-4">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        <p className="text-sm text-slate-700">{insight.summary}</p>

        {insight.proposedRule ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
            <div className="text-xs font-medium text-slate-500">{t('Proposed rule')}</div>
            <p className="mt-1 text-slate-800">
              <strong>{insight.proposedRule.action.toLowerCase()}</strong> where {insight.proposedRule.dimension} is
              “{insight.proposedRule.value}”
              {insight.proposedRule.weightDelta ? ` (weight ${insight.proposedRule.weightDelta})` : ''}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Applies to future campaigns only. Historical scores are never recomputed.
            </p>
          </div>
        ) : (
          <p className="text-sm text-slate-400">{t('This pattern proposes no change.')}</p>
        )}

        {insight.blockedReason && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{insight.blockedReason}</p>
        )}

        {can('learning:decide') && insight.status === 'NEW' && (
          <div className="flex gap-2">
            <Button disabled={busy || !insight.canAccept} onClick={() => decide('ACCEPT')}>{t('Accept')}</Button>
            <Button variant="secondary" disabled={busy} onClick={() => decide('IGNORE')}>{t('Ignore')}</Button>
          </div>
        )}

        {insight.status !== 'NEW' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">
              {insight.acceptedAutomatically
                ? `${t('The system learned this by itself and applied it on')} ${when(insight.decidedAt)}.`
                : `${insight.status.toLowerCase()} by ${insight.acceptedBy?.name ?? 'an admin'} on ${when(insight.decidedAt)}.`}
            </p>
            {/* Anything learned automatically has to be undoable, or it is a one-way door. */}
            {can('learning:decide') && (
              <Button variant="secondary" disabled={busy} onClick={revert}>{t('Undo')}</Button>
            )}
          </div>
        )}

        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Evidence — {insight.evidence.length} signal{insight.evidence.length === 1 ? '' : 's'}
          </h3>
          <ul className="space-y-1 text-xs">
            {insight.evidence.slice(0, 15).map(signal => (
              <li key={signal.id} className="flex flex-wrap items-baseline gap-2 rounded border border-slate-100 px-2 py-1.5">
                <span className="text-slate-400">{when(signal.createdAt)}</span>
                <span className="text-slate-700">{signal.value?.observation ?? signal.subject}</span>
                {signal.campaignLead && <span className="text-slate-500">— {signal.campaignLead.lead.companyName}</span>}
                <span className="ms-auto text-slate-400">{percent(signal.confidence)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Card>
  );
}
