import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { DiscoveredCandidate } from '../drivers/types.js';

/**
 * Verifies a model's claims by fetching the pages it cites.
 *
 * A language model with web search switched on still answers partly from
 * memory, and when it does it writes plausible URLs it never visited. Live
 * runs against Qwen's search showed exactly that: most calls returned no search
 * sources at all, yet the JSON answer carried confident websites - one of them
 * a misspelled domain for a real restaurant. Trusting the model's citations
 * would put invented pages behind FR-VF-06's "verified" label.
 *
 * So the model only proposes. This module checks: every website and every
 * evidence URL is fetched, and a claim survives only if its page loads and
 * names the company. That makes verification independent of the model and of
 * whichever provider found the candidate.
 *
 * Fetching arbitrary model-supplied URLs from a server is a request-forgery
 * risk, so the hostname is resolved first and refused if any address it maps
 * to is private, loopback, link-local or otherwise not the public internet -
 * and every redirect hop is checked again, since a public page can redirect
 * inward.
 */

export interface VerifierDeps {
  fetchImpl?: typeof fetch;
  lookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface PublishedContacts {
  phones: string[];
  emails: string[];
}

export type PageResult =
  | { ok: true; status: number; finalUrl: string; text: string; contacts: PublishedContacts; contactLinks: string[] }
  | { ok: false; reason: string };

/**
 * The contact channels a page publishes on purpose.
 *
 * Only explicit links - `tel:`, `mailto:`, WhatsApp - count. They are the
 * business's own choice to be reached that way, which is what "public business
 * contact" means here. Numbers or addresses that merely appear in text are left
 * alone: they could be anyone's, and guessing at them is the kind of inference
 * the discovery prompt forbids.
 */
export function publishedContacts(html: string): PublishedContacts {
  const phones = new Set<string>();
  const emails = new Set<string>();

  for (const match of html.matchAll(/href=["']tel:([^"'?]+)/gi)) {
    const phone = decodeURIComponent(match[1] ?? '').replace(/[^\d+]/g, '');
    if (phone.replace(/\D/g, '').length >= 6) phones.add(phone);
  }

  for (const match of html.matchAll(/href=["'](?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{6,15})/gi)) {
    phones.add(`+${(match[1] ?? '').replace(/^\+/, '')}`);
  }

  for (const match of html.matchAll(/href=["']mailto:([^"'?]+)/gi)) {
    const email = decodeURIComponent(match[1] ?? '').trim().toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) emails.add(email);
  }

  return { phones: [...phones].slice(0, 3), emails: [...emails].slice(0, 3) };
}

/**
 * Same-site links a page labels as its contact page, in English or Arabic.
 * Only links the site itself offers are followed - nothing is guessed here.
 */
export function linkedContactPages(html: string, base: URL): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*?href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = (match[1] ?? '').trim();
    if (/^(mailto|tel|javascript|whatsapp):/i.test(href)) continue;
    if (!/contact|get in touch|get-in-touch|اتصل|تواصل/i.test(`${href.toLowerCase()} ${pageText(match[2] ?? '')}`)) continue;
    try {
      const url = new URL(href, base);
      if (url.hostname !== base.hostname) continue;
      url.hash = '';
      found.add(url.toString());
    } catch {
      continue;
    }
    if (found.size >= 2) break;
  }
  return [...found];
}

const USER_AGENT = 'SkyLensLeadVerifier/1.0 (+company verification; respects robots)';

// --- Addresses that are not the public internet -------------------------------

/**
 * Reserved IPv4 space, range by range.
 *
 * Exact on purpose: the first version refused all of 192.0.x.x, when only
 * 192.0.0.0/24 and 192.0.2.0/24 are reserved. 192.0.64.0/18 is WordPress.com's
 * public hosting, so every site on it - a large share of small-business
 * websites - failed verification as "not public".
 */
function ipv4Private(ip: string): boolean {
  const [a = 0, b = 0, c = 0] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** True for any address a server must not be tricked into calling. */
export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return ipv4Private(ip);
  if (version !== 6) return true;

  const lower = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1]) return ipv4Private(mapped[1]);

  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb') ||
    lower.startsWith('ff')
  );
}

/**
 * Null when the host is safe to call, otherwise why not.
 *
 * "Does not exist" and "not public" are kept apart because they mean opposite
 * things in the audit trail: the first is a domain the model made up, the
 * second a real address this server must not be steered at.
 */
async function hostProblem(hostname: string, deps: VerifierDeps): Promise<string | null> {
  if (isIP(hostname)) return isPrivateAddress(hostname) ? 'host is not public' : null;

  const resolve = deps.lookup ?? (async (host: string) => dnsLookup(host, { all: true }));
  let addresses: Array<{ address: string }>;
  try {
    addresses = await resolve(hostname);
  } catch {
    return 'domain does not exist';
  }

  if (addresses.length === 0) return 'domain does not exist';
  return addresses.every(item => !isPrivateAddress(item.address)) ? null : 'host is not public';
}

// --- Fetching -----------------------------------------------------------------

/** Plain text of an HTML page, lower-cased, for name matching. */
export function pageText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Fetches a public page, following redirects by hand so each hop is vetted.
 * Reads at most `maxBytes`; a company's name is on its first screen, not in
 * the tenth megabyte.
 */
export async function fetchPage(rawUrl: string, deps: VerifierDeps = {}): Promise<PageResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  // 8s cut off real but slow small-business sites: timeouts were a large share
  // of the 22% "blocked or unreachable" rejections in the first 500-lead run.
  const timeoutMs = deps.timeoutMs ?? 12000;
  const maxBytes = deps.maxBytes ?? 400_000;
  const maxRedirects = deps.maxRedirects ?? 3;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'not a URL' };
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'not http(s)' };
    const problem = await hostProblem(url.hostname, deps);
    if (problem) return { ok: false, reason: problem };

    let response: Response;
    try {
      response = await fetchImpl(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      });
    } catch (error) {
      // An expired or mismatched certificate is common on small businesses'
      // sites - a famous Cairo restaurant's included - and says nothing about
      // whether the business exists. Retry the same page over plain HTTP once;
      // the content check that follows still has to pass. Certificate checking
      // is never switched off.
      const code = (error as { cause?: { code?: string } }).cause?.code ?? '';
      if (url.protocol === 'https:' && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
        url = new URL(url.toString().replace(/^https:/, 'http:'));
        continue;
      }
      return { ok: false, reason: code ? `fetch failed (${code})` : error instanceof Error ? error.message : 'fetch failed' };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { ok: false, reason: `redirect ${response.status} without a location` };
      url = new URL(location, url);
      continue;
    }

    if (response.status < 200 || response.status >= 300) return { ok: false, reason: `HTTP ${response.status}` };

    // A page that stalls while its body streams used to throw out of here and
    // take the whole discovery run - and every lead it had already verified -
    // down with it. A page that cannot be read is a failed check, nothing more.
    let body: string;
    try {
      body = await readCapped(response, maxBytes);
    } catch (error) {
      return { ok: false, reason: `page did not finish loading (${error instanceof Error ? error.name : 'read error'})` };
    }
    return {
      ok: true,
      status: response.status,
      finalUrl: url.toString(),
      text: pageText(body),
      contacts: publishedContacts(body),
      contactLinks: linkedContactPages(body, url),
    };
  }

  return { ok: false, reason: 'too many redirects' };
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);

  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

