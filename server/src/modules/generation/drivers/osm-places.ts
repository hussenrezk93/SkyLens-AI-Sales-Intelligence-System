import { env } from '../../../config/env.js';
import { childLogger } from '../../../core/logger.js';
import { verifyCandidate, type VerifierDeps } from '../pipeline/page-verifier.js';
import type { DiscoveredCandidate, DiscoveryQuery, DiscoveryResult, SourceDriver } from './types.js';
import { nameSet } from '../discovery-memory.js';

/**
 * Discovery from OpenStreetMap - businesses that are actually on the map.
 *
 * The language-model source recalls companies, and what it recalls are famous
 * ones: asked for small firms in Alexandria it proposed steel mills, a port
 * authority and a Saudi bank. OpenStreetMap lists what is physically there -
 * the clinic on the corner, the neighbourhood bakery - which is the size of
 * business a campaign for 11-50 employees is after. Nothing here is generated:
 * every candidate is a mapped place, and its OSM page is its first piece of
 * evidence.
 *
 * Industries become OSM tags through a fixed table rather than a model, so the
 * query is predictable and testable. The place comes from Nominatim, OSM's own
 * geocoder; a city named in the campaign goal wins over a country in its
 * locations, because a country-wide query is slower and far less targeted.
 *
 * Both services are free and keyless, with usage policies: identify the
 * application, one request at a time, keep volume modest - and commercial use
 * belongs on a self-hosted or paid instance, which is what OSM_OVERPASS_URL and
 * OSM_NOMINATIM_URL are for.
 */

const log = childLogger('discovery-osm');

type Filter = string;

/**
 * Campaign wording -> OSM tag filters, in Arabic and English.
 *
 * Each category names the industry it belongs to, so a place found through the
 * goal ("wedding halls") can still be labelled with the campaign industry it
 * serves ("Hospitality") and match it in fit scoring.
 */
const CATEGORIES: Array<{ match: RegExp; industry: string; filters: Filter[] }> = [
  {
    match: /restaurant|food|f&b|beverage|cafe|coffee|bakery|مطعم|مطاعم|اغذي|أغذي|كافيه|مخبز/i,
    industry: 'Food and beverage',
    filters: ['["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream)$"]', '["shop"~"^(bakery|pastry|confectionery|butcher|deli|coffee|beverages)$"]'],
  },
  {
    match: /health|medical|hospital|clinic|pharma|dental|صح|طب|مستشف|عياد|صيدل/i,
    industry: 'Healthcare',
    filters: ['["amenity"~"^(hospital|clinic|doctors|dentist|pharmacy)$"]', '["healthcare"]'],
  },
  {
    match: /education|school|universit|college|training|academy|تعليم|مدرس|جامع|اكاديمي|أكاديمي/i,
    industry: 'Education',
    filters: ['["amenity"~"^(school|university|college|kindergarten|language_school|driving_school|training)$"]'],
  },
  { match: /retail|shop|store|تجزئ|محل|متجر/i, industry: 'Retail', filters: ['["shop"]'] },
  {
    match: /hospitality|hotel|touris|فندق|فنادق|ضياف|سياح/i,
    industry: 'Hospitality',
    filters: ['["tourism"~"^(hotel|hostel|guest_house|motel|apartment|resort)$"]'],
  },
  {
    // A live campaign asked for "قاعات افراح او قاعه موتمرات" - wedding and
    // conference halls - and the map was never asked for either.
    match: /wedding|event|venue|banquet|conference|ballroom|قاع|افراح|أفراح|فرح|مؤتمر|موتمر|مناسبات/i,
    industry: 'Hospitality',
    filters: ['["amenity"~"^(events_venue|conference_centre|community_centre|social_centre)$"]', '["tourism"="hotel"]'],
  },
  { match: /real estate|property|developer|عقار/i, industry: 'Real Estate', filters: ['["office"~"^(estate_agent|property_management)$"]', '["shop"="estate_agent"]'] },
  { match: /software|\bit\b|technolog|tech|تكنولوج|برمج/i, industry: 'Technology', filters: ['["office"~"^(it|telecommunication)$"]'] },
  { match: /financ|bank|insurance|accounting|بنك|تامين|تأمين|محاسب/i, industry: 'Finance', filters: ['["office"~"^(insurance|financial|accountant|tax_advisor)$"]'] },
  { match: /manufactur|factory|industr|مصنع|تصنيع|صناع/i, industry: 'Manufacturing', filters: ['["man_made"="works"]', '["industrial"]', '["craft"]'] },
  { match: /legal|law|lawyer|محام/i, industry: 'Legal', filters: ['["office"="lawyer"]'] },
  { match: /automotive|\bcar\b|cars|سيار/i, industry: 'Automotive', filters: ['["shop"~"^(car|car_repair|car_parts|tyres)$"]'] },
  { match: /fitness|gym|sport|رياض|جيم/i, industry: 'Fitness', filters: ['["leisure"~"^(fitness_centre|sports_centre)$"]'] },
  { match: /beauty|salon|spa|تجميل|صالون/i, industry: 'Beauty', filters: ['["shop"~"^(beauty|hairdresser|cosmetics)$"]'] },
];

