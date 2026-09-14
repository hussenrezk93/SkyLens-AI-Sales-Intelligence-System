import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { env } from '../../../config/env.js';
import { QwenSearchDriver, explainQwenFailure } from './qwen-search.js';
import type { DiscoveryQuery } from './types.js';

/**
 * Qwen discovery, end to end against a fake Alibaba endpoint and a fake web.
 *
 * What it pins is the division of labour the live runs forced: Qwen proposes
 * companies, and nothing it says reaches a lead until the page behind it has
 * been fetched and names the company.
 */

const QUERY: DiscoveryQuery = {
  serviceName: 'Content production',
  industries: ['Restaurants'],
  locations: ['Cairo'],
  companySizes: [],
  keywords: [],
  excludeKeywords: [],
  brainTerms: [],
  limit: 5,
} as unknown as DiscoveryQuery;

/** Answers the Qwen endpoint with `companies`, and serves `pages` as the web. */
function fakeWorld(companies: unknown[], pages: Record<string, string>) {
  const calls: string[] = [];

  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);

    if (url.includes('/api/v1/services/aigc/')) {
      return new Response(
        JSON.stringify({
          output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] },
          usage: { input_tokens: 150, output_tokens: 220, plugins: { search: { count: 1, strategy: 'max' } } },
        }),
        { status: 200 },
      );
    }

    const body = pages[url];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;

  return { fetchImpl, calls, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } };
}

async function withKey<T>(body: () => Promise<T>): Promise<T> {
  const mutable = env as Record<string, unknown>;
  const original = mutable.QWEN_API_KEY;
  mutable.QWEN_API_KEY = 'sk-ws-test';
  try {
    return await body();
  } finally {
    mutable.QWEN_API_KEY = original;
  }
}

describe('qwen discovery', () => {
  test('only candidates whose website loads and names them survive', async () => {
    await withKey(async () => {
      const world = fakeWorld(
        [
          { companyName: 'Zooba', website: 'https://zooba.example.com/', claim: 'Street food chain', sourceUrl: 'https://zooba.example.com/' },
          // The live failure: a confident, misspelled domain that does not exist.
          { companyName: 'Abu El Sid', website: 'https://abuelssid.example.com/' },
          // A real, loading site attached to the wrong company.
          { companyName: 'Kazaz', website: 'https://someone-else.example.com/' },
        ],
        {
          'https://zooba.example.com/': '<h1>Zooba</h1><p>Egyptian street food, Zamalek, Cairo</p>',
          'https://someone-else.example.com/': '<h1>Unrelated Bakery</h1>',
        },
      );

      const driver = new QwenSearchDriver({ fetchImpl: world.fetchImpl, verifier: world.verifier });
      const result = await driver.discover(QUERY, { maxSearchCalls: 1 });

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.equal(result.requestPayload.proposed, 3);
      assert.equal(result.requestPayload.verified, 1);
      assert.ok(result.candidates[0]?.evidence?.every(item => item.sourceUrl?.startsWith('https://zooba.example.com')));
    });
  });

  test('spend is reported for the budget, including search calls (BR-15)', async () => {
    await withKey(async () => {
      const world = fakeWorld([{ companyName: 'Zooba', website: 'https://zooba.example.com/' }], {
        'https://zooba.example.com/': '<h1>Zooba</h1><p>Cairo</p>',
      });

      const result = await new QwenSearchDriver({ fetchImpl: world.fetchImpl, verifier: world.verifier }).discover(QUERY, { maxSearchCalls: 1 });

      assert.equal(result.usage?.provider, 'qwen');
      assert.equal(result.usage?.inputTokens, 150);
      assert.equal(result.usage?.outputTokens, 220);
      assert.equal(result.searchCalls, 1);
    });
  });

  test('a website written without a scheme is still checked', async () => {
    await withKey(async () => {
      const world = fakeWorld([{ companyName: 'Zooba', website: 'zooba.example.com' }], {
        'https://zooba.example.com/': '<h1>Zooba</h1><p>Cairo</p>',
      });

      const result = await new QwenSearchDriver({ fetchImpl: world.fetchImpl, verifier: world.verifier }).discover(QUERY, { maxSearchCalls: 1 });
      assert.equal(result.candidates.length, 1);
    });
  });

  test('without a key the driver refuses to start rather than failing mid-job', async () => {
    const mutable = env as Record<string, unknown>;
    const original = mutable.QWEN_API_KEY;
    mutable.QWEN_API_KEY = undefined;
    try {
      assert.throws(() => new QwenSearchDriver(), /QWEN_API_KEY/);
    } finally {
      mutable.QWEN_API_KEY = original;
    }
  });
});

