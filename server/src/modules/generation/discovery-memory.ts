import { getPrisma } from '../../db/prisma.js';
import { asJsonArray, asJsonObject } from '../../db/json.js';

/**
 * What discovery has already learned, fed back into the next run.
 *
 * Every run leaves a record: the leads it produced, the proposals verification
 * threw out and why, and - once sellers have called them - which leads were
 * good and which were a wrong fit. Until this existed, each run started from
 * nothing: it re-proposed the companies it found last time, re-proposed the
 * invented domains verification had already rejected (and paid to fetch them
 * again), and never heard what the sales team thought of its work.
 *
 * What this changes, and what it deliberately does not. It shapes what the
 * search *asks for* - a hint, never a rule. Scoring rules still change only
 * when an admin accepts a learned pattern (BR-11), and one outcome is still
 * a signal rather than a rule (BR-10). A seller's "wrong fit" makes the next
 * search steer away from that kind of company; it does not lower anyone's
 * score.
 */

export interface DiscoveryMemory {
  /** Companies already leads in this campaign - never worth finding again. */
  known: string[];
  /** Proposals verification rejected before: invented or mismatched websites. */
  rejected: string[];
  /** What the sales team called good, to find more like them. */
  good: Array<{ name: string; industry: string | null; location: string | null }>;
  /** What the sales team called a wrong fit, and why, to steer away from. */
  wrongFit: Array<{ name: string; reason: string | null }>;
}

export const EMPTY_MEMORY: DiscoveryMemory = { known: [], rejected: [], good: [], wrongFit: [] };

/** Rejection reasons that mean the proposal itself was wrong, not the page. */
const MODEL_ERRORS = /does not exist|does not belong|different business|parked|for-sale|social media/i;

export async function loadDiscoveryMemory(companyId: string, campaignId: string): Promise<DiscoveryMemory> {
  const prisma = getPrisma();

  const [leads, runs, positives, negatives] = await Promise.all([
    prisma.campaignLead.findMany({
      where: { campaignId },
      select: { lead: { select: { companyName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 120,
    }),
    prisma.sourceRun.findMany({
      where: { job: { campaign: { companyId } }, status: 'SUCCEEDED' },
      select: { requestPayload: true },
      orderBy: { startedAt: 'desc' },
      take: 15,
    }),
    prisma.salesOutcome.findMany({
      where: { campaignLead: { campaign: { companyId } }, outcomeType: { in: ['WON', 'INTERESTED', 'FOLLOW_UP'] } },
      select: { campaignLead: { select: { lead: { select: { companyName: true, industry: true, location: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    prisma.salesOutcome.findMany({
      where: { campaignLead: { campaign: { companyId } }, outcomeType: 'WRONG_FIT' },
      select: { reasonCode: true, freeTextNote: true, campaignLead: { select: { lead: { select: { companyName: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
  ]);

  const rejected = new Set<string>();
  for (const run of runs) {
    for (const item of asJsonArray(asJsonObject(run.requestPayload).rejected)) {
      const entry = asJsonObject(item);
      const company = typeof entry.company === 'string' ? entry.company.trim() : '';
      const reason = typeof entry.reason === 'string' ? entry.reason : '';
      // A page that timed out may load next time; an invented domain will not.
      if (company && MODEL_ERRORS.test(reason)) rejected.add(company);
      if (rejected.size >= 60) break;
    }
  }

  return {
    known: [...new Set(leads.map(item => item.lead.companyName))],
    rejected: [...rejected],
    good: positives.map(item => ({
      name: item.campaignLead.lead.companyName,
      industry: item.campaignLead.lead.industry,
      location: item.campaignLead.lead.location,
    })),
    wrongFit: negatives.map(item => ({
      name: item.campaignLead.lead.companyName,
      reason: item.freeTextNote?.trim() || (item.reasonCode ? item.reasonCode.replace(/_/g, ' ').toLowerCase() : null),
    })),
  };
}

/** Lower-cased names, for "have we seen this one?" checks. */
export const nameSet = (names: string[]): Set<string> => new Set(names.map(name => name.trim().toLowerCase()).filter(Boolean));
