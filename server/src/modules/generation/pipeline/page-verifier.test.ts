import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { fetchPage, isPrivateAddress, mentionsCompany, mentionsLocation, publishedContacts, verifyCandidate, type VerifierDeps } from './page-verifier.js';

/**
 * Verifying a model's claims by fetching them.
 *
 * Live Qwen runs returned confident websites for companies while reporting no
 * search sources - it was answering from memory, and one domain was misspelled.
 * These tests pin the check that stands between that and a "verified" lead:
 * the page must load, must be on the public internet, and must name the
 * company.
 */

/** A fake web: URL -> response, with every host resolving to a public address. */
function web(pages: Record<string, { status?: number; body?: string; location?: string }>): VerifierDeps {
  return {
    lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: (async (input: string | URL) => {
      const page = pages[String(input)];
      if (!page) return new Response('not found', { status: 404 });
      const headers = page.location ? { location: page.location } : undefined;
      return new Response(page.body ?? '', { status: page.status ?? 200, headers });
    }) as typeof fetch,
  };
}

describe('private addresses', () => {
  test('loopback, private ranges, link-local and cloud metadata are refused', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
  });

  test('public addresses are allowed', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::6810:84e5']) {
      assert.equal(isPrivateAddress(ip), false, ip);
    }
  });

  test('a public name that resolves inward is refused before any request', async () => {
    // DNS can point any domain at 127.0.0.1; the hostname alone proves nothing.
    let requested = false;
    const result = await fetchPage('https://innocent-looking.example.com/', {
      lookup: async () => [{ address: '127.0.0.1' }],
      fetchImpl: (async () => { requested = true; return new Response('secret'); }) as typeof fetch,
    });

    assert.equal(result.ok, false);
    assert.equal(requested, false, 'no request may leave for a private address');
  });

  test('a public page that redirects inward is refused at the hop', async () => {
    const deps: VerifierDeps = {
      lookup: async host => [{ address: host === 'internal.example.com' ? '10.0.0.5' : '93.184.216.34' }],
      fetchImpl: (async (input: string | URL) =>
        String(input).includes('public')
          ? new Response('', { status: 302, headers: { location: 'https://internal.example.com/admin' } })
          : new Response('admin panel')) as typeof fetch,
    };

    const result = await fetchPage('https://public.example.com/', deps);
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.reason : '', /not public/);
  });
});

