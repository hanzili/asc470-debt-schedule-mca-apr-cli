# asc470-debt-schedule-mca-apr-cli

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-28%20passing-brightgreen.svg)](test/engine.test.mjs)

A zero-dependency, 100% offline Node.js CLI & ESM library (`asc470-debt` / `debtschedule`) for CFOs, controllers, accounting firms, and corporate borrowers managing **GAAP Multi-Loan Debt Schedules**, **ASC 470-10-50-1 5-Year Maturity Footnotes**, **ASC 470-10-45-1 Covenant Breach CPLTD Acceleration**, **ASC 835-30 Unamortized Debt Issuance Cost Amortization**, **`Actual/360` vs. `Actual/365` Accrued Interest**, **Balanced QBO / Xero / NetSuite Adjusting Journal Entries**, and **MCA (Merchant Cash Advance) Factor-Rate True-APR IRR Analysis** — with **zero loan agreements, balances, or client financials ever leaving your machine**:

1. **Master Multi-Loan Rollforward (`rollforward`):** Exact integer-cent rollforward (`Beg + Draws − Principal Paid = Ending`, verified to **`$0.00`**) across **Fixed-Rate Term Loans**, **SOFR / Prime Floating Loans (+ rate floor)**, **Interest-Only + Balloon Notes**, **Equipment Financing Notes**, **SBA EIDL 3.75% 30-Yr Loans (deferred COVID interest paid before principal)**, **Revolving Lines of Credit (LOC)**, and **MCA / Factor-Rate Advances**, with `Actual/360` vs. `Actual/365` daily accrued interest and **ASC 835-30** contra-liability debt issuance cost amortization.
2. **ASC 470-10-50-1 5-Year Maturity Footnote (`maturity`):** Buckets future contractual principal into **`Year 1 .. Year 5 + Thereafter === Ending Principal`** (`$0.00` balance-sheet tie-out), presents **CPLTD**, **Long-Term Debt Gross**, **Unamortized DIC Contra-Liability**, and **Net Carrying Value**, and automatically applies **ASC 470-10-45-1** full current reclassification when a loan has a covenant violation without waiver (`--fail-on-covenant` exits with code `2` for audit/CI guardrails).
3. **MCA Factor-Rate True-APR IRR Solver (`mca-apr`):** Uses monotonic bisection to `1e-12` precision on net funded proceeds (after origination fees) to uncover the true annualized Effective APR behind deceptive factor rates (e.g., `1.38` factor daily ACH → **`184.67%` Effective APR** over 180 business days, or **`377.93%` Effective APR** over 120 business days) and quantifies exact **SBA 7(a) / Bank Term Loan refinance savings** and **monthly cash-flow relief**.
4. **Balanced ERP Adjusting Journal Entries (`je`):** Generates ready-to-import adjusting journal entries (**`DR === CR` to `$0.00`**) mapped to **QuickBooks Online (`qbo`)**, **Xero (`xero`)**, and **NetSuite (`netsuite`)** accounts for Year-End Accrued Interest Payable, ASC 835-30 DIC Amortization, ASC 470 CPLTD Reclassification, and FY Debt Service Principal/Interest tie-out.
5. **Sample Generator (`sample`):** Emits ready-to-edit synthetic portfolio JSON or standalone MCA JSON (`sample --mca`) for instant experimentation.