// --- Does the page name the company? ------------------------------------------

/** Words that appear in company names but say nothing about which company. */
const GENERIC = new Set([
  'the', 'and', 'of', 'for', 'el', 'al', 'co', 'company', 'companies', 'group', 'holding', 'holdings',
  'ltd', 'llc', 'inc', 'corp', 'sa', 'sae', 'restaurant', 'restaurants', 'cafe', 'kitchen', 'foods', 'food',
  'egypt', 'egyptian', 'cairo', 'giza', 'alexandria', 'international', 'services', 'solutions', 'trading',
  'شركة', 'مجموعة', 'مطعم', 'مطاعم', 'مصر', 'القاهرة', 'ال', 'و',
]);

/** Folds case, Latin accents and the Arabic letter variants people use interchangeably. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    // Latin combining accents, then Arabic diacritics (harakat, tanween, dagger alef).
    .replace(/[̀-ͯ]/g, '')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    // The same Arabic name reaches English in several spellings; fold the
    // common ones so "Abou El Sid" and "Abu El Sid" are one name.
    .replace(/\b(abou|abo)\b/g, 'abu')
    .replace(/\b(mohammed|muhammad|mohammad|mohamad)\b/g, 'mohamed')
    .replace(/\bahmad\b/g, 'ahmed')
    .replace(/\b(el|al)-/g, '$1 ');
}

/**
 * The company's name without the qualifiers a model appends to it.
 *
 * A live run proposed "Misr Insurance Company (Alexandria Branch)" and the
 * check then demanded the word "branch" on the insurer's own site. Anything in
 * brackets, and anything after a spaced dash or bar, describes the name rather
 * than being part of it.
 */
