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

// Numeric comparisons remain supported by the API, but the onboarding only
// exposes operators that make sense for the text fields discovery returns.
const OPERATORS = ['in', 'not-in', 'equals', 'contains'];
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
    inScopeRules: [],
    outScopeRules: [],
    fitMeta: {},
    exclusions: { industry: '', location: '', companySize: '' },
    exclusionMeta: { industry: {}, location: {}, companySize: {} },
    salesKnowledge: { sellingPoints: '', pastWinnerPatterns: '', competitors: '', commonObjections: [] },
  };
}

const normaliseDimension = value => String(value ?? '').trim().toLowerCase().replace(/[\s_-]/g, '');

/**
 * The three dimensions the onboarding asks about in plain fields.
 *
 * A rule on one of these with the `in` operator is "simple": the ICP answers
 * produce it for Good Fit, and the three "avoid" boxes produce it for
 * exclusions. Everything else is a custom rule, edited in the advanced lists.
 */
const SIMPLE_DIMENSIONS = {
  industry: ['industry'],
  location: ['location', 'geography'],
  companySize: ['companysize', 'size'],
};
const ICP_FIELD = { industry: 'industries', location: 'locations', companySize: 'companySizes' };
const DEFAULT_FIT_WEIGHT = { industry: 1, location: 0.9, companySize: 0.8 };

const simpleKey = rule =>
  (rule.operator ?? 'in') !== 'in'
    ? null
    : Object.keys(SIMPLE_DIMENSIONS).find(key => SIMPLE_DIMENSIONS[key].includes(normaliseDimension(rule.dimension))) ??
      null;

/** Joins lists of lines, dropping case-insensitive duplicates, keeping order. */
function unionLines(...texts) {
  const seen = new Set();
  const out = [];
  for (const value of texts.flatMap(fromLines)) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out.join('\n');
}

/**
 * Separates simple rules from custom ones, once, when a form is built.
 *
 * The previous version classified rules on every render instead, which broke
 * two things. The "avoid" boxes rendered from the parsed rule, so every
 * keystroke went through trim-and-drop-empty-lines and back: a space or a new
 * line vanished the moment it was typed, and "Real Estate" or "المملكة العربية
 * السعودية" could not be entered at all. And a custom rule reclassified itself
 * mid-typing — enter "industry" as its dimension and the row disappeared.
 *
 * Splitting once means the boxes hold the text the person typed, and the lists
 * hold only rules that were custom when the screen opened.
 *
 * It is also lossless. A value on a Good Fit rule that the ICP does not list
 * joins the ICP rather than disappearing on save, and each excluded value
 * remembers the reason it was stored with — the reason a seller reads (BR-07),
 * which the old boxes overwrote with a generic label on the first keystroke.
 */
function splitRules(form) {
  if (form.exclusions && form.exclusionMeta && form.fitMeta) return form;

  const icp = { ...form.icp };
  const fitMeta = {};
  const inCustom = [];

  for (const rule of form.inScopeRules ?? []) {
    const key = simpleKey(rule);
    if (!key) {
      inCustom.push(rule);
      continue;
    }
    icp[ICP_FIELD[key]] = unionLines(icp[ICP_FIELD[key]], rule.values);
    fitMeta[key] ??= { weight: rule.weight, reason: rule.reason ?? '' };
  }

  const exclusions = { industry: '', location: '', companySize: '' };
  const exclusionMeta = { industry: {}, location: {}, companySize: {} };
  const outCustom = [];

  for (const rule of form.outScopeRules ?? []) {
    const key = simpleKey(rule);
    if (!key) {
      outCustom.push(rule);
      continue;
    }
    exclusions[key] = unionLines(exclusions[key], rule.values);
    for (const value of fromLines(rule.values)) {
      exclusionMeta[key][value.toLowerCase()] ??= { weight: rule.weight, reason: rule.reason ?? '' };
    }
  }

  return { ...form, icp, fitMeta, inScopeRules: inCustom, exclusions, exclusionMeta, outScopeRules: outCustom };
}

/** Good Fit rules from the ICP answers, keeping any weight or reason they had. */
function simpleFitRules(form) {
  return Object.keys(SIMPLE_DIMENSIONS)
    .map(key => ({ key, values: fromLines(form.icp[ICP_FIELD[key]]) }))
    .filter(item => item.values.length > 0)
    .map(({ key, values }) => {
      const meta = form.fitMeta?.[key];
      return {
        dimension: key,
        operator: 'in',
        values,
        weight: Number(meta?.weight ?? DEFAULT_FIT_WEIGHT[key]),
        ...(meta?.reason?.trim() ? { reason: meta.reason.trim() } : {}),
      };
    });
}

