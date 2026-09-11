import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, Card, ErrorNote, Field, Loading, Select, Stat, Input, money, percent } from '../ui.jsx';

/** Budget and the Budget-to-Leads calculator (BRD 7.3, 7.15). */
export default function Budget() {
  const [budget, setBudget] = useState(null);
  const [calc, setCalc] = useState(null);
  const [mode, setMode] = useState('BALANCED');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    api.budget().then(result => setBudget(result.data)).catch(setError);
  }, []);

  useEffect(() => {
    api.calculator({ qualityMode: mode, monthlyBudget: amount || undefined })
      .then(result => setCalc(result.data))
      .catch(setError);
  }, [mode, amount]);

  if (error && !budget) return <ErrorNote error={error} />;
  if (!budget) return <Loading />;

  // BRD 5 — a sales user gets a limited summary with no absolute amounts.
  const limited = budget.monthlyLimit === undefined;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">Budget</h1>
        <p className="text-sm text-slate-500">
          BRD 7.15 — a job that would pass a known cap is refused before any spend reaches the provider.
        </p>
      </div>

      <ErrorNote error={error} onDismiss={() => setError(null)} />

      {limited ? (
        <Card title="This month" subtitle="Your role sees a limited summary (BRD 5).">
          <div className="flex flex-wrap items-center gap-6">
            <Stat label="Utilisation" value={`${budget.utilisationPercent}%`} tone="blue" />
            <div>
              <div className="text-xs text-slate-500">Status</div>
              <Badge tone={budget.status === 'ok' ? 'green' : budget.status === 'warning' ? 'amber' : 'red'}>{budget.status}</Badge>
            </div>
            <div>
              <div className="text-xs text-slate-500">Room to run a campaign</div>
              <Badge tone={budget.hasRemainingBudget ? 'green' : 'red'}>{budget.hasRemainingBudget ? 'yes' : 'no'}</Badge>
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Monthly limit" value={money(budget.monthlyLimit, budget.currency)} />
          <Stat label="Spent" value={money(budget.spent, budget.currency)} tone="blue" />
          <Stat label="Remaining" value={money(budget.remaining, budget.currency)} tone={budget.remaining > 0 ? 'green' : 'red'} />
          <Stat label="Hard cap" value={budget.hardLimit === null ? 'none' : money(budget.hardLimit, budget.currency)} sub={`${budget.utilisationPercent}% used`} />
        </div>
      )}

      <Card
        title="Budget-to-Leads calculator"
        subtitle="BRD 7.3 — how many leads a monthly budget buys."
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Quality mode">
            <Select value={mode} onChange={e => setMode(e.target.value)}>
              <option value="HIGH_QUALITY">High quality</option>
              <option value="BALANCED">Balanced</option>
              <option value="MORE_LEADS">More leads</option>
            </Select>
          </Field>
          <Field label="Monthly budget" hint="Leave empty to use the configured limit.">
            <Input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)} placeholder="use configured" />
          </Field>
        </div>

        {calc && (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <Stat label="Leads per day" value={calc.leadsPerDay} />
              <Stat label="Leads per week" value={calc.leadsPerWeek} />
              <Stat label="Leads per month" value={calc.leadsPerMonth} tone="blue" sub={`range ${calc.range.low}–${calc.range.high}`} />
            </div>

            <p className="mt-3 text-xs text-slate-500">
              Basis: <strong>{calc.rate.basis}</strong>
              {calc.rate.basis === 'initial'
                ? ' — a configured assumption, not a measurement. It becomes a rolling average of real cost once enough leads complete.'
                : ` — a rolling average over ${calc.rate.sampleSize} completed leads.`}
              {' '}Cost per lead {money(calc.rate.costPerLead, calc.currency)}. 100 leads ≈ {money(calc.per100Leads.estimatedCost, calc.currency)}.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}