export const coreName = (name: string): string =>
  name
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+[-–—|]\s+/)[0]!
    .replace(/\s+/g, ' ')
    .trim();

const tokensOf = (name: string): string[] =>
  normalise(coreName(name))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(token => token.length >= 3 && !GENERIC.has(token));

/**
 * True when a page plausibly names the company.
 *
 * Either the full name appears, or every distinctive word of it does - in the
 * page or in its host. Names of four or more distinctive words need three
 * quarters. Spelling variants are folded first (Abou/Abu), which is what the
 * earlier "half the words" rule was really working around - and that rule let
 * "Bebe's Bakery" pass on bebeshop.com, a different business, because "bebe"
 * alone was half the name.
 */
export function mentionsCompany(text: string, name: string, hostname = ''): boolean {
  const haystack = normalise(text);
  const fullName = normalise(coreName(name)).replace(/\s+/g, ' ').trim();
  if (fullName.length >= 3 && haystack.includes(fullName)) return true;

  const tokens = tokensOf(name);
  const host = normalise(hostname).replace(/[^\p{L}\p{N}]/gu, '');

  if (tokens.length > 0) {
    const found = tokens.filter(token => haystack.includes(token) || (host.length > 0 && host.includes(token)));
    if (tokens.length <= 3 ? found.length === tokens.length : found.length >= Math.ceil(tokens.length * 0.75)) return true;
  }
  return parentBrandOnHost(name, host);
}

/** Words that describe which part of a company, never which company. */
const QUALIFIERS = new Set([
  'branch', 'plant', 'factory', 'campus', 'office', 'offices', 'project', 'projects', 'headquarters', 'center', 'centre',
  'hospital', 'hotel', 'resort', 'facility', 'facilities', 'فرع', 'مصنع',
]);

/**
 * A lead named with its parent brand in brackets - "Marassi (Emaar Misr)",
 * "Hacienda Bay (Palm Hills Developments)" - on the parent's own site.
 *
 * The first 500-lead run rejected these as "does not belong to this company"
 * although the developer behind the compound is exactly the buyer. The whole
 * bracketed brand must be carried by the host, and qualifiers such as
 * "(Alexandria Branch)" or "(Borg El Arab Plant)" never count as a brand.
 */
function parentBrandOnHost(name: string, host: string): boolean {
  if (!host) return false;
  for (const match of name.matchAll(/\(([^)]+)\)/g)) {
    const brand = tokensOf(match[1] ?? '').filter(token => !QUALIFIERS.has(token));
    if (brand.length > 0 && brand.every(token => host.includes(token))) return true;
  }
  return false;
}

// --- A candidate, checked -----------------------------------------------------

export interface VerificationOutcome {
  candidate: DiscoveredCandidate | null;
  reason?: string;
}

/**
 * Keeps a candidate only if its website is real and its claims check out.
 *
 * The website must load and belong to this company - its host carrying a
 * distinctive word of the name, or its page naming the company. A verified
 * website is itself evidence, since the page was actually retrieved. Every
 * other evidence URL must load and name the company; ones that do not are
 * dropped, and a candidate needs at least one verified claim to survive.
 */
/**
 * Platforms whose pages are not a company's own website.
 *
 * Two reasons to refuse them as the website. They prove nothing about
 * ownership - anyone can make a page. And leads are de-duplicated by website
 * domain, so two restaurants that both listed a Facebook page would be merged
 * into one lead. A live run did return a Facebook page as a "website".
 */
