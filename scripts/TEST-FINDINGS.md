# Staged discovery test — findings log

Testing the live Qwen (`WEB_SEARCH`) discovery driver + the real `assess()`/`computeScore()`
pipeline against SkyLens's actual target audience (see `D:\Work\SkyLens\skylens-v2`):
website creation, video/photo/reels production, brand identity, and social/paid-ads
marketing, sold to real estate, medical, hospitality, F&B, events, education and
corporate/B2B clients. Geographic staging: Alexandria + Borg El Arab + North Coast first,
then all of Egypt, then Saudi Arabia.

Harness: `scripts/test-staged.ts`. No database — runs the driver and pipeline directly.

---

## Issue 1 — one malformed item discarded an entire batch (fixed earlier)

**Symptom:** `qwen-search.ts` parsed each batch's JSON with a single strict
`responseSchema.parse(...)` over the whole `companies` array. One item with a missing
`website` (schema requires `min(4)`) threw, and the *entire* batch's valid candidates were
discarded with it — not just the bad item.

**Fix:** `qwen-search.ts` now parses the outer JSON loosely, then runs `candidateSchema.safeParse`
per item, keeping every valid one and logging a `dropped`/`kept` count. Confirmed live: a
batch that previously would have zeroed out now recovers its valid siblings.

---

## Issue 2 — "North Coast" and "Borg El Arab" targeting was silently dropped from the prompt

**Symptom:** `targetPlaces()` (used by the Qwen driver to build both the search prompt and
the location-verification check) derives its city list from `namedCities()` in
`osm-places.ts`, which only recognised a fixed table of cities. Neither "Borg El Arab" nor
"North Coast" was in that table, so when all three locations
(`Alexandria`, `Borg El Arab`, `North Coast`) were requested, only Alexandria survived into
the actual prompt sent to the model — the other two targets were silently ignored.

**Fix:** Added `Borg El Arab, Egypt` and `North Coast, Egypt` as named cities in
`osm-places.ts`'s `CITIES` table, so all three now reach the search prompt.

**Related gap, also fixed:** `page-verifier.ts`'s `LOCATION_SIGNS` table (used to check
whether a candidate's own website actually shows the target location) had no entry for
"North Coast" at all — it would have matched only the literal English phrase "north coast"
in page text, which real North Coast businesses rarely use (they say "الساحل الشمالي",
"Sahel", or name their resort compound: Marassi, Hacienda, Telal, etc.). Added a `north
coast` entry with the Arabic form and the common compound/landmark names sellers actually
see on real sites. ("Borg El Arab" already had an entry, folded under `alexandria`.)

---

## Issue 3 — Stage 1 (small, 5 requested) yield: 1/20 proposals verified (5%)

**Symptom:** Of 20 companies the model proposed for Alexandria/Borg El Arab/North Coast,
**14 (70%) had websites that did not load** (nonexistent domains or dead sites) — far
higher than the same test against Cairo restaurants (0% dead-website rejections). This
points to the model **guessing plausible-looking domains from memory** rather than finding
real ones, consistent with the driver's own doc comment that Qwen "answers partly from
memory" when its search grounding is thin — which a smaller, less-indexed regional market
makes more likely.

**Mitigation applied:** Strengthened `SYSTEM_PROMPT` in `qwen-search.ts` to explicitly
forbid constructing a plausible-looking domain from the company name, and to instruct the
model to omit a company entirely rather than guess. This is a **prompt-level mitigation,
not a structural fix** — an LLM can still ignore the instruction. The real ceiling here is
architectural (see the product-weaknesses discussion: LLM recall is not a real business
directory), and the underlying rate should be watched, not assumed fixed, across stages.

**Also added to the test harness:** explicit flagging when >30% of proposals have dead
websites, and when yield (verified ÷ requested) falls under 30% — so this stops being
something a human has to notice in a wall of JSON and becomes a printed warning every run.

---

---

## Issue 4 — real, well-known companies false-rejected, not just hallucinated ones (Stage 2)

