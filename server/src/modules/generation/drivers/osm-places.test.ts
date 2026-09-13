import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { OsmPlacesDriver, filtersFor, filtersForCampaign, isChainBranch, placesFor, targetsSmallFirms } from './osm-places.js';
import type { DiscoveryQuery } from './types.js';

/**
 * OpenStreetMap discovery, against a fake Nominatim, Overpass and web.
 *
 * It pins what this source is for: real places on the map, found where the
 * campaign points, reachable by some channel - and never a website claimed
 * that nobody can open.
 */

const QUERY = {
  industries: ['Healthcare', 'Food and beverage'],
  locations: ['Egypt'],
  companySizes: ['11-50'],
  keywords: [],
  excludeKeywords: [],
  serviceName: 'ERP Solutions',
  serviceProblem: null,
  brainTerms: [],
  goal: 'Companies which need ERP systems in Alexandria, Egypt',
  limit: 10,
} as unknown as DiscoveryQuery;

function world(elements: unknown[], pages: Record<string, string> = {}) {
  const requests: Array<{ url: string; body?: string }> = [];

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, body: init?.body ? String(init.body) : undefined });

    if (url.includes('/search?')) {
      return Response.json([{ osm_type: 'relation', osm_id: 1216419, lat: '31.2', lon: '29.9', display_name: 'Alexandria, Egypt' }]);
    }
    if (url.includes('interpreter')) return Response.json({ elements });

    const page = pages[url];
    return page === undefined ? new Response('', { status: 404 }) : new Response(page);
  }) as typeof fetch;

  return { requests, driver: new OsmPlacesDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } }) };
}

describe('what to search for', () => {
  test('industries map to OSM tags, in either language', () => {
    assert.ok(filtersFor(['Healthcare']).filters.some(filter => filter.includes('hospital')));
    assert.ok(filtersFor(['مطاعم']).filters.some(filter => filter.includes('restaurant')));
    assert.ok(filtersFor(['Education']).filters.some(filter => filter.includes('school')));
  });

  test('an unmapped industry still searches ordinary businesses', () => {
    assert.ok(filtersFor(['Something unusual']).filters.length > 0);
  });

  test('a city in the goal wins over a country in the locations', () => {
    // "ERP in Alexandria" with location "Egypt" should be searched in Alexandria.
    // A named city is searched on its own - not the city and then all of Egypt.
    assert.deepEqual(placesFor({ locations: ['Egypt'], goal: 'need ERP in Alexandria' }), ['Alexandria, Egypt']);
    assert.deepEqual(placesFor({ locations: ['الإسكندرية'], goal: '' }), ['Alexandria, Egypt']);
  });
});

describe('osm discovery', () => {
  test('mapped places become candidates with their OSM page as evidence', async () => {
    const { driver, requests } = world(
      [
        { type: 'node', id: 11, tags: { amenity: 'clinic', name: 'Smouha Clinic', phone: '+20 3 555 1234', 'addr:street': 'Victor Emanuel' } },
        { type: 'way', id: 22, tags: { amenity: 'restaurant', name: 'Kadoura', website: 'https://kadoura.example.com' } },
      ],
      { 'https://kadoura.example.com': '<h1>Kadoura</h1><p>Seafood since 1946</p>' },
    );

    const result = await driver.discover(QUERY, { maxResultsPerRun: 50 });
    const names = result.candidates.map(item => item.companyName);

    // No website-first ordering: in Egypt the places with websites are hotels
    // and universities, so that ordering put the big ones first.
    assert.deepEqual(names, ['Smouha Clinic', 'Kadoura']);

    const clinic = result.candidates.find(item => item.companyName === 'Smouha Clinic');
    assert.equal(clinic?.evidence?.[0]?.sourceUrl, 'https://www.openstreetmap.org/node/11');
    assert.equal(clinic?.contacts?.[0]?.phone, '+20 3 555 1234');
    assert.match(clinic?.industry ?? '', /Healthcare - clinic/, 'the campaign industry is kept so fit scoring can match it');
    assert.match(clinic?.location ?? '', /Alexandria/);

    // The query went to Alexandria, found through the goal.
    const overpass = requests.find(item => item.url.includes('interpreter'));
    assert.match(decodeURIComponent(overpass?.body ?? ''), /area\(id:3601216419\)/);
    assert.equal(result.searchCalls, 0, 'free and keyless - nothing charged to the budget');
  });

  test('a dead website is dropped, but the mapped place is kept', async () => {
    const { driver } = world([{ type: 'node', id: 33, tags: { amenity: 'pharmacy', name: 'El Ezaby', website: 'https://gone.example.com', phone: '19600' } }]);

    const [candidate] = (await driver.discover(QUERY, {})).candidates;
    assert.equal(candidate?.companyName, 'El Ezaby');
    assert.equal(candidate?.website, undefined, 'a link nobody can open is not claimed');
    assert.equal(candidate?.contacts?.[0]?.phone, '19600');
  });

  test('a place nobody can contact, or with no name, is left out', async () => {
    const { driver } = world([
      { type: 'node', id: 44, tags: { amenity: 'clinic', name: 'No Contact Clinic' } },
      { type: 'node', id: 55, tags: { amenity: 'clinic', phone: '123456' } },
    ]);
    assert.equal((await driver.discover(QUERY, {})).candidates.length, 0);
  });

  test('exclude keywords apply to names', async () => {
    const { driver } = world([
      { type: 'node', id: 66, tags: { amenity: 'hospital', name: 'Military Hospital', phone: '1' } },
      { type: 'node', id: 77, tags: { amenity: 'hospital', name: 'Andalusia Hospital', phone: '2' } },
    ]);
    const result = await driver.discover({ ...QUERY, excludeKeywords: ['military'] } as DiscoveryQuery, {});
    assert.deepEqual(result.candidates.map(item => item.companyName), ['Andalusia Hospital']);
  });

  test('an unknown place fails with advice instead of searching everywhere', async () => {
    const fetchImpl = (async () => Response.json([])) as unknown as typeof fetch;
    await assert.rejects(
      new OsmPlacesDriver({ fetchImpl }).discover({ ...QUERY, goal: '', locations: ['Atlantis'] } as DiscoveryQuery, {}),
      /could not find the campaign location/,
    );
  });
});

