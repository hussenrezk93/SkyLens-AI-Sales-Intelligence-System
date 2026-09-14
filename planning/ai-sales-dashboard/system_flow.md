# AI Sales Intelligence *(working name)* — System Flow

How the screens, the two roles and the `/api/v1` backend interact. Every rule referenced
(BR-xx, FR-xx, AC-xx) is already enforced by the backend; the UI makes it visible.

## Actors

| Actor | Can | Cannot |
|---|---|---|
| **Admin** | Everything a Sales user can, plus: edit company & brain, manage services, users and connectors, full budget view and limits, accept / ignore / revert learning insights | Edit a lead's score (no role can — BR-02) |
| **Sales** | View dashboard, brain, services; create/edit campaigns; generate leads; work leads; record outcomes; answer feedback; view learning; see a limited budget summary | Anything listed as admin-only above |

The UI hides what a role cannot do (nav items, buttons, tabs) using the `permissions` list
from `/auth/login` and `/auth/me` — never by guessing from `role`.

## 1. Session

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web app
  participant A as API
  U->>W: email + password
  W->>A: POST /auth/login
  A-->>W: user (permissions, language) + token pair
  W->>W: store session · adopt account language · build nav from permissions
  loop every request
    W->>A: request with Bearer access token
    alt 401 UNAUTHENTICATED (access token expired, 15 min)
      W->>A: POST /auth/refresh (one shared refresh for all waiting requests)
      A-->>W: new token pair (old refresh token now spent)
      W->>A: retry original request
    end
  end
  alt refresh fails
    W->>W: clear session → sign-in page with a friendly message
  end
  U->>W: Sign out
  W->>A: POST /auth/logout
  W->>W: clear session
```

**Rule the client must keep:** refresh tokens rotate on every use and a spent one revokes all
sessions, so concurrent 401s must share a single refresh — ported as-is from `src/api.js`.

## 2. Company setup (Admin, once — AC-01)

```mermaid
flowchart LR
  A[Company profile<br/>PATCH /company] --> B[Company Brain<br/>PUT /company/brain]
  B --> C[AI structuring<br/>POST /company/brain/structure]
  C --> D[Services<br/>POST /services]
  D --> E[Budget limits<br/>PUT /budget]
  E --> F[Connectors<br/>POST /connectors]
  F --> G{GET /company/readiness}
  G -- ready --> H[Campaigns unlocked]
  G -- missing items --> I[Checklist shows what is missing]
```

The Brain screen shows the user's own input and the AI-derived `structured` output side by
side and visually separate — structuring never overwrites what the user typed (FR-CB-05).

## 3. Campaign → generation (Admin or Sales)

```mermaid
flowchart TD
  A[Create campaign<br/>POST /campaigns] --> B[Estimate<br/>GET /campaigns/:id/estimate]
  B --> C{budget.allowed?}
  C -- no --> D[Show BUDGET_EXCEEDED reason<br/>and both ceilings — Generate disabled]
  C -- yes --> E[User presses Generate<br/>POST /campaigns/:id/generate + idempotencyKey]
  E -->|202 job| F[Job screen polls GET /jobs/:jobId]
  F --> G{status}
  G -- RUNNING --> H[Stepper · X/Y ready · ETA<br/>new leads appear in the list as they finish]
  H --> F
  G -- COMPLETED --> I[Done · open leads]
  G -- PARTIAL --> J[Shortfall reason shown<br/>Retry remaining: POST /jobs/:id/retry]
  G -- FAILED --> K[Error message from the job · source runs link]
  H -. Stop .-> L[POST /jobs/:id/stop → PARTIAL]
```

- The estimate shows `rate.basis` — *approximate* while it is an assumption, *learned* once it
  is measured (AC-03).
- A double-clicked Generate returns the same job (idempotency key); a second press while one
  runs is refused with CONFLICT and the UI links to the running job instead.
- Polling: every 3 s while the job screen is visible, paused when the tab is hidden, stopped at
  a terminal status. `estimatedSecondsRemaining: null` renders as *measuring…*, not a number.
- Campaigns become read-only after their first lead (the API refuses edits); the UI shows why.

## 4. Working a lead (Sales)

```mermaid
flowchart TD
  A[Lead list<br/>GET /leads or /campaigns/:id/leads] --> B[Lead detail<br/>GET /leads/:id]
  B --> C[Score, why this lead, evidence,<br/>contacts, history, previous contact]
  B --> D[Copilot<br/>POST /leads/:id/copilot]
  B --> E[Move sales state or add note<br/>PATCH /leads/:id]
  B --> F[Record outcome<br/>POST /leads/:id/outcomes]
  F --> G{outcome}
  G -- FOLLOW_UP --> H[Requires a future date — AC-10]
  G -- NO_ANSWER / COULD_NOT_REACH --> I[State → CONTACT_ATTEMPTED, never a loss — BR-08]
  F --> J[Feedback session created PENDING]
  J --> K[User opens it: POST /feedback/:id/start]
  K --> L[One question at a time<br/>POST /feedback/:id/answer]
  L --> M{finished?}
  M -- no, ≤ 5 questions --> L
  M -- yes --> N[Classification shown · learning signal emitted]
  K -. Skip .-> O[POST /feedback/:id/skip — outcome kept, no signal]