describe('explaining a failed Qwen call', () => {
  test('401 points at the key and its region', () => {
    assert.match(explainQwenFailure(401, null), /QWEN_API_KEY.*region/);
  });

  test('an unreachable network says so', () => {
    const error = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    assert.match(explainQwenFailure(0, null, error), /could not reach alibaba cloud \(ECONNREFUSED\)/i);
  });

  test('an overdue account says top up', () => {
    assert.match(explainQwenFailure(400, { code: 'Arrearage' }), /top up/i);
  });

  test('a slow model timing out is not reported as a network outage', () => {
    // Live: a 2.4T thinking model ran past the time limit and the message said "no outbound network access".
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    assert.match(explainQwenFailure(0, null, timeout), /did not answer before the request time limit/);
    assert.doesNotMatch(explainQwenFailure(0, null, timeout), /outbound network/);
  });

  test("Node's own 300-second header timeout is reported as a timeout too", () => {
    // Live: qwen3.8-2.4t-a95b failed every run with UND_ERR_HEADERS_TIMEOUT after ~306s.
    const headersTimeout = Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
    assert.match(explainQwenFailure(0, null, headersTimeout), /did not answer before the request time limit/);
  });
});

describe('an empty answer', () => {
  test('is retried once, wider, before the source gives up', async () => {
    // Live: the same prompt returned twenty companies, then nothing.
    await withKey(async () => {
      let calls = 0;
      const prompts: string[] = [];
      const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          calls += 1;
          prompts.push(JSON.parse(String(init?.body)).input.messages[1].content[0].text);
          const companies = calls === 1 ? [] : [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      const query = { ...QUERY, companySizes: ['11-50'] } as DiscoveryQuery;
      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover(query, { maxSearchCalls: 3 });

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.match(prompts[0] ?? '', /11-50/);
      assert.doesNotMatch(prompts[1] ?? '', /11-50/, 'the retry drops the size preference');
    });
  });

  test('twice over, fails with advice rather than silently producing nothing', async () => {
    await withKey(async () => {
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: '{"companies":[]}' }] } }] }, usage: {} }), { status: 200 })) as typeof fetch;

      await assert.rejects(
        new QwenSearchDriver({ fetchImpl }).discover(QUERY, { maxSearchCalls: 3 }),
        /no companies matching this targeting/,
      );
    });
  });
});

