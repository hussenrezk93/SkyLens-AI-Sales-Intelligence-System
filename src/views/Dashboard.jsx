import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card, ErrorNote, Loading, Stat, Badge, percent, money, duration } from '../ui.jsx';

/** BRD 7.14 — the five KPI domains, plus the headline accuracy metric. */
export default function Dashboard() {
  const [data, setData] = useState(null);
  const [accuracy, setAccuracy] = useState(null);
  const [includeSimulated, setIncludeSimulated] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);

    Promise.all([api.dashboard({ includeSimulated }), api.accuracy({ includeSimulated })])
      .then(([dashboard, kpi]) => {
        if (cancelled) return;
        setData(dashboard.data);
        setAccuracy(kpi.data);
        setError(null);
      })
      .catch(err => !cancelled && setError(err));

    return () => { cancelled = true; };
  }, [includeSimulated]);

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;

  const { generation, sales, quality, learning, aiUsage } = data;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Dashboard</h1>
          <p className="text-sm text-slate-500">BRD 7.14 — generation, sales, quality, spend and learning.</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={includeSimulated}
            onChange={event => setIncludeSimulated(event.target.checked)}
            className="size-4 rounded border-slate-300 text-blue-600 focus:ring-blue-400"
          />
          Include simulated leads
        </label>
      </div>

      {/* AC-14 — the number the pilot is judged on. */}
      <Card
        title="Sales-Validated Lead Accuracy"
        subtitle="AC-14 — the headline KPI. Target ≥ 75%."
        right={
          accuracy?.meetsTarget === null ? (
            <Badge tone="slate">not measurable yet</Badge>
          ) : accuracy?.meetsTarget ? (
            <Badge tone="green">meets target</Badge>
          ) : (
            <Badge tone="red">below target</Badge>
          )
        }
      >
        <div className="flex flex-wrap items-end gap-8">
          <div>
            <div className="text-4xl font-semibold tabular-nums text-blue-700">
              {percent(accuracy?.salesValidatedLeadAccuracy?.value)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {accuracy?.salesValidatedLeadAccuracy?.numerator ?? 0} suitable of{' '}
              {accuracy?.salesValidatedLeadAccuracy?.denominator ?? 0} reviewed
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-4">
            {[
              ['AI-qualified', accuracy?.breakdown?.aiQualified],
              ['Reviewed for fit', accuracy?.breakdown?.reviewedForFit],
              ['Not yet reviewed', accuracy?.breakdown?.notYetReviewed],
              ['Confirmed wrong fit', accuracy?.breakdown?.confirmedWrongFit],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="font-medium tabular-nums text-slate-900">{value ?? 0}</dd>
              </div>
            ))}
          </dl>
        </div>

        <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">{accuracy?.definition}</p>
      </Card>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Generation</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Leads generated" value={generation.leadsGenerated} tone="blue" />
          <Stat label="Qualified" value={generation.qualified} sub="score above 75" />
          <Stat label="Verified" value={generation.verified} />
          <Stat label="Average score" value={generation.averageScore ?? '—'} />
          <Stat
            label="Time per 100 leads"
            value={duration(generation.generationTime.averageSecondsPer100Leads)}
            sub={`target ${generation.generationTime.target.minSeconds / 60}–${generation.generationTime.target.maxSeconds / 60} min`}
          />
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Sales</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Contacted" value={sales.contacted} tone="blue" />
          <Stat label="Won" value={sales.outcomes.won} tone="green" sub={percent(sales.rates.won.value)} />
          <Stat label="Interested" value={sales.outcomes.interested} sub={percent(sales.rates.interested.value)} />
          <Stat label="Wrong fit" value={sales.outcomes.wrongFit} tone="red" />
          {/* BR-08 — kept apart from losses on purpose. */}
          <Stat
            label="No answer"
            value={sales.outcomes.noAnswer + sales.outcomes.couldNotReach}
            sub="not counted as lost (BR-08)"
          />
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Quality</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Verification rate" value={percent(quality.verificationRate.value)} />
          <Stat label="Wrong fit rate" value={percent(quality.wrongFitRate.value)} />
          <Stat label="Contactability" value={percent(quality.contactabilityRate.value)} sub="diagnostic, not a gate" />
          <Stat label="Decision maker found" value={percent(quality.decisionMakerFoundRate.value)} sub="diagnostic" />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* BRD 5 — a sales user gets no spend figures at all. */}
        {aiUsage ? (
          <Card title="AI usage" subtitle="BRD 7.15 — spend, and what it bought.">
            <dl className="grid grid-cols-2 gap-y-3 text-sm">
              {[
                ['Monthly spend', money(aiUsage.monthlySpend, aiUsage.currency)],
                ['Remaining', money(aiUsage.remainingBudget, aiUsage.currency)],
                ['Cost per completed lead', aiUsage.averageCostPerCompletedLead === null ? '—' : money(aiUsage.averageCostPerCompletedLead, aiUsage.currency)],
                ['AI calls', aiUsage.calls],
                ['Tokens in / out', `${aiUsage.inputTokens} / ${aiUsage.outputTokens}`],
                ['Search calls', aiUsage.searchCalls],
              ].map(([label, value]) => (
                <React.Fragment key={label}>
                  <dt className="text-slate-500">{label}</dt>
                  <dd className="text-right font-medium tabular-nums text-slate-900">{value}</dd>
                </React.Fragment>
              ))}
            </dl>
          </Card>
        ) : (
          <Card title="AI usage">
            <p className="text-sm text-slate-500">
              Spend figures are visible to admins only (BRD 5). Your role sees a limited summary.
            </p>
          </Card>
        )}

        <Card title="Learning" subtitle="BRD 7.13 — signals climbing towards a decision.">
          <dl className="grid grid-cols-2 gap-y-3 text-sm">
            {[
              ['Signals (30 days)', learning.newSignals],
              ['Total signals', learning.totalSignals],
              ['Emerging patterns', learning.emergingPatterns],
              ['Strong patterns', learning.strongPatterns],
              ['Awaiting an admin', learning.pendingAdminReview],
              ['Accepted rules', learning.acceptedRules],
            ].map(([label, value]) => (
              <React.Fragment key={label}>
                <dt className="text-slate-500">{label}</dt>
                <dd className="text-right font-medium tabular-nums text-slate-900">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        </Card>
      </div>
    </div>
  );
}