```

- The copilot answer is cached a week; *Regenerate* (`?refresh=true`) is a deliberate action
  because it costs money. Its disclaimer is always shown.
- No score field exists in the UI; scores are read-only everywhere (BR-02).

## 5. Learning (everyone reads, Admin decides — AC-13)

```mermaid
flowchart LR
  S[Feedback signals] --> E[Emerging pattern] --> T[Strong pattern] --> C[Confirmed insight]
  C --> D{Admin}
  D -- Accept --> R[Active rule: applies to the next generation run]
  D -- Ignore --> X[Closed]
  R -- Revert --> C
```

Only a confirmed insight can be accepted; the Accept button is disabled earlier with the
missing evidence shown. The dashboard's learning ladder links here.

## 6. Dashboard data

```mermaid
flowchart LR
  F[Filters: from · to · campaign · include simulated] --> D[GET /dashboard]
  F --> Acc[GET /dashboard/accuracy]
  F --> T[GET /dashboard/trends — proposed]
  D --> K[KPI cards · charts · learning ladder]
  D -- aiUsage null for Sales --> H[AI usage card hidden]
  Acc --> R[Accuracy ring with numerator / denominator]
  FU[GET /follow-ups?withinDays=7] --> L[Follow-ups due list]
```

Simulated leads are excluded by default and the page states which way numbers were computed
(`range.includesSimulated`).

## 7. Smart Setup (new account)

```mermaid
flowchart TD
  A[Sign in — account has no brain] --> B[/setup — base form/]
  B --> C[POST /setup/sessions]
  C --> D[Question card + live profile panel]
  D --> E[POST /setup/sessions/:id/answer]
  E --> F{required knowledge ≥ 0.7<br/>and ≥ 6 questions?}
  F -- no, < 15 questions --> D
  F -- yes, or user finishes --> G[POST /setup/sessions/:id/finish]
  G --> H[Review: brief + editable profile + suggested target groups]
  H --> I[POST /setup/sessions/:id/apply]
  I --> J[Brain · services · target groups v1 saved → Dashboard]
  E -. model fails twice .-> K[Next question from the built-in bank]
  K --> D
```

Detail: [smart_setup.md](smart_setup.md).

## 8. Campaign group run with money

```mermaid
flowchart TD
  A[Create flow: group → campaigns → review] --> B[Publish — campaigns Ready]
  B --> C[Generate one, or Run all ready]
  C --> D{wallet · account limit · group cap · campaign cap}
  D -- short --> E[402 BUDGET_EXCEEDED — names the layer]
  D -- clear --> F[HOLD estimate × 1.2 → job starts]
  F --> G[Live run: stages, leads arrive]
  G --> H{actual cost reaching the hold?}
  H -- yes --> I[Stop at stage boundary → Partial · add funds · retry remaining]
  H -- no --> J[Completed]
  I --> K[CHARGE capped price + HOLD_RELEASE]
  J --> K
```

Detail: [campaign_manager.md](campaign_manager.md), [billing.md](billing.md).

## 9. Findings → target group accuracy → refinement

```mermaid
flowchart LR
  O[Outcome recorded on a lead] --> E[Accuracy event for the lead's<br/>target group, version and campaign]
  E --> B[Accuracy bar moves · delta · history]
  O --> S[Learning signals scoped to the group]
  R[Run rejections · wrong-fit reasons] --> S
  S --> G[Suggestion with evidence]
  G -- Accept --> V[New group version]
  V --> N[New / duplicated campaigns use it]
  N --> O
  G -- Dismiss --> X[Not proposed again for this evidence]
```

Detail: [target_groups_accuracy.md](target_groups_accuracy.md).

## Error handling (all flows)

| API `code` | What the user sees |
|---|---|
| `VALIDATION_FAILED` | Field-level messages from `details`, in the current language |
| `UNAUTHENTICATED` | Silent refresh; if that fails, back to sign-in with *Your session ended* |
| `FORBIDDEN` | The action was hidden already; if reached anyway, *You don't have access to this* |
| `NOT_FOUND` | *This item doesn't exist or isn't available to you* (cross-tenant is deliberately a 404) |
| `CONFLICT` / `UNPROCESSABLE` | The API's `message` / `messageAr`, with the next step |
| `BUDGET_EXCEEDED` | Which layer stopped it (wallet, account limit, group cap, campaign cap), the estimate and the headroom; admins get a link to Billing, sales users *ask your admin* |
| `RATE_LIMITED` | *Too many attempts — try again shortly* |
| `UPSTREAM_UNAVAILABLE` / `INTERNAL_ERROR` | *Something went wrong on our side* + Retry + request id |
