import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { GenerateContentResponse } from '@google/genai';
import { explainSearchFailure, groundedDomains, isGrounded, toCandidate } from './gemini-search.js';

/**
 * The live discovery source's defence against invented companies.
 *
 * Search being switched on does not stop a model writing a plausible URL it
 * never visited, and FR-VF-06 treats a sourced claim as verification. These
 * tests pin the rule that stands between a hallucinated citation and a
 * "verified" lead: a claim survives only if its URL is on a domain Google
 * Search actually returned for that call.
 *
 * They cannot prove what Google returns - that needs a billed key - so they pin
 * what the driver does with it, using the shape the SDK types declare.
 */

const response = (chunks: Array<{ uri?: string; title?: string }>, queries: string[] = ['cairo restaurants']) =>
  ({
    candidates: [{ groundingMetadata: { webSearchQueries: queries, groundingChunks: chunks.map(web => ({ web })) } }],
  }) as unknown as GenerateContentResponse;

const REDIRECT = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AbC123';

const raw = (evidence: Array<{ sourceUrl: string; claim?: string }>) => ({
  companyName: 'Nile Kitchens',
  website: 'https://nilekitchens.example.com',
  evidence: evidence.map(item => ({ claim: item.claim ?? 'Opened three branches in 2026', sourceUrl: item.sourceUrl, confidence: 0.8 })),
});

describe('gemini search grounding', () => {
  test('grounded domains come from chunk titles, not from the redirect host', () => {
    const domains = groundedDomains(response([{ uri: REDIRECT, title: 'ahram.org.eg' }, { uri: REDIRECT, title: 'www.zawya.com' }]));

    assert.deepEqual([...domains].sort(), ['ahram.org.eg', 'zawya.com']);
    assert.equal(domains.has('vertexaisearch.cloud.google.com'), false, 'the redirect host names no source');
  });

  test('a title that is not a domain is ignored rather than guessed at', () => {
    const domains = groundedDomains(response([{ uri: REDIRECT, title: 'Best restaurants in Cairo - 2026 guide' }]));
    assert.equal(domains.size, 0);
  });

  test('a response that never searched grounds nothing', () => {
    // A model answering from memory is exactly the case this exists to catch.
    const domains = groundedDomains({ candidates: [{}] } as unknown as GenerateContentResponse);
    assert.equal(domains.size, 0);
  });

  test('a claim on a grounded domain, or a subdomain of one, is kept', () => {
    const domains = new Set(['ahram.org.eg']);

    assert.equal(isGrounded('https://ahram.org.eg/news/1', domains), true);
    assert.equal(isGrounded('https://english.ahram.org.eg/news/1', domains), true);
    assert.equal(isGrounded('https://www.ahram.org.eg/news/1', domains), true);
  });

  test('a lookalike domain is not a subdomain', () => {
    // "notahram.org.eg" ends with the same letters; it is not the same site.
    assert.equal(isGrounded('https://notahram.org.eg/x', new Set(['ahram.org.eg'])), false);
  });

  test('evidence citing a page Google never returned is dropped (BR-05)', () => {
    const candidate = toCandidate(
      raw([
        { sourceUrl: 'https://ahram.org.eg/story', claim: 'grounded claim' },
        { sourceUrl: 'https://invented-news-site.com/story', claim: 'invented claim' },
      ]),
      new Set(['ahram.org.eg']),
    );

    assert.ok(candidate);
    assert.deepEqual(candidate.evidence?.map(item => item.claim), ['grounded claim']);
  });

  test('a candidate with no grounded evidence is dropped entirely', () => {
    const candidate = toCandidate(raw([{ sourceUrl: 'https://invented-news-site.com/story' }]), new Set(['ahram.org.eg']));
    assert.equal(candidate, null);
  });

  test('with nothing grounded, every candidate is dropped', () => {
    assert.equal(toCandidate(raw([{ sourceUrl: 'https://ahram.org.eg/story' }]), new Set()), null);
  });

  test('no evidence date is invented', () => {
    // The first version stamped every claim with the moment it was parsed, so
    // Information Freshness scored everything as published today.
    const candidate = toCandidate(raw([{ sourceUrl: 'https://ahram.org.eg/story' }]), new Set(['ahram.org.eg']));

    assert.ok(candidate);
    assert.equal(candidate.evidence?.[0]?.evidenceDate, undefined);
  });

  test('private and local addresses never reach the database', () => {
    const local = { ...raw([{ sourceUrl: 'https://ahram.org.eg/story' }]), website: 'http://192.168.1.10' };
    assert.equal(toCandidate(local, new Set(['ahram.org.eg'])), null);
  });
});

describe('explaining a failed search', () => {
  test('a quota error says billing, not just a status code', async () => {
    const { ApiError } = await import('@google/genai');
    const message = explainSearchFailure(new ApiError({ message: '{"error":{"code":429}}', status: 429 }));

    assert.match(message, /quota exceeded \(429\)/i);
    assert.match(message, /billing/i);
  });

  test('a rejected key points at the key', async () => {
    const { ApiError } = await import('@google/genai');
    assert.match(explainSearchFailure(new ApiError({ message: 'denied', status: 403 })), /GEMINI_API_KEY/);
  });

  test('an unreachable network says so, with the underlying code', () => {
    // What a sandboxed server produced: "fetch failed" in 85 ms, no request
    // ever sent. The raw message gave no hint that the network was the problem.
    const error = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const message = explainSearchFailure(error);

    assert.match(message, /could not reach google \(ECONNREFUSED\)/i);
    assert.match(message, /network/i);
  });
});
