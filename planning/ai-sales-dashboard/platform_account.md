# Platform Account — one provider key, a main wallet, account wallets

The platform owns the AI provider account and its key. Every customer account's AI work runs
through it; the platform pays the provider from a **main wallet** and charges each customer
account from its **own wallet**. Customers never see or supply an AI key.

## Money and key flow

```mermaid
flowchart LR
  subgraph Platform
    K[Main provider key<br/>server-side only]
    MW[Main wallet<br/>provider funding · allocations · margin]
  end
  P[(AI provider<br/>Alibaba Model Studio)]
  subgraph Accounts
    W1[Account A wallet]
    W2[Account B wallet]
  end
  MW -- funds the provider balance --> P
  MW -- allocates credit --> W1
  MW -- allocates credit --> W2
  W1 -- runs use --> K
  W2 -- runs use --> K
  K -- calls, billed to platform --> P
  W1 -- charged price per run --> MW
  W2 -- charged price per run --> MW
```

1. The platform adds money to the **provider account** (paid from the main wallet).
2. Each account's runs call the provider with the **main key**; every call is logged with the
   account's `companyId` (the backend already does this in `ai_usage_logs`).
3. The run's **provider cost** is recorded against the main wallet; the run's **customer price**
   is charged to the account wallet ([billing.md](billing.md)).
4. **Margin** = price charged − provider cost, per run, per account, per day.
5. Accounts get balance either by an **allocation from the main wallet** (test mode, pilots,
   managed accounts) or later by **topping up** themselves.

## The main key

- Held only in the server environment (later a secret manager). Never sent to the browser,
  never stored in the database, never logged — the logger already redacts secrets.
- One key for all accounts today (`QWEN_API_KEY`). The platform account supports **several
  keys** later — one per provider workspace — for rate limits and failover.
- **Rotation:** add the new key, switch, revoke the old one; runs in progress finish on the key
  they started with.
- Customers cannot bring their own key (out of scope).

> [!IMPORTANT]
> **User Review Required — before any real customer runs:** the provider account is in
> **Free Quota Only** mode today. That mode is why every GLM model was refused, and it will
> refuse any model whose free quota runs out mid-campaign. **Recommendation:** switch the main
> account to pay-as-you-go with a **provider-side spending alert**, and rely on the platform's
> own caps below for protection.

## Protection on a shared key

One key shared by every account means one account must not be able to starve or bankrupt the others.

| Guard | Default | Enforced |
|---|---|---|
| Platform daily spend cap (kill switch) | Set by staff | Before every provider call; stops new runs platform-wide |
| Provider balance low alert | Staff threshold | Checked hourly and after each run |
| Per-account concurrency | 2 running jobs | Job start |
| Per-account daily provider spend | From the account's plan | Job start and stage boundaries |
| Fair queue | Round-robin across accounts | The job runner picks the next candidate batch per account in turn |
| Provider 429 / rate limit | Exponential backoff, then pause the source | Driver |

## Reconciliation

The provider's bill must match what the platform recorded:

- **Daily:** sum of provider cost in `ai_usage_logs` per model vs the provider's usage for the same day.
- **Monthly:** the same against the provider invoice; the result is stored and shown to staff.
- A variance above **2 %** raises an alert (usual causes: a model price change not yet in the
  price book, calls made outside the platform with the same key).

## Main wallet ledger

Separate from the account ledgers, append-only, the same rules (never edited, balance is the sum).

| Entry | When |
|---|---|
| `PROVIDER_FUNDING` | Money added to the provider account |
| `PROVIDER_COST` | Daily roll-up of provider cost across all accounts (per model) |
| `ALLOCATION_OUT` | Credit allocated to an account wallet (mirrors the account's `TRIAL_CREDIT` / `ADJUSTMENT`) |
| `ACCOUNT_REVENUE` | Daily roll-up of customer charges |
| `TOP_UP_RECEIVED` | Customer top-ups (payments phase) |
| `REFUND_OUT` | Money returned to a customer |
| `RECONCILIATION_ADJUSTMENT` | Correction after reconciliation, with a note |

## Platform screens (staff only)

| Screen | Contents |
|---|---|
| Platform overview | Provider balance, spend today / this month by model, revenue, margin, daily cap usage, alerts |
| Accounts | Every account: wallet balance, spend, margin, discovery plans, status · allocate credit |
| Main wallet | Main ledger, filters, export |
| Provider & keys | Provider accounts and key health (error rate, 429s, latency) — keys shown masked |
| Routing | Plan → model mapping and switch thresholds ([model_routing.md](model_routing.md)) |
| Price books | Versions, provider cost vs customer price per model ([billing.md](billing.md)) |
| Reconciliation | Daily and monthly results, variances |

## Data model

```prisma
enum PlatformLedgerType {
  PROVIDER_FUNDING PROVIDER_COST ALLOCATION_OUT ACCOUNT_REVENUE
  TOP_UP_RECEIVED REFUND_OUT RECONCILIATION_ADJUSTMENT
}

model ProviderAccount {
  id           String   @id @default(uuid(7)) @map("provider_account_id")
  provider     String   @db.VarChar(40)        // e.g. alibaba-model-studio
  region       String   @db.VarChar(40)        // e.g. ap-southeast-1
  keyEnvName   String   @map("key_env_name") @db.VarChar(80)   // the env var holding the key — never the key
  status       String   @db.VarChar(20)        // ACTIVE | PAUSED | RETIRED
  dailySpendCap Decimal? @map("daily_spend_cap") @db.Decimal(12, 2)
  createdAt    DateTime @default(now()) @map("created_at")
  @@map("provider_accounts")
}

model PlatformLedgerEntry {
  id                String             @id @default(uuid(7)) @map("platform_ledger_entry_id")
  type              PlatformLedgerType
  amount            Decimal            @db.Decimal(14, 6)   // signed
  balanceAfter      Decimal            @map("balance_after") @db.Decimal(14, 6)
  providerAccountId String?            @map("provider_account_id")
  companyId         String?            @map("company_id")
  periodDate        DateTime?          @map("period_date") @db.Date
  note              String?            @db.Text
  createdByUserId   String?            @map("created_by_user_id")
  createdAt         DateTime           @default(now()) @map("created_at")
  @@index([type, createdAt])
  @@map("platform_ledger_entries")
}

model ReconciliationRun {
  id                String   @id @default(uuid(7)) @map("reconciliation_run_id")
  providerAccountId String   @map("provider_account_id")
  periodStart       DateTime @map("period_start") @db.Date
  periodEnd         DateTime @map("period_end") @db.Date
  recordedCost      Decimal  @map("recorded_cost") @db.Decimal(14, 6)
  providerCost      Decimal  @map("provider_cost") @db.Decimal(14, 6)
  variancePct       Float    @map("variance_pct")
  status            String   @db.VarChar(20)    // OK | ALERT
  createdAt         DateTime @default(now()) @map("created_at")
  @@map("reconciliation_runs")
}
```

## API (platform staff only — `PLATFORM_ADMIN`)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/platform/overview` | Balance, spend, revenue, margin, alerts |
| `GET` | `/platform/accounts` | All accounts with wallet and spend |
| `POST` | `/platform/accounts/:companyId/credits` | Allocate credit from the main wallet |
| `GET` / `POST` | `/platform/ledger` | Main ledger / record provider funding or adjustment |
| `GET` / `POST` / `PATCH` | `/platform/provider-accounts` | Provider accounts, caps, status |
| `GET` / `POST` | `/platform/reconciliations` | Results / run for a period |
| `GET` / `PATCH` | `/platform/limits` | Platform daily cap, per-account concurrency and daily limits |
