# Billing — Pay As You Go

> **Build order:** the wallet, ledger, price book and all billing screens are built **now in
> test mode** (credits granted by hand), so the real environment can be tested end to end.
> A real payment provider is connected **after testing finishes**.

## Principles

- **No subscription.** Accounts pay for what they use, like Qwen Cloud's pay-as-you-go.
- **Prices come from real costs.** Every AI call already records its token and search cost in
  `ai_usage_logs`; customer prices are built on those numbers plus margin.
- **Never negative.** Work is reserved (a *hold*) before it starts and settled after.
- **Traceable.** Every charge links to the runs and usage rows that caused it.

## Our cost base

Alibaba Cloud Model Studio, Singapore region, list prices checked 2026-09-14 (recheck before launch):

| Item | Price |
|---|---|
| Web search | $10 per 1,000 calls |
| qwen3.8-max | $2 input / $6 output per M tokens |
| kimi-k3 | $3 / $15 |
| deepseek-v4-pro | $2.40 / $4.80 |
| deepseek-v4-flash | $0.20 / $0.40 |
| qwen3.8-flash | $0.15 / $0.47 |
| Page fetching & verification | Our server cost only |

**Measured in the 500-lead tests** (`scripts/TEST-FINDINGS.md`): **$0.029–0.039 per verified
lead** and **$0.17–0.21 per qualified lead**. Search was the majority of cost for every model
except kimi-k3, and 44–69 % of rejected proposals were invented domains — waste the customer
should not pay for.

## Pricing model

> [!IMPORTANT]
> **User Review Required — how customers are charged.**
>
> | Option | How | For the customer | For the platform |
> |---|---|---|---|
> | A · Metered | Provider cost × multiplier, line by line | Transparent, unpredictable | Simple, no risk |
> | B · Per result | Fixed price per verified / qualified lead | Predictable | Carries the waste risk |
> | **C · Metered with a per-lead cap** | Like A, but a run never costs more than *X* per verified lead | Transparent *and* protected | Small, bounded risk |
>
> **Recommendation: C.** It is Qwen-style pay-as-you-go, with improvements that make it fairer
> than raw provider billing:
> - failed provider calls (errors, timeouts) are never charged;
> - a run's charge is capped at a maximum price per verified lead, so invented domains and
>   blocked sites don't cost the customer;
> - Smart Setup is free;
> - an estimate and a hold before every run, with the unused hold released;
> - a trial credit for new accounts.
>
> Also yours to decide: **the multiplier**, **the per-lead cap**, and **the trial credit amount**.

**Worked example (option C, 3× multiplier, $0.15 cap per verified lead):** the kimi-k3 test run
cost us $5.09 for 129 verified leads. Customer price 3 × $5.09 = $15.27 = $0.118 per lead — under
the cap, so charged in full. A run where most proposals are invented domains might cost us
$3.00 for 10 leads: 3× would be $9.00, but the cap limits the charge to 10 × $0.15 = $1.50.

## Price book

A versioned table only platform staff can edit: multiplier per operation type, token prices per
model (with the date they were checked), search call price, per-lead cap, currency, effective
date. Every charge stores the price book version it used, so old invoices never change when
prices do.

## Wallet and ledger

- **Two levels.** The platform's **main wallet** pays the AI provider through one main key and
  allocates credit; each customer account has its **own wallet** that runs are charged to.
  This document covers account wallets; the main wallet, the shared key and reconciliation are in
  [platform_account.md](platform_account.md).
- **Wallet** per account: balance, currency, low-balance threshold.
- **Ledger** — append-only; the balance is always the sum of its entries, and the cached
  balance is updated in the same database transaction.

| Entry | When |
|---|---|
| `TRIAL_CREDIT` / `ADJUSTMENT` | Test credits, goodwill, corrections (staff, with a note) |
| `TOP_UP` | Customer adds funds (after payments are connected) |
| `HOLD` | Before a run — the estimate × 1.2 |
| `CHARGE` | Run settled — the customer price, capped |
| `HOLD_RELEASE` | Unused part of a hold returned |
| `REFUND` | Money returned to the customer |

## Money flow for a run

```mermaid
sequenceDiagram
  participant U as User
  participant A as API
  participant L as Ledger
  participant J as Job runner
  U->>A: Generate
  A->>A: estimate · check wallet available, account limit, group cap, campaign cap
  alt any layer short
    A-->>U: 402 BUDGET_EXCEEDED with the layer and the amounts
  else all clear
    A->>L: HOLD (estimate × 1.2)
    A->>J: start job
    J->>J: record usage per call (tokens, search)
    J->>A: before each stage — would actual cost pass the hold?
    alt yes
      J-->>A: stop at stage boundary → PARTIAL ("add funds to continue")
    end
    J->>L: CHARGE (customer price, capped) + HOLD_RELEASE (the rest)
  end
```

A run stopped by its hold uses the existing Partial state and **Retry remaining** — finished
leads are never paid for twice.

## Test mode (now)

