import { QwenSearchDriver } from '../server/src/modules/generation/drivers/qwen-search.js';
import type { DiscoveryQuery } from '../server/src/modules/generation/drivers/types.js';

async function main() {
  const driver = new QwenSearchDriver();

  const query: DiscoveryQuery = {
    industries: ['restaurants'],
    locations: ['Cairo'],
    companySizes: [],
    keywords: [],
    excludeKeywords: [],
    serviceName: 'social media marketing',
    serviceProblem: 'getting more customers through online visibility',
    brainTerms: [],
    goal: 'restaurants in Cairo that could use help marketing themselves online',
    limit: 3,
  };

  console.log('Calling Qwen live search...\n');
  const startedAt = Date.now();

  try {
    const result = await driver.discover(query, {});
    console.log(`Done in ${Date.now() - startedAt}ms\n`);
    console.log(`Search calls: ${result.searchCalls}`);
    console.log(`Usage:`, result.usage);
    console.log(`\nCandidates found: ${result.candidates.length}\n`);
    for (const c of result.candidates) {
      console.log(`- ${c.companyName} (${c.website})`);
      console.log(`  industry: ${c.industry ?? '?'} | location: ${c.location ?? '?'} | size: ${c.size ?? '?'}`);
      console.log(`  evidence:`, c.evidence);
      console.log(`  contacts:`, c.contacts);
      console.log('');
    }
    console.log('Request payload (audit trail):');
    console.log(JSON.stringify(result.requestPayload, null, 2));
  } catch (error) {
    console.error('FAILED:', error instanceof Error ? error.message : error);
    if (error instanceof Error && error.cause) console.error('Cause:', error.cause);
  }
}

main();