describe('small businesses first', () => {
  test('a campaign sized at 200 or under is after small firms', () => {
    assert.equal(targetsSmallFirms(['11-50']), true);
    assert.equal(targetsSmallFirms(['11-50', '51-200']), true);
    assert.equal(targetsSmallFirms(['201-500']), false);
    assert.equal(targetsSmallFirms(['500+']), false);
    assert.equal(targetsSmallFirms([]), false);
  });

  test('chain branches are tagged, and go to the back for a small-firm campaign', async () => {
    assert.equal(isChainBranch({ tags: { brand: 'Hilton' } }), true);
    assert.equal(isChainBranch({ tags: { name: 'Kadoura' } }), false);

    // Live: hotels of international chains filled a small-business campaign.
    const { driver } = world([
      { type: 'node', id: 1, tags: { tourism: 'hotel', name: 'Hilton Green Plaza', brand: 'Hilton', 'brand:wikidata': 'Q598884', phone: '1' } },
      { type: 'node', id: 2, tags: { amenity: 'restaurant', name: 'Kadoura', phone: '2' } },
    ]);
    const result = await driver.discover({ ...QUERY, industries: ['Hospitality', 'Food and beverage'] } as DiscoveryQuery, {});
    assert.deepEqual(result.candidates.map(item => item.companyName), ['Kadoura', 'Hilton Green Plaza']);
  });
});

describe('learning from earlier runs (maps)', () => {
  test('places the campaign already has are not handed back', async () => {
    const { driver } = world([
      { type: 'node', id: 1, tags: { amenity: 'restaurant', name: 'Kadoura', phone: '1' } },
      { type: 'node', id: 2, tags: { amenity: 'restaurant', name: 'New Place', phone: '2' } },
    ]);
    const memory = { known: ['Kadoura'], rejected: [], good: [], wrongFit: [] };
    const result = await driver.discover({ ...QUERY, memory } as DiscoveryQuery, {});
    assert.deepEqual(result.candidates.map(item => item.companyName), ['New Place']);
  });
});

describe('what the ATHAR campaign taught', () => {
  test('the goal decides the categories when it names any', () => {
    // Goal "wedding or conference halls" with six broad industries: the map
    // was searched for all six and never for halls.
    const { filters, labels } = filtersForCampaign({
      industries: ['Retail', 'Healthcare', 'Hospitality'],
      goal: 'قاعات افراح او قاعه موتمرات',
    });
    assert.ok(filters.some(filter => filter.includes('events_venue')));
    assert.equal(filters.some(filter => filter.includes('hospital')), false, 'the broad industries are not searched');
    assert.equal(labels.get(filters[0] ?? ''), 'Hospitality', 'labelled with the campaign industry it serves');
  });

  test('a goal with no recognisable category falls back to the industries', () => {
    const { filters } = filtersForCampaign({ industries: ['Healthcare'], goal: 'companies that need ERP' });
    assert.ok(filters.some(filter => filter.includes('hospital')));
  });

  test('a country with no city is spread over its main cities', () => {
    // A whole country is past a shared server's time limit.
    assert.deepEqual(placesFor({ locations: ['Egypt'], goal: 'wedding halls' }), ['Cairo, Egypt', 'Alexandria, Egypt', 'Giza, Egypt']);
  });

  test('each city is searched, and each place keeps the city it was found in', async () => {
    const bodies: string[] = [];
    let geocoded = 0;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/search?')) {
        geocoded += 1;
        return Response.json([{ osm_type: 'relation', osm_id: 100 + geocoded, lat: '30', lon: '31' }]);
      }
      bodies.push(String(init?.body ?? ''));
      const city = bodies.length;
      return Response.json({ elements: [{ type: 'node', id: city, tags: { amenity: 'events_venue', name: `Hall ${city}`, phone: `${city}` } }] });
    }) as typeof fetch;

    const result = await new OsmPlacesDriver({ fetchImpl, verifier: { fetchImpl } }).discover(
      { ...QUERY, industries: ['Hospitality'], goal: 'wedding halls', locations: ['Egypt'], limit: 30 } as DiscoveryQuery,
      {},
    );

    assert.equal(bodies.length, 3, 'one query per city');
    assert.deepEqual(result.candidates.map(item => item.location), ['Cairo, Egypt', 'Alexandria, Egypt', 'Giza, Egypt']);
  });

  test('a query Overpass gave up on is a failure, not an empty city', async () => {
    const fetchImpl = (async (input: string | URL) =>
      String(input).includes('/search?')
        ? Response.json([{ osm_type: 'relation', osm_id: 1, lat: '30', lon: '31' }])
        : Response.json({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 90 seconds.' })) as typeof fetch;

    await assert.rejects(new OsmPlacesDriver({ fetchImpl }).discover(QUERY, {}), /stopped the search before finishing/);
  });
});