describe('the target place', () => {
  test('a city in the goal is what results are verified against, not the country', async () => {
    // Live: "ERP in Alexandria" with location "Egypt" let Cairo firms through.
    const { targetPlaces } = await import('./qwen-search.js');
    assert.deepEqual(targetPlaces({ locations: ['Egypt'], goal: 'ERP systems in Alexandria, Egypt' }).verify, ['Alexandria']);
    assert.deepEqual(targetPlaces({ locations: ['Egypt'], goal: 'any business' }).verify, ['Egypt']);
  });

  test('a Cairo firm no longer passes for an Alexandria campaign', async () => {
    await withKey(async () => {
      const world = fakeWorld(
        [
          { companyName: 'Abu Auf', website: 'https://abuauf.example.com/' },
          { companyName: 'Kadoura', website: 'https://kadoura.example.com/' },
        ],
        {
          'https://abuauf.example.com/': '<h1>Abu Auf</h1><p>Branches across Cairo and Giza, Egypt</p>',
          'https://kadoura.example.com/': '<h1>Kadoura</h1><p>Seafood in Bahary, Alexandria</p>',
        },
      );
      const result = await new QwenSearchDriver({ fetchImpl: world.fetchImpl, verifier: world.verifier }).discover(
        { ...QUERY, locations: ['Egypt'], goal: 'restaurants in Alexandria that need marketing' } as DiscoveryQuery,
        { maxSearchCalls: 1 },
      );
      assert.deepEqual(result.candidates.map(item => item.companyName), ['Kadoura']);
    });
  });
});

describe('learning from earlier runs', () => {
  test('known leads and known fakes are skipped, and never fetched', async () => {
    await withKey(async () => {
      const world = fakeWorld(
        [
          { companyName: 'Zooba', website: 'https://zooba.example.com/' },
          { companyName: 'Already A Lead', website: 'https://already.example.com/' },
          { companyName: 'Invented Diner', website: 'https://invented.example.com/' },
        ],
        {
          'https://zooba.example.com/': '<h1>Zooba</h1><p>Cairo</p>',
          'https://already.example.com/': '<h1>Already A Lead</h1><p>Cairo</p>',
        },
      );

      const memory = { known: ['Already A Lead'], rejected: ['Invented Diner'], good: [], wrongFit: [] };
      const result = await new QwenSearchDriver({ fetchImpl: world.fetchImpl, verifier: world.verifier }).discover(
        { ...QUERY, memory } as DiscoveryQuery,
        { maxSearchCalls: 1 },
      );

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.equal(world.calls.some(url => url.includes('already.example.com') || url.includes('invented.example.com')), false);
    });
  });

  test("the sales team's verdicts are passed to the search", async () => {
    await withKey(async () => {
      let prompt = '';
      const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
        if (String(input).includes('/api/v1/services/aigc/')) {
          prompt = JSON.parse(String(init?.body)).input.messages[1].content[0].text;
        }
        return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: '{"companies":[]}' }] } }] }, usage: {} }), { status: 200 });
      }) as typeof fetch;

      const memory = {
        known: [],
        rejected: ['Fake Co'],
        good: [{ name: 'Kadoura', industry: 'Restaurant', location: 'Alexandria' }],
        wrongFit: [{ name: 'Hilton', reason: 'too big' }],
      };
      await new QwenSearchDriver({ fetchImpl }).discover({ ...QUERY, memory } as DiscoveryQuery, { maxSearchCalls: 1 }).catch(() => undefined);

      assert.match(prompt, /good clients.*Kadoura - Restaurant - Alexandria/);
      assert.match(prompt, /wrong fit.*Hilton \(too big\)/);
      assert.match(prompt, /Do not propose these: Fake Co/);
    });
  });
});

