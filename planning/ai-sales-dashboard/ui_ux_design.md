# AI Sales Intelligence *(working name)* — UI/UX Design

## Design Philosophy

A calm, professional workspace for any business's sales team. The dashboard's job is to
answer three questions fast — *how are we doing, what should I do next, and can I trust this
lead?* — and to stay out of the way while they work.

- **Clarity over decoration.** Aurora's quiet, card-based layout is kept; the primary colour
  is an accent that points at what matters, never a background wash.
- **Motion that explains.** Animation shows change — numbers arriving, a job progressing, a
  lead moving stage — and is never looped or ornamental. Everything respects reduced motion.
- **Honest data.** The backend's rules become visible design: simulated leads are labelled
  (BR-05), "no answer" is not drawn as a loss (BR-08), a missing contact says *Not found*
  (BR-04), AI inferences read as inferences with their disclaimer (BRD 12), and an estimate
  based on assumptions is marked *approximate* (AC-03).
- **Both languages are first-class.** Every screen is designed in English and Arabic at once.

## Brand Tokens

The product is for **all businesses** and its name is **not decided yet**. Until it is, the app
uses **Aurora's own palette unchanged** (from `web/src/theme/palette/colors.ts` and `index.ts`)
and a neutral working name. Everything brand-specific lives in one file,
`web/src/config/branding.ts`, so the final name, logo and primary colour are a single change:

```ts
export const branding = {
  appName: { en: 'AI Sales Intelligence', ar: 'منصة ذكاء المبيعات' }, // working name
  logo: '/assets/logo.svg',                                            // neutral placeholder
  primary: 'blue',                                                      // an Aurora palette scale
};
```

| Token | Value (Aurora) | MUI mapping |
|---|---|---|
| Primary | blue 500 `#3385F0` | `primary.main` |
| Primary light / dark | blue 400 `#589BF3` / blue 600 `#2B71CC` | `primary.light` / `primary.dark` |
| Secondary | purple 500 `#A641FA` | `secondary.main` |
| Text primary / secondary | grey 800 `#1B2124` / grey 600 `#4D595E` | `text.*` |
| Surfaces | grey 50 `#F7FAFC` → grey 300 `#C3D3DB` elevations | `background.elevation1–4` |
| Divider | grey 300 `#C3D3DB` | `divider` |

Dark mode uses Aurora's dark colour scheme as shipped.

**Accessibility:** `#3385F0` on white is about 3.6 : 1 — fine for icons, chart marks, focus
rings and large figures, **not** for body-size text (WCAG AA needs 4.5 : 1). Small blue text and
filled buttons with white labels use `primary.dark` `#2B71CC` (about 4.8 : 1). The same check is
repeated for whatever brand colour is chosen later.