/** When no industry maps, ordinary businesses with an office or a shop. */
const FALLBACK: Filter[] = ['["office"~"^(company|consulting|it)$"]', '["shop"]'];

/**
 * Cities a campaign goal names more often than its location fields do. A goal
 * of "companies that need ERP in Alexandria" with location "Egypt" should be
 * searched in Alexandria.
 */
const CITIES: Array<{ match: RegExp; query: string }> = [
  { match: /alexandria|الاسكندري|الإسكندري|اسكندري/i, query: 'Alexandria, Egypt' },
  { match: /borg el ?arab|برج العرب/i, query: 'Borg El Arab, Egypt' },
  // A region, not a single city - the resort strip west of Alexandria. Kept
  // as its own named place so a campaign for it is not silently folded into
  // "Alexandria" and searched there instead (see targetPlaces in the search
  // drivers, which only prompts for what namedCities returns).
  { match: /north coast|الساحل الشمالي|الساحل الشمالى|\bsahel\b/i, query: 'North Coast, Egypt' },
  { match: /\bcairo\b|القاهر/i, query: 'Cairo, Egypt' },
  { match: /\bgiza\b|الجيز/i, query: 'Giza, Egypt' },
  { match: /mansoura|المنصور/i, query: 'Mansoura, Egypt' },
  { match: /tanta|طنطا/i, query: 'Tanta, Egypt' },
  { match: /port said|بورسعيد|بور سعيد/i, query: 'Port Said, Egypt' },
  { match: /\bsuez\b|السويس/i, query: 'Suez, Egypt' },
  { match: /ismailia|الاسماعيلي|الإسماعيلي/i, query: 'Ismailia, Egypt' },
  { match: /hurghada|الغردق/i, query: 'Hurghada, Egypt' },
  { match: /luxor|الاقصر|الأقصر/i, query: 'Luxor, Egypt' },
  { match: /aswan|اسوان|أسوان/i, query: 'Aswan, Egypt' },
  { match: /riyadh|الرياض/i, query: 'Riyadh, Saudi Arabia' },
  { match: /jeddah|جده|جدة/i, query: 'Jeddah, Saudi Arabia' },
  { match: /dubai|دبي/i, query: 'Dubai, United Arab Emirates' },
  { match: /abu dhabi|ابوظبي|أبوظبي|ابو ظبي/i, query: 'Abu Dhabi, United Arab Emirates' },
];

export function filtersFor(industries: string[]): { filters: Filter[]; labels: Map<Filter, string> } {
  const filters: Filter[] = [];
  const labels = new Map<Filter, string>();

  for (const industry of industries) {
    for (const category of CATEGORIES) {
      if (!category.match.test(industry)) continue;
      for (const filter of category.filters) {
        if (!labels.has(filter)) {
          labels.set(filter, industry);
          filters.push(filter);
        }
      }
    }
  }

  if (filters.length === 0) {
    for (const filter of FALLBACK) labels.set(filter, industries[0] ?? 'Business');
    filters.push(...FALLBACK);
  }
  return { filters, labels };
}