**Symptom:** At MEDIUM scale (15 requested), several rejected "companies" were not
hallucinations at all — they were large, real, easily-verifiable businesses that still
failed verification:

- **Marassi (Emaar Misr)** → `marassi.emaar.com` → **HTTP 403**. Real domain; a large
  developer's site returned a bot-block, not "doesn't exist."
- **City Centre Alexandria (Majid Al Futtaim)** → timeout. Real mall, real company.
- **Talaat Moustafa Group** → `tmg.com.eg` → domain does not exist. The company is real;
  the model guessed the wrong domain for it (the real one is different) — a narrower,
  more dangerous version of Issue 3's hallucination, because the *company* is genuine and
  a human reviewer skimming a rejected-companies list could easily assume the tool is
  broken rather than that the URL was wrong.
- **Andalusia Hospital Alexandria** → `andalusiagroup.net` → "does not belong to this
  company." The *same domain* verified successfully one stage earlier under the phrasing
  "Andalusia Group for Medical Services." The strict token-matching in `mentionsCompany()`
  (page-verifier.ts) is sensitive to which words the model uses for a branch/subsidiary —
  a real company can be rejected purely because the model phrased its name differently
  than the page does.

**Not fixed, and deliberately not fixed:**
- Spoofing a browser User-Agent to get past corporate anti-bot protection (the 403/timeout
  cases) would cross from "identify yourself honestly" into bot-evasion — the driver
  already identifies itself by name per FR-DD-06's spirit, and defeating a site's own
  bot protection is not something to build into a lead-generation tool.
- Loosening the name-matching strictness risks reintroducing the exact problem BR-05
  exists to prevent (accepting a lead that isn't verified as the real company). Precision
  over recall is the documented design intent here, not a bug — but it means the real
  false-negative rate against large, well-protected corporate sites is higher than the
  "did not load" number alone suggests, and a human reviewing a rejected list should know
  some of those really do exist.

---

## Issue 5 — "requested leads" doesn't scale search activity past a fixed ceiling

**Symptom:** MEDIUM (15 requested) made exactly 5 search calls and proposed 33 companies —
barely more activity than SMALL (5 requested, 5 calls, 20 proposed), because the driver's
per-run defaults (`maxSearchCalls: 5`, `maxResultsPerQuery: 10`) cap total search activity
regardless of how many leads are requested, unless a connector's `config` overrides them.
Simply asking for a bigger number does not, on its own, produce a meaningfully bigger test —
the real lever is the connector configuration or the targeting (geography/industries).

**Handling for the rest of this test:** rather than continuing to just raise "requested" on
the same narrow geography (which would mostly repeat Issue 5), the next stage widens
geography to all of Egypt per the original plan, and explicitly raises `maxSearchCalls`/
`maxResultsPerQuery` in the driver config so it is an honestly bigger test, not the same
5-call run with a higher number typed in.

---

---

## Issue 6 — Contactability blocks QUALIFIED for large, obviously-reachable companies

**Symptom:** At every stage so far, zero leads reached `QUALIFIED` (score > 75) despite
several scoring 73+ with a verified identity and real evidence — every one was held back
by Contactability (`assessContactability`, worth 10%): "No usable business contact channel
was found." This includes giant, obviously-reachable companies (Sodic, Emaar Misr, Ezz
Steel) that certainly publish contact info somewhere.

**Root cause:** `siteContacts()` (page-verifier.ts) only recognises explicit `tel:`,
`mailto:`, and WhatsApp links, fetched from exactly two guessed paths
(`/contact-us`, `/contact`) with no JavaScript execution. Large corporate sites commonly
render their contact page/form via JavaScript, or use a different URL slug
(`/contact-us-2`, `/ar/contact`, a dedicated subdomain), or list a phone number as plain
text rather than a `tel:` link. None of that is fetchable by a plain HTML `fetch()`.