**Status colours** (Aurora's success / warning / error / info kept, mapped to meaning):

| Meaning | Colour |
|---|---|
| QUALIFIED · VERIFIED · WON | success (green) |
| REVIEW · PARTIALLY_VERIFIED · FOLLOW_UP · INTERESTED | warning (amber) / primary for "next action" |
| LOW_PRIORITY · NEEDS_REVIEW | neutral grey |
| LOST · NOT_INTERESTED · WRONG_FIT | error (red) |
| NO_ANSWER · COULD_NOT_REACH | info (blue) — explicitly *not* red (BR-08) |
| Simulated | amber outline badge |

**Aurora fidelity.** Layout, spacing, radii, shadows, colours, component styling, type scale
and motion character stay **exactly as Aurora ships them**. The only addition is Cairo for
Arabic text; the brand colour and name change later through `branding.ts`.

**Typography**
- English: **Plus Jakarta Sans** — Aurora's own font, kept for fidelity. Arabic: **Cairo**
  (Plus Jakarta Sans has no Arabic glyphs). The font family switches with the language.
- Aurora's type scale is kept. Figures use tabular numerals so animated counters don't jitter.
- Numbers, scores, phone numbers and URLs stay left-to-right inside Arabic text (`dir="ltr"`
  on the value, not the row).

**Shape & elevation** — Aurora's radii and shadows kept; cards on `surface` with a 1 px border
in dark mode instead of shadows.

## Layout

- **Desktop (≥ 1200 px):** side nav 300 px (collapses to 136 px icon rail), app bar,
  content max-width 1600 px, 12-column MUI Grid with 24 px gutters.
- **Tablet (600–1199 px):** nav becomes a temporary drawer; KPI row 2 × 2.
- **Phone (< 600 px):** single column; tables switch to card lists; the lead detail becomes
  a full page instead of a drawer; primary actions stick to the bottom.
- In Arabic the whole shell mirrors: nav on the right, drawer from the right, back arrows flip.

**Dashboard composition (desktop)**

```
┌ Filters: date range · campaign · include simulated ────────────────────────────┐
├ KPI: Leads generated │ KPI: Qualified │ KPI: Contacted │ Ring: Sales-validated accuracy vs 75% ┤
├ Trend line (if /dashboard/trends approved)      │ Qualification donut                │
├ Sales outcomes bar (no-answer separate)         │ Quality rates (verification, contact, decision maker) │
├ Learning ladder: signals → emerging → strong → confirmed · pending review          │
├ Follow-ups due (list)                            │ AI usage & budget (admin only)      │
└────────────────────────────────────────────────────────────────────────────────────┘
```

## Component Patterns

Aurora primitives are reused (`Paper` cards, `IconifyIcon`, `ReactEchart`, Data Grid, Drawer,
Chip, Tabs). Product components are built on them:

| Component | Purpose |
|---|---|
| `KpiCard` | Title, icon avatar, animated value (`CountUp`), caption with comparison or target |
| `AccuracyRing` | ECharts gauge for Sales-Validated Lead Accuracy vs the 75 % target; shows *No reviewed leads yet* instead of 0 % when the value is `null` |
| `StatusChip` | One place that maps qualification / verification / sales state / outcome → colour, icon and AR/EN label |
| `ScoreRing` | 0–100 lead score with the six-factor breakdown on hover/tap (AC-07) |
| `ScoreBreakdown` | Bar list of the six weighted factors with each factor's reason |
| `EvidenceList` | Claim, source link, date, confidence; source links open in a new tab |
| `ContactList` | Email / phone with copy buttons; "Not found" state for missing contacts (BR-04) |
| `JobProgress` | Stage stepper (QUEUED → … → DONE), X/Y ready, ETA (or *measuring…* while `null`), stop / retry |
| `CopilotPanel` | Opening, discovery questions, pain points, objections — each with its reason — plus the disclaimer and a *cached* hint |
| `FeedbackSheet` | One question at a time, progress dots, skip; never more than five |
| `LearningLadder` | Horizontal stepper of pattern stages with counts |
| `SimulationBanner` | Site-wide amber notice when simulated AI is active |
| `LoadingState` / `ErrorState` / `EmptyState` | Skeletons matching each card's shape; error with retry and request id; empty with the next useful action |

### Module patterns

| Component | Purpose | Detail |
|---|---|---|
| `ManagerGrid` | Ads-Manager-style Data Grid: level tabs (groups / campaigns / runs), column presets, on/off toggles, bulk bar, totals row | [campaign_manager.md](campaign_manager.md) |
| `DeliveryCell` | One plain-language delivery state with a status dot (*Running · 42/100*, *Group budget reached*) | [campaign_manager.md](campaign_manager.md) |
| `SideEditor` | Right-hand drawer with grouped sections, draft changes, *Publish* | [campaign_manager.md](campaign_manager.md) |
| `CreateFlow` | Full-height drawer stepper: group → campaigns → review → publish | [campaign_manager.md](campaign_manager.md) |
| `AccuracyBar` | 0–100 track, 75 % target marker, band colour, ghost of the previous value, delta chip, confidence label | [target_groups_accuracy.md](target_groups_accuracy.md) |
| `AccuracyHistory` | Per-campaign bars + cumulative line + version markers | [target_groups_accuracy.md](target_groups_accuracy.md) |
| `SuggestionCard` | Proposed group change, evidence count, Accept / Dismiss | [target_groups_accuracy.md](target_groups_accuracy.md) |
| `QuestionCard` | One setup question, *why we ask*, chips / input, Back · Skip · Continue | [smart_setup.md](smart_setup.md) |
| `ProfilePreview` | Live business profile filling in beside the questions | [smart_setup.md](smart_setup.md) |
| `CompletenessBar` | Setup progress by required knowledge, not question count | [smart_setup.md](smart_setup.md) |
| `WalletStatus` | App-bar chip: balance with ok / low / empty state; admins get the amount | [billing.md](billing.md) |
| `SpendBreakdown` | Estimate vs every cap, hold amount, before Generate | [billing.md](billing.md) |
| `DiscoveryPlanBadge` | *Warm-up* / *Quality* plan on groups, campaign rows and runs | [model_routing.md](model_routing.md) |
| `PlanChecklist` | Progress toward the Quality plan: verified leads, reviewed leads, accuracy, average score | [model_routing.md](model_routing.md) |
| `PlatformOverview` | Staff-only: provider balance, spend by model, margin, reconciliation, key health | [platform_account.md](platform_account.md) |

**Every data surface has four states:** skeleton while loading, a readable error with *Retry*
(and the `requestId` in small print for support), an empty state that says what to do next,
and the content.

## Motion

Built on GSAP (already in Aurora) and ECharts' own animation. Durations are short and eased.

| Moment | Motion | Timing |
|---|---|---|
| Route enter | Cards fade up 12 px, staggered | 0.35 s, stagger 0.05 s, `power2.out` |
| KPI values | Count up from 0 (or previous value) | 0.8 s, `power1.out` |
| Charts | ECharts initial draw; value updates tween | 700 ms / 400 ms |
| Accuracy ring | Sweep to value | 0.9 s |
| Job progress | Progress bar and "X / Y ready" tween on each poll; stage step pulses once on change | 0.4 s |
| New lead arrives in a running job | Row slides in, brief accent highlight fades | 0.5 s |
| Drawer / dialog | MUI default transitions | — |
| Hover | Card lift 2 px + shadow step | 0.15 s |
| Setup question change | Card slides out / next slides in (mirrored in Arabic) | 0.3 s, `power2.inOut` |
| Profile panel update | New chip fades in with a brief accent highlight | 0.4 s |
| Accuracy bar change | Fill sweeps from the ghost value to the new one; delta chip pops in | 0.6 s |
| Toggle on/off in the manager | Switch, then the delivery cell cross-fades | 0.2 s |
| Wallet balance after a run | Count to the new balance | 0.6 s |

`prefers-reduced-motion: reduce` → no stagger, no count-up (final value shown), charts render
without animation, progress updates without tweening.

## Bilingual / RTL

- Language toggle in the app bar and on the sign-in page; the account's language is adopted
  on sign-in until the user picks (BRD 7.2), and the choice persists.
- `<html lang dir>` is set at the root; MUI `theme.direction` follows; an Emotion cache with
  `stylis-plugin-rtl` mirrors every style automatically. Components use logical properties
  only (`marginInlineStart`, `textAlign: 'start'`).
- Directional icons (arrows, chevrons, "back") flip; brand logo, charts' data and media do not.
- ECharts in RTL: category axes run right-to-left, legends and tooltips align to the start
  side, numbers stay LTR.
- Dates and numbers formatted with `Intl` per locale; Western digits kept in both languages
  for scores, phone numbers and money so values are copy-paste safe.
- Error messages use the API's `messageAr` in Arabic.
- The translation dictionary is ported from `src/i18n.jsx` (English strings as keys, so a
  missing Arabic entry falls back to readable English). A test fails the build when a screen
  renders an untranslated key in Arabic.

## Accessibility

- WCAG 2.2 AA: text contrast ≥ 4.5 : 1 (see the accent rule above), focus rings visible in
  both modes, touch targets ≥ 44 px on phone.
- Full keyboard use: nav, tables (Data Grid keyboard model), drawers trap and restore focus,
  feedback sheet reachable without a mouse.
- Charts have a text summary and an accessible data table alternative.
- Status is never colour-only: every `StatusChip` has an icon and a label.
- Live regions announce job progress changes and "lead added" politely, not every poll.
- Motion respects `prefers-reduced-motion`.