describe('fetching a page', () => {
  test('follows a redirect and reports the final URL', async () => {
    const result = await fetchPage(
      'https://zooba.example.com/',
      web({
        'https://zooba.example.com/': { status: 301, location: 'https://www.zooba.example.com/en' },
        'https://www.zooba.example.com/en': { body: '<html><title>Zooba</title><p>Street food</p></html>' },
      }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.ok && result.finalUrl, 'https://www.zooba.example.com/en');
    assert.match(result.ok ? result.text : '', /zooba/);
  });

  test('a page that does not load is a failure, not a pass', async () => {
    const result = await fetchPage('https://gone.example.com/', web({ 'https://gone.example.com/': { status: 404 } }));
    assert.equal(result.ok, false);
  });

  test('scripts and styles are not read as page text', async () => {
    const result = await fetchPage(
      'https://x.example.com/',
      web({ 'https://x.example.com/': { body: '<script>var name="Kazaz"</script><style>.kazaz{}</style><p>Hello</p>' } }),
    );
    assert.equal(result.ok && result.text.includes('kazaz'), false);
  });
});

describe('does the page name the company', () => {
  test('the full name, or the distinctive half of it', () => {
    assert.equal(mentionsCompany('welcome to abu el sid, since 1999', 'Abu El Sid'), true);
    // A different spelling keeps the distinctive word.
    assert.equal(mentionsCompany('abou el sid restaurant, zamalek', 'Abu El Sid'), true);
  });

  test('generic words alone never match', () => {
    // "Cairo Restaurant Group" has no distinctive word; a page about any
    // restaurant in Cairo must not count as being about it.
    assert.equal(mentionsCompany('the best restaurant group in cairo', 'Cairo Restaurant Group'), false);
    assert.equal(mentionsCompany('we serve pizza in cairo', 'Kazaz'), false);
  });

  test('the host can carry the name', () => {
    assert.equal(mentionsCompany('menu and branches', 'Kazaz', 'www.kazaz.example.com'), true);
  });

  test('Arabic names match across letter variants', () => {
    // أ/ا and ة/ه are written interchangeably; the check must not care.
    assert.equal(mentionsCompany('مطعم ابو السيد في الزمالك', 'أبو السيد'), true);
    assert.equal(mentionsCompany('فروع شركه الحلوانى', 'شركة الحلواني'), true);
  });
});

describe('verifying a candidate', () => {
  const candidate = {
    companyName: 'Kazaz',
    website: 'https://kazaz.example.com/',
    evidence: [
      { claim: 'Opened a new branch', sourceUrl: 'https://news.example.com/kazaz-branch', confidence: 0.7 },
      { claim: 'Invented claim', sourceUrl: 'https://news.example.com/unrelated', confidence: 0.7 },
    ],
  };

  test('a real website and a page that names the company both survive', async () => {
    const { candidate: result } = await verifyCandidate(
      candidate,
      web({
        'https://kazaz.example.com/': { body: '<h1>Kazaz</h1>' },
        'https://news.example.com/kazaz-branch': { body: '<p>Kazaz opened a branch in Maadi</p>' },
        'https://news.example.com/unrelated': { body: '<p>Weather today</p>' },
      }),
    );

    assert.ok(result);
    const claims = result.evidence?.map(item => item.claim) ?? [];
    assert.ok(claims.some(claim => claim.startsWith('Official website')), 'the fetched website is itself evidence');
    assert.ok(claims.includes('Opened a new branch'));
    assert.equal(claims.includes('Invented claim'), false, 'a page that does not name the company is dropped');
  });

  test('a website that does not load drops the candidate - the misspelled-domain case', async () => {
    const { candidate: result, reason } = await verifyCandidate(candidate, web({}));
    assert.equal(result, null);
    assert.match(reason ?? '', /did not load/);
  });

  test("a real website that belongs to someone else drops the candidate", async () => {
    // A model can attach a real, loading site to the wrong company.
    const { candidate: result, reason } = await verifyCandidate(
      { ...candidate, website: 'https://other-brand.example.com/' },
      web({ 'https://other-brand.example.com/': { body: '<h1>Other Brand</h1>' } }),
    );
    assert.equal(result, null);
    assert.match(reason ?? '', /does not belong/);
  });
});

describe('what a live run taught', () => {
  test('WordPress.com hosting is public; only the reserved slivers of 192.0.x.x are not', () => {
    // The first version refused all of 192.0.x.x and so every WordPress.com
    // site - a real Cairo restaurant's among them.
    assert.equal(isPrivateAddress('192.0.78.24'), false);
    assert.equal(isPrivateAddress('192.0.2.1'), true);
    assert.equal(isPrivateAddress('198.51.100.7'), true);
    assert.equal(isPrivateAddress('203.0.113.9'), true);
  });

  test('a domain that does not exist says so, rather than "not public"', async () => {
    // Four of twelve websites Qwen proposed in one run did not resolve at all -
    // invented domains. The audit trail should say that plainly.
    const result = await fetchPage('https://kazazrestaurant.example/', {
      lookup: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); },
      fetchImpl: (async () => new Response('')) as typeof fetch,
    });

    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, 'domain does not exist');
  });

  test('an expired certificate falls back to plain HTTP, and the content check still applies', async () => {
    const tried: string[] = [];
    const result = await fetchPage('https://felfela.example.com/', {
      lookup: async () => [{ address: '93.184.216.34' }],
      fetchImpl: (async (input: string | URL) => {
        tried.push(String(input));
        if (String(input).startsWith('https:')) {
          throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } });
        }
        return new Response('<h1>Felfela</h1>');
      }) as typeof fetch,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(tried, ['https://felfela.example.com/', 'http://felfela.example.com/']);
  });

  test('a social media page is not a website - two of them would merge into one lead', async () => {
    const { candidate: result, reason } = await verifyCandidate(
      { companyName: 'Mohamed Ahmed', website: 'https://www.facebook.com/MohamedAhmedRestaurant', evidence: [] },
      web({ 'https://www.facebook.com/MohamedAhmedRestaurant': { body: '<title>Mohamed Ahmed</title>' } }),
    );

    assert.equal(result, null);
    assert.match(reason ?? '', /social media/);
  });

  test('a website that redirects to a social media page is refused too', async () => {
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({ 'https://kazaz.example.com/': { status: 302, location: 'https://instagram.com/kazaz' }, 'https://instagram.com/kazaz': { body: 'Kazaz' } }),
    );
    assert.equal(result, null);
  });
});

