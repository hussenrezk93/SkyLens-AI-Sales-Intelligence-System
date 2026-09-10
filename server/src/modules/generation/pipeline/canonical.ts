/**
 * Lead identity and de-duplication (FR-DD-05, BR-13).
 *
 * A tenant sees the same business as one `leads` row no matter how many
 * campaigns find it, which is what makes "Previously contacted - Interested -
 * 3 months ago" possible (BR-03, AC-08). The canonical key is how two results
 * that describe the same business are recognised as one.
 *
 * Preference order:
 *   1. Registrable domain — the strongest identity a public source gives us.
 *   2. Normalised name plus location — for businesses with no website, which is
 *      common in the directories and maps sources of FR-DD-03.
 */

/** Strips scheme, credentials, `www.`, path and query from a URL. */
export function domainOf(website: string | null | undefined): string | null {
  if (!website) return null;

  const trimmed = website.trim();
  if (trimmed.length === 0) return null;

  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    // A host with no dot is not a domain (`localhost`, a typo, a bare word).
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

/**
 * Normalises a business name for comparison.
 *
 * Legal suffixes and punctuation are dropped because "Acme Trading LLC",
 * "Acme Trading, L.L.C." and "ACME TRADING" are one business, and treating them
 * as three would produce three rows and three separate histories.
 */
export function normaliseName(name: string): string {
  const withoutSuffix = name
    .toLowerCase()
    .normalize('NFKD')
    // Arabic and Latin legal forms, as whole words only.
    .replace(
      /\b(l\.?l\.?c|inc|incorporated|corp|corporation|co|company|ltd|limited|plc|gmbh|s\.?a\.?r\.?l|sae|s\.?a\.?e|llp|lp|group|holdings?|ش\.?م\.?م|ش\.?م\.?ك|ذ\.?م\.?م)\b/g,
      ' ',
    );

  return withoutSuffix
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

const normaliseLocation = (location: string | null | undefined): string =>
  (location ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, '-');

/**
 * The identity key for a business inside one tenant.
 *
 * Prefixed with its basis so a domain-derived key can never collide with a
 * name-derived one — two different businesses could otherwise share a key by
 * coincidence and be merged into one lead.
 */
export function canonicalKey(input: {
  companyName: string;
  website?: string | null | undefined;
  location?: string | null | undefined;
}): string {
  const domain = domainOf(input.website);
  if (domain) return `d:${domain}`;

  const name = normaliseName(input.companyName);
  const location = normaliseLocation(input.location);

  return location.length > 0 ? `n:${name}@${location}` : `n:${name}`;
}

/**
 * Merges duplicates found within a single job (BR-13, FR-DD-05).
 *
 * The richer record wins field by field — a source that knew the website and a
 * source that knew the size together produce one candidate that knows both —
 * and their evidence and contacts are pooled rather than one set being dropped.
 */
export function mergeByCanonicalKey<
  T extends {
    companyName: string;
    website?: string | undefined;
    industry?: string | undefined;
    location?: string | undefined;
    size?: string | undefined;
    description?: string | undefined;
    contacts?: unknown[] | undefined;
    evidence?: unknown[] | undefined;
  },
>(candidates: T[]): Array<T & { canonicalKey: string; sourceCount: number }> {
  const merged = new Map<string, T & { canonicalKey: string; sourceCount: number }>();

  for (const candidate of candidates) {
    const key = canonicalKey(candidate);
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, { ...candidate, canonicalKey: key, sourceCount: 1 });
      continue;
    }

    merged.set(key, {
      ...existing,
      website: existing.website ?? candidate.website,
      industry: existing.industry ?? candidate.industry,
      location: existing.location ?? candidate.location,
      size: existing.size ?? candidate.size,
      description: existing.description ?? candidate.description,
      contacts: [...(existing.contacts ?? []), ...(candidate.contacts ?? [])],
      evidence: [...(existing.evidence ?? []), ...(candidate.evidence ?? [])],
      // More independent sources agreeing is itself a quality signal, and feeds
      // the Verification Quality factor in scoring (BRD 7.6).
      sourceCount: existing.sourceCount + 1,
    });
  }

  return [...merged.values()];
}
