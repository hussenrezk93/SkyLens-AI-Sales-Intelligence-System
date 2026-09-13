import React, { useCallback, useEffect, useState } from 'react';
import { api, can } from '../api.js';
import {
  Badge, Button, Card, Empty, ErrorNote, Field, Input, Loading, ScoreDot, Select,
  SimulatedBadge, StatusBadge, Table, Textarea, percent, when,
} from '../ui.jsx';
import { translate as t } from '../i18n.jsx';

/** The sales workspace (BRD 7.9, 7.10, 7.11). */
export default function Leads({ campaignId, onClearCampaign }) {
  const [rows, setRows] = useState(null);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  const [openLead, setOpenLead] = useState(null);
  const [filters, setFilters] = useState({
    qualificationStatus: '', minScore: '', hasContact: '', previouslyContacted: '',
    search: '', sortBy: 'score', sortOrder: 'desc', excludeSimulated: '',
  });

  const load = useCallback(async () => {
    try {
      const params = { ...filters, pageSize: 50 };
      const result = campaignId ? await api.campaignLeads(campaignId, params) : await api.leads(params);
      setRows(result.data);
      setMeta(result.meta);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [campaignId, filters]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{t('Leads')}</h1>
          <p className="text-sm text-slate-500">
            {t('BRD 7.9 — sorted by score, highest first. Missing information reads as “Not Found”, never as a blank.')}
          </p>
        </div>
        {campaignId && <Button variant="secondary" onClick={onClearCampaign}>{t('Show all campaigns')}</Button>}
      </div>

      <ErrorNote error={error} onDismiss={() => setError(null)} />

      <Card title={t('Filters')} subtitle={t('Every filter BRD 7.9 names, all combinable.')}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('AI status')}>
            <Select value={filters.qualificationStatus} onChange={e => setFilters({ ...filters, qualificationStatus: e.target.value })}>
              <option value="">{t('Any')}</option>
              <option value="QUALIFIED">Qualified</option>
              <option value="REVIEW">Review</option>
              <option value="LOW_PRIORITY">Low priority</option>
            </Select>
          </Field>
          <Field label={t('Minimum score')}>
            <Input type="number" min="0" max="100" value={filters.minScore} onChange={e => setFilters({ ...filters, minScore: e.target.value })} placeholder={t('any')} />
          </Field>
          <Field label={t('Contact')}>
            <Select value={filters.hasContact} onChange={e => setFilters({ ...filters, hasContact: e.target.value })}>
              <option value="">{t('Any')}</option>
              <option value="true">{t('Has a contact')}</option>
              <option value="false">{t('No contact')}</option>
            </Select>
          </Field>
          <Field label={t('Previously contacted')}>
            <Select value={filters.previouslyContacted} onChange={e => setFilters({ ...filters, previouslyContacted: e.target.value })}>
              <option value="">{t('Any')}</option>
              <option value="true">{t('Spoken to before')}</option>
              <option value="false">{t('Never contacted')}</option>
            </Select>
          </Field>
          <Field label={t('Company name')}>
            <Input value={filters.search} onChange={e => setFilters({ ...filters, search: e.target.value })} placeholder={t('search')} />
          </Field>
          <Field label={t('Sort by')}>
            <Select value={filters.sortBy} onChange={e => setFilters({ ...filters, sortBy: e.target.value })}>
              <option value="score">{t('Score')}</option>
              <option value="generatedAt">Generated</option>
              <option value="companyName">{t('Company')}</option>
            </Select>
          </Field>
          <Field label={t('Order')}>
            <Select value={filters.sortOrder} onChange={e => setFilters({ ...filters, sortOrder: e.target.value })}>
              <option value="desc">{t('Descending')}</option>
              <option value="asc">{t('Ascending')}</option>
            </Select>
          </Field>
          <Field label={t('Simulated leads')}>
            <Select value={filters.excludeSimulated} onChange={e => setFilters({ ...filters, excludeSimulated: e.target.value })}>
              <option value="">{t('Show them')}</option>
              <option value="true">{t('Hide them')}</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card
        title={meta ? `${meta.total} lead${meta.total === 1 ? '' : 's'}` : 'Leads'}
        subtitle={campaignId ? 'One campaign' : 'Every campaign in this tenant'}
      >
        {!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>{t('No leads match these filters.')}</Empty>
        ) : (
          <Table head={['Score', 'Company', 'AI status', 'Verification', 'Industry', 'Contact', 'Decision maker', 'History', '']}>
            {rows.map(lead => (
              <tr key={lead.id} className="hover:bg-slate-50">
                <td className="px-3 py-2"><ScoreDot score={lead.score} /></td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-900">{lead.company}</span>
                    {lead.simulated && <SimulatedBadge />}
                  </div>
                  {lead.potentialNeed && <div className="mt-0.5 text-xs text-slate-500">{lead.potentialNeed}</div>}
                </td>
                <td className="px-3 py-2"><StatusBadge value={lead.aiStatus} /></td>
                <td className="px-3 py-2"><StatusBadge value={lead.verification} /></td>
                <td className="px-3 py-2 text-slate-600">{lead.industry ?? '—'}</td>
                <td className="px-3 py-2">
                  {lead.contactFound ? <Badge tone="green">found</Badge> : <span className="text-xs text-slate-400">Not Found</span>}
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">{lead.decisionMakerLabel}</td>
                <td className="px-3 py-2 text-xs text-slate-600">
                  {lead.previousContact ? <Badge tone="amber">{lead.previousContact.label}</Badge> : <span className="text-slate-400">—</span>}
                </td>
                <td className="px-3 py-2 text-end"><Button variant="ghost" onClick={() => setOpenLead(lead.id)}>{t('Open')}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {openLead && (
        <Drawer onClose={() => setOpenLead(null)}>
          <LeadDetail leadId={openLead} onClose={() => setOpenLead(null)} onChanged={load} />
        </Drawer>
      )}
    </div>
  );
}

/**
 * The lead opens over the list rather than under it.
 *
 * Rendered after the table, the detail landed below every row - off-screen on
 * any real list - so clicking Open appeared to do nothing at all. A panel over
 * the page is where the eye already is. Escape or the backdrop closes it.
 */
function Drawer({ onClose, children }) {
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onClick={onClose}>
      <div
        className="h-full w-full max-w-3xl overflow-y-auto bg-slate-50 p-4 shadow-xl"
        onClick={event => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        {children}
      </div>
    </div>
  );
}

/** Factor names for leads scored before the label was stored with them. */
const FACTOR_NAMES = {
  customerFit: 'Customer Fit',
  evidenceOfNeed: 'Evidence of Need',
  campaignLocationFit: 'Campaign / Location Fit',
  verificationQuality: 'Verification Quality',
  contactability: 'Contactability',
  informationFreshness: 'Information Freshness',
};

/** AC-09 — overview, why, evidence, contacts, copilot and history. */
function LeadDetail({ leadId, onClose, onChanged }) {
  const [lead, setLead] = useState(null);
  const [copilot, setCopilot] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.lead(leadId);
      setLead(result.data);
      setCopilot(result.data.copilot ?? null);
    } catch (err) {
      setError(err);
    }
  }, [leadId]);

  useEffect(() => { void load(); }, [load]);

  const generateCopilot = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.copilot(leadId, copilot ? true : undefined);
      setCopilot({ ...result.data.content, generatedAt: result.data.generatedAt, disclaimer: result.data.disclaimer, cached: result.data.cached });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  // An error used to sit behind a loading spinner forever, which is one of the
  // ways "Open" looked like it did nothing.
  if (!lead) return <Card title={t('Lead')}>{error ? <ErrorNote error={error} /> : <Loading />}</Card>;

  return (
    <Card
      title={lead.company.name}
      subtitle={[lead.company.industry, lead.company.location, lead.company.size].filter(Boolean).join(' · ')}
      right={<Button variant="secondary" onClick={onClose}>{t('Close')}</Button>}
    >
      <div className="space-y-6">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        <div className="flex flex-wrap items-center gap-3">
          <ScoreDot score={lead.score} />
          <StatusBadge value={lead.aiStatus} />
          <StatusBadge value={lead.verification} />
          <StatusBadge value={lead.salesState} />
          {lead.simulated && <SimulatedBadge />}
          {lead.company.website && (
            <a href={lead.company.website} target="_blank" rel="noreferrer" className="text-sm text-blue-700 hover:underline">
              {lead.company.website}
            </a>
          )}
        </div>

        {/* AC-08 — a repeat conversation should not open like a first one. */}
        {lead.previousContact && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
            {lead.previousContact.label} — in “{lead.previousContact.campaignName}”.
          </div>
        )}

        {/* AC-07 — why this lead, with the factor breakdown behind it. */}
        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Why this lead')}</h3>
          <p className="text-sm text-slate-700">{lead.explanation.whyThisLead}</p>

          {lead.explanation.qualificationBlockedReason && (
            <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              {t('Held in Review')}: {lead.explanation.qualificationBlockedReason}
            </p>
          )}

          <div className="mt-3 space-y-1.5">
            {lead.explanation.factors.map(factor => (
              <div key={factor.factor} className="flex items-center gap-3 text-xs">
                <span className="w-44 shrink-0 text-slate-600">{factor.label ?? t(FACTOR_NAMES[factor.factor] ?? factor.factor)}</span>
                <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-blue-500" style={{ width: `${factor.value * 100}%` }} />
                </div>
                <span className="w-16 tabular-nums text-slate-500">{factor.contribution.toFixed(1)} / {(factor.weight * 100).toFixed(0)}</span>
                <span className="text-slate-500">{factor.reason}</span>
              </div>
            ))}
          </div>
        </section>

        {/* FR-VF-02 — evidence keeps its source. */}
        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Evidence & sources')}</h3>
          {lead.evidence.length === 0 ? (
            <p className="text-sm text-slate-400">{t('No sourced evidence was gathered.')}</p>
          ) : (
            <ul className="space-y-2">
              {lead.evidence.map(item => (
                <li key={item.id} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <div className="text-slate-800">{item.claim}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {item.sourceName ?? 'unknown source'}
                    {item.sourceUrl && <> · <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">source</a></>}
                    {item.evidenceDate && <> · {new Date(item.evidenceDate).toLocaleDateString()}</>}
                    {' · '}confidence {percent(item.confidence)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Contacts')}</h3>
          {lead.contacts.length === 0 ? (
            <p className="text-sm text-slate-400">Not Found — no public contact channel was established (BR-04 does not disqualify the lead).</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {lead.contacts.map(contact => (
                <li key={contact.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-800">{contact.name ?? 'Unnamed'}</span>
                  {contact.role && <span className="text-slate-500">{contact.role}</span>}
                  {contact.isDecisionMaker && <Badge tone="blue">decision maker</Badge>}
                  {contact.businessEmail && <span className="text-xs text-slate-500">{contact.businessEmail}</span>}
                  {contact.businessPhone && <span className="text-xs text-slate-500">{contact.businessPhone}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* BRD 7.10 — the copilot, with BRD 12's inference disclaimer. */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Sales copilot')}</h3>
            <Button variant="secondary" disabled={busy} onClick={generateCopilot}>
              {busy ? 'Generating…' : copilot ? 'Regenerate' : 'Generate'}
            </Button>
          </div>

          {!copilot ? (
            <p className="text-sm text-slate-400">{t('Not generated yet. Each generation is a paid AI call, so it is cached for a week.')}</p>
          ) : (
            <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/50 p-4 text-sm">
              <div>
                <div className="text-xs font-medium text-slate-500">{t('Suggested opening')}</div>
                <p className="mt-1 text-slate-800">{copilot.suggestedOpening}</p>
              </div>
              <div>
                <div className="text-xs font-medium text-slate-500">{t('Discovery questions')}</div>
                <ol className="mt-1 list-inside list-decimal space-y-0.5 text-slate-800">
                  {copilot.discoveryQuestions.map((question, index) => <li key={index}>{question}</li>)}
                </ol>
              </div>
              {copilot.possiblePainPoints?.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-slate-500">{t('Possible pain points')}</div>
                  <ul className="mt-1 space-y-1">
                    {copilot.possiblePainPoints.map((point, index) => (
                      <li key={index} className="text-slate-800">
                        {point.point}
                        <span className="block text-xs text-slate-500">{point.rationale}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {copilot.likelyObjections?.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-slate-500">{t('Likely objections')}</div>
                  <ul className="mt-1 space-y-1">
                    {copilot.likelyObjections.map((item, index) => (
                      <li key={index} className="text-slate-800">
                        {item.objection}
                        <span className="block text-xs text-slate-500">{item.guidance}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {/* BRD 12 — these must never read as confirmed facts. */}
              <p className="border-t border-blue-200 pt-2 text-xs text-slate-500">
                {copilot.disclaimer ?? 'Inferred from public evidence — a starting hypothesis, not confirmed facts.'}
              </p>
            </div>
          )}
        </section>

        {can('outcome:record') && <OutcomePanel lead={lead} onDone={async () => { await load(); await onChanged(); }} />}

        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Timeline')}</h3>
          <ul className="space-y-1 text-xs">
            {lead.timeline.slice(0, 12).map(event => (
              <li key={event.id} className="flex items-baseline gap-2">
                <span className="w-40 shrink-0 text-slate-400">{when(event.createdAt)}</span>
                <span className="font-medium text-slate-700">{event.eventType.replace(/_/g, ' ').toLowerCase()}</span>
                {event.user && <span className="text-slate-500">by {event.user.name}</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Card>
  );
}

/** BRD 7.11 + 7.12 — record what happened, then the adaptive questions. */
function OutcomePanel({ lead, onDone }) {
  const [outcomeType, setOutcomeType] = useState('INTERESTED');
  const [note, setNote] = useState('');
  const [followUpAt, setFollowUpAt] = useState('');
  const [session, setSession] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const record = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.recordOutcome(lead.id, {
        outcomeType,
        freeTextNote: note || undefined,
        followUpAt: outcomeType === 'FOLLOW_UP' ? new Date(followUpAt).toISOString() : undefined,
      });
      const started = await api.startFeedback(result.data.feedbackSession.id);
      setSession(started.data);
      setNote('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const answerAll = async pairs => {
    setBusy(true);
    try {
      const result = await api.answerAllFeedback(session.id, pairs);
      setSession(result.data);
      await onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 p-4">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Record an outcome')}</h3>
      <ErrorNote error={error} onDismiss={() => setError(null)} />

      {!session ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('What happened?')}>
              <Select value={outcomeType} onChange={e => setOutcomeType(e.target.value)}>
                {['WON', 'INTERESTED', 'FOLLOW_UP', 'LOST', 'NOT_INTERESTED', 'WRONG_FIT', 'EXISTING_PROVIDER', 'NO_ANSWER', 'COULD_NOT_REACH']
                  .map(value => <option key={value} value={value}>{value.replace(/_/g, ' ').toLowerCase()}</option>)}
              </Select>
            </Field>
            {outcomeType === 'FOLLOW_UP' && (
              <Field label={t('Follow up on')} hint={t('Required for a follow-up (AC-10).')}>
                <Input type="date" value={followUpAt} onChange={e => setFollowUpAt(e.target.value)} />
              </Field>
            )}
          </div>
          <Field label={t('Note')} hint={t('Stored exactly as typed and never rewritten (BR-07).')}>
            <Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} />
          </Field>
          <Button disabled={busy} onClick={record}>{busy ? t('Saving…') : t('Save outcome')}</Button>
          <p className="text-xs text-slate-400">
            {t('BR-08 — “no answer” and “couldn’t reach” never become a loss.')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="blue">{session.outcomeType.replace(/_/g, ' ').toLowerCase()}</Badge>
            <Progress answered={session.answered} asked={session.asked} open={Boolean(session.currentQuestion)} />
          </div>

          {session.currentQuestion ? (
            <FeedbackSheet
              questions={session.pendingQuestions ?? [session.currentQuestion]}
              busy={busy}
              onSubmit={answerAll}
            />
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm">
              <div className="font-medium text-emerald-900">{t('Thanks — that is all we needed.')}</div>
              {session.summary && (
                <p className="mt-1 text-emerald-800">
                  {t('What we took from it')}:{' '}
                  <strong>{String(session.summary.rootCause).replace(/_/g, ' ').toLowerCase()}</strong>
                  {/* BR-10: one answer is a signal, and a hedged one says so. */}
                  {session.summary.lowConfidence
                    ? <Badge tone="amber" className="ms-2">{t('not certain yet')}</Badge>
                    : <span className="text-emerald-700"> · {percent(session.summary.confidence)}</span>}
                </p>
              )}
              <Button variant="ghost" className="mt-2" onClick={() => setSession(null)}>{t('Record another')}</Button>
            </div>
          )}

          {session.currentQuestion && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={async () => { await api.skipFeedback(session.id); setSession(null); await onDone(); }}
            >
              {t('Not now — we will keep the outcome and learn nothing from it')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * How far through the questions this is.
 *
 * Dots rather than "question 2 of 3 (max 5)". BR-09 caps the count at five, but
 * that ceiling is an engineering fact - showing it to a seller mid-call only
 * suggests three more are coming.
 */
function Progress({ answered, asked, open }) {
  const current = answered + (open ? 1 : 0);

  return (
    <span className="flex items-center gap-1.5">
      {Array.from({ length: asked }, (_, index) => (
        <span
          key={index}
          className={`size-2 rounded-full ${index < answered ? 'bg-blue-600' : index === answered && open ? 'bg-blue-300' : 'bg-slate-200'}`}
        />
      ))}
      <span className="ms-1 text-xs text-slate-500">{current}/{asked}</span>
    </span>
  );
}

/**
 * Every open question on one sheet, answered by tapping.
 *
 * The queue this replaces asked one question, waited for the server, then asked
 * the next - three questions meant three waits, and the person filling it in
 * had already moved on to the next call. BR-09 caps the set at five and the
 * agent plans them all up front, so there was never a reason to reveal them one
 * at a time; the adaptive part of BRD 7.12 is the clarification that comes
 * after classification, and that still arrives as its own sheet.
 *
 * Answers are held locally until the sheet is complete, so nothing is written
 * until the person is done - and a half-answered sheet emits no signal, which
 * is what BR-10 wants anyway.
 */
function FeedbackSheet({ questions, busy, onSubmit }) {
  const [answers, setAnswers] = useState({});

  // A new sheet (the clarification round) starts empty rather than inheriting
  // the previous round's answers.
  const signature = questions.map(question => question.sequenceNo).join(',');
  useEffect(() => setAnswers({}), [signature]);

  const set = (sequenceNo, value) => setAnswers(current => ({ ...current, [sequenceNo]: value }));
  const complete = questions.every(question => String(answers[question.sequenceNo] ?? '').trim().length > 0);

  const submit = () => onSubmit(questions.map(question => [question.sequenceNo, answers[question.sequenceNo]]));

  return (
    <div className="space-y-3">
      {questions.map(question => (
        <div key={question.sequenceNo} className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-base font-medium text-slate-900">{question.text}</p>

          {question.options?.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {question.options.map(option => {
                const chosen = answers[question.sequenceNo] === option;

                return (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    onClick={() => set(question.sequenceNo, chosen ? '' : option)}
                    className={`rounded-full border px-3 py-1.5 text-sm transition disabled:opacity-50 ${
                      chosen
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-700'
                    }`}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          ) : (
            <Input
              className="mt-2"
              disabled={busy}
              value={answers[question.sequenceNo] ?? ''}
              onChange={event => set(question.sequenceNo, event.target.value)}
              placeholder={t('Your answer')}
            />
          )}
        </div>
      ))}

      <Button disabled={busy || !complete} onClick={submit}>
        {busy ? t('Saving…') : t('Done')}
      </Button>
    </div>
  );
}