describe('name matching after the bebeshop.com case', () => {
  test('half a name is no longer enough', () => {
    // "Bebe's Bakery" passed on bebeshop.com - a different business - because
    // "bebe" was half of its distinctive words.
    assert.equal(mentionsCompany('baby clothes and toys for newborns', "Bebe's Bakery", 'bebeshop.com'), false);
    assert.equal(mentionsCompany('fresh bread from our bakery every morning', "Bebe's Bakery", 'bebesbakery.com'), true);
  });

  test('common transliterations fold together', () => {
    assert.equal(mentionsCompany('abou el sid - oriental cuisine', 'Abu El Sid'), true);
    assert.equal(mentionsCompany('mohammed ahmad restaurant', 'Mohamed Ahmed'), true);
  });

  test('folding is by whole word only', () => {
    // "about" must not become "abuut" and match a company called "Abu ...".
    assert.equal(mentionsCompany('read about our story', 'Abu Tarek'), false);
  });
});

describe('what the third live run taught', () => {
  test('a lapsed domain redirected to a sale listing is not a website', async () => {
    // elmasryeen.com -> hugedomains.com: the sale page repeats the name, so the
    // name check alone passed it.
    const { candidate: result, reason } = await verifyCandidate(
      { companyName: 'El Masryeen', website: 'https://elmasryeen.example.com/', evidence: [] },
      web({
        'https://elmasryeen.example.com/': { status: 302, location: 'https://www.hugedomains.com/domain_profile.cfm?d=elmasryeen.com' },
        'https://www.hugedomains.com/domain_profile.cfm?d=elmasryeen.com': { body: 'elmasryeen.com is for sale' },
      }),
    );
    assert.equal(result, null);
    assert.match(reason ?? '', /parked or for-sale/);
  });

  test('a page saying the domain is for sale is refused even on its own host', async () => {
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({ 'https://kazaz.example.com/': { body: '<h1>kazaz.example.com</h1><p>This domain is for sale!</p>' } }),
    );
    assert.equal(result, null);
  });

  test('a redirect to a different business is refused; to the same brand is fine', async () => {
    const away = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({
        'https://kazaz.example.com/': { status: 301, location: 'https://bigholding.example.org/brands' },
        'https://bigholding.example.org/brands': { body: 'Our brands include Kazaz, Zooba and more' },
      }),
    );
    assert.equal(away.candidate, null);
    assert.match(away.reason ?? '', /different business/);

    const same = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({
        'https://kazaz.example.com/': { status: 301, location: 'https://kazaz-eg.example.net/' },
        'https://kazaz-eg.example.net/': { body: '<h1>Kazaz</h1>' },
      }),
    );
    assert.ok(same.candidate);
  });

  test('for a campaign aimed at a place, the site has to show it', async () => {
    // pier39.com: right name, loads fine, San Francisco - for a campaign in Egypt.
    const { candidate: result, reason } = await verifyCandidate(
      { companyName: 'Pier 39', website: 'https://pier39.example.com/', evidence: [] },
      web({ 'https://pier39.example.com/': { body: '<h1>PIER 39</h1><p>San Francisco waterfront</p>' } }),
      { locations: ['Egypt'] },
    );
    assert.equal(result, null);
    assert.match(reason ?? '', /target location/);
  });

  test('a location is recognised however the site writes it', () => {
    assert.equal(mentionsLocation('فروعنا في القاهرة والجيزة', ['Egypt']), true);
    assert.equal(mentionsLocation('call us on +20 2 1234 5678', ['Egypt']), true);
    assert.equal(mentionsLocation('open daily in zamalek', ['Egypt']), true);
    assert.equal(mentionsLocation('visit us in riyadh', ['Saudi Arabia']), true);
    assert.equal(mentionsLocation('San Francisco waterfront', ['Egypt']), false);
    // A location with no alias list is matched as typed.
    assert.equal(mentionsLocation('based in Amman, Jordan', ['Jordan']), true);
  });

  test('without target locations the location check does not apply', async () => {
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Pier 39', website: 'https://pier39.example.com/', evidence: [] },
      web({ 'https://pier39.example.com/': { body: '<h1>PIER 39</h1>' } }),
    );
    assert.ok(result);
  });
});

