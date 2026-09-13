import { createHash } from 'node:crypto';
import type { ConnectorProvider } from '../../../generated/prisma/enums.js';
import type { DiscoveredCandidate, DiscoveryQuery, DiscoveryResult, SourceDriver } from './types.js';

/**
 * The simulation driver.
 *
 * There is a real tension here worth stating plainly. BR-05 forbids inventing
 * company data, and this driver invents company data — that is its entire job.
 * What makes it acceptable is that it is never allowed to *pass* as real:
 *
 *   - Every company it produces is named "[SIMULATED] …", so a fabricated
 *     business is obvious in the list, in an export and on a printed page.
 *   - Every candidate it returns carries `is_simulated` on the database row and
 *     `simulated: true` in the API, so the UI cannot omit the warning by
 *     accident.
 *   - Its evidence points at no URL and is named "Simulated source" with low
 *     confidence, so it can never satisfy the verification gate that FR-VF-06
 *     requires for a Qualified lead.
 *   - It runs only under NODE_ENV=test. Development and production have no
 *     path to it at all: an unsupported connector fails instead.
 *
 * It exists so the pipeline, the scoring, the progress reporting and the sales
 * workflow can all be built and tested before real source credentials exist.
 * Replace it with a real driver; do not build a product on it.
 */

const SIMULATION_PREFIX = '[SIMULATED]';

/** Deterministic 0..1 from a seed, so the same query yields the same set. */
function seeded(seed: string, index: number): number {
  const digest = createHash('sha256').update(`${seed}:${index}`).digest();
  return digest.readUInt32BE(0) / 0xffff_ffff;
}

const pick = <T>(items: readonly T[], value: number): T =>
  items[Math.min(items.length - 1, Math.floor(value * items.length))]!;

const STEMS = [
  'Northgate', 'Riverstone', 'Blue Harbour', 'Cedar Peak', 'Silverline',
  'Meridian', 'Oakfield', 'Brightwater', 'Ironwood', 'Sunridge',
  'Copperfield', 'Larkspur', 'Vantage', 'Stonebridge', 'Fairmont',
] as const;

const SUFFIXES = ['Group', 'Industries', 'Trading', 'Holdings', 'Partners', 'Works', 'Company'] as const;

const SIZES = ['1-10', '11-50', '51-200', '201-500', '501-1000'] as const;

/** Public signals a real source might expose that suggest a need (FR-VF-01). */
const NEED_SIGNALS = [
  'Announced a new branch opening in the last quarter',
  'Currently advertising roles in the function this service supports',
  'Published a press release about entering a new market',
  'Website has not been updated in over two years',
  'Recently launched a new product line',
  'Listed in a trade directory but has no visible campaign activity',
] as const;

export class SimulationDriver implements SourceDriver {
  readonly simulated = true;

  constructor(readonly provider: ConnectorProvider) {}

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult> {
    // A real driver spends wall-clock time on network calls; without some here
    // the progress reporting and ETA would be exercised at a speed no real run
    // ever reaches.
    const latency = typeof config.simulatedLatencyMs === 'number' ? config.simulatedLatencyMs : 25;
    await new Promise(resolve => setTimeout(resolve, latency));

    // Lets a test reproduce a source that refuses to answer - a 429 from a
    // search API with no quota is the case that motivated it.
    if (typeof config.simulatedFailure === 'string') throw new Error(config.simulatedFailure);

    const seed = [
      this.provider,
      query.industries.join(','),
      query.locations.join(','),
      query.keywords.join(','),
    ].join('|');

    const candidates: DiscoveredCandidate[] = [];

    // Lets a test reproduce a source that finds fewer companies than asked.
    const count = typeof config.simulatedMaxResults === 'number' ? Math.min(query.limit, config.simulatedMaxResults) : query.limit;

    for (let index = 0; index < count; index += 1) {
      const r1 = seeded(seed, index);
      const r2 = seeded(seed, index + 1000);
      const r3 = seeded(seed, index + 2000);
      const r4 = seeded(seed, index + 3000);

      const stem = pick(STEMS, r1);
      const suffix = pick(SUFFIXES, r2);
      const industry = query.industries.length > 0 ? pick(query.industries, r3) : 'Unspecified';
      const location = query.locations.length > 0 ? pick(query.locations, r4) : 'Unspecified';

      // The index keeps names unique within a run; the prefix keeps them
      // unmistakable outside it.
      const companyName = `${SIMULATION_PREFIX} ${stem} ${suffix} ${index + 1}`;

      const candidate: DiscoveredCandidate = {
        companyName,
        industry,
        location,
        size: query.companySizes.length > 0 ? pick(query.companySizes, r1) : pick(SIZES, r1),
        description: `Simulated ${industry.toLowerCase()} business in ${location}, generated for testing.`,
        evidence: [
          {
            claim: pick(NEED_SIGNALS, r2),
            // Deliberately no sourceUrl: unverifiable by construction, so this
            // can never satisfy FR-VF-06's evidence requirement.
            sourceName: 'Simulated source',
            confidence: 0.3,
          },
        ],
      };

      // Only some candidates get a website or a contact — a real search does not
      // return a complete record every time, and the pipeline must handle the
      // gaps rather than assume they never happen (FR-VF-03, BR-04).
      if (r3 > 0.35) {
        candidate.website = `https://${stem.toLowerCase().replace(/\s+/g, '')}-${index + 1}.simulated.invalid`;
      }

      if (r4 > 0.5) {
        candidate.contacts = [
          {
            name: r4 > 0.75 ? `${pick(STEMS, r2)} Contact` : undefined,
            role: r4 > 0.75 ? 'Operations Manager' : undefined,
            email: `info@${stem.toLowerCase().replace(/\s+/g, '')}-${index + 1}.simulated.invalid`,
            isDecisionMaker: r4 > 0.75,
          },
        ];
      }

      candidates.push(candidate);
    }

    return {
      candidates,
      // One notional search call per ten results, so usage accounting has a
      // non-zero shape to exercise even at zero cost.
      searchCalls: Math.max(1, Math.ceil(query.limit / 10)),
      requestPayload: {
        provider: this.provider,
        simulated: true,
        industries: query.industries,
        locations: query.locations,
        keywords: query.keywords,
        limit: query.limit,
      },
    };
  }
}

/** True when a company name came from the simulation driver. */
export const isSimulatedName = (companyName: string): boolean =>
  companyName.startsWith(SIMULATION_PREFIX);