- Platform staff grant credits (allocated from the main wallet, [platform_account.md](platform_account.md)) (`TRIAL_CREDIT` / `ADJUSTMENT`) — no payment provider.
- Every billing screen works, and test entries are labelled **Test**.
- Staff see **provider cost beside customer price** on every run, to tune the multiplier and
  cap from real usage. Customers never see provider cost.

## Real payments (after testing)

> [!IMPORTANT]
> **User Review Required before this phase starts:**
> - **Payment provider** — candidates to evaluate for Egypt and Saudi Arabia include Paymob,
>   Moyasar, HyperPay and Stripe; confirm each supports your legal entity, the currencies you
>   want, and payouts to your bank.
> - **Charge currency** — USD (our cost currency) or local EGP / SAR.
> - **Tax and e-invoicing** — VAT and electronic invoicing obligations in Egypt and Saudi Arabia
>   apply to software sold there; confirm the requirements with an accountant before charging.
> - **Minimum top-up, refund policy, receipts vs tax invoices.**

Top-ups use the provider's hosted checkout; the provider's webhook creates the `TOP_UP` entry,
idempotent on the provider's payment id. **Card data never touches our servers.**

## Screens

| Screen | Contents |
|---|---|
| Billing overview | Available balance · active holds · spend this month · low-balance alert · *Add funds* |
| Transactions | Ledger grid: date, type, amount, balance after, run/campaign link · filters · CSV export |
| Usage & costs | Spend by campaign group → campaign → run, and by operation (search, AI, verification) |
| Invoices & receipts | Monthly statement PDFs (payments phase) |
| Spending limits | Account monthly limit and hard cap (existing Budget) and group caps |
| Price list | Current customer prices, readable by all account users |

## Permissions

| Action | Who |
|---|---|
| See balance status (ok / low / empty) | Everyone in the account |
| Billing screens, usage, transactions | `billing:view` (admin) |
| Spending limits, add funds | `billing:manage` (admin) |
| Price book, credits, provider cost | **Platform staff** — new platform-level role |

> [!IMPORTANT]
> **User Review Required — a platform staff role.** Today every user belongs to one company;
> there is no platform-staff level above accounts. Billing needs one (price book, credits,
> refunds). **Recommendation:** a separate `PLATFORM_ADMIN` role, created only by the bootstrap
> script, with its own small section of the app.

## Data model

```prisma
enum LedgerEntryType { TRIAL_CREDIT ADJUSTMENT TOP_UP HOLD HOLD_RELEASE CHARGE REFUND }

model Wallet {
  id                  String   @id @default(uuid(7)) @map("wallet_id")
  companyId           String   @unique @map("company_id")
  balance             Decimal  @default(0) @db.Decimal(14, 6)
  currency            String   @default("USD") @db.VarChar(3)
  lowBalanceThreshold Decimal  @default(5) @map("low_balance_threshold") @db.Decimal(12, 2)
  updatedAt           DateTime @updatedAt @map("updated_at")
  @@map("wallets")
}

model LedgerEntry {
  id               String          @id @default(uuid(7)) @map("ledger_entry_id")
  companyId        String          @map("company_id")
  type             LedgerEntryType
  amount           Decimal         @db.Decimal(14, 6)   // signed
  balanceAfter     Decimal         @map("balance_after") @db.Decimal(14, 6)
  jobId            String?         @map("job_id")
  campaignId       String?         @map("campaign_id")
  priceBookVersion Int?            @map("price_book_version")
  providerCost     Decimal?        @map("provider_cost") @db.Decimal(14, 6)   // staff only
  externalRef      String?         @unique @map("external_ref")               // provider payment id
  isTest           Boolean         @default(false) @map("is_test")
  note             String?         @db.Text
  createdByUserId  String?         @map("created_by_user_id")
  createdAt        DateTime        @default(now()) @map("created_at")
  @@index([companyId, createdAt])
  @@map("ledger_entries")
}

model PriceBook {
  version        Int      @id
  currency       String   @default("USD") @db.VarChar(3)
  multiplier     Json     // per AiOperationType
  modelPrices    Json     @map("model_prices_json")   // { model: { input, output, checkedAt } }
  searchCallCost Decimal  @map("search_call_cost") @db.Decimal(10, 6)
  perLeadCap     Decimal? @map("per_lead_cap") @db.Decimal(10, 4)
  effectiveFrom  DateTime @map("effective_from")
  createdAt      DateTime @default(now()) @map("created_at")
  @@map("price_books")
}

// AiUsageLog gains customerPrice and priceBookVersion.
```

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/billing/wallet` | Balance, holds, status |
| `GET` | `/billing/transactions` | Ledger, paginated and filterable |
| `GET` | `/billing/usage?level=group\|campaign\|run` | Spend breakdown |
| `GET` | `/billing/prices` | Current customer price list |
| `POST` | `/platform/accounts/:companyId/credits` | Staff: grant credit (test mode) |
| `GET` / `POST` | `/platform/price-books` | Staff: view / publish a new version |
| `POST` | `/billing/top-ups` · `/billing/webhooks/:provider` | Payments phase |