describe('many places', () => {
  test('cities listed beside a country verify against the country too', async () => {
    const { targetPlaces } = await import('./qwen-search.js');
    assert.deepEqual(targetPlaces({ locations: ['Tanta', 'Egypt'], goal: 'clinics' }).verify, ['Tanta', 'Egypt']);
  });

  test('each batch asks about one city, moving on when one runs dry', async () => {
    // Live: an all-Egypt prompt converged on the same famous national names.
    await withKey(async () => {
      const prompts: string[] = [];
      const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          prompts.push(JSON.parse(String(init?.body)).input.messages[1].content[0].text as string);
          // Every city answers with the one company already found: nothing new.
          const companies = [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover({ ...QUERY, locations: ['Cairo', 'Alexandria'], limit: 5 } as DiscoveryQuery, { maxSearchCalls: 5 });

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.match(prompts[0] ?? '', /located in Cairo, Egypt /);
      assert.doesNotMatch(prompts[0] ?? '', /Alexandria/);
      assert.ok(prompts.some(prompt => /located in Alexandria, Egypt /.test(prompt)), 'the next city is asked about');
      assert.equal(prompts.length, 3, 'stops once every city has run dry');
    });
  });
});

describe('an answer that comes back completely empty', () => {
  test('is asked again rather than read as "no such companies exist"', async () => {
    // Live: the identical request answered {"companies":[]} in 3s, then 8 companies in 13s.
    await withKey(async () => {
      let calls = 0;
      const fetchImpl = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          calls += 1;
          const companies = calls < 3 ? [] : [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover({ ...QUERY, limit: 1 } as DiscoveryQuery, { maxSearchCalls: 4 });

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.equal(calls, 3, 'one wider retry, then one plain retry of the empty answer');
    });
  });

  test('the retry after an empty answer also names the place in Arabic', async () => {
    await withKey(async () => {
      const prompts: string[] = [];
      const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          prompts.push(JSON.parse(String(init?.body)).input.messages[1].content[0].text as string);
          const companies = prompts.length < 3 ? [] : [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover({ ...QUERY, limit: 1 } as DiscoveryQuery, { maxSearchCalls: 4 });

      assert.doesNotMatch(prompts[0] ?? '', /القاهرة/);
      assert.match(prompts[2] ?? '', /Cairo, Egypt \(القاهرة\)/);
    });
  });
});

describe('a call that fails mid-run', () => {
  test('keeps the leads earlier calls already verified', async () => {
    // Live: one failed call threw away a whole run's paid, verified work.
    await withKey(async () => {
      let calls = 0;
      const fetchImpl = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          calls += 1;
          if (calls > 1) return new Response(JSON.stringify({ code: 'InternalError', message: 'boom' }), { status: 500 });
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies: [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }] }) }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover(QUERY, { maxSearchCalls: 3 });

      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
      assert.match(String(result.requestPayload.stoppedEarly), /later call failed/);
    });
  });
});

describe('answers not shaped as asked', () => {
  test('a bare list of companies is read, not failed as invalid JSON', async () => {
    // Live: DeepSeek models answer [{...}] instead of {"companies":[...]}.
    const { companiesFromAnswer } = await import('./qwen-search.js');
    assert.equal(companiesFromAnswer('[{"companyName":"Zooba","website":"https://zooba.example.com/"}]').length, 1);
    assert.equal(companiesFromAnswer('```json\n[{"companyName":"Zooba","website":"zooba.example.com"}]\n```').length, 1);
    assert.equal(companiesFromAnswer('{"companies":[{"companyName":"Zooba","website":"zooba.example.com"}]}').length, 1);
    assert.equal(companiesFromAnswer('Here are [2] picks: {"companies":[{"companyName":"Zooba","website":"zooba.example.com"}]}').length, 1);
    assert.throws(() => companiesFromAnswer('no companies here'));
    assert.throws(() => companiesFromAnswer('{"results":[]}'));
  });

  test('a batch answered as a bare list produces leads end to end', async () => {
    await withKey(async () => {
      const fetchImpl = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          const text = '[{"companyName":"Zooba","website":"https://zooba.example.com/"}]';
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text }] } }] }, usage: {} }), { status: 200 });
        }
        return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
      }) as typeof fetch;

      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover({ ...QUERY, limit: 1 } as DiscoveryQuery, { maxSearchCalls: 2 });
      assert.deepEqual(result.candidates.map(item => item.companyName), ['Zooba']);
    });
  });
});