**Not fixed:** this is a deliberate trade-off (plain-text phone numbers are explicitly
*not* trusted, per BR-05 — "could be anyone's"), and fixing it properly would mean adding
a headless-browser fetch path, which is a real scope increase, not a quick fix. Flagging it
because Contactability is only 10% of the score, so it's a drag rather than a hard gate —
but it explains why so many otherwise-strong companies (Sodic, Emaar Misr, Ezz Steel, all
73/100) sat just under the 75 QUALIFIED line. The Saudi Arabia stage produced the run's
first QUALIFIED lead (Roshn, 79) with the *same* Contactability weakness, proving it's
surmountable when the other five factors are strong enough — so this is a real but modest
drag, not a structural wall. Worth knowing before reading a low QUALIFIED count as "the
leads are bad" — most were correctly verified, well-scored REVIEW leads.

---

## Issue 7 — "Whole Egypt" stage: the model converges and stops finding new companies

**Symptom:** Overriding `maxSearchCalls: 10` had no effect — the run still stopped after 5
calls with `stoppedEarly: "the model had no new companies to propose"`. Once it has
listed the famous names it knows for a broad national query, it does not keep digging for
less-famous ones even when explicitly allowed more calls.

**What this means:** national-scale discovery via this driver will keep surfacing the same
~40-50 well-known companies (Sodic, Emaar, TMG, Orascom, EgyptAir, Vodafone, CIB, …), not a
long tail of the small-to-medium businesses that are arguably a better fit for a creative
agency's realistic client size. This is consistent with the README's own note that the
model "reaches for the names it knows best." The OSM/Maps connector is the better source
for the long tail; the AI-search connector is better suited to *validating and enriching* a
short list of known large targets than to *discovering* obscure ones at national scale.

---

## Round 3 — flow fixes before the 500-lead test

