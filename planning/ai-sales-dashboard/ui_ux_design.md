# SkyLens AI Sales Dashboard — UI/UX Design

## Design Philosophy

A calm, professional workspace for people who make sales calls. The dashboard's job is to
answer three questions fast — *how are we doing, what should I do next, and can I trust this
lead?* — and to stay out of the way while they work.

- **Clarity over decoration.** Aurora's quiet, card-based layout is kept; the SkyLens orange
  is an accent that points at what matters, never a background wash.
- **Motion that explains.** Animation shows change — numbers arriving, a job progressing, a
  lead moving stage — and is never looped or ornamental. Everything respects reduced motion.
- **Honest data.** The backend's rules become visible design: simulated leads are labelled
  (BR-05), "no answer" is not drawn as a loss (BR-08), a missing contact says *Not found*
  (BR-04), AI inferences read as inferences with their disclaimer (BRD 12), and an estimate
  based on assumptions is marked *approximate* (AC-03).
- **Both languages are first-class.** Every screen is designed in English and Arabic at once.

## Brand Tokens

Ported from the SkyLens website (`skylens-v2/src/styles/index.css`) — no invented colours.

| Token | Light | Dark | MUI mapping |
|---|---|---|---|
| Accent (SkyLens orange) | `#ec6718` | `#ec6718` | `primary.main` |
| Accent dim | `#e0791d` | `#e0791d` | `primary.light` (hover fills) |
| Accent bright | `#ff7800` | `#ff7800` | charts highlight |
| Background | `#FAFAFB` | `#000000` | `background.default` |
| Surface | `#FFFFFF` | `#0F0F14` | `background.paper` |
| Foreground | `#1A1A24` | `#FFFFFF` | `text.primary` |
| Muted | `#5A5A67` | `#C7C7CE` | `text.secondary` |
| Border | `rgba(0,0,0,0.06)` | `rgba(255,255,255,0.10)` | `divider` |

**Derived for accessibility** (not new brand colours — a darker step of the same orange):
`#ec6718` on white is about 3.2 : 1 — enough for large text, icons and chart marks, **not** for
body-size text or small button labels (WCAG AA needs 4.5 : 1). So `primary.dark` is a darker
tone of the brand orange, used for orange *text* and for filled button backgrounds with white
labels; `#ec6718` itself is used for accents, focus rings, chart series and large figures.
The exact shade is chosen in Phase 1 by contrast check, not by eye.

**Status colours** (Aurora's success / warning / error / info kept, mapped to meaning):

| Meaning | Colour |
|---|---|
| QUALIFIED · VERIFIED · WON | success (green) |
| REVIEW · PARTIALLY_VERIFIED · FOLLOW_UP · INTERESTED | warning (amber) / primary for "next action" |
| LOW_PRIORITY · NEEDS_REVIEW | neutral grey |
| LOST · NOT_INTERESTED · WRONG_FIT | error (red) |
| NO_ANSWER · COULD_NOT_REACH | info (blue) — explicitly *not* red (BR-08) |
| Simulated | amber outline badge |

**Typography**
- English: **Montserrat** (the website's available fallback; its display face "Forque" is not
  used because its web licence is unknown). Arabic: **Cairo**. Font family switches with the
  language, replacing Aurora's Plus Jakarta Sans.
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
Chip, Tabs). SkyLens components are built on them:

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
