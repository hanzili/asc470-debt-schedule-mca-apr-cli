import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_STANDALONE_MCA,
  analyzeMca,
  computeDailyAccruedInterest,
  computeFacilitySchedule,
  computeMonthlyPmtCents,
  countBusinessDaysBetween,
  createSamplePortfolioWorkspace,
  daysBetween,
  normalizeMcaJson,
  normalizeWorkspaceJson,
  runPortfolioReport,
  solvePeriodicIrr,
} from "../src/engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT, "bin", "cli.mjs");
const SAMPLE_PATH = path.join(ROOT, "samples", "portfolio-2026.json");

function runCliCmd(args) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    encoding: "utf8",
    cwd: ROOT,
  });
}

describe("Debt Schedule, ASC 470, ASC 835-30 & MCA IRR Core Engine", () => {
  it("1. Sample 5-facility portfolio rollforward ties out to exact $0.00", () => {
    const ws = createSamplePortfolioWorkspace();
    const report = runPortfolioReport(ws);

    assert.equal(report.facilityResults.length, 5);
    assert.equal(report.portfolioRollforwardTieOutDiffCents, 0);
    assert.equal(report.portfolioRollforwardVerified, true);
    assert.equal(
      report.totalBeginningPrincipalCents +
        report.totalPeriodDrawsCents -
        report.totalPeriodPrincipalPaidCents,
      report.totalEndingPrincipalCents
    );

    for (const r of report.facilityResults) {
      assert.equal(r.rollforwardTieOutDiffCents, 0);
    }
  });

  it("2. Sample 5-facility ASC 470-10-50-1 5-Year Maturity Footnote ties out to exact $0.00", () => {
    const ws = createSamplePortfolioWorkspace();
    const report = runPortfolioReport(ws);

    assert.equal(report.asc470TieOutDiffCents, 0);
    assert.equal(report.asc470TieOutVerified, true);
    const bucketSum =
      report.totalMaturities.year1Cents +
      report.totalMaturities.year2Cents +
      report.totalMaturities.year3Cents +
      report.totalMaturities.year4Cents +
      report.totalMaturities.year5Cents +
      report.totalMaturities.thereafterCents;
    assert.equal(bucketSum, report.totalEndingPrincipalCents);

    for (const r of report.facilityResults) {
      assert.equal(r.footnoteTieOutDiffCents, 0);
    }
  });

  it("3. Balance Sheet reconciles CPLTD, Long-Term Gross, ASC 835-30 DIC & Net Carrying Value", () => {
    const ws = createSamplePortfolioWorkspace();
    const report = runPortfolioReport(ws);

    assert.equal(
      report.totalCpltdCents + report.totalLongTermGrossCents,
      report.totalEndingPrincipalCents
    );
    assert.ok(report.totalEndingUnamortizedDicCents > 0);
    assert.equal(
      report.totalNetCarryingValueCents,
      report.totalEndingPrincipalCents - report.totalEndingUnamortizedDicCents
    );
    assert.equal(
      report.totalCpltdCents + report.totalLongTermNetCents,
      report.totalNetCarryingValueCents
    );
  });

  it("4. ERP Adjusting Journal Entries balance DR === CR to $0.00 across QBO, Xero & NetSuite", () => {
    for (const erp of ["qbo", "xero", "netsuite"]) {
      const ws = { ...createSamplePortfolioWorkspace(), erpSystem: erp };
      const report = runPortfolioReport(ws);

      assert.ok(report.journalEntries.length >= 4);
      assert.equal(report.allJournalsBalanced, true);
      assert.equal(report.totalJeDebitsCents, report.totalJeCreditsCents);
      for (const je of report.journalEntries) {
        assert.equal(je.balanced, true);
        assert.equal(je.totalDebitsCents, je.totalCreditsCents);
        assert.ok(je.totalDebitsCents > 0);
      }
    }
  });

  it("5. Fixed-rate amortizing term loan terminates at exact $0.00 ending balance on final payment", () => {
    const fac = {
      id: "t-fixed",
      name: "5-Yr Bank Loan",
      lender: "Chase Commercial",
      facilityType: "fixed_term",
      originationDate: "2024-01-15",
      originalPrincipalCents: 20000000,
      termMonths: 60,
      interestOnlyMonths: 0,
      annualRatePct: 8.25,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 15,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    const lastRow = res.scheduleRows[res.scheduleRows.length - 1];
    assert.equal(lastRow.endingBalanceCents, 0);
    const totalPrincipal = res.scheduleRows.reduce(
      (s, r) => s + r.principalCents,
      0
    );
    assert.equal(totalPrincipal, 20000000);
    assert.equal(res.rollforwardTieOutDiffCents, 0);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("6. SOFR floating-rate loan applies index + spread and respects rate floor", () => {
    const baseFac = {
      id: "t-sofr",
      name: "SOFR Revolver Term",
      lender: "BofA",
      facilityType: "floating_sofr",
      originationDate: "2025-06-01",
      originalPrincipalCents: 30000000,
      termMonths: 60,
      interestOnlyMonths: 0,
      annualRatePct: 0,
      indexRatePct: 4.35,
      spreadPct: 3.15,
      rateFloorPct: 6.5,
      dayCountConvention: "actual_360",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const resAboveFloor = computeFacilitySchedule(baseFac, 2026, "2026-12-31");
    assert.ok(Math.abs(resAboveFloor.effectiveAnnualRatePct - 7.5) < 1e-6);

    const lowSofrFac = {
      ...baseFac,
      indexRatePct: 2.0,
      spreadPct: 2.5,
      rateFloorPct: 6.5,
    };
    const resAtFloor = computeFacilitySchedule(lowSofrFac, 2026, "2026-12-31");
    assert.ok(Math.abs(resAtFloor.effectiveAnnualRatePct - 6.5) < 1e-6);
  });

  it("7. Interest-Only + Balloon Note pays $0 principal during IO period and drops full balloon in maturity year", () => {
    const fac = {
      id: "t-ioballoon",
      name: "Bridge IO Balloon Note",
      lender: "Private Credit Fund",
      facilityType: "io_balloon",
      originationDate: "2026-01-01",
      originalPrincipalCents: 50000000,
      termMonths: 36,
      interestOnlyMonths: 36,
      balloonMonths: 36,
      annualRatePct: 10.0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 500000,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.equal(res.periodPrincipalPaidCents, 0);
    assert.equal(res.endingPrincipalCents, 50000000);
    assert.equal(res.contractualMaturities.year1Cents, 0);
    assert.equal(res.contractualMaturities.year2Cents, 0);
    assert.equal(res.contractualMaturities.year3Cents, 50000000);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("8. Partial amortization with early balloon places remaining balance into balloon year", () => {
    const fac = {
      id: "t-balloon-240-60",
      name: "CRE 5-Yr Balloon on 20-Yr Amort",
      lender: "Commercial Bank",
      facilityType: "fixed_term",
      originationDate: "2025-01-01",
      originalPrincipalCents: 60000000,
      termMonths: 240,
      interestOnlyMonths: 0,
      balloonMonths: 60,
      annualRatePct: 7.0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.ok(res.contractualMaturities.year4Cents > 45000000);
    assert.equal(res.contractualMaturities.year5Cents, 0);
    assert.equal(res.contractualMaturities.thereafterCents, 0);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("9. SBA EIDL 3.75% 30-Yr loan pays deferred COVID accrued interest before principal and populates Thereafter", () => {
    const fac = {
      id: "t-eidl",
      name: "SBA EIDL",
      lender: "SBA",
      facilityType: "sba_eidl",
      originationDate: "2025-01-01",
      originalPrincipalCents: 20000000,
      termMonths: 360,
      interestOnlyMonths: 0,
      annualRatePct: 3.75,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
      deferredInterestStartCents: 500000,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.ok(res.scheduleRows[0].deferredInterestPaidCents > 0);
    assert.equal(res.scheduleRows[0].principalCents, 0);
    assert.ok(res.contractualMaturities.thereafterCents > 10000000);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("10. Revolving Line of Credit reconciles Beg + Draws - Repayments = Ending and clamps over-repayment", () => {
    const fac = {
      id: "t-loc",
      name: "Revolving LOC",
      lender: "Regional Bank",
      facilityType: "revolving_loc",
      originationDate: "2025-01-01",
      originalPrincipalCents: 25000000,
      termMonths: 24,
      interestOnlyMonths: 24,
      annualRatePct: 8.0,
      dayCountConvention: "actual_360",
      paymentDayOfMonth: 15,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
      locCreditLimitCents: 25000000,
      locBeginningBalanceCents: 4000000,
      locPeriodDrawsCents: 2000000,
      locPeriodRepaymentsCents: 9000000,
      locMaturityDate: "2027-06-30",
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.equal(res.endingPrincipalCents, 0);
    assert.equal(res.periodPrincipalPaidCents, 6000000);
    assert.equal(res.rollforwardTieOutDiffCents, 0);
    assert.equal(res.accruedInterestAtAsOfCents, 0);
  });

  it("11. Actual/360 yields strictly higher daily accrued interest (~1.389% banker's year uplift) than Actual/365", () => {
    const bal = 100000000;
    const rate = 9.0;
    const days = 16;
    const a360 = computeDailyAccruedInterest(bal, rate, days, "actual_360");
    const a365 = computeDailyAccruedInterest(bal, rate, days, "actual_365");

    assert.equal(a360.perDiemCents, 25000);
    assert.equal(a360.accruedCents, 400000);
    assert.equal(a365.perDiemCents, 24658);
    assert.ok(a360.accruedCents > a365.accruedCents);
    assert.ok(Math.abs(a360.accruedCents / a365.accruedCents - 365 / 360) < 0.01);
  });

  it("12. ASC 835-30 Debt Issuance Costs amortize cleanly and maintain net carrying value tie-out", () => {
    const activeFac = {
      id: "t-dic",
      name: "Term Loan with DIC",
      lender: "Bank",
      facilityType: "fixed_term",
      originationDate: "2026-01-01",
      originalPrincipalCents: 10000000,
      termMonths: 48,
      interestOnlyMonths: 0,
      annualRatePct: 8.0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 400000,
    };
    const res = computeFacilitySchedule(activeFac, 2026, "2026-12-31");
    assert.equal(res.beginningUnamortizedDicCents, 400000);
    assert.ok(res.periodDicAmortizationCents > 95000);
    assert.ok(res.periodDicAmortizationCents < 105000);
    assert.equal(
      res.endingUnamortizedDicCents,
      res.beginningUnamortizedDicCents - res.periodDicAmortizationCents
    );
    assert.equal(
      res.netCarryingValueCents,
      res.endingPrincipalCents - res.endingUnamortizedDicCents
    );
  });

  it("13. ASC 470-10-45-1 Covenant Violation Without Waiver accelerates 100% of long-term debt to CPLTD", () => {
    const normalFac = {
      id: "t-cov",
      name: "Senior Term Loan",
      lender: "Syndicate Bank",
      facilityType: "fixed_term",
      originationDate: "2025-01-01",
      originalPrincipalCents: 40000000,
      termMonths: 60,
      interestOnlyMonths: 0,
      annualRatePct: 8.0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
      covenantViolationNoWaiver: false,
    };
    const normalRes = computeFacilitySchedule(normalFac, 2026, "2026-12-31");
    assert.ok(normalRes.longTermGrossCents > 0);

    const breachRes = computeFacilitySchedule(
      { ...normalFac, covenantViolationNoWaiver: true },
      2026,
      "2026-12-31"
    );
    assert.equal(breachRes.currentPortionCpltdCents, breachRes.endingPrincipalCents);
    assert.equal(breachRes.longTermGrossCents, 0);
    assert.equal(breachRes.covenantAcceleratedCents, normalRes.longTermGrossCents);
    assert.equal(breachRes.footnoteTieOutDiffCents, 0);
  });

  it("14. MCA 1.38 Factor / 180 Biz Days / 3% Orig Fee reveals 184.67% True Effective APR & $29K+ Refinance Savings (and 377.93% at 120 days)", () => {
    const res = analyzeMca(DEFAULT_STANDALONE_MCA);

    // Exact IRR round-trip: PV(exactPayment, r, N) === netFunded
    const exactPmt = res.totalPaybackCents / 180;
    const pvCheck =
      (exactPmt * (1 - Math.pow(1 + res.periodicRate, -180))) / res.periodicRate;
    assert.ok(Math.abs(pvCheck - res.netFundedCents) < 1);

    assert.ok(res.effectiveAnnualAprPct > 184 && res.effectiveAnnualAprPct < 185);
    assert.ok(res.nominalAprPct > 104 && res.nominalAprPct < 105);
    assert.equal(res.riskLevel, "Predatory Trap");
    assert.ok(res.sameHorizonSavingsCents > 2900000);
    assert.ok(res.monthlyCashFlowReliefCents > 970000);

    const shortMca = analyzeMca({ ...DEFAULT_STANDALONE_MCA, paymentCount: 120 });
    assert.ok(shortMca.effectiveAnnualAprPct > 377);
  });

  it("15. Weekly MCA (1.35 Factor / 36 Weeks) solves weekly IRR over 52 weeks/yr accurately", () => {
    const res = analyzeMca({
      advanceAmountCents: 5000000,
      factorRate: 1.35,
      originationFeePct: 2.0,
      paymentFrequency: "weekly",
      paymentCount: 36,
      refinanceAprPct: 10.5,
      refinanceTermMonths: 24,
      refinanceOrigFeePct: 2.0,
    });
    assert.equal(res.periodsPerYear, 52);
    assert.ok(res.effectiveAnnualAprPct > 100);
    assert.equal(res.totalPaybackCents, 6750000);
    assert.equal(res.netFundedCents, 4900000);
    assert.equal(res.totalDollarCostCents, 1850000);
  });

  it("16. Higher MCA origination fee reduces net funded proceeds and strictly increases True Effective APR", () => {
    const noFee = analyzeMca({
      ...DEFAULT_STANDALONE_MCA,
      originationFeePct: 0,
    });
    const withFee = analyzeMca({
      ...DEFAULT_STANDALONE_MCA,
      originationFeePct: 5.0,
    });
    assert.ok(withFee.netFundedCents < noFee.netFundedCents);
    assert.ok(withFee.effectiveAnnualAprPct > noFee.effectiveAnnualAprPct);
  });

  it("17. Extra monthly principal prepayment lowers lifetime interest and maintains $0.00 rollforward tie-out", () => {
    const base = {
      id: "t-prepay",
      name: "Equipment Note",
      lender: "Equipment Bank",
      facilityType: "equipment_note",
      originationDate: "2026-01-01",
      originalPrincipalCents: 12000000,
      termMonths: 60,
      interestOnlyMonths: 0,
      annualRatePct: 8.5,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const resBase = computeFacilitySchedule(base, 2026, "2026-12-31");
    const resExtra = computeFacilitySchedule(
      { ...base, extraMonthlyPrincipalCents: 50000 },
      2026,
      "2026-12-31"
    );

    const baseTotalInt = resBase.scheduleRows.reduce((s, r) => s + r.interestCents, 0);
    const extraTotalInt = resExtra.scheduleRows.reduce((s, r) => s + r.interestCents, 0);
    assert.ok(extraTotalInt < baseTotalInt);
    assert.ok(resExtra.scheduleRows.length < resBase.scheduleRows.length);
    assert.ok(resExtra.endingPrincipalCents < resBase.endingPrincipalCents);
    assert.equal(resExtra.rollforwardTieOutDiffCents, 0);
    assert.equal(resExtra.footnoteTieOutDiffCents, 0);
  });

  it("18. Downward CPLTD true-up (prior CPLTD > ending CPLTD) generates balanced DR 2250 / CR 2500 JE", () => {
    const ws = {
      ...createSamplePortfolioWorkspace(),
      priorCpltdCents: 90000000,
    };
    const report = runPortfolioReport(ws);
    const cpltdJe = report.journalEntries.find((j) => j.id === "je-cpltd-reclass");
    assert.ok(cpltdJe);
    assert.equal(cpltdJe.balanced, true);
    assert.equal(cpltdJe.lines[0].accountCode, "2250");
    assert.ok(cpltdJe.lines[0].debitCents > 0);
    assert.equal(cpltdJe.lines[1].accountCode, "2500");
    assert.equal(cpltdJe.lines[1].creditCents, cpltdJe.lines[0].debitCents);
  });

  it("19. Mid-year loan origination records $0 beginning balance and full principal in periodDrawsCents", () => {
    const fac = {
      id: "t-midyear",
      name: "July 2026 Note",
      lender: "Local Bank",
      facilityType: "fixed_term",
      originationDate: "2026-07-15",
      originalPrincipalCents: 10000000,
      termMonths: 36,
      interestOnlyMonths: 0,
      annualRatePct: 7.5,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 15,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.equal(res.beginningPrincipalCents, 0);
    assert.equal(res.periodDrawsCents, 10000000);
    assert.ok(res.periodPrincipalPaidCents > 0);
    assert.equal(res.rollforwardTieOutDiffCents, 0);
    assert.equal(res.daysAccruedAtAsOf, 16);
  });

  it("20. Future-dated loan (after asOfDate) produces $0 FY26 balances, accruals, and $0 footnote tie-out", () => {
    const fac = {
      id: "t-future",
      name: "2027 Committed Loan",
      lender: "Bank",
      facilityType: "fixed_term",
      originationDate: "2027-02-01",
      originalPrincipalCents: 25000000,
      termMonths: 60,
      interestOnlyMonths: 0,
      annualRatePct: 8.0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.equal(res.beginningPrincipalCents, 0);
    assert.equal(res.periodDrawsCents, 0);
    assert.equal(res.endingPrincipalCents, 0);
    assert.equal(res.accruedInterestAtAsOfCents, 0);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("21. Zero-percent (0.00% APR) seller-financed note amortizes safely with $0 interest", () => {
    const pmt = computeMonthlyPmtCents(12000000, 0, 24);
    assert.equal(pmt, 500000);

    const fac = {
      id: "t-zero",
      name: "0% Seller Note",
      lender: "Former Owner",
      facilityType: "fixed_term",
      originationDate: "2026-01-01",
      originalPrincipalCents: 12000000,
      termMonths: 24,
      interestOnlyMonths: 0,
      annualRatePct: 0,
      dayCountConvention: "actual_365",
      paymentDayOfMonth: 1,
      extraMonthlyPrincipalCents: 0,
      debtIssuanceCostCents: 0,
    };
    const res = computeFacilitySchedule(fac, 2026, "2026-12-31");
    assert.equal(res.periodCashInterestCents, 0);
    assert.equal(res.accruedInterestAtAsOfCents, 0);
    assert.equal(res.rollforwardTieOutDiffCents, 0);
    assert.equal(res.footnoteTieOutDiffCents, 0);
  });

  it("22. Date helpers & IRR solver edge cases operate deterministically in UTC", () => {
    assert.equal(daysBetween("2026-12-15", "2026-12-31"), 16);
    assert.equal(countBusinessDaysBetween("2026-12-21", "2026-12-25"), 4);
    assert.equal(solvePeriodicIrr(10000, 1000, 10), 0);
  });

  it("23. JSON normalizer accepts friendly dollar keys as well as integer *Cents keys", () => {
    const normalized = normalizeWorkspaceJson({
      entityName: "Dollar Key Test Co",
      fiscalYear: 2026,
      asOfDate: "2026-12-31",
      erpSystem: "xero",
      priorCpltd: 10000,
      facilities: [
        {
          name: "Simple Term Loan",
          facilityType: "fixed_term",
          originationDate: "2026-01-01",
          originalPrincipal: 100000,
          termMonths: 36,
          annualRatePct: 8.0,
          debtIssuanceCost: 1500,
        },
      ],
    });
    assert.equal(normalized.priorCpltdCents, 1000000);
    assert.equal(normalized.facilities[0].originalPrincipalCents, 10000000);
    assert.equal(normalized.facilities[0].debtIssuanceCostCents, 150000);

    const mca = normalizeMcaJson({
      advanceAmount: 50000,
      factorRate: 1.32,
      originationFeePct: 2.5,
      paymentFrequency: "daily",
      paymentCount: 150,
    });
    assert.equal(mca.advanceAmountCents, 5000000);
    assert.equal(mca.paymentFrequency, "daily_business");
  });
});

describe("CLI Integration (rollforward, maturity, mca-apr, je, sample)", () => {
  it("24. CLI `rollforward` outputs verified Markdown, valid JSON, and valid CSV", () => {
    const md = runCliCmd(["rollforward", SAMPLE_PATH]);
    assert.match(md, /VERIFIED · \$0\.00 variance/);
    assert.match(md, /Summit Precision Manufacturing LLC/);

    const jsonStr = runCliCmd(["rollforward", SAMPLE_PATH, "--json"]);
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.portfolioRollforwardVerified, true);
    assert.equal(parsed.asc470TieOutVerified, true);
    assert.equal(parsed.facilityResults.length, 5);

    const csv = runCliCmd(["rollforward", SAMPLE_PATH, "--csv"]);
    const rows = csv.trim().split("\n");
    assert.equal(rows.length, 6); // header + 5 facilities
    assert.match(rows[0], /^FacilityID,FacilityName,/);
  });

  it("25. CLI `maturity` outputs ASC 470 5-year buckets and exits code 2 on `--fail-on-covenant` when breached", () => {
    const md = runCliCmd(["maturity", SAMPLE_PATH]);
    assert.match(md, /ASC 470-10-50-1 Five-Year Debt Maturity Footnote/);
    assert.match(md, /VERIFIED · \$0\.00 variance/);

    const csv = runCliCmd(["maturity", SAMPLE_PATH, "--csv"]);
    assert.match(csv, /Year1_2027,Year2_2028,Year3_2029,Year4_2030,Year5_2031,Thereafter/);

    // Write a temporary portfolio with a covenant breach and verify exit code 2
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "asc470-cli-test-"));
    const breachPath = path.join(tmpDir, "breach.json");
    const ws = createSamplePortfolioWorkspace();
    ws.facilities[0].covenantViolationNoWaiver = true;
    fs.writeFileSync(breachPath, JSON.stringify(ws, null, 2));

    let exitCode = 0;
    try {
      runCliCmd(["maturity", breachPath, "--fail-on-covenant"]);
    } catch (err) {
      exitCode = err.status;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    assert.equal(exitCode, 2);
  });

  it("26. CLI `mca-apr` solves 1.38 factor daily ACH via flags and outputs Markdown, JSON & CSV", () => {
    const jsonStr = runCliCmd([
      "mca-apr",
      "--advance",
      "85000",
      "--factor",
      "1.38",
      "--fee",
      "3",
      "--freq",
      "daily_business",
      "--payments",
      "180",
      "--json",
    ]);
    const parsed = JSON.parse(jsonStr);
    assert.ok(parsed.effectiveAnnualAprPct > 184 && parsed.effectiveAnnualAprPct < 185);
    assert.equal(parsed.riskLevel, "Predatory Trap");

    const fastJson = runCliCmd([
      "mca-apr",
      "--advance",
      "85000",
      "--factor",
      "1.38",
      "--fee",
      "3",
      "--payments",
      "120",
      "--json",
    ]);
    assert.ok(JSON.parse(fastJson).effectiveAnnualAprPct > 377);

    const md = runCliCmd(["mca-apr", "--advance", "85000", "--factor", "1.38"]);
    assert.match(md, /Predatory Trap/);
    assert.match(md, /Bank \/ SBA 7\(a\) Refinance Comparison/);

    const csv = runCliCmd(["mca-apr", "--csv"]);
    assert.match(csv, /EffectiveAnnualAprPct,/);
  });

  it("27. CLI `je` outputs balanced NetSuite / Xero / QBO journal entries in JSON and CSV", () => {
    const jsonStr = runCliCmd(["je", SAMPLE_PATH, "--erp", "netsuite", "--json"]);
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.erpSystem, "netsuite");
    assert.equal(parsed.allJournalsBalanced, true);
    assert.equal(parsed.totalJeDebitsCents, parsed.totalJeCreditsCents);
    assert.ok(parsed.journalEntries.length >= 4);

    const csv = runCliCmd(["je", SAMPLE_PATH, "--erp", "xero", "--csv"]);
    assert.match(csv, /^JournalNo,JournalDate,Title,GAAPCitation,AccountCode/);
    assert.match(csv, /AJE-DEBT-01-2026/);
  });

  it("28. CLI `sample` emits valid portfolio & standalone MCA JSON that round-trips cleanly", () => {
    const sampleJson = runCliCmd(["sample"]);
    const ws = JSON.parse(sampleJson);
    assert.equal(ws.facilities.length, 5);

    const mcaJson = runCliCmd(["sample", "--mca"]);
    const mca = JSON.parse(mcaJson);
    assert.equal(mca.factorRate, 1.38);
    assert.equal(mca.advanceAmountCents, 8500000);
  });
});