/**
 * Exclusion rules from the "avoid" boxes.
 *
 * Values are grouped by the reason they were stored with, so a box holding
 * values from two differently-explained rules writes two rules back rather than
 * merging them under one explanation. A newly typed value carries no reason
 * rather than an invented one: an empty reason is honest, a generic label is not.
 */
function simpleExclusionRules(form) {
  const rules = [];

  for (const key of Object.keys(SIMPLE_DIMENSIONS)) {
    const groups = new Map();

    for (const value of fromLines(form.exclusions?.[key])) {
      const meta = form.exclusionMeta?.[key]?.[value.toLowerCase()];
      const reason = meta?.reason?.trim() ?? '';
      const weight = Number(meta?.weight ?? 1);
      const group = `${weight}\u0000${reason}`;

      if (!groups.has(group)) groups.set(group, { reason, weight, values: [] });
      groups.get(group).values.push(value);
    }

    for (const { reason, weight, values } of groups.values()) {
      rules.push({ dimension: key, operator: 'in', values, weight, ...(reason ? { reason } : {}) });
    }
  }

  return rules;
}

function brainToForm(brain) {
  if (!brain) return blankForm();
  return splitRules(buildForm(brain));
}

function buildForm(brain) {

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
    fitMeta: null,
    exclusions: null,
    exclusionMeta: null,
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
    inScopeRules: [
      ...simpleFitRules(form),
      ...form.inScopeRules.filter(rule => rule.dimension.trim()).map(ruleToApi),
    ],
    outScopeRules: [
      ...simpleExclusionRules(form),
      ...form.outScopeRules.filter(rule => rule.dimension.trim()).map(ruleToApi),
    ],
    salesKnowledge: {
      sellingPoints: fromLines(form.salesKnowledge.sellingPoints),
      pastWinnerPatterns: fromLines(form.salesKnowledge.pastWinnerPatterns),
      competitors: fromLines(form.salesKnowledge.competitors),
      commonObjections: objections,
    },
  };
}