| # | Fix | Where | Addresses |
|---|---|---|---|
| F1 | `OVERFETCH` 1.4 → 2.5 | `job-runner.ts` | Jobs asked sources for far too few candidates given the 5-60% survival measured above |
| F2 | Driver defaults: 15 per call, 10 calls, 100 per run (was 10 / 5 / 50) | `qwen-search.ts` | Issue 5 |
| F3 | **Corrected my own earlier North Coast signs.** "km", "marina", bare "الساحل", "telal/تلال" and a wrong Arabic word would have let almost any hotel page pass the location check. Replaced with coast-specific names only (Marassi, Sidi Abdel Rahman, Ras El Hekma, Alamein, Hacienda Bay, …). Removed bare "الساحل" from the city regex too (it matched "الساحل الشرقي", Saudi's east coast). | `page-verifier.ts`, `osm-places.ts` | Regression introduced in round 2 |
| F4 | Arabic names + area codes for Giza, Mansoura, Tanta, Port Said, Suez, Ismailia, Hurghada, Luxor, Aswan | `page-verifier.ts` | A Mansoura site saying "المنصورة" was matched only against the English word |
| F5 | Cities listed *beside* a country now verify against the country too (a city in the *goal* still narrows, as before) | `qwen-search.ts` `targetPlaces` | 8/44 "does not mention the target location" rejects in the Whole Egypt stage |
| F6 | A many-city campaign is searched **one city per batch**, moving on when a city runs dry | `qwen-search.ts` `searchPlaces` + loop | Issue 7 (national prompt converged on the same famous names) |
| F7 | Contact pages are found from the home page's own "contact / اتصل / تواصل" links before guessing `/contact-us` | `page-verifier.ts` `linkedContactPages` | Issue 6 (Contactability) |

Tests added for F3, F4, F5, F6, F7.

**Investigated and ruled out — grounding websites in real search results.** The docs say
`enable_source` returns `search_info.search_results`. Probed live with `qwen3.8-max` in every
placement (inside `search_options`, top-level, with and without JSON mode): search ran
(`plugins.search.count: 1`) but `search_info` came back empty every time, and the answer
repeated the same wrong domain for TMG. The only defence against invented domains remains
fetching the site, which the pipeline already does.

**Model comparison (one identical Alexandria prompt, 15 requested, domains checked by DNS):**

| Model | Proposed | Domains that exist | Time |
|---|---|---|---|
| qwen3.7-plus | 15 | 10 (67%) | 12s |
| qwen3.6-plus | 15 | 9 (60%) | 12s |
| qwen3.5-plus | 15 | 8 (53%) | 11s |
| qwen3.7-max | 15 | 8 (53%) | 12s |
| qwen3.8-max (project default) | 8 | 3 (38%) | 8s |
| qwen3.8-flash | 0 | — | 2s |
| deepseek-v4-pro | 0 | — | 5s |

One sample per model — a signal, not a benchmark. A domain existing is not the same as the
company being verified.

**Free tier facts (Alibaba Cloud docs):** 1M free tokens *per model* for 90 days (Singapore
region), covering real-time inference only. **Web search has no free quota: $10 per 1,000
calls in Singapore**, whatever the model. After the free tokens run out, billing starts
automatically unless "Free Quota Only" is switched on.

---

## Round 3b — what the first 500-lead launch exposed

**Launch 1 crashed before any call:** `.env` had `JWT_SECRET=` blank (as `.env.example`
ships it), and the schema read that blank as a too-short secret rather than "unset" — the
same bug would stop `npm run dev` for anyone who copied the example as the README says.
**Fixed** in `env.ts` (blank now means unset, like every other optional there).

**Launch 2: 0 leads from the first 9 runs — stopped early.** Eight runs failed in ~5s with
"no companies matching this targeting." Diagnosis, in order:

1. *Not concurrency* — the same tasks run one at a time failed the same way.
2. *Not the prompt* — the exact captured request, replayed unchanged, answered
   `{"companies":[]}` in 3s and then 8 companies in 13s. Every variant (no JSON mode, plain
   one-line instruction, `qwen3.8-max`) flipped between empty and full the same way. Roughly
   every other call comes back instantly empty — the model skipping the search it reports
   having done.
3. *The driver read that as fact* — one empty answer plus one wider retry, and the source
   gave up with "no companies exist."

**Fixed:** a completely empty answer is asked again (up to 2 times, each a paid call inside
`maxSearchCalls`) before the search is relaxed further or a city is marked dry. An answer
that only repeats companies already seen still counts as genuinely dry.

**Correction to the model comparison above:** the DNS check measured whether a domain
*exists*, not whether the company verifies. In live runs `qwen3.7-plus` proposed 17 and 10
companies and verified **0** of both; `qwen3.8-max` verified 9 of 44 in the Whole Egypt stage.
The comparison table overstated `qwen3.7-plus`. The 500-lead test uses `qwen3.8-max`.

**The 7 unit-test failures seen once were a flaky run, not a regression:** every failing file
passes alone, and two full `npm run test:unit` reruns passed 179/179.

---

## Round 4 — the 500-lead test and the Borg El Arab model comparison

### 500 leads across Egypt (`qwen3.8-max`, 13 cities x 3 industry groups)

| Metric | Value |
|---|---|
| Unique verified leads | **58 of 500 (11.6%)** |
| Proposed → verified | 522 → 74 (14.2%); 16 duplicates across runs |
| QUALIFIED / REVIEW / LOW | 13 / 41 / 4 (avg score 71.7) |
| With a contact channel | 39 of 58 (67%) — F7 contact-page discovery working |
| Runs errored | 10 of 39 (9 repeated empty answers, 1 timeout) |
| Cost / time | 143 search calls (~$1.43) + 166k in / 82k out tokens; 14.2 min |

Rejections (428 sampled): invented domain 44%, wrong company for the website 25%, real site
blocked/unreachable 22%, wrong location 7%.

By region: Cairo 16, North Coast 15, Alexandria 9, Hurghada 7, Giza 6, Luxor 3, Port Said 1,
Aswan 1, **Borg El Arab / Mansoura / Tanta / Suez / Ismailia 0**. By group: property &
hospitality 26, F&B/retail/corporate 18, medical & education 14.

**Reading:** one pass of AI-recall discovery tops out near 60 real leads nationally. Big and
tourist cities carry it; smaller cities produce almost nothing. 500 is not reachable with
this source alone.

### Borg El Arab — model or flow?

| Model | Raw: empty answers | Flow: proposed | Flow: verified | Survival | Main rejection |
|---|---|---|---|---|---|
| deepseek-v4-pro | 2/3 | 13 | **5** | **38%** | invented domain 6 |
| qwen3.7-max | 0/3 | 44 | **6** | 14% | invented domain 22 |
| kimi-k3 | 0/3 | 55 | **6** | 11% | invented domain 29 |
| qwen3.8-max | 2/3 | 15 | 2 | 13% | invented domain 8 |
| glm-5.2 | — | — | — | — | `does not support enable_search` on this plan |

**Verdict: mainly a model problem, with one flow problem on top.**
- *Model:* every model that works filled Borg El Arab with universities, city authorities, the
  airport, national firms and invented domains ("borgelarabsteel.com", "borgpharm.com").
  None knows the local SME market. Invented domains are the largest rejection for all four.
- *Flow — fine:* the same flow verified 2-6 real companies for every working model, and its
  rejections were correct.
- *Flow — the real gap:* in the 500 test Borg El Arab got 0 because each search returned
  several empty answers in a row and the driver gave up. With a model that did answer, the
  same flow found 2-6.
- *Flow bug fixed during this test:* the driver only called the multimodal endpoint, so
  text-only models (qwen3.7-max, DeepSeek) failed with "url error". It now falls back to the
  text endpoint, and reads JSON wrapped in code fences.
- *Caveat:* the comparison verified against "Borg El Arab **or** Egypt", so some verified
  names (Daikin Egypt, Pharos University) are real Egyptian companies not proven to be in
  Borg El Arab. A Borg-only campaign should list only `Borg El Arab` as its location.
- The OpenStreetMap control could not run — both public Overpass servers were busy/timed out.

One run per model: a signal, not a benchmark.

---

## Round 5 — fixing what the first 500-lead run dropped

| # | What was lost in run 1 | Cause | Fix |
|---|---|---|---|
| F8 | A whole Cairo run, including leads it had already verified ("aborted due to timeout") | A page that stalled while its body streamed threw out of `fetchPage`, out of verification, out of the driver | `fetchPage` catches a failed body read and returns a failed check (`page did not finish loading`) |
| F9 | Every lead in a run where a later Qwen call failed | `#call` threw straight out of `discover()` | A call failure after something is verified stops the run early and keeps what it has; only a run with nothing verified throws |
| F10 | 9 small-city runs (Borg El Arab, Mansoura, Tanta, Suez, Ismailia, Aswan) | Repeated instant empty answers, retried with identical wording | After an empty answer, the retry names the place in Arabic too ("Borg El Arab, Egypt (برج العرب)") — local businesses often list themselves only in Arabic |
| F11 | Compounds named with their developer: "Marassi (Emaar Misr)", "Hacienda Bay (Palm Hills Developments)" → "does not belong" | Name check read only the part outside the brackets | A bracketed brand is accepted when the whole brand is in the site's host; qualifiers like "(Alexandria Branch)" / "(… Plant)" never count |
| F12 | Part of the 22% "blocked or unreachable" | 8s page timeout cut off slow small-business sites | 12s |
| F13 | Runs that failed stayed failed | The harness ran each task once | `test-aggressive.ts` re-runs every errored or empty run once at the end, and writes results per model |

Tests added for F8, F9, F10, F11. Driver/verifier suite 126/126, unit suite 182/182.

Next: the same 500-lead test on qwen3.7-max, kimi-k3, deepseek-v4-pro and qwen3.6-max-preview
(glm-5.2 replaced — it does not support web search on this plan).

---

## Round 6 — 500-lead test, three models compared (after round 5 fixes for kimi-k3 and deepseek-v4-pro)

Real pay-as-you-go cost: web search $0.01/call + Model Studio Singapore token list prices.
qwen3.8-max ran *before* the round 5 fixes, so part of its gap is the flow, not the model.

| | qwen3.8-max | kimi-k3 | deepseek-v4-pro |
|---|---|---|---|
| Unique leads (of 500) | 58 (11.6%) | **129 (25.8%)** | 100 (20.0%) |
| QUALIFIED / REVIEW / LOW | 13 / 41 / 4 | **26** / 93 / 10 | 14 / 78 / 8 |
| With contact | 39 (67%) | 82 (64%) | 60 (60%) |
| Proposed → survival | 522 → 14.2% | 1,235 → 13.4% | 991 → 11.0% |
| Invented domains (of rejections) | 44% | 64% | 63% |
| Runs failed | 10 | **3** | 13 (11 = answer not valid JSON) |
| Total cost | **$2.26** | $5.09 | $2.91 |
| $ / lead | $0.039 | $0.039 | **$0.029** |
| $ / QUALIFIED | **$0.17** | $0.20 | $0.21 |
| Time | 14 min | 26 min | 27 min |

By city (qwen / kimi / deepseek): Cairo 16/26/26, Giza 6/21/29, Hurghada 7/20/8,
Alexandria 9/14/10, North Coast 15/9/3, Suez 0/11/1, Borg El Arab 0/7/7, Luxor 3/8/4,
Aswan 1/5/6, Port Said 1/6/1, Tanta 0/1/2, Mansoura 0/0/2, Ismailia 0/1/1.

**Overlap:** the three models agree on very little — 17 leads found by all three, 30 by two,
176 by one. **Combined: 223 unique leads (45% of 500), 43 QUALIFIED, for $10.26 total.**
File: `scripts/all-models-leads.csv` (with a "found by" column).

**Readings**
- kimi-k3 finds the most and fails least, but its output tokens ($15/M) make it the most
  expensive; its cost per lead equals qwen3.8-max's.
- deepseek-v4-pro is cheapest per lead, but a third of its runs fail because it does not
  reliably return the JSON asked for — a flow fix (log its raw answer, parse or re-ask) would
  likely lift its count substantially.
- Running several models is the strongest lever found so far: overlap is low, so each adds
  mostly new companies.
- Still open for all models: the region column records the city search that found a lead,
  not its verified location; one `.gov` site per model passed the exclusion rules.
- Not yet run: qwen3.6-max-preview, qwen3.7-max (postponed).

---

## Round 7 — DeepSeek's "invalid JSON" failures, and the next models

**Fix F14 — a bare list is a valid answer.** Asked for `{"companies":[...]}`, deepseek-v3.2
answered a bare `[{...}]` list in a live probe; the driver threw that away as invalid JSON.
That is the most likely cause of 11 of deepseek-v4-pro's 13 failed runs in round 6.
`companiesFromAnswer()` in `qwen-search.ts` now reads a bare list, a fenced block, or an
object wrapped in prose, and throws only when there is no company list at all. Tests added.
Not yet re-measured live — deepseek-v4-pro should be re-run to confirm.

**Probe of further models (one identical Alexandria search each):**

| Model | Result |
|---|---|
| qwen3.5-397b-a17b | Works — searched, named 15, 10 domains exist |
| deepseek-v3.2 | Works — answered as a bare list (fixed by F14) |
| qwen3-max | Returned an instant empty answer (the known intermittent behaviour); needs more samples |
| qwen3.8-2.4t-a95b | Rejects `enable_thinking: false` — the driver would need to leave thinking on for it |
| glm-5.2 | Still `does not support enable_search`; Responses-API route not yet confirmed |
| ZHIPU/GLM-5.3 | Blocked: `AllocationQuota.FreeTierOnly` — the account is in Free Quota Only mode and this model's free quota is exhausted |

**Billing note:** `AllocationQuota.FreeTierOnly` means the account runs in Free Quota Only
mode. Token costs estimated earlier at list price may have been covered by free quota; models
with no free quota left are refused rather than billed.

---

## Round 8 — GLM, qwen3-max, qwen3.8-2.4t-a95b, deepseek-v4-flash

**GLM — blocked by the account, not the code.** Only `glm-5.2` supports web search, and only
through the Responses API `web_search` tool (`/compatible-mode/v1/responses`, thinking off).
Every GLM call (glm-5.2, glm-5.2-fast-preview, ZHIPU/GLM-5.3) is refused with 403
"free quota has been exhausted… disable 'use free tier only'" (request id
`801ed84f-dc51-97bc-a8a1-3429dce307e2`). glm-5.1 cannot search ("Agent capabilities are not
enabled"). Needs pay-as-you-go enabled, or a key from a billed workspace. The Responses API
returns real source links (`web_search_call.action.sources`) — worth testing once billing is on.

**qwen3-max — unusable with the SkyLens prompt.** It runs the search, then answers
`{"companies":[]}` in ~2s with 4 output tokens: 35 of 39 first-pass runs failed and 4 of 4
captured calls were empty. With a short prompt it named 6. It gives up under the strict
location/website instructions. Test stopped; not re-run.

**Fixes this round**

| # | Problem | Fix |
|---|---|---|
| F15 | qwen3.8-2.4t-a95b refuses `enable_thinking: false`; text-only models cost a wasted 400 on every call | `#call` learns per model (text endpoint / keep thinking / no JSON mode) from the first refusal and remembers it |
| F16 | A thinking model's 241s+ search ran past the 300s limit | 10-minute limit when thinking stays on |
| F17 | A timeout was reported as "no outbound network access" | Timeouts now say the model did not answer in time |
| F18 | Batches lost whole ("dropped 15, kept 0") by the format check | Alternate key names (`name`, `company_name`, `url`, `website_url`…) accepted; `null`/"" optional fields treated as unknown; the drop warning now logs the failing field and a sample |

Tests: driver/verifier 132/132, unit 182/182. deepseek-v4-flash and qwen3.8-2.4t-a95b re-launched
after F18 (the first launch was stopped because its results were measuring the bug).

---

## Round 9 — final results (testing closed)

**F19 — Node's own 300s cutoff.** qwen3.8-2.4t-a95b failed every run with
`UND_ERR_HEADERS_TIMEOUT` after ~306s: Node's built-in fetch stops waiting for response
headers at 300s whatever the AbortSignal allows. The driver now calls Qwen through undici
8.10.2 (added as a direct dependency) with a 10-minute wait; the per-call limit in `#call` is
the real limit again. The timeout message now recognises this error code too.

**Final comparison — 500-lead test across Egypt** (search $0.01/call + Singapore token prices)

| | qwen3.8-max | **kimi-k3** | deepseek-v4-pro | deepseek-v4-flash |
|---|---|---|---|---|
| Unique leads (of 500) | 58 (11.6%) | **129 (25.8%)** | 100 (20.0%) | 63 (12.6%) |
| QUALIFIED / REVIEW / LOW | 13 / 41 / 4 | **26** / 93 / 10 | 14 / 78 / 8 | 11 / 42 / 10 |
| With contact | 67% | 64% | 60% | 67% |
| Proposed → verified | 522 → 14% | 1,235 → 13% | 991 → 11% | 1,124 → 7% |
| Invented domains (of rejections) | 44% | 64% | 63% | 69% |
| Runs failed | 10 | 3 | 13 | 3 |
| Total cost | $2.26 | $5.09 | $2.91 | **$2.11** |
| $ / lead | $0.039 | $0.039 | **$0.029** | $0.034 |
| $ / QUALIFIED | **$0.17** | $0.20 | $0.21 | $0.19 |

(deepseek-v4-flash's reported 197 minutes includes ~3 hours the machine was asleep, 09:55–12:56;
its real run time was ~17 minutes. Stopped at 13:10, qwen3.8-2.4t-a95b ran 6 of 39 runs.)

**All four combined: 248 unique leads (50% of 500), 48 QUALIFIED** — 182 found by one model only,
10 by all four. Unique contribution: kimi-k3 75, deepseek-v4-pro 60, deepseek-v4-flash 25,
qwen3.8-max 22. File: `scripts/all-models-leads.csv`.

**Stopped / not usable**

| Model | Outcome |
|---|---|
| qwen3.8-2.4t-a95b | Stopped after 6 of 39 runs: 3 leads, 3 failed runs (one empty after 7.5 minutes in Cairo). Minutes per search; projected 15-25 leads. Too slow and unreliable for discovery. |
| qwen3-max | Stopped: empty `{"companies":[]}` on every call with the real prompt (35/39 runs failed). |
| glm-5.2 / GLM-5.3 | Blocked by "use free tier only" — needs pay-as-you-go. Only glm-5.2 can search, via the Responses API. |
| qwen3.7-max, qwen3.6-max-preview | Postponed, not run. |

**Recommendation carried forward:** use kimi-k3 + deepseek-v4-pro together as the default
(most leads, lowest overlap), as a per-account setting; add qwen3.8-max for maximum coverage.
Before relying on combined lists: fix the region column (records the search city, not the
company's location) and exclude government sites (`.gov.eg` got through for every model).

---

## Open items carried forward (not fixed, tracked for later)

- **Single discovery engine, no runtime fallback** (`registry.ts`): if Qwen has an outage
  or the account runs dry, there is no automatic failover to Gemini. Still true.
- ~~`OVERFETCH = 1.4` too low~~ — raised to 2.5 (F1); revisit with real campaign volume.
- **Verification requires a real, fetchable website.** Facebook/Instagram-only local
  businesses (common in F&B, beauty, and some hospitality) are structurally excluded.

---

## Stage log

| Stage | Requested | Proposed | Verified | Yield | Notes |
|---|---|---|---|---|---|
| SMALL (pre-fix) | 5 | 20 | 1 | 5% | 70% dead-website rate; surfaced Issues 1-3 above |
| SMALL (post-fix) | 5 | 20 | 3 | 60% (15% of proposals) | Dead-website rate improved 70%→60% (mitigation, not a full fix — architectural limit remains). Real, plausible leads: Sodic North Coast (developer), Andalusia Group (hospital chain), Ezz Steel (large corporate — legitimate per SkyLens's own "Corporate Companies" target vertical). None reached QUALIFIED — all held on Contactability (no public contact channel found on the site's home/contact page). |
| MEDIUM | 15 | 33 | 1 | 7% (3% of proposals) | Dead-website rate held at 64% — confirms it's a stable ceiling, not noise. Surfaced Issue 4: several real, famous companies (Emaar/Marassi, Majid Al Futtaim, TMG) false-rejected via 403/timeout/wrong-guessed-domain/name-mismatch, not because they don't exist. Also surfaced Issue 5 (below): requesting more leads didn't meaningfully raise search activity, both runs hit the same 5-call ceiling. |
| Whole Egypt | 25 | 44 | 9 | 36% (20% of proposals) | Dead-website rate improved to 43% (widest, most well-known targeting yet — model has more real knowledge to draw on). `maxSearchCalls=10` override had no effect (Issue 7 — model stopped itself after 5 calls, out of new names). Best-scoring run yet: 8 REVIEW + 1 LOW_PRIORITY, all real major companies (Sodic, Palm Hills, Emaar Misr, Cleopatra Hospitals, Ezz Steel, Andalusia Group, Orascom Construction, Elsewedy Electric). Still 0 QUALIFIED — see Issue 6 (Contactability). |
| Saudi Arabia | 25 | 29 | 5 | 20% (17% of proposals) | Dead-website rate 62%. Produced the test's **first QUALIFIED lead** (Roshn — major PIF-backed developer, 79/100) plus 4 real REVIEW leads (IMC, Myazu, KAFD, Dr. Soliman Fakeeh Hospital). Model converged after only 3 calls (even faster than Egypt) — smaller apparent "known company" set for this exact prompt/region. |