/**
 * What to search the map for: the goal's categories when it names any, the
 * industries otherwise.
 *
 * The goal is the clearest statement of intent a campaign has - the same lesson
 * the web-search source learned. A campaign with six broad industries and the
 * goal "wedding or conference halls" wants halls; searching all six industries
 * would bury them. Each filter is labelled with the campaign industry it serves,
 * so fit scoring still matches.
 */
export function filtersForCampaign(query: Pick<DiscoveryQuery, 'industries' | 'goal'>): { filters: Filter[]; labels: Map<Filter, string> } {
  const goal = query.goal?.trim() ?? '';
  const fromGoal = CATEGORIES.filter(category => category.match.test(goal));
  if (fromGoal.length === 0) return filtersFor(query.industries);

  const filters: Filter[] = [];
  const labels = new Map<Filter, string>();
  for (const category of fromGoal) {
    const campaignIndustry = query.industries.find(industry => industry.toLowerCase() === category.industry.toLowerCase()) ?? category.industry;
    for (const filter of category.filters) {
      if (labels.has(filter)) continue;
      labels.set(filter, campaignIndustry);
      filters.push(filter);
    }
  }
  return { filters, labels };
}

/** The second pass: the goal's categories and the industries together. */
export function widenedFilters(query: Pick<DiscoveryQuery, 'industries' | 'goal'>): { filters: Filter[]; labels: Map<Filter, string> } {
  const first = filtersForCampaign(query);
  const broad = filtersFor(query.industries);
  const filters = [...first.filters];
  const labels = new Map(first.labels);
  for (const filter of broad.filters) {
    if (labels.has(filter)) continue;
    labels.set(filter, broad.labels.get(filter) ?? query.industries[0] ?? 'Business');
    filters.push(filter);
  }
  return { filters, labels };
}

/**
 * The cities a country-wide campaign is searched in.
 *
 * A whole country is too large for a shared Overpass server: a live query for
 * "Egypt" ran into the 90-second limit and came back as an empty success. The
 * largest cities are where most businesses are, and each is quick to search.
 */
const COUNTRY_CITIES: Record<string, string[]> = {
  egypt: ['Cairo, Egypt', 'Alexandria, Egypt', 'Giza, Egypt'],
  مصر: ['Cairo, Egypt', 'Alexandria, Egypt', 'Giza, Egypt'],
  'saudi arabia': ['Riyadh, Saudi Arabia', 'Jeddah, Saudi Arabia'],
  'united arab emirates': ['Dubai, United Arab Emirates', 'Abu Dhabi, United Arab Emirates'],
  uae: ['Dubai, United Arab Emirates', 'Abu Dhabi, United Arab Emirates'],
};

/** Cities the campaign actually names, in its goal or its locations. */
export function namedCities(query: Pick<DiscoveryQuery, 'locations' | 'goal'>): string[] {
  const fromGoal = CITIES.filter(city => city.match.test(query.goal ?? '')).map(city => city.query);
  const fromLocations = query.locations.flatMap(location => CITIES.filter(item => item.match.test(location)).map(item => item.query));
  return [...new Set([...fromGoal, ...fromLocations])];
}

/** Places to geocode, most specific first: cities named in the goal, then the locations as typed. */
export function placesFor(query: Pick<DiscoveryQuery, 'locations' | 'goal'>): string[] {
  const fromGoal = CITIES.filter(city => city.match.test(query.goal ?? '')).map(city => city.query);
  const fromLocations = query.locations.flatMap(location => {
    const city = CITIES.find(item => item.match.test(location));
    return city ? [city.query] : [location];
  });
  const places = [...new Set([...fromGoal, ...fromLocations])].filter(place => place.trim().length > 0);

  // A named city is searched on its own. Only a campaign that names no city
  // at all is spread across the country's main ones.
  if (places.some(place => place.includes(','))) return places.filter(place => place.includes(','));
  return [...new Set(places.flatMap(place => COUNTRY_CITIES[place.trim().toLowerCase()] ?? [place]))];
}

interface Geocoded {
  label: string;
  areaId: number | null;
  lat: number;
  lon: number;
}

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
}