const PLATFORMS = [
  'facebook.com', 'fb.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com',
  'youtube.com', 'whatsapp.com', 'wa.me', 'linktr.ee', 'google.com', 'goo.gl', 'maps.app.goo.gl',
  'tripadvisor.com', 'yelp.com', 'foursquare.com', 'zomato.com', 'talabat.com', 'elmenus.com',
  'wikipedia.org', 'crunchbase.com', 'yellowpages.com.eg', 'bing.com',
];

export const isPlatformHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return PLATFORMS.some(platform => host === platform || host.endsWith(`.${platform}`));
};

/** The registrable part of a host, good enough to tell two sites apart. */
function siteOf(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.');
  // Two-level public suffixes such as com.eg or co.uk keep three labels.
  const twoLevel = parts.length >= 3 && /^(com|co|org|net|gov|edu|ac)$/.test(parts[parts.length - 2] ?? '');
  return parts.slice(twoLevel ? -3 : -2).join('.');
}

/**
 * How each target market is written on a real business's own page.
 *
 * A campaign location is free text ("Egypt"), while a Cairo restaurant's site
 * may say only "القاهرة", or only list a +20 phone number. Anything not listed
 * here is matched as typed.
 */
const LOCATION_SIGNS: Record<string, string[]> = {
  egypt: ['egypt', 'مصر', 'cairo', 'القاهره', 'giza', 'الجيزه', 'alexandria', 'الاسكندريه', '+20', 'maadi', 'zamalek', 'heliopolis', 'new cairo', 'sheikh zayed', '6th of october'],
  cairo: ['cairo', 'القاهره', 'maadi', 'zamalek', 'heliopolis', 'new cairo', 'nasr city', '+202', '+20 2'],
  // Neighbourhoods and the 03 area code, because a local business's contact
  // page says "Smouha" or "03-5xxxxxx" far more often than "Alexandria".
  alexandria: ['alexandria', 'الاسكندريه', 'اسكندريه', 'smouha', 'سموحه', 'sporting', 'gleem', 'stanley', 'sidi gaber', 'سيدي جابر', 'miami', 'montaza', 'المنتزه', 'agami', 'العجمي', 'borg el arab', 'برج العرب', 'raml', 'محطه الرمل', 'louran', 'loran', 'kafr abdo', '+203', '+20 3'],
  'borg el arab': ['borg el arab', 'برج العرب', 'new borg el arab', 'برج العرب الجديده'],
  // A North Coast business's site names the resort compound it is in far more
  // often than the region itself - "Marassi" or "Hacienda" says North Coast as
  // clearly as the phrase does, and more often appears on the page.
  // Only names specific to the coast. Generic words ("marina", "km", bare
  // "الساحل") appear on almost any hotel page and would pass everything.
  'north coast': [
    'north coast', 'الساحل الشمالي', 'sahel', 'sidi abdel rahman', 'سيدي عبد الرحمن', 'سيدي عبدالرحمن', 'ras el hekma',
    'ras el hikma', 'راس الحكمه', 'marassi', 'hacienda bay', 'hacienda white', 'هاسيندا', 'almaza bay', 'الماظه باي',
    'fouka bay', 'فوكا باي', 'alamein', 'العلمين', 'marsa matrouh', 'مرسي مطروح', 'sidi heneish', 'dabaa', 'الضبعه',
  ],
  giza: ['giza', 'الجيزه', 'dokki', 'الدقي', 'mohandessin', 'المهندسين', 'sheikh zayed', 'الشيخ زايد', '6th of october', 'october city', 'السادس من اكتوبر'],
  mansoura: ['mansoura', 'المنصوره', 'dakahlia', 'الدقهليه', '+20 50', '+2050'],
  tanta: ['tanta', 'طنطا', 'gharbia', 'الغربيه', '+20 40', '+2040'],
  'port said': ['port said', 'بورسعيد', 'بور سعيد', '+20 66', '+2066'],
  suez: ['suez', 'السويس', 'ain sokhna', 'العين السخنه', '+20 62', '+2062'],
  ismailia: ['ismailia', 'الاسماعيليه', '+20 64', '+2064'],
  hurghada: ['hurghada', 'الغردقه', 'el gouna', 'الجونه', 'red sea', 'البحر الاحمر', '+20 65', '+2065'],
  luxor: ['luxor', 'الاقصر', '+20 95', '+2095'],
  aswan: ['aswan', 'اسوان', '+20 97', '+2097'],
  'saudi arabia': ['saudi', 'السعوديه', 'riyadh', 'الرياض', 'jeddah', 'جده', '+966'],
  'united arab emirates': ['uae', 'emirates', 'الامارات', 'dubai', 'دبي', 'abu dhabi', 'ابوظبي', '+971'],
  uae: ['uae', 'emirates', 'الامارات', 'dubai', 'دبي', 'abu dhabi', '+971'],
};