describe('models that refuse the default parameters', () => {
  test('a model that must keep thinking on is asked again with it on, and remembered', async () => {
    // Live: qwen3.8-2.4t-a95b answers 400 "The value of the enable_thinking parameter is restricted".
    const mutable = env as Record<string, unknown>;
    const originalModel = mutable.QWEN_SEARCH_MODEL;
    mutable.QWEN_SEARCH_MODEL = 'thinking-only-test-model';
    try {
      await withKey(async () => {
        const sentThinkingOff: boolean[] = [];
        const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/api/v1/services/aigc/')) {
            const parameters = JSON.parse(String(init?.body)).parameters;
            sentThinkingOff.push(parameters.enable_thinking === false);
            if (parameters.enable_thinking === false) {
              return new Response(JSON.stringify({ code: 'InvalidParameter', message: '<400> InternalError.Algo.InvalidParameter: The value of the enable_thinking parameter is restricted to True.' }), { status: 400 });
            }
            const text = JSON.stringify({ companies: [{ companyName: 'Zooba', website: 'https://zooba.example.com/' }] });
            return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text }] } }] }, usage: {} }), { status: 200 });
          }
          return url === 'https://zooba.example.com/' ? new Response('<h1>Zooba</h1><p>Cairo</p>') : new Response('', { status: 404 });
        }) as typeof fetch;
        const verifier = { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] };

        const first = await new QwenSearchDriver({ fetchImpl, verifier }).discover({ ...QUERY, limit: 1 } as DiscoveryQuery, { maxSearchCalls: 2 });
        assert.deepEqual(first.candidates.map(item => item.companyName), ['Zooba']);
        assert.deepEqual(sentThinkingOff, [true, false], 'refused once, then sent with thinking left on');

        await new QwenSearchDriver({ fetchImpl, verifier }).discover({ ...QUERY, limit: 1 } as DiscoveryQuery, { maxSearchCalls: 2 });
        assert.deepEqual(sentThinkingOff, [true, false, false], 'the next run does not repeat the refused call');
      });
    } finally {
      mutable.QWEN_SEARCH_MODEL = originalModel;
    }
  });
});

describe('companies written in a slightly different shape', () => {
  test('other key names and null or empty optional fields do not drop a real company', async () => {
    // Live: whole batches were dropped ("dropped 15, kept 0") by the format check.
    await withKey(async () => {
      const fetchImpl = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/services/aigc/')) {
          const companies = [
            { name: 'Zooba', url: 'https://zooba.example.com/', size: null, industry: '', location: 'Cairo' },
            { company_name: 'Kazaz', website_url: 'https://kazaz.example.com/', size: 120 },
          ];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        if (url === 'https://zooba.example.com/') return new Response('<h1>Zooba</h1><p>Cairo</p>');
        if (url === 'https://kazaz.example.com/') return new Response('<h1>Kazaz</h1><p>Cairo</p>');
        return new Response('', { status: 404 });
      }) as typeof fetch;

      const result = await new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } })
        .discover({ ...QUERY, limit: 2 } as DiscoveryQuery, { maxSearchCalls: 1 });

      assert.deepEqual(result.candidates.map(item => item.companyName).sort(), ['Kazaz', 'Zooba']);
      assert.equal(result.candidates.find(item => item.companyName === 'Kazaz')?.size, '120');
      assert.equal(result.candidates.find(item => item.companyName === 'Zooba')?.industry, undefined);
    });
  });

  test('an entry with no name or no website is still dropped', async () => {
    await withKey(async () => {
      const fetchImpl = (async (input: string | URL) => {
        if (String(input).includes('/api/v1/services/aigc/')) {
          const companies = [{ name: 'No Site Co' }, { website: 'https://nameless.example.com/' }, 'just a string'];
          return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ text: JSON.stringify({ companies }) }] } }] }, usage: {} }), { status: 200 });
        }
        return new Response('', { status: 404 });
      }) as typeof fetch;

      await assert.rejects(
        new QwenSearchDriver({ fetchImpl, verifier: { fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] } }).discover(QUERY, { maxSearchCalls: 1 }),
        /no companies matching/,
      );
    });
  });
});