/** A branch of a brand or a large operator, as mappers tag it. */
export const isChainBranch = (element: { tags?: Record<string, string> }): boolean =>
  Boolean(element.tags?.brand || element.tags?.['brand:wikidata'] || element.tags?.['operator:wikidata']);

/** True when every size band the campaign names tops out at 200 or below. */
export function targetsSmallFirms(sizes: string[]): boolean {
  if (sizes.length === 0) return false;
  return sizes.every(size => {
    const numbers = size.match(/\d[\d,]*/g)?.map(value => Number(value.replace(/,/g, ''))) ?? [];
    if (/\+/.test(size) || numbers.length === 0) return false;
    return Math.max(...numbers) <= 200;
  });
}

const KIND_TAGS = ['amenity', 'shop', 'office', 'tourism', 'healthcare', 'craft', 'industrial', 'man_made', 'leisure'];

export interface OsmDriverOptions {
  fetchImpl?: typeof fetch;
  verifier?: VerifierDeps;
}

export class OsmPlacesDriver implements SourceDriver {
  readonly provider = 'MAPS_BUSINESS_DATABASE' as const;
  readonly simulated = false;
  readonly #fetch: typeof fetch;
  readonly #verifier: VerifierDeps;
  readonly #geocodeSpacingMs: number;