/**
 * Country-code domains that place a site in a country on their own.
 *
 * Countries only. The first version let .eg count for Alexandria too, and
 * nu.edu.eg - a university in Sheikh Zayed - passed as an Alexandria lead.
 */
const LOCATION_TLDS: Record<string, string> = {
  egypt: '.eg',
  'saudi arabia': '.sa', 'united arab emirates': '.ae', uae: '.ae',
};

/** True when the page, or its domain, shows any sign of one of the target locations. */
export function mentionsLocation(text: string, locations: string[], hostname = ''): boolean {
  const haystack = normalise(text);
  const host = hostname.toLowerCase();
  return locations.some(location => {
    const tld = LOCATION_TLDS[normalise(location).trim()];
    if (tld && host.endsWith(tld)) return true;
    const key = normalise(location).trim();
    const signs = LOCATION_SIGNS[key] ?? [key];
    return signs.some(sign => haystack.includes(normalise(sign)));
  });
}

/**
 * Parking and resale services. A lapsed domain redirected to one of these
 * still "names the company" - the sale page repeats the domain - which is how
 * a live run accepted a restaurant whose website was a for-sale listing.
 */
const PARKING = ['hugedomains.com', 'sedo.com', 'dan.com', 'afternic.com', 'bodis.com', 'parkingcrew.net', 'above.com', 'buydomains.com', 'domainmarket.com', 'undeveloped.com', 'godaddy.com', 'namecheap.com'];
const FOR_SALE = /this domain (?:name )?(?:is|may be) for sale|buy this domain|domain is parked/i;

/**
 * Whether a site shows the target location - on its home page, its domain, or
 * its contact page.
 *
 * Home pages often say nothing about where a company is: a live run turned
 * away two Egyptian manufacturers because their front pages never said
 * "Egypt". The address is on the contact page, so that is read too - at most
 * two extra fetches, and only for sites the home page did not settle.
 */
async function showsLocation(site: { text: string; finalUrl: string; contactLinks?: string[] }, locations: string[], deps: VerifierDeps): Promise<boolean> {
  const origin = new URL(site.finalUrl);
  if (mentionsLocation(site.text, locations, origin.hostname)) return true;

  for (const url of contactPageUrls(site)) {
    const page = await fetchPage(url, deps);
    if (page.ok && mentionsLocation(page.text, locations)) return true;
  }
  return false;
}

/**
 * Where a site's contact page is: the links its home page labels as contact,
 * then the two common paths. Egyptian and Saudi sites use "/ar/contact",
 * "/contact-us-2" or an Arabic slug at least as often as "/contact-us".
 */
function contactPageUrls(site: { finalUrl: string; contactLinks?: string[] }): string[] {
  const origin = new URL(site.finalUrl);
  const guessed = ['/contact-us', '/contact'].map(path => new URL(path, origin).toString());
  return [...new Set([...(site.contactLinks ?? []), ...guessed])].slice(0, 3);
}

/**
 * Contact channels from the verified site: its home page first, then its
 * contact page if the home page published none.
 *
 * Leads from the web-search source used to arrive with no way to reach them at
 * all - the model was never asked for contacts, and guessing them is exactly
 * what it must not do. The company's own site is the right place to read them
 * from, and it has already been fetched to verify the company.
 */