> **Prefer an interactive browser-local GAAP Debt Schedule & MCA True-APR Workbench with multi-entity portfolios, visual maturity charts, CPA Excel (`.xlsx`) workpapers, QBO/Xero/NetSuite CSV exports, and PDF audit packets (100% client-side — zero financial data uploaded)?**
> Use **[DebtScheduleSheet (`https://debtschedule.hanzilla.co`)](https://debtschedule.hanzilla.co)** — part of the **[Hanzilla Local-First Financial & Compliance Tools Suite (`https://tools.hanzilla.co`)](https://tools.hanzilla.co)**.

## Quickstart

Requires Node.js `>= 18.0.0` (zero runtime dependencies — no `npm install` needed).

```bash
# 1. Inspect or export a ready-to-edit sample portfolio JSON
node bin/cli.mjs sample -o my-portfolio.json
node bin/cli.mjs sample --mca

# 2. Master multi-loan FY rollforward ($0.00 tie-out)
node bin/cli.mjs rollforward samples/portfolio-2026.json
node bin/cli.mjs rollforward samples/portfolio-2026.json --json
node bin/cli.mjs rollforward samples/portfolio-2026.json --csv -o out/rollforward-2026.csv

# 3. ASC 470-10-50-1 5-Year Maturity Footnote & Balance Sheet presentation
node bin/cli.mjs maturity samples/portfolio-2026.json
node bin/cli.mjs maturity samples/portfolio-2026.json --json --fail-on-covenant
node bin/cli.mjs maturity samples/portfolio-2026.json --csv -o out/asc470-maturities.csv

# 4. MCA Factor-Rate True Effective APR IRR Solver & Refinance Calculator
node bin/cli.mjs mca-apr --advance 85000 --factor 1.38 --fee 3 --freq daily_business --payments 180
node bin/cli.mjs mca-apr --advance 85000 --factor 1.38 --fee 3 --payments 120 --json
node bin/cli.mjs mca-apr --advance 50000 --factor 1.35 --fee 2 --freq weekly --payments 36 --csv

# 5. Balanced ERP Adjusting Journal Entries (QBO, Xero, NetSuite)
node bin/cli.mjs je samples/portfolio-2026.json --erp qbo
node bin/cli.mjs je samples/portfolio-2026.json --erp netsuite --csv -o out/je-netsuite.csv
node bin/cli.mjs je samples/portfolio-2026.json --erp xero --prior-cpltd 120000 --json
```

All portfolio commands accept either integer-cent JSON keys (`*Cents`, matching `samples/portfolio-2026.json`) or friendly dollar keys (e.g., `originalPrincipal`, `debtIssuanceCost`, `priorCpltd`). If no file path is passed, commands run against the built-in 5-facility sample portfolio.

## Verified Sample Output

### 1. `rollforward samples/portfolio-2026.json`

```markdown
# Master Debt Schedule & FY 2026 Rollforward

- **Entity:** Summit Precision Manufacturing LLC | **Fiscal Year:** 2026 | **As-Of Date:** 2026-12-31 | **ERP COA:** `QBO`
- **Rollforward Tie-Out:** Beg $860,462.18 + Draws $170,000.00 − Principal Paid $156,273.33 = Ending **$874,188.85** (**VERIFIED · $0.00 variance**)
- **Weighted Avg Effective Rate:** **18.54%** | **Per-Diem Accrued Interest:** $163.78/day | **Ending Accrued Payable:** $3,309.55
- **ASC 835-30 Unamortized DIC (Contra-Liability):** $12,431.45 | **FY DIC Amort:** $3,426.79 | **Net Carrying Value:** **$861,757.40**

## Facility Rollforward Table

| Facility | Type | Rate | Day Count | Beg Principal | Draws | Principal Paid | End Principal | Cash Interest | Accrued Int | End DIC | Net Carrying |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SBA 7(a) Commercial Term Loan | Fixed-Rate Term Loan | 9.25% | Act/365 | $405,912.63 | $0.00 | $32,965.05 | **$372,947.58** | $36,172.59 | $1,512.23 | $8,947.43 | $364,000.15 |
| CNC 5-Axis Equipment Note | Equipment Financing Note | 7.40% | Act/360 | $161,593.04 | $0.00 | $33,389.52 | **$128,203.52** | $10,989.36 | $790.59 | $1,519.39 | $126,684.13 |
| SBA EIDL 3.75% 30-Yr Loan | SBA EIDL 3.75% 30-Yr Loan | 3.75% | Act/365 | $227,956.51 | $0.00 | $5,437.93 | **$222,518.58** | $8,455.55 | $685.84 | $0.00 | $222,518.58 |
| Working Capital Revolving LOC | Revolving Line of Credit (LOC) | 7.60% | Act/360 | $65,000.00 | $85,000.00 | $55,000.00 | **$95,000.00** | $5,843.55 | $320.89 | $497.37 | $94,502.63 |
| RapidAdvance MCA (1.38 Factor) | MCA / Factor-Rate Advance | 184.67% | Act/365 | $0.00 | $85,000.00 | $29,480.83 | **$55,519.17** | $20,697.76 | $0.00 | $1,467.26 | $54,051.91 |
| **TOTAL PORTFOLIO** | **5 Facilities** | **18.54%** | — | **$860,462.18** | **$170,000.00** | **$156,273.33** | **$874,188.85** | **$82,158.81** | **$3,309.55** | **$12,431.45** | **$861,757.40** |

> **MCA Trap Alert:** 1 MCA/Factor facility detected (peak **184.67%** Effective APR). Same-horizon bank refinance saves **$29,388.04** and frees **$9,743.04/mo** in cash flow.
```

### 2. `maturity samples/portfolio-2026.json`

```markdown
# ASC 470-10-50-1 Five-Year Debt Maturity Footnote

- **Entity:** Summit Precision Manufacturing LLC | **As-Of Date:** 2026-12-31
- **ASC 470 Footnote Tie-Out:** Sum of Maturities $874,188.85 = Ending Principal $874,188.85 (**VERIFIED · $0.00 variance**)
- **Balance Sheet Classification:** CPLTD (Current) **$228,294.20** | Long-Term Gross **$645,894.65** | Less ASC 835-30 DIC **-$12,431.45** | Long-Term Net **$633,463.20** | Net Carrying Value **$861,757.40**

## Scheduled Contractual Principal Maturities

| Facility | 2027 (Yr 1) | 2028 (Yr 2) | 2029 (Yr 3) | 2030 (Yr 4) | 2031 (Yr 5) | Thereafter | Total | CPLTD (BS) | LTD Gross |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SBA 7(a) Commercial Term Loan | $36,146.99 | $39,636.04 | $43,461.87 | $47,656.99 | $52,257.04 | $153,788.65 | **$372,947.58** | $36,146.99 | $336,800.59 |
| CNC 5-Axis Equipment Note | $35,982.63 | $38,758.42 | $41,787.18 | $11,675.29 | $0.00 | $0.00 | **$128,203.52** | $35,982.63 | $92,220.89 |
| SBA EIDL 3.75% 30-Yr Loan | $5,645.41 | $5,860.78 | $6,084.38 | $6,316.52 | $6,557.49 | $192,054.00 | **$222,518.58** | $5,645.41 | $216,873.17 |
| Working Capital Revolving LOC | $95,000.00 | $0.00 | $0.00 | $0.00 | $0.00 | $0.00 | **$95,000.00** | $95,000.00 | $0.00 |
| RapidAdvance MCA (1.38 Factor) | $55,519.17 | $0.00 | $0.00 | $0.00 | $0.00 | $0.00 | **$55,519.17** | $55,519.17 | $0.00 |
| **TOTAL** | **$228,294.20** | **$84,255.24** | **$91,333.43** | **$65,648.80** | **$58,814.53** | **$345,842.65** | **$874,188.85** | **$228,294.20** | **$645,894.65** |
```

### 3. `mca-apr --advance 85000 --factor 1.38 --fee 3 --payments 120`

```markdown
# MCA Factor-Rate True Effective APR & Refinance Analysis

- **Risk Verdict:** **Predatory Trap** | **True Effective Annual APR:** **377.93%** | **Nominal Annualized APR:** 156.92%
- **Schedule:** 120 payments (Daily Business-Day ACH (252/yr), ~5.71 months) | **Periodic IRR:** 0.6227%/period

## 1. True Cost Breakdown

| Metric | Amount | Notes |
| --- | ---: | --- |
| Gross Advance Amount | $85,000.00 | Contractual principal funded before fees |
| Upfront Origination Fee | -$2,550.00 | Deducted at funding (reduces net proceeds) |
| **Net Funded Proceeds** | **$82,450.00** | Actual cash deposited into bank account |
| Total Payback (Advance × Factor) | $117,300.00 | Fixed total repayment obligation |
| **Total Dollar Cost (Finance Charge)** | **$34,850.00** | Simple cost on net funded: 42.27% |
| Payment Per Period | $977.50 | Daily equiv: $977.50/biz day |
| Monthly Cash Flow Drain | **$20,527.50/mo** | Effective working-capital burden |

## 2. Bank / SBA 7(a) Refinance Comparison (10.50% APR, 24 Months)

| Metric | MCA Current | Bank Refinance | Savings / Relief |
| --- | ---: | ---: | ---: |
| Monthly Cash Outflow | $20,527.50 | $3,941.96 | **+$16,585.54/mo** |
| Same-Horizon Total Cost (~6 mo) | $34,850.00 | $4,322.02 | **+$30,527.98** |
| Full-Term Total Cost (24 mo) | $34,850.00 | $11,307.04 | **+$23,542.96** |
```

### 4. `je samples/portfolio-2026.json`

```markdown
# Balanced Adjusting Journal Entries (QBO — FY 2026)

- **Entity:** Summit Precision Manufacturing LLC | **As-Of Date:** 2026-12-31 | **Entries:** 4
- **Total Debits === Total Credits:** $473,462.68 === $473,462.68 (**BALANCED · $0.00 variance**)
```

## Programmatic ESM Library API

```js
import fs from "node:fs";
import {
  analyzeMca,
  normalizeWorkspaceJson,
  runPortfolioReport,
} from "./src/index.mjs";

const raw = JSON.parse(fs.readFileSync("samples/portfolio-2026.json", "utf8"));
const workspace = normalizeWorkspaceJson(raw);
const report = runPortfolioReport(workspace);

console.log({
  endingPrincipalCents: report.totalEndingPrincipalCents,         // 87418885 ($874,188.85)
  rollforwardVerified: report.portfolioRollforwardVerified,       // true ($0.00 diff)
  asc470TieOutVerified: report.asc470TieOutVerified,              // true ($0.00 diff)
  cpltdCents: report.totalCpltdCents,                             // 22829420 ($228,294.20)
  endingUnamortizedDicCents: report.totalEndingUnamortizedDicCents, // 1243145 ($12,431.45)
  allJournalsBalanced: report.allJournalsBalanced,                // true (DR === CR)
});

const mca = analyzeMca({
  advanceAmountCents: 8500000,
  factorRate: 1.38,
  originationFeePct: 3.0,
  paymentFrequency: "daily_business",
  paymentCount: 120,
  refinanceAprPct: 10.5,
  refinanceTermMonths: 24,
  refinanceOrigFeePct: 2.0,
});
console.log({
  effectiveAnnualAprPct: Number(mca.effectiveAnnualAprPct.toFixed(2)), // 377.93%
  sameHorizonSavingsCents: mca.sameHorizonSavingsCents,                // 3052798 ($30,527.98)
});
```

## Running Tests

```bash
npm test
# or
node --test
```

All 28 unit and CLI integration tests run offline with Node's built-in `node:test` runner and zero third-party packages.

## Companion Tools

- **Interactive Browser Workbench:** [DebtScheduleSheet (`https://debtschedule.hanzilla.co`)](https://debtschedule.hanzilla.co) — 100% browser-local GAAP debt rollforward, ASC 470 maturity tables, MCA True-APR trap detector, and one-click CPA Excel / ERP CSV / PDF audit packs.
- **Full Local-First Finance & Compliance Suite:** [Hanzilla Tools (`https://tools.hanzilla.co`)](https://tools.hanzilla.co).

## Important Non-CPA, Non-Legal & Non-Financial-Advice Disclaimer

`asc470-debt-schedule-mca-apr-cli` is an **offline mathematical debt schedule, GAAP ASC 470 / ASC 835-30 presentation, and MCA Effective APR calculation utility** — it is **not** a CPA firm, external auditor, law firm, lender, or financial advisor.

- Debt classification under **ASC 470-10-45** (including subjective acceleration clauses, debt covenant violation waivers, grace periods, and short-term obligations expected to be refinanced), **ASC 470-50** debt modifications & extinguishments, **ASC 835-30** effective-interest vs. straight-line debt issuance cost amortization, and **ASC 842** lease liabilities require professional accounting judgment reviewed by a licensed CPA or auditor.
- Merchant Cash Advance (MCA) contracts, state commercial financing disclosure statutes (e.g., CA SB 1235, NY CFDL), usury/recharacterization analysis, and commercial loan refinancing terms involve legal and contractual nuances that must be reviewed by qualified legal counsel and financial advisors.
- All records in `samples/portfolio-2026.json` are 100% synthetic fictional test data.

## License

MIT — see [LICENSE](LICENSE).
