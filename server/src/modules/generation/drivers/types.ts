import type { ConnectorProvider } from '../../../generated/prisma/enums.js';

/**
 * The source connector driver contract (FR-DD-02).
 *
 * BRD section 16 leaves the choice of real connectors to technical design, so
 * this file defines the seam rather than committing to a vendor. A real driver
 * — web search, a business directory, a maps database — implements this
 * interface and registers itself; nothing in the pipeline changes.
 *
 * Two rules every driver must honour, from BRD 7.4 and FR-DD-06:
 *   - Respect the source's API terms, rate limits and access controls.
 *   - On failure, report the failure. Never substitute invented results.
 */

/** What the campaign is looking for, assembled from the brain and filters. */
export interface DiscoveryQuery {
  industries: string[];
  locations: string[];
  companySizes: string[];
  keywords: string[];
  excludeKeywords: string[];
  /** The service being sold, for relevance. */
  serviceName: string;
  serviceProblem: string | null;
  /** Search terms derived from the Company Brain (FR-DD-01). */
  brainTerms: string[];
  /**
   * The campaign's goal, in the words of whoever set it up. Often the clearest
   * statement of intent there is: a campaign with industry "food" and the goal
   * "restaurants that need an agency to become famous" wants restaurants, not
   * the food manufacturers a bare "food" search returns.
   */
  goal?: string | null;
  /** Second, wider pass after a run came up short (DISCOVERY_AUTO_WIDEN). */
  widen?: boolean;
  /** What earlier runs and the sales team taught (see discovery-memory.ts). */
  memory?: import('../discovery-memory.js').DiscoveryMemory;
  /** How many candidates this call should try to return. */
  limit: number;
}

/**
 * A raw result, before enrichment, verification or scoring.
 *
 * FR-DD-04: this is a *candidate*, never a sales-ready lead. Fields are
 * optional because a source that does not know something must leave it unknown
 * rather than fill the gap (BR-05).
 */
export interface DiscoveredCandidate {
  companyName: string;
  website?: string | undefined;
  industry?: string | undefined;
  location?: string | undefined;
  size?: string | undefined;
  description?: string | undefined;
  /** Public contact channels the source itself exposed. */
  contacts?: Array<{
    name?: string | undefined;
    role?: string | undefined;
    email?: string | undefined;
    phone?: string | undefined;
    profileUrl?: string | undefined;
    isDecisionMaker?: boolean | undefined;
  }>;
  /** Claims this source can back, each with where it came from (FR-VF-02). */
  evidence?: Array<{
    claim: string;
    sourceUrl?: string | undefined;
    sourceName?: string | undefined;
    evidenceDate?: Date | undefined;
    confidence: number;
  }>;
}

export interface DiscoveryResult {
  candidates: DiscoveredCandidate[];
  /** Search or tool calls made, for cost accounting (BRD 7.15). */
  searchCalls: number;
  /** What was actually asked, kept for the auditable Source Run (BRD 17). */
  requestPayload: Record<string, unknown>;
  /**
   * Model spend, for a driver that calls a model itself. The job records it
   * against the budget (BR-15); a driver with no model cost leaves it out.
   */
  usage?: {
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
  };
}

export interface SourceDriver {
  readonly provider: ConnectorProvider;
  /** True when results are fabricated and must be labelled as such. */
  readonly simulated: boolean;
  /**
   * Runs one discovery pass.
   *
   * Throws on failure. The pipeline records the failed Source Run, lowers its
   * confidence in what remains, and continues with the other sources — it never
   * fills the gap with invented data (FR-DD-06, BRD 10).
   */
  discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult>;
}