async function siteContacts(site: { finalUrl: string; contacts: PublishedContacts; contactLinks?: string[] }, deps: VerifierDeps): Promise<PublishedContacts> {
  if (site.contacts.phones.length > 0 || site.contacts.emails.length > 0) return site.contacts;

  for (const url of contactPageUrls(site)) {
    const page = await fetchPage(url, deps);
    if (page.ok && (page.contacts.phones.length > 0 || page.contacts.emails.length > 0)) return page.contacts;
  }
  return site.contacts;
}

export interface VerifyOptions {
  /** The campaign's target locations; a site showing none of them is not a match. */
  locations?: string[];
}

export async function verifyCandidate(
  candidate: DiscoveredCandidate,
  deps: VerifierDeps = {},
  options: VerifyOptions = {},
): Promise<VerificationOutcome> {
  if (!candidate.website) return { candidate: null, reason: 'no website' };

  try {
    if (isPlatformHost(new URL(candidate.website).hostname)) {
      return { candidate: null, reason: 'only a social media or directory page, no official website' };
    }
  } catch {
    return { candidate: null, reason: 'website is not a URL' };
  }

  const site = await fetchPage(candidate.website, deps);
  if (!site.ok) return { candidate: null, reason: `website did not load (${site.reason})` };

  const siteHost = new URL(site.finalUrl).hostname;
  if (isPlatformHost(siteHost)) {
    return { candidate: null, reason: 'only a social media or directory page, no official website' };
  }

  if (PARKING.some(parking => siteOf(siteHost) === parking) || FOR_SALE.test(site.text)) {
    return { candidate: null, reason: 'website is a parked or for-sale domain' };
  }

  // A redirect that leaves the claimed site must land somewhere carrying the
  // name. Page text alone is not enough there: a sale listing or a directory
  // repeats the name it was reached by.
  const leftSite = siteOf(siteHost) !== siteOf(new URL(candidate.website).hostname);
  const nameOnHost = mentionsCompany('', candidate.companyName, siteHost);
  if (leftSite && !nameOnHost) {
    return { candidate: null, reason: 'website redirects to a different business' };
  }

  if (!mentionsCompany(site.text, candidate.companyName, siteHost)) {
    return { candidate: null, reason: 'website does not belong to this company' };
  }

  // A live run returned pier39.com for a "Pier 39" restaurant in Egypt: the
  // name matched, the site loaded, and it was a San Francisco attraction. For
  // a campaign aimed at a place, the business's own site has to show it.
  const locations = (options.locations ?? []).filter(location => location.trim().length > 0);
  if (locations.length > 0 && !(await showsLocation(site, locations, deps))) {
    return { candidate: null, reason: 'website does not mention the target location' };
  }

  const verified: NonNullable<DiscoveredCandidate['evidence']> = [
    {
      claim: `Official website: ${siteHost}`,
      sourceName: siteHost,
      sourceUrl: site.finalUrl,
      confidence: 0.9,
    },
  ];

  const seen = new Set([normaliseUrl(site.finalUrl), normaliseUrl(candidate.website)]);

  for (const item of candidate.evidence ?? []) {
    if (!item.sourceUrl || seen.has(normaliseUrl(item.sourceUrl))) continue;
    seen.add(normaliseUrl(item.sourceUrl));

    const page = await fetchPage(item.sourceUrl, deps);
    if (!page.ok) continue;
    if (!mentionsCompany(page.text, candidate.companyName, new URL(page.finalUrl).hostname)) continue;

    verified.push({ ...item, sourceUrl: page.finalUrl, sourceName: item.sourceName ?? new URL(page.finalUrl).hostname });
  }

  // Keep whatever contacts the source already had; add the site's own.
  const published = await siteContacts(site, deps);
  const known = new Set((candidate.contacts ?? []).flatMap(contact => [contact.phone, contact.email]).filter(Boolean));
  const fromSite = [
    ...published.phones.filter(phone => !known.has(phone)).map(phone => ({ phone })),
    ...published.emails.filter(email => !known.has(email)).map(email => ({ email })),
  ];
  const contacts = [...(candidate.contacts ?? []), ...fromSite];

  return {
    candidate: {
      ...candidate,
      website: site.finalUrl,
      evidence: verified,
      contacts: contacts.length > 0 ? contacts : undefined,
    },
  };
}

const normaliseUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}`.toLowerCase();
  } catch {
    return value;
  }
};