describe('what the ERP campaign run taught', () => {
  test('a qualifier the model appended is not part of the name', () => {
    // "(Alexandria Branch)" made the check demand the word "branch" on the site.
    assert.equal(mentionsCompany('misr insurance company - since 1934', 'Misr Insurance Company (Alexandria Branch)'), true);
    assert.equal(mentionsCompany('ghazal group official site', 'Ghazal Group - Alexandria'), true);
  });

  test('a country-code domain places a site in its market', () => {
    assert.equal(mentionsLocation('welcome', ['Egypt'], 'www.example.com.eg'), true);
    assert.equal(mentionsLocation('welcome', ['Saudi Arabia'], 'example.sa'), true);
    assert.equal(mentionsLocation('welcome', ['Egypt'], 'example.com'), false);
  });

  test('when the home page does not say where, the contact page is read', async () => {
    // Two Egyptian manufacturers were turned away because their front pages
    // never said "Egypt"; the address was on the contact page.
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Ghazal Group', website: 'https://ghazal.example.com/', evidence: [] },
      web({
        'https://ghazal.example.com/': { body: '<h1>Ghazal Group</h1><p>Quality since 1980</p>' },
        'https://ghazal.example.com/contact-us': { body: 'Head office: Borg El Arab, Alexandria, Egypt' },
      }),
      { locations: ['Egypt'] },
    );
    assert.ok(result);
  });

  test('no sign anywhere is still a rejection', async () => {
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Pier 39', website: 'https://pier39.example.com/', evidence: [] },
      web({
        'https://pier39.example.com/': { body: '<h1>PIER 39</h1>' },
        'https://pier39.example.com/contact': { body: 'Beach Street, San Francisco' },
      }),
      { locations: ['Egypt'] },
    );
    assert.equal(result, null);
  });
});

describe('contacts the site publishes', () => {
  test('tel, mailto and WhatsApp links are read; numbers in plain text are not', () => {
    const contacts = publishedContacts(`
      <a href="tel:+20 3 555 1234">Call</a>
      <a href="mailto:Sales@Kazaz.example.com?subject=hi">Email</a>
      <a href="https://wa.me/201001234567">WhatsApp</a>
      <p>Our founder's mobile is 0100 999 8888</p>`);

    assert.deepEqual(contacts.phones.sort(), ['+201001234567', '+2035551234'].sort());
    assert.deepEqual(contacts.emails, ['sales@kazaz.example.com']);
  });

  test('a verified lead carries the contacts its own site publishes', async () => {
    // Web-search leads arrived with no way to reach them at all.
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({
        'https://kazaz.example.com/': { body: '<h1>Kazaz</h1>' },
        'https://kazaz.example.com/contact-us': { body: '<a href="tel:035551234">call</a><a href="mailto:hello@kazaz.example.com">mail</a>' },
      }),
    );

    assert.ok(result);
    assert.deepEqual(result.contacts, [{ phone: '035551234' }, { email: 'hello@kazaz.example.com' }]);
  });
});

