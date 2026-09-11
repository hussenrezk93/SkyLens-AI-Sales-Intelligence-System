import React, { useEffect, useState } from 'react';
import { api, can } from '../api.js';
import { clearDraft, readDraft, writeDraft } from '../drafts.js';
import { useT } from '../i18n.jsx';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Loading, Select, Textarea } from '../ui.jsx';

/**
 * The Company Brain (BRD 7.1).
 *
 * This is the screen the rest of the product depends on: scoring, fit rules and
 * the questions the copilot asks are all derived from what is entered here. It
 * is also the screen where the BRD's hardest rule shows up — FR-CB-05 says the
 * AI's structured reading is stored *beside* this input and must never replace
 * it — so the structured view is rendered read-only, clearly labelled as the
 * AI's interpretation, and cannot be edited into the form.
 *
 * Lists are entered one item per line rather than as tag widgets. That is a
 * deliberate shortcut for a preview UI: it keeps the whole brain editable in a
 * screen that is expected to be replaced, without pretending to be the final
 * design.
 */

const OPERATORS = ['in', 'not-in', 'equals', 'contains', 'gte', 'lte'];

const toLines = list => (Array.isArray(list) ? list.join('\n') : '');
const fromLines = text =>
  String(text ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

/** Rule values are strings, numbers or booleans, so keep what was typed. */
const parseValue = raw => {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const asNumber = Number(raw);
  return raw !== '' && Number.isFinite(asNumber) ? asNumber : raw;
};

const emptyRule = () => ({ dimension: '', operator: 'in', values: '', weight: 1, reason: '' });

const ruleToForm = rule => ({
  dimension: rule.dimension ?? '',
  operator: rule.operator ?? 'in',
  values: toLines(rule.values),
  weight: rule.weight ?? 1,
  reason: rule.reason ?? '',
});

const ruleToApi = rule => ({
  dimension: rule.dimension.trim(),
  operator: rule.operator,
  values: fromLines(rule.values).map(parseValue),
  weight: Number(rule.weight),
  ...(rule.reason.trim() ? { reason: rule.reason.trim() } : {}),
});

function blankForm() {
  return {
    profile: { name: '', industry: '', description: '', websites: '', businessModel: 'B2B', targetSummary: '' },
    icp: { customerType: 'B2B', industries: '', companySizes: '', locations: '', buyerRoles: '', importantTraits: '' },
    inScopeRules: [emptyRule()],
    outScopeRules: [],
    salesKnowledge: { sellingPoints: '', pastWinnerPatterns: '', competitors: '', commonObjections: [] },
  };
}

function brainToForm(brain) {
  if (!brain) return blankForm();

  const profile = brain.profile ?? {};
  const icp = brain.icp ?? {};
  const knowledge = brain.salesKnowledge ?? {};

  return {
    profile: {
      name: profile.name ?? '',
      industry: profile.industry ?? '',
      description: profile.description ?? '',
      websites: toLines(profile.websites),
      businessModel: profile.businessModel ?? 'B2B',
      targetSummary: profile.targetSummary ?? '',
    },
    icp: {
      customerType: icp.customerType ?? 'B2B',
      industries: toLines(icp.industries),
      companySizes: toLines(icp.companySizes),
      locations: toLines(icp.locations),
      buyerRoles: toLines(icp.buyerRoles),
      importantTraits: toLines(icp.importantTraits),
    },
    inScopeRules: (brain.inScopeRules ?? []).map(ruleToForm),
    outScopeRules: (brain.outScopeRules ?? []).map(ruleToForm),
    salesKnowledge: {
      sellingPoints: toLines(knowledge.sellingPoints),
      pastWinnerPatterns: toLines(knowledge.pastWinnerPatterns),
      competitors: toLines(knowledge.competitors),
      commonObjections: (knowledge.commonObjections ?? []).map(item => ({
        objection: item.objection ?? '',
        guidance: item.guidance ?? '',
      })),
    },
  };
}

function formToApi(form) {
  const objections = form.salesKnowledge.commonObjections
    .filter(item => item.objection.trim())
    .map(item => ({
      objection: item.objection.trim(),
      ...(item.guidance.trim() ? { guidance: item.guidance.trim() } : {}),
    }));

  return {
    profile: {
      name: form.profile.name.trim(),
      ...(form.profile.industry.trim() ? { industry: form.profile.industry.trim() } : {}),
      description: form.profile.description.trim(),
      websites: fromLines(form.profile.websites),
      businessModel: form.profile.businessModel,
      ...(form.profile.targetSummary.trim() ? { targetSummary: form.profile.targetSummary.trim() } : {}),
    },
    icp: {
      customerType: form.icp.customerType,
      industries: fromLines(form.icp.industries),
      companySizes: fromLines(form.icp.companySizes),
      locations: fromLines(form.icp.locations),
      buyerRoles: fromLines(form.icp.buyerRoles),
      importantTraits: fromLines(form.icp.importantTraits),
    },
    inScopeRules: form.inScopeRules.filter(rule => rule.dimension.trim()).map(ruleToApi),
    outScopeRules: form.outScopeRules.filter(rule => rule.dimension.trim()).map(ruleToApi),
    salesKnowledge: {
      sellingPoints: fromLines(form.salesKnowledge.sellingPoints),
      pastWinnerPatterns: fromLines(form.salesKnowledge.pastWinnerPatterns),
      competitors: fromLines(form.salesKnowledge.competitors),
      commonObjections: objections,
    },
  };
}

export default function Brain() {
  const t = useT();
  const [brain, setBrain] = useState(null);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(null);
  const [structuring, setStructuring] = useState(false);
  const [restored, setRestored] = useState(false);

  const editable = can('brain:edit');

  const load = () => {
    setLoading(true);
    api
      .brain()
      .then(result => {
        setBrain(result.data);
        // A draft wins over the saved copy: it is what the person was typing
        // when the tab closed, and the saved copy is one click away anyway.
        const draft = readDraft('brain');
        setForm(draft ?? brainToForm(result.data));
        setRestored(Boolean(draft));
        setError(null);
      })
      .catch(err => {
        // A company that has not filled the brain in yet has no row, which is a
        // starting state rather than a failure.
        if (err.status === 404) {
          setBrain(null);
          const draft = readDraft('brain');
          setForm(draft ?? blankForm());
          setRestored(Boolean(draft));
          setError(null);
        } else {
          setError(err);
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  // Persist on every keystroke rather than on an interval: the case this exists
  // for is the tab being closed or reloaded, which gives no warning.
  useEffect(() => {
    if (!loading && form) writeDraft('brain', form);
  }, [form, loading]);

  if (loading) return <Loading>{t('Loading the company brain…')}</Loading>;
  if (error && !form) return <ErrorNote error={error} />;

  const discardDraft = () => {
    clearDraft('brain');
    setForm(brainToForm(brain));
    setRestored(false);
  };

  const patch = (section, key, value) => setForm(current => ({ ...current, [section]: { ...current[section], [key]: value } }));

  const patchRule = (listName, index, key, value) =>
    setForm(current => ({
      ...current,
      [listName]: current[listName].map((rule, position) => (position === index ? { ...rule, [key]: value } : rule)),
    }));

  const addRule = listName => setForm(current => ({ ...current, [listName]: [...current[listName], emptyRule()] }));

  const removeRule = (listName, index) =>
    setForm(current => ({ ...current, [listName]: current[listName].filter((_, position) => position !== index) }));

  const save = async event => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(null);

    try {
      const result = await api.saveBrain(formToApi(form));
      setBrain(result.data);
      setForm(brainToForm(result.data));
      setSaved(new Date());
      setRestored(false);
      clearDraft('brain');
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const structure = async () => {
    setStructuring(true);
    setError(null);
    try {
      const result = await api.structureBrain();
      setBrain(result.data);
    } catch (err) {
      setError(err);
    } finally {
      setStructuring(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{t('Company Brain')}</h2>
          <p className="text-xs text-slate-500">
            {t('Everything downstream — scoring, fit, the questions the copilot asks — is derived from this.')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {restored && <Badge tone="amber">{t('Unsaved draft')}</Badge>}
          {saved && <span className="text-xs text-green-700">{t('Saved')} {saved.toLocaleTimeString()}</span>}
          {brain?.updatedAt && !saved && <span className="text-xs text-slate-400">{new Date(brain.updatedAt).toLocaleString()}</span>}
          {editable && <Button type="submit" disabled={saving}>{saving ? t('Saving…') : t('Save brain')}</Button>}
        </div>
      </div>

      <ErrorNote error={error} onDismiss={() => setError(null)} />

      {restored && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>{t('Unsaved changes restored from this browser.')}</span>
          <Button type="button" variant="secondary" onClick={discardDraft}>{t('Discard draft')}</Button>
        </div>
      )}

      {!editable && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          {t('Your role can view the brain but not change it.')}
        </div>
      )}

      <fieldset disabled={!editable || saving} className="space-y-4">
        <Card title={t('Company basics')} subtitle={t('Required')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Company name')}>
              <Input required minLength={2} value={form.profile.name} onChange={e => patch('profile', 'name', e.target.value)} />
            </Field>
            <Field label={t('Industry')} hint={t('Optional')}>
              <Input value={form.profile.industry} onChange={e => patch('profile', 'industry', e.target.value)} />
            </Field>
            <Field label={t('Business model')}>
              <Select value={form.profile.businessModel} onChange={e => patch('profile', 'businessModel', e.target.value)}>
                <option value="B2B">B2B</option>
                <option value="B2C">B2C</option>
                <option value="BOTH">{t('Both')}</option>
              </Select>
            </Field>
            <Field label={t('Websites')} hint={t('One URL per line')}>
              <Textarea rows={2} value={form.profile.websites} onChange={e => patch('profile', 'websites', e.target.value)} />
            </Field>
          </div>

          <Field label={t('What the company does')} hint={t('At least 10 characters — this is the text the AI reasons over')}>
            <Textarea rows={4} required minLength={10} value={form.profile.description} onChange={e => patch('profile', 'description', e.target.value)} />
          </Field>

          <Field label={t('Who it sells to, in a sentence')} hint={t('Optional')}>
            <Textarea rows={2} value={form.profile.targetSummary} onChange={e => patch('profile', 'targetSummary', e.target.value)} />
          </Field>
        </Card>

        <Card title={t('Ideal customer')} subtitle={t('Industries and locations are required')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Customer type')}>
              <Select value={form.icp.customerType} onChange={e => patch('icp', 'customerType', e.target.value)}>
                <option value="B2B">B2B</option>
                <option value="B2C">B2C</option>
              </Select>
            </Field>
            <Field label={t('Company sizes')} hint={t('One per line, e.g. 11-50')}>
              <Textarea rows={3} value={form.icp.companySizes} onChange={e => patch('icp', 'companySizes', e.target.value)} />
            </Field>
            <Field label={t('Target industries')} hint={t('One per line — at least one')}>
              <Textarea rows={4} required value={form.icp.industries} onChange={e => patch('icp', 'industries', e.target.value)} />
            </Field>
            <Field label={t('Target locations')} hint={t('One per line — at least one')}>
              <Textarea rows={4} required value={form.icp.locations} onChange={e => patch('icp', 'locations', e.target.value)} />
            </Field>
            <Field label={t('Buyer roles')} hint={t('One per line')}>
              <Textarea rows={3} value={form.icp.buyerRoles} onChange={e => patch('icp', 'buyerRoles', e.target.value)} />
            </Field>
            <Field label={t('Traits that matter')} hint={t('One per line')}>
              <Textarea rows={3} value={form.icp.importantTraits} onChange={e => patch('icp', 'importantTraits', e.target.value)} />
            </Field>
          </div>
        </Card>

        <RuleList
          title={t('Good Fit rules')}
          subtitle={t('At least one is required — these decide Customer Fit')}
          rules={form.inScopeRules}
          onChange={(index, key, value) => patchRule('inScopeRules', index, key, value)}
          onAdd={() => addRule('inScopeRules')}
          onRemove={index => removeRule('inScopeRules', index)}
        />

        <RuleList
          title={t('Bad Fit rules')}
          subtitle={t('Optional — a match here marks a lead Wrong Fit, and the reason is shown to the seller (BR-07)')}
          rules={form.outScopeRules}
          onChange={(index, key, value) => patchRule('outScopeRules', index, key, value)}
          onAdd={() => addRule('outScopeRules')}
          onRemove={index => removeRule('outScopeRules', index)}
        />

        <Card title={t('Sales knowledge')} subtitle={t('Optional — used by the copilot, not by scoring')}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('Selling points')} hint={t('One per line')}>
              <Textarea rows={4} value={form.salesKnowledge.sellingPoints} onChange={e => patch('salesKnowledge', 'sellingPoints', e.target.value)} />
            </Field>
            <Field label={t('Past winner patterns')} hint={t('One per line')}>
              <Textarea rows={4} value={form.salesKnowledge.pastWinnerPatterns} onChange={e => patch('salesKnowledge', 'pastWinnerPatterns', e.target.value)} />
            </Field>
            <Field label={t('Competitors')} hint={t('One per line')}>
              <Textarea rows={4} value={form.salesKnowledge.competitors} onChange={e => patch('salesKnowledge', 'competitors', e.target.value)} />
            </Field>
          </div>

          <Objections
            items={form.salesKnowledge.commonObjections}
            onChange={items => patch('salesKnowledge', 'commonObjections', items)}
          />
        </Card>
      </fieldset>

      <Structured brain={brain} onStructure={structure} busy={structuring} canStructure={editable} />
    </form>
  );
}

function RuleList({ title, subtitle, rules, onChange, onAdd, onRemove }) {
  const t = useT();

  return (
    <Card
      title={title}
      subtitle={subtitle}
      right={<Button type="button" variant="secondary" onClick={onAdd}>{t('Add rule')}</Button>}
    >
      {rules.length === 0 ? (
        <Empty>{t('No rules yet.')}</Empty>
      ) : (
        <div className="space-y-3">
          {rules.map((rule, index) => (
            <div key={index} className="rounded-lg border border-slate-200 p-3">
              <div className="grid gap-3 sm:grid-cols-4">
                <Field label={t('Dimension')} hint={t('e.g. industry, size, location')}>
                  <Input value={rule.dimension} onChange={e => onChange(index, 'dimension', e.target.value)} />
                </Field>
                <Field label={t('Operator')}>
                  <Select value={rule.operator} onChange={e => onChange(index, 'operator', e.target.value)}>
                    {OPERATORS.map(operator => (
                      <option key={operator} value={operator}>{operator}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('Weight')} hint={t('0 to 1')}>
                  <Input type="number" min="0" max="1" step="0.1" value={rule.weight} onChange={e => onChange(index, 'weight', e.target.value)} />
                </Field>
                <Field label={t('Values')} hint={t('One per line')}>
                  <Textarea rows={3} value={rule.values} onChange={e => onChange(index, 'values', e.target.value)} />
                </Field>
              </div>

              <div className="mt-2 flex items-end gap-3">
                <div className="flex-1">
                  <Field label={t('Reason')} hint={t('Shown to the seller when this rule decides the verdict')}>
                    <Input value={rule.reason} onChange={e => onChange(index, 'reason', e.target.value)} />
                  </Field>
                </div>
                <Button type="button" variant="secondary" onClick={() => onRemove(index)}>{t('Remove')}</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Objections({ items, onChange }) {
  const t = useT();

  const update = (index, key, value) =>
    onChange(items.map((item, position) => (position === index ? { ...item, [key]: value } : item)));

  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-xs font-medium text-slate-700">{t('Common objections')}</div>
        <Button type="button" variant="secondary" onClick={() => onChange([...items, { objection: '', guidance: '' }])}>
          {t('Add objection')}
        </Button>
      </div>

      {items.length === 0 ? (
        <Empty>{t('None recorded.')}</Empty>
      ) : (
        <div className="space-y-2">
          {items.map((item, index) => (
            <div key={index} className="flex items-end gap-2">
              <div className="flex-1">
                <Field label={t('Objection')}>
                  <Input value={item.objection} onChange={e => update(index, 'objection', e.target.value)} />
                </Field>
              </div>
              <div className="flex-1">
                <Field label={t('How to answer it')}>
                  <Input value={item.guidance} onChange={e => update(index, 'guidance', e.target.value)} />
                </Field>
              </div>
              <Button type="button" variant="secondary" onClick={() => onChange(items.filter((_, position) => position !== index))}>
                {t('Remove')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The AI's structured reading of the brain (FR-CB-05).
 *
 * Read-only on purpose. The rule is that this is stored beside the input and
 * never over it, so there is deliberately no button here that copies it into
 * the form — if the AI's reading is wrong, the fix is to fix the input.
 */
function Structured({ brain, onStructure, busy, canStructure }) {
  const t = useT();

  if (!brain) return null;

  // The stored shape wraps the AI's reading in a `profile` slot alongside the
  // run's own metadata, so read through it rather than off the top level.
  const reading = brain.structured?.profile ?? brain.structured ?? null;
  const meta = brain.structured ?? {};

  return (
    <Card
      title={t('AI reading')}
      subtitle={t('Generated from the text above and stored beside it — never over it (FR-CB-05)')}
      right={
        canStructure ? (
          <Button type="button" variant="secondary" onClick={onStructure} disabled={busy}>
            {busy ? t('Reading…') : brain.isStructured ? t('Re-read') : t('Read the brain')}
          </Button>
        ) : null
      }
    >
      {!brain.isStructured || !reading ? (
        <Empty>{t('The AI has not read this brain yet. Scoring uses the rules above either way.')}</Empty>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="blue">{t('AI interpretation — not your input')}</Badge>
            {meta.simulated && <Badge tone="amber">{t('Simulated')}</Badge>}
            {reading.confidence && <Badge tone="slate">{t('confidence')}: {reading.confidence}</Badge>}
            {meta.model && <span className="text-xs text-slate-400">{meta.model}</span>}
            {meta.generatedAt && <span className="text-xs text-slate-400">{new Date(meta.generatedAt).toLocaleString()}</span>}
          </div>

          {reading.positioning && (
            <div>
              <div className="text-xs font-medium text-slate-500">{t('Positioning')}</div>
              <p className="text-slate-800">{reading.positioning}</p>
            </div>
          )}

          {reading.valueProposition && (
            <div>
              <div className="text-xs font-medium text-slate-500">{t('Value proposition')}</div>
              <p className="text-slate-800">{reading.valueProposition}</p>
            </div>
          )}

          {reading.needIndicators?.length > 0 && (
            <div>
              <div className="text-xs font-medium text-slate-500">{t('Signals that suggest a need')}</div>
              <ul className="list-inside list-disc text-slate-800">
                {reading.needIndicators.map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}

          {reading.searchContext && (
            <div className="grid gap-2 sm:grid-cols-3">
              <TermList label={t('Search terms')} items={reading.searchContext.primaryTerms} />
              <TermList label={t('Locations')} items={reading.searchContext.locationTerms} />
              <TermList label={t('Exclusions')} items={reading.searchContext.exclusionTerms} />
            </div>
          )}

          {reading.notes && <p className="text-xs text-slate-500">{reading.notes}</p>}

          <details className="rounded-lg border border-slate-200 bg-slate-50 p-2">
            <summary className="cursor-pointer text-xs text-slate-600">{t('Everything the AI extracted')}</summary>
            <pre className="mt-2 overflow-x-auto text-xs text-slate-700">{JSON.stringify(brain.structured, null, 2)}</pre>
          </details>
        </div>
      )}
    </Card>
  );
}

function TermList({ label, items }) {
  if (!items?.length) return null;

  return (
    <div>
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 flex flex-wrap gap-1">
        {items.map((item, index) => <Badge key={index} tone="slate">{item}</Badge>)}
      </div>
    </div>
  );
}