function withCompanyDefaults(form, company) {
  if (!company) return form;

  return {
    ...form,
    profile: {
      ...form.profile,
      name: form.profile.name || company.name || '',
      industry: form.profile.industry || company.industry || '',
      websites: form.profile.websites || company.website || '',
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
  const [step, setStep] = useState(0);
  const [dirty, setDirty] = useState(false);

  const editable = can('brain:edit');

  const load = async () => {
    setLoading(true);
    const [brainResult, companyResult] = await Promise.allSettled([api.brain(), api.company()]);

    try {
      const stored = readDraft('brain');
      const draft = stored ? splitRules(stored) : null;
      const company = companyResult.status === 'fulfilled' ? companyResult.value.data : null;

      if (brainResult.status === 'fulfilled') {
        setBrain(brainResult.value.data);
        setForm(draft ?? withCompanyDefaults(brainToForm(brainResult.value.data), company));
      } else if (brainResult.reason?.status === 404) {
        setBrain(null);
        setForm(draft ?? withCompanyDefaults(blankForm(), company));
      } else {
        throw brainResult.reason;
      }

      setRestored(Boolean(draft));
      setDirty(Boolean(draft));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  // Persist on every keystroke rather than on an interval: the case this exists
  // for is the tab being closed or reloaded, which gives no warning.
  useEffect(() => {
    if (!loading && form && dirty) writeDraft('brain', form);
  }, [form, loading, dirty]);

  if (loading) return <Loading>{t('Loading the company brain…')}</Loading>;
  if (error && !form) return <ErrorNote error={error} />;

  const discardDraft = () => {
    clearDraft('brain');
    setForm(brainToForm(brain));
    setRestored(false);
    setDirty(false);
  };

  const markDirty = () => {
    setDirty(true);
    setSaved(null);
  };

  const patch = (section, key, value) => {
    markDirty();
    setForm(current => ({ ...current, [section]: { ...current[section], [key]: value } }));
  };

  const patchRule = (listName, index, key, value) => {
    markDirty();
    setForm(current => ({
      ...current,
      [listName]: current[listName].map((rule, position) => (position === index ? { ...rule, [key]: value } : rule)),
    }));
  };

  const addRule = listName => {
    markDirty();
    setForm(current => ({ ...current, [listName]: [...current[listName], emptyRule()] }));
  };

  const removeRule = (listName, index) => {
    markDirty();
    setForm(current => ({ ...current, [listName]: current[listName].filter((_, position) => position !== index) }));
  };

  const setExclusionText = (key, value) => {
    markDirty();
    setForm(current => ({ ...current, exclusions: { ...current.exclusions, [key]: value } }));
  };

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
      setDirty(false);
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
      setBrain(result.data.brain ?? result.data);
    } catch (err) {
      setError(err);
    } finally {
      setStructuring(false);
    }
  };

  const steps = [t('What do you sell?'), t('Who is a good customer?'), t('Who should we avoid?')];
  const canContinue = step === 0
    ? form.profile.name.trim().length >= 2 && form.profile.description.trim().length >= 10
    : step === 1
      ? fromLines(form.icp.industries).length > 0 && fromLines(form.icp.locations).length > 0
      : true;

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{t('Company Brain')}</h2>
          <p className="text-xs text-slate-500">{t('Three quick steps. Your answers become targeting and scoring rules automatically.')}</p>
        </div>
        <div className="flex items-center gap-2">
          {restored && <Badge tone="amber">{t('Unsaved draft')}</Badge>}
          {dirty && !restored && <Badge tone="amber">{t('Unsaved changes')}</Badge>}
          {saved && <span className="text-xs text-green-700">{t('Saved')} {saved.toLocaleTimeString()}</span>}
          {brain?.updatedAt && !saved && <span className="text-xs text-slate-400">{new Date(brain.updatedAt).toLocaleString()}</span>}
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
        <nav className="grid grid-cols-3 gap-2" aria-label={t('Setup progress')}>
          {steps.map((label, index) => (
            <div
              key={label}
              className={`rounded-lg border px-3 py-2 text-start text-xs transition ${
                index === step
                  ? 'border-blue-500 bg-blue-50 font-semibold text-blue-800'
                  : index < step
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-white text-slate-500'
              }`}
            >
              <span className="me-1.5">{index + 1}.</span>{label}
            </div>
          ))}
        </nav>

        {step === 0 && (
          <Card title={t('What do you sell?')} subtitle={t('One clear description is enough.')}>
            <div className="space-y-4">
              <Field label={t('Company name')} hint={t('Filled from your company profile when available.')}>
                <Input required minLength={2} value={form.profile.name} onChange={e => patch('profile', 'name', e.target.value)} />
              </Field>
              <Field label={t('Describe what you sell and the problem it solves')} hint={t('A couple of sentences is plenty.')}>
                <Textarea
                  rows={5}
                  required
                  minLength={10}
                  value={form.profile.description}
                  onChange={e => patch('profile', 'description', e.target.value)}
                  placeholder={t('We help growing retailers manage paid media and creative without building a large in-house team.')}
                />
              </Field>
            </div>
          </Card>
        )}

        {step === 1 && (
          <Card title={t('Who is a good customer?')} subtitle={t('These answers automatically become your Good Fit rules and campaign defaults.')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Target industries')} hint={t('One per line — at least one')}>
                <Textarea rows={4} required value={form.icp.industries} onChange={e => patch('icp', 'industries', e.target.value)} placeholder={t('Retail\nHospitality')} />
              </Field>
              <Field label={t('Target locations')} hint={t('One per line — at least one')}>
                <Textarea rows={4} required value={form.icp.locations} onChange={e => patch('icp', 'locations', e.target.value)} placeholder={t('Egypt\nSaudi Arabia')} />
              </Field>
              <Field label={t('Company sizes')} hint={t('Optional. One per line, e.g. 11-50')}>
                <Textarea rows={3} value={form.icp.companySizes} onChange={e => patch('icp', 'companySizes', e.target.value)} placeholder={'11-50\n51-200'} />
              </Field>
              <Field label={t('Who usually makes the buying decision?')} hint={t('Optional. Add job titles, one per line.')}>
                <Textarea rows={3} value={form.icp.buyerRoles} onChange={e => patch('icp', 'buyerRoles', e.target.value)} placeholder={t('Marketing Director\nFounder')} />
              </Field>
            </div>
          </Card>
        )}

        {step === 2 && (
          <Card title={t('Who should we avoid?')} subtitle={t('Optional. Leave everything blank if you do not need exclusions yet.')}>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('Excluded industries')} hint={t('One per line')}>
                <Textarea
                  rows={4}
                  value={form.exclusions.industry}
                  onChange={e => setExclusionText('industry', e.target.value)}
                />
              </Field>
              <Field label={t('Excluded locations')} hint={t('One per line')}>
                <Textarea
                  rows={4}
                  value={form.exclusions.location}
                  onChange={e => setExclusionText('location', e.target.value)}
                />
              </Field>
              <Field label={t('Excluded company sizes')} hint={t('One per line')}>
                <Textarea
                  rows={4}
                  value={form.exclusions.companySize}
                  onChange={e => setExclusionText('companySize', e.target.value)}
                />
              </Field>
            </div>

            <div className="mt-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              {t('Ready to save. The system will create your scoring rules automatically.')}
            </div>
          </Card>
        )}

        <div className="flex items-center justify-between gap-3">
          <Button type="button" variant="secondary" disabled={step === 0} onClick={() => setStep(current => Math.max(0, current - 1))}>
            {t('Back')}
          </Button>
          <div className="flex items-center gap-3">
            {saved && (
              <span role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
                {t('Company Brain saved successfully.')}
              </span>
            )}
            {step < steps.length - 1 ? (
              <Button type="button" disabled={!canContinue} onClick={() => setStep(current => Math.min(steps.length - 1, current + 1))}>
                {t('Continue')}
              </Button>
            ) : (
              <Button type="submit" disabled={saving || (!dirty && Boolean(brain))}>
                {saving ? t('Saving…') : !dirty && brain ? t('Saved') : t('Save and finish')}
              </Button>
            )}
          </div>
        </div>

        <details className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <summary className="cursor-pointer px-5 py-4 text-sm font-medium text-slate-700">
            {t('Advanced details')} <span className="font-normal text-slate-400">{t('(optional)')}</span>
          </summary>
          <div className="space-y-4 border-t border-slate-100 p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('Industry')} hint={t('Your company industry, not the customer industry.')}>
                <Input value={form.profile.industry} onChange={e => patch('profile', 'industry', e.target.value)} />
              </Field>
              <Field label={t('Websites')} hint={t('One URL per line')}>
                <Textarea rows={2} value={form.profile.websites} onChange={e => patch('profile', 'websites', e.target.value)} />
              </Field>
              <Field label={t('Traits that matter')} hint={t('One per line')}>
                <Textarea rows={3} value={form.icp.importantTraits} onChange={e => patch('icp', 'importantTraits', e.target.value)} />
              </Field>
              <Field label={t('Who it sells to, in a sentence')} hint={t('Optional')}>
                <Textarea rows={3} value={form.profile.targetSummary} onChange={e => patch('profile', 'targetSummary', e.target.value)} />
              </Field>
            </div>

            <RuleList
              title={t('Custom Good Fit rules')}
              subtitle={t('Only use this when industry, location and size are not enough.')}
              rules={form.inScopeRules}
              onChange={(index, key, value) => patchRule('inScopeRules', index, key, value)}
              onAdd={() => addRule('inScopeRules')}
              onRemove={index => removeRule('inScopeRules', index)}
            />

            <RuleList
              title={t('Custom exclusion rules')}
              subtitle={t('Only use this for exclusions that are not an industry, location or company size.')}
              rules={form.outScopeRules}
              onChange={(index, key, value) => patchRule('outScopeRules', index, key, value)}
              onAdd={() => addRule('outScopeRules')}
              onRemove={index => removeRule('outScopeRules', index)}
            />

            <Card title={t('Improve the sales copilot')} subtitle={t('Optional. You can come back to this after setup.')}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('Selling points')} hint={t('One per line')}>
                  <Textarea rows={4} value={form.salesKnowledge.sellingPoints} onChange={e => patch('salesKnowledge', 'sellingPoints', e.target.value)} />
                </Field>
                <Field label={t('Past winner patterns')} hint={t('One per line')}>
                  <Textarea rows={4} value={form.salesKnowledge.pastWinnerPatterns} onChange={e => patch('salesKnowledge', 'pastWinnerPatterns', e.target.value)} />
                </Field>
              </div>
              <Objections items={form.salesKnowledge.commonObjections} onChange={items => patch('salesKnowledge', 'commonObjections', items)} />
            </Card>
          </div>
        </details>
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