  constructor(options: OsmDriverOptions = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#verifier = options.verifier ?? {};
    // Tests pass their own fetch and have no rate limit to respect.
    this.#geocodeSpacingMs = options.fetchImpl ? 0 : 1100;
  }

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult> {
    const startedAt = performance.now();
    const maxResults = typeof config.maxResultsPerRun === 'number' ? Math.min(200, Math.max(1, config.maxResultsPerRun)) : 50;
    const requested = Math.min(query.limit, maxResults);

    const places = await this.#geocodeAll(placesFor(query));
    if (places.length === 0) {
      throw new Error(
        `OpenStreetMap could not find the campaign location (${placesFor(query).join(', ') || 'none given'}). Add a city or country to the campaign.`,
      );
    }

    const { filters, labels } = query.widen ? widenedFilters(query) : filtersForCampaign(query);

    // City by city, until there is enough to choose from.
    const elements: Array<OsmElement & { place: string }> = [];
    for (const place of places) {
      const found = await this.#overpass(place, filters, requested * 4);
      elements.push(...found.map(element => ({ ...element, place: place.label })));
      if (elements.length >= requested * 4) break;
    }

    const excluded = query.excludeKeywords.map(keyword => keyword.toLowerCase()).filter(Boolean);
    // Places this campaign already has, and places sellers called a wrong fit,
    // are not handed back: a second run should bring new businesses.
    const alreadyHave = nameSet([...(query.memory?.known ?? []), ...(query.memory?.wrongFit ?? []).map(item => item.name)]);
    const seen = new Set<string>();
    const listed: Array<{ element: OsmElement & { place: string }; candidate: DiscoveredCandidate }> = [];

    for (const element of elements) {
      const tags = element.tags ?? {};
      const name = tags['name:en'] ?? tags.name;
      if (!name) continue;
      if (excluded.some(keyword => name.toLowerCase().includes(keyword))) continue;
      if (alreadyHave.has(name.trim().toLowerCase()) || alreadyHave.has((tags.name ?? '').trim().toLowerCase())) continue;

      const website = tags.website ?? tags['contact:website'] ?? tags.url;
      const phone = tags.phone ?? tags['contact:phone'] ?? tags['contact:mobile'];
      const email = tags.email ?? tags['contact:email'];
      // A lead nobody can reach is not one a sales team can use.
      if (!website && !phone && !email) continue;

      const key = `${name.toLowerCase()}|${(website ?? '').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const kind = KIND_TAGS.map(tag => tags[tag]).find(Boolean) ?? 'business';
      const matchedFilter = filters.find(filter => filterMatches(filter, tags));
      const industry = `${labels.get(matchedFilter ?? '') ?? query.industries[0] ?? 'Business'} - ${kind.replace(/_/g, ' ')}`;
      const osmUrl = `https://www.openstreetmap.org/${element.type}/${element.id}`;
      const street = [tags['addr:street'], tags['addr:city'] ?? tags['addr:suburb']].filter(Boolean).join(', ');

      listed.push({
        element,
        candidate: {
          companyName: name,
          website: website ? (/^https?:\/\//i.test(website) ? website : `https://${website}`) : undefined,
          industry,
          location: street ? `${street} - ${element.place}` : element.place,
          contacts: phone || email ? [{ phone, email }] : undefined,
          evidence: [
            {
              claim: `Listed on OpenStreetMap as a ${kind.replace(/_/g, ' ')} in ${element.place}`,
              sourceName: 'OpenStreetMap',
              sourceUrl: osmUrl,
              confidence: 0.8,
            },
          ],
        },
      });
    }

    // No website-first ordering. It looked sensible - only places with a
    // verified site can reach Qualified - but in Egypt the places with websites
    // are hotels, universities and chains, so a campaign for small businesses
    // got the big ones first. What does push a place back is being a branch of
    // a chain, which OSM marks with brand tags, when the campaign is after
    // small firms.
    if (targetsSmallFirms(query.companySizes)) {
      listed.sort((a, b) => Number(isChainBranch(a.element)) - Number(isChainBranch(b.element)));
    }

    const results: DiscoveredCandidate[] = [];
    let websitesVerified = 0;
    let websitesDropped = 0;

    for (let index = 0; index < listed.length && results.length < requested; index += 4) {
      const batch = listed.slice(index, index + 4);
      const checked = await Promise.all(batch.map(item => this.#check(item.candidate)));

      for (const outcome of checked) {
        if (results.length >= requested) break;
        if (outcome.websiteVerified) websitesVerified += 1;
        if (outcome.websiteDropped) websitesDropped += 1;
        results.push(outcome.candidate);
      }
    }

    log.info({ places: places.map(item => item.label), found: elements.length, usable: listed.length, returned: results.length }, 'OpenStreetMap discovery finished');

    return {
      candidates: results,
      // Free and keyless: nothing to charge against the budget.
      searchCalls: 0,
      requestPayload: {
        provider: this.provider,
        engine: 'openstreetmap',
        live: true,
        place: places.map(item => item.label).join(' | '),
        areaIds: places.map(item => item.areaId),
        filters,
        industries: query.industries,
        requested,
        found: elements.length,
        usable: listed.length,
        returned: results.length,
        websitesVerified,
        // A mapped business whose website no longer works is kept - it is on
        // the map - but without the dead link, and it cannot reach Qualified.
        websitesDropped,
        durationMs: Math.round(performance.now() - startedAt),
      },
    };
  }

  /**
   * A mapped place is real; its website tag may not be. The site is checked
   * like any other, and if it fails the place is kept without it rather than
   * dropped - and without claiming a link nobody could open.
   */
  async #check(candidate: DiscoveredCandidate): Promise<{ candidate: DiscoveredCandidate; websiteVerified: boolean; websiteDropped: boolean }> {
    if (!candidate.website) return { candidate, websiteVerified: false, websiteDropped: false };

    // The map already proves where it is, so the site need not repeat it.
    const outcome = await verifyCandidate({ ...candidate, evidence: [] }, this.#verifier, { locations: [] });
    if (outcome.candidate) {
      return {
        candidate: { ...outcome.candidate, evidence: [...(outcome.candidate.evidence ?? []), ...(candidate.evidence ?? [])] },
        websiteVerified: true,
        websiteDropped: false,
      };
    }

    return { candidate: { ...candidate, website: undefined }, websiteVerified: false, websiteDropped: true };
  }

  /**
   * Every place that resolves. Nominatim's policy is one request a second, so
   * lookups after the first wait their turn.
   */
  async #geocodeAll(places: string[]): Promise<Geocoded[]> {
    const found: Geocoded[] = [];
    for (const [index, place] of places.entries()) {
      if (index > 0) await new Promise(resolve => setTimeout(resolve, this.#geocodeSpacingMs));
      const hit = await this.#geocode([place]);
      if (hit) found.push(hit);
    }
    return found;
  }

  async #geocode(places: string[]): Promise<Geocoded | null> {
    for (const place of places) {
      const url = new URL('/search', env.OSM_NOMINATIM_URL);
      url.searchParams.set('q', place);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('limit', '5');

      const response = await this.#get(url.toString(), 'Nominatim');
      const hits = (await response.json()) as Array<{ osm_type?: string; osm_id?: number; lat?: string; lon?: string; display_name?: string }>;
      // Prefer a boundary. "Alexandria, Egypt" returns the city as a point
      // first and the governorate as a relation second; the relation covers the
      // whole city, a radius around the point does not.
      const hit = hits.find(item => item.osm_type === 'relation' || item.osm_type === 'way') ?? hits[0];
      if (!hit || hit.lat === undefined || hit.lon === undefined) continue;

      // Overpass addresses an OSM area by the relation or way id plus a fixed offset.
      const areaId =
        hit.osm_type === 'relation' && hit.osm_id ? 3_600_000_000 + hit.osm_id : hit.osm_type === 'way' && hit.osm_id ? 2_400_000_000 + hit.osm_id : null;

      return { label: place, areaId, lat: Number(hit.lat), lon: Number(hit.lon) };
    }
    return null;
  }

  async #overpass(place: Geocoded, filters: Filter[], limit: number): Promise<OsmElement[]> {
    // A point with no boundary is searched within 15 km of it.
    const scope = place.areaId ? '(area.a)' : `(around:15000,${place.lat},${place.lon})`;
    const body = [
      '[out:json][timeout:90];',
      place.areaId ? `area(id:${place.areaId})->.a;` : '',
      '(',
      // Only places with a contact channel. Filtering on the server keeps the
      // query light enough for a shared public instance - "every named shop
      // in a city" is tens of thousands of rows, most of them unreachable.
      ...filters.map(filter => `  nwr${filter}["name"][~"^(website|contact:website|url|phone|contact:phone|contact:mobile|email|contact:email)$"~"."]${scope};`),
      ');',
      `out tags ${Math.min(2000, Math.max(50, limit))};`,
    ].join('\n');

    let lastError: unknown = null;
    for (const endpoint of env.OSM_OVERPASS_URL) {
      try {
        const response = await this.#get(endpoint, 'Overpass', { method: 'POST', body: new URLSearchParams({ data: body }) });
        const json = (await response.json()) as { elements?: OsmElement[]; remark?: string };

        // Overpass reports a query it gave up on as a 200 with no elements and
        // a remark. Read as "nothing found", a live country-wide search looked
        // like an empty country after 94 seconds.
        if (json.remark && /timed out|runtime error|out of memory|too many/i.test(json.remark)) {
          throw new Error(`OpenStreetMap stopped the search before finishing (${json.remark.slice(0, 120)}). Name a city in the campaign to search a smaller area.`);
        }
        return json.elements ?? [];
      } catch (error) {
        lastError = error;
        log.warn({ endpoint, err: error }, 'Overpass instance failed; trying the next one');
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Every Overpass instance failed.');
  }

  async #get(url: string, service: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        // Both services require an identifying agent; anonymous clients are blocked.
        headers: { 'User-Agent': env.OSM_USER_AGENT, Accept: 'application/json', ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(env.AI_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      throw new Error(`Could not reach OpenStreetMap ${service}${code ? ` (${code})` : ''}. Check the server's network access.`, { cause: error });
    }

    if (response.status === 429 || response.status === 504) {
      throw new Error(`OpenStreetMap ${service} is busy (${response.status}). The public server is shared - retry shortly, or self-host it for regular use.`);
    }
    if (!response.ok) throw new Error(`OpenStreetMap ${service} returned ${response.status}.`);
    return response;
  }
}

/** Does a place's tags satisfy one Overpass filter string? Used only to label it. */
function filterMatches(filter: Filter, tags: Record<string, string>): boolean {
  const regex = /\["([^"]+)"(?:(=|~)"([^"]+)")?\]/.exec(filter);
  if (!regex) return false;
  const [, key, operator, value] = regex;
  const actual = key ? tags[key] : undefined;
  if (actual === undefined) return false;
  if (!operator || !value) return true;
  return operator === '=' ? actual === value : new RegExp(value).test(actual);
}