describe('city, not country', () => {
  test('a country domain proves the country only', () => {
    // nu.edu.eg - a university in Sheikh Zayed - passed as an Alexandria lead.
    assert.equal(mentionsLocation('welcome', ['Egypt'], 'nu.edu.eg'), true);
    assert.equal(mentionsLocation('welcome', ['Alexandria'], 'nu.edu.eg'), false);
  });

  test('Alexandria is recognised by its neighbourhoods and its area code', () => {
    assert.equal(mentionsLocation('Our branch in Smouha', ['Alexandria']), true);
    assert.equal(mentionsLocation('فرعنا في سموحة', ['Alexandria']), true);
    assert.equal(mentionsLocation('call +20 3 555 1234', ['Alexandria']), true);
    assert.equal(mentionsLocation('Branches across Cairo and Giza', ['Alexandria']), false);
  });
});

describe('the North Coast and Egypt beyond Cairo', () => {
  test('a North Coast site is recognised by the compound it names, but a distance or a marina is not a place', () => {
    assert.equal(mentionsLocation('Chalets in Marassi, Sidi Abdel Rahman', ['North Coast']), true);
    assert.equal(mentionsLocation('شاليهات في الساحل الشمالي', ['North Coast']), true);
    assert.equal(mentionsLocation('5 km from the airport, marina view rooms', ['North Coast']), false);
    assert.equal(mentionsLocation('فندق على الساحل الشرقي', ['North Coast']), false);
  });

  test('other Egyptian cities are recognised in Arabic', () => {
    assert.equal(mentionsLocation('فرعنا في المنصورة', ['Mansoura']), true);
    assert.equal(mentionsLocation('Our clinic in Tanta', ['Tanta']), true);
    assert.equal(mentionsLocation('Our clinic in Tanta', ['Mansoura']), false);
  });

  test('a contact page linked under its own slug is found', async () => {
    const { candidate: result } = await verifyCandidate(
      { companyName: 'Kazaz', website: 'https://kazaz.example.com/', evidence: [] },
      web({
        'https://kazaz.example.com/': { body: '<h1>Kazaz</h1><a href="/ar/tawasal-maana">تواصل معنا</a>' },
        'https://kazaz.example.com/ar/tawasal-maana': { body: '<a href="mailto:info@kazaz.example.com">mail</a>' },
      }),
    );
    assert.ok(result);
    assert.deepEqual(result.contacts, [{ email: 'info@kazaz.example.com' }]);
  });
});

describe('what the first 500-lead run dropped', () => {
  test('a page that stalls while loading is a failed check, not a crash', async () => {
    // Live: one stalled body aborted a whole Cairo run and its verified leads.
    const result = await fetchPage('https://slow.example.com/', {
      lookup: async () => [{ address: '93.184.216.34' }],
      fetchImpl: (async () =>
        new Response(new ReadableStream({ start: controller => controller.error(new Error('stalled')) }))) as typeof fetch,
    });
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.reason : '', /did not finish loading/);
  });

  test('a compound named with its developer in brackets matches the developer site', () => {
    assert.equal(mentionsCompany('our communities', 'Marassi (Emaar Misr)', 'www.emaarmisr.com'), true);
    assert.equal(mentionsCompany('homes and resorts', 'Hacienda Bay (Palm Hills Developments)', 'www.palmhillsdevelopments.com'), true);
  });

  test('a bracketed branch or plant is never taken for a brand', () => {
    assert.equal(mentionsCompany('welcome', 'Kazaz (Alexandria Branch)', 'www.branch-directory.example.com'), false);
    assert.equal(mentionsCompany('welcome', 'Ezz Steel (Borg El Arab Plant)', 'www.someplant.example.com'), false);
    assert.equal(mentionsCompany('welcome', 'Marassi (Emaar Misr)', 'www.emaar-other.example.com'), false);
  });
});
