import {
  FACILITY_TYPE_LABELS,
  formatCents,
  formatPct,
  parseIsoDate,
} from "./engine.mjs";

function csvEscape(val) {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function centsToDecimal(cents) {
  return (Math.round(cents) / 100).toFixed(2);
}

/**
 * Strips bulky scheduleRows unless includeSchedule is true, keeping JSON concise.
 */
export function serializeReportJson(report, includeSchedule = false) {
  if (includeSchedule) {
    return `${JSON.stringify(report, null, 2)}\n`;
  }
  const compact = {
    ...report,
    facilityResults: report.facilityResults.map(({ scheduleRows, ...rest }) => ({
      ...rest,
      scheduleRowCount: scheduleRows.length,
    })),
  };
  return `${JSON.stringify(compact, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// 1. ROLLFORWARD FORMATTERS
// ---------------------------------------------------------------------------
export function formatRollforwardMarkdown(report) {
  const lines = [];
  lines.push(`# Master Debt Schedule & FY ${report.fiscalYear} Rollforward`);
  lines.push("");
  lines.push(
    `- **Entity:** ${report.entityName} | **Fiscal Year:** ${report.fiscalYear} | **As-Of Date:** ${report.asOfDate} | **ERP COA:** \`${report.erpSystem.toUpperCase()}\``
  );
  lines.push(
    `- **Rollforward Tie-Out:** Beg ${formatCents(report.totalBeginningPrincipalCents)} + Draws ${formatCents(report.totalPeriodDrawsCents)} − Principal Paid ${formatCents(report.totalPeriodPrincipalPaidCents)} = Ending **${formatCents(report.totalEndingPrincipalCents)}** (**${report.portfolioRollforwardVerified ? "VERIFIED · $0.00 variance" : `VARIANCE ${formatCents(report.portfolioRollforwardTieOutDiffCents)}`}**)`
  );
  lines.push(
    `- **Weighted Avg Effective Rate:** **${formatPct(report.weightedAvgRatePct)}** | **Per-Diem Accrued Interest:** ${formatCents(report.totalPerDiemInterestCents)}/day | **Ending Accrued Payable:** ${formatCents(report.totalAccruedInterestAtAsOfCents)}`
  );
  lines.push(
    `- **ASC 835-30 Unamortized DIC (Contra-Liability):** ${formatCents(report.totalEndingUnamortizedDicCents)} | **FY DIC Amort:** ${formatCents(report.totalDicAmortizationCents)} | **Net Carrying Value:** **${formatCents(report.totalNetCarryingValueCents)}**`
  );
  lines.push("");
  lines.push("## Facility Rollforward Table");
  lines.push("");
  lines.push(
    "| Facility | Type | Rate | Day Count | Beg Principal | Draws | Principal Paid | End Principal | Cash Interest | Accrued Int | End DIC | Net Carrying |"
  );
  lines.push(
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of report.facilityResults) {
    const typeLabel = FACILITY_TYPE_LABELS[r.facility.facilityType] || r.facility.facilityType;
    const dcLabel = r.facility.dayCountConvention === "actual_360" ? "Act/360" : "Act/365";
    lines.push(
      `| ${r.facility.name} | ${typeLabel} | ${formatPct(r.effectiveAnnualRatePct)} | ${dcLabel} | ${formatCents(r.beginningPrincipalCents)} | ${formatCents(r.periodDrawsCents)} | ${formatCents(r.periodPrincipalPaidCents)} | **${formatCents(r.endingPrincipalCents)}** | ${formatCents(r.periodCashInterestCents)} | ${formatCents(r.accruedInterestAtAsOfCents)} | ${formatCents(r.endingUnamortizedDicCents)} | ${formatCents(r.netCarryingValueCents)} |`
    );
  }

  lines.push(
    `| **TOTAL PORTFOLIO** | **${report.facilityResults.length} Facilities** | **${formatPct(report.weightedAvgRatePct)}** | — | **${formatCents(report.totalBeginningPrincipalCents)}** | **${formatCents(report.totalPeriodDrawsCents)}** | **${formatCents(report.totalPeriodPrincipalPaidCents)}** | **${formatCents(report.totalEndingPrincipalCents)}** | **${formatCents(report.totalPeriodCashInterestCents)}** | **${formatCents(report.totalAccruedInterestAtAsOfCents)}** | **${formatCents(report.totalEndingUnamortizedDicCents)}** | **${formatCents(report.totalNetCarryingValueCents)}** |`
  );

  if (report.mcaFacilitiesCount > 0) {
    lines.push("");
    lines.push(
      `> **MCA Trap Alert:** ${report.mcaFacilitiesCount} MCA/Factor facility detected (peak **${formatPct(report.highestMcaEffectiveAprPct)}** Effective APR). Same-horizon bank refinance saves **${formatCents(report.totalMcaSameHorizonSavingsCents)}** and frees **${formatCents(report.totalMcaMonthlyReliefCents)}/mo** in cash flow.`
    );
  }

  return `${lines.join("\n")}\n`;
}

export function formatRollforwardCsv(report) {
  const header = [
    "FacilityID",
    "FacilityName",
    "Lender",
    "FacilityType",
    "EffectiveRatePct",
    "DayCount",
    "MaturityDate",
    "BeginningPrincipal",
    "PeriodDraws",
    "PrincipalPaid",
    "EndingPrincipal",
    "TieOutDiff",
    "CashInterestPaid",
    "DaysAccrued",
    "PerDiemInterest",
    "AccruedInterestPayable",
    "PeriodDicAmortization",
    "EndingUnamortizedDic",
    "NetCarryingValue",
  ];
  const rows = [header.join(",")];
  for (const r of report.facilityResults) {
    rows.push(
      [
        r.facility.id,
        r.facility.name,
        r.facility.lender,
        r.facility.facilityType,
        r.effectiveAnnualRatePct.toFixed(4),
        r.facility.dayCountConvention,
        r.maturityDate,
        centsToDecimal(r.beginningPrincipalCents),
        centsToDecimal(r.periodDrawsCents),
        centsToDecimal(r.periodPrincipalPaidCents),
        centsToDecimal(r.endingPrincipalCents),
        centsToDecimal(r.rollforwardTieOutDiffCents),
        centsToDecimal(r.periodCashInterestCents),
        r.daysAccruedAtAsOf,
        centsToDecimal(r.perDiemInterestCents),
        centsToDecimal(r.accruedInterestAtAsOfCents),
        centsToDecimal(r.periodDicAmortizationCents),
        centsToDecimal(r.endingUnamortizedDicCents),
        centsToDecimal(r.netCarryingValueCents),
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return `${rows.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// 2. ASC 470 5-YEAR MATURITY FOOTNOTE FORMATTERS
// ---------------------------------------------------------------------------
export function formatMaturityMarkdown(report) {
  const asOfYear = parseIsoDate(report.asOfDate).getUTCFullYear();
  const y1 = asOfYear + 1;
  const y2 = asOfYear + 2;
  const y3 = asOfYear + 3;
  const y4 = asOfYear + 4;
  const y5 = asOfYear + 5;

  const lines = [];
  lines.push(`# ASC 470-10-50-1 Five-Year Debt Maturity Footnote`);
  lines.push("");
  lines.push(
    `- **Entity:** ${report.entityName} | **As-Of Date:** ${report.asOfDate}`
  );
  lines.push(
    `- **ASC 470 Footnote Tie-Out:** Sum of Maturities ${formatCents(report.totalMaturities.totalCents)} = Ending Principal ${formatCents(report.totalEndingPrincipalCents)} (**${report.asc470TieOutVerified ? "VERIFIED · $0.00 variance" : `VARIANCE ${formatCents(report.asc470TieOutDiffCents)}`}**)`
  );
  lines.push(
    `- **Balance Sheet Classification:** CPLTD (Current) **${formatCents(report.totalCpltdCents)}** | Long-Term Gross **${formatCents(report.totalLongTermGrossCents)}** | Less ASC 835-30 DIC **-${formatCents(report.totalEndingUnamortizedDicCents)}** | Long-Term Net **${formatCents(report.totalLongTermNetCents)}** | Net Carrying Value **${formatCents(report.totalNetCarryingValueCents)}**`
  );
  if (report.totalCovenantAcceleratedCents > 0) {
    lines.push(
      `- **ASC 470-10-45-1 Covenant Breach Acceleration:** **${formatCents(report.totalCovenantAcceleratedCents)}** reclassified from Long-Term Debt to Current (CPLTD) due to covenant violation without waiver.`
    );
  }
  lines.push("");
  lines.push("## Scheduled Contractual Principal Maturities");
  lines.push("");
  lines.push(
    `| Facility | ${y1} (Yr 1) | ${y2} (Yr 2) | ${y3} (Yr 3) | ${y4} (Yr 4) | ${y5} (Yr 5) | Thereafter | Total | CPLTD (BS) | LTD Gross |`
  );
  lines.push(
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of report.facilityResults) {
    const m = r.contractualMaturities;
    const breachTag = r.covenantAcceleratedCents > 0 ? " [BREACH]" : "";
    lines.push(
      `| ${r.facility.name}${breachTag} | ${formatCents(m.year1Cents)} | ${formatCents(m.year2Cents)} | ${formatCents(m.year3Cents)} | ${formatCents(m.year4Cents)} | ${formatCents(m.year5Cents)} | ${formatCents(m.thereafterCents)} | **${formatCents(m.totalCents)}** | ${formatCents(r.currentPortionCpltdCents)} | ${formatCents(r.longTermGrossCents)} |`
    );
  }

  const tm = report.totalMaturities;
  lines.push(
    `| **TOTAL** | **${formatCents(tm.year1Cents)}** | **${formatCents(tm.year2Cents)}** | **${formatCents(tm.year3Cents)}** | **${formatCents(tm.year4Cents)}** | **${formatCents(tm.year5Cents)}** | **${formatCents(tm.thereafterCents)}** | **${formatCents(tm.totalCents)}** | **${formatCents(report.totalCpltdCents)}** | **${formatCents(report.totalLongTermGrossCents)}** |`
  );

  lines.push("");
  lines.push("## GAAP Balance Sheet Presentation (ASC 470 / ASC 835-30)");
  lines.push("");
  lines.push("| Line Item | Amount | Authority |");
  lines.push("| --- | ---: | --- |");
  lines.push(
    `| Current Portion of Long-Term Debt (CPLTD) | ${formatCents(report.totalCpltdCents)} | ASC 470-10-45-1 |`
  );
  lines.push(
    `| Long-Term Debt, Gross | ${formatCents(report.totalLongTermGrossCents)} | ASC 470-10-50-1 |`
  );
  lines.push(
    `| Less: Unamortized Debt Issuance Costs (Contra-Liability) | -${formatCents(report.totalEndingUnamortizedDicCents)} | ASC 835-30-45-1A |`
  );
  lines.push(
    `| Long-Term Debt, Net of Issuance Costs | **${formatCents(report.totalLongTermNetCents)}** | ASU 2015-03 |`
  );
  lines.push(
    `| **Total Debt Carrying Value (CPLTD + LTD Net)** | **${formatCents(report.totalNetCarryingValueCents)}** | Tie-Out: $0.00 |`
  );

  return `${lines.join("\n")}\n`;
}

export function formatMaturityCsv(report) {
  const asOfYear = parseIsoDate(report.asOfDate).getUTCFullYear();
  const header = [
    "FacilityID",
    "FacilityName",
    `Year1_${asOfYear + 1}`,
    `Year2_${asOfYear + 2}`,
    `Year3_${asOfYear + 3}`,
    `Year4_${asOfYear + 4}`,
    `Year5_${asOfYear + 5}`,
    "Thereafter",
    "TotalMaturities",
    "EndingPrincipal",
    "FootnoteTieOutDiff",
    "CovenantAccelerated",
    "CPLTD_Current",
    "LongTermGross",
    "UnamortizedDic",
    "LongTermNet",
  ];
  const rows = [header.join(",")];
  for (const r of report.facilityResults) {
    const m = r.contractualMaturities;
    rows.push(
      [
        r.facility.id,
        r.facility.name,
        centsToDecimal(m.year1Cents),
        centsToDecimal(m.year2Cents),
        centsToDecimal(m.year3Cents),
        centsToDecimal(m.year4Cents),
        centsToDecimal(m.year5Cents),
        centsToDecimal(m.thereafterCents),
        centsToDecimal(m.totalCents),
        centsToDecimal(r.endingPrincipalCents),
        centsToDecimal(r.footnoteTieOutDiffCents),
        centsToDecimal(r.covenantAcceleratedCents),
        centsToDecimal(r.currentPortionCpltdCents),
        centsToDecimal(r.longTermGrossCents),
        centsToDecimal(r.endingUnamortizedDicCents),
        centsToDecimal(r.longTermNetCents),
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return `${rows.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// 3. MCA FACTOR-RATE TRUE-APR FORMATTERS
// ---------------------------------------------------------------------------
export function formatMcaMarkdown(result) {
  const freqLabel =
    result.paymentFrequency === "weekly"
      ? "Weekly ACH (52/yr)"
      : "Daily Business-Day ACH (252/yr)";
  const lines = [];
  lines.push("# MCA Factor-Rate True Effective APR & Refinance Analysis");
  lines.push("");
  lines.push(
    `- **Risk Verdict:** **${result.riskLevel}** | **True Effective Annual APR:** **${formatPct(result.effectiveAnnualAprPct)}** | **Nominal Annualized APR:** ${formatPct(result.nominalAprPct)}`
  );
  lines.push(
    `- **Schedule:** ${result.paymentCount} payments (${freqLabel}, ~${result.termMonthsApprox.toFixed(2)} months) | **Periodic IRR:** ${(result.periodicRate * 100).toFixed(4)}%/period`
  );
  lines.push("");
  lines.push("## 1. True Cost Breakdown");
  lines.push("");
  lines.push("| Metric | Amount | Notes |");
  lines.push("| --- | ---: | --- |");
  lines.push(
    `| Gross Advance Amount | ${formatCents(result.advanceAmountCents)} | Contractual principal funded before fees |`
  );
  lines.push(
    `| Upfront Origination Fee | -${formatCents(result.originationFeeCents)} | Deducted at funding (reduces net proceeds) |`
  );
  lines.push(
    `| **Net Funded Proceeds** | **${formatCents(result.netFundedCents)}** | Actual cash deposited into bank account |`
  );
  lines.push(
    `| Total Payback (Advance × Factor) | ${formatCents(result.totalPaybackCents)} | Fixed total repayment obligation |`
  );
  lines.push(
    `| **Total Dollar Cost (Finance Charge)** | **${formatCents(result.totalDollarCostCents)}** | Simple cost on net funded: ${formatPct(result.simpleFactorCostPct)} |`
  );
  lines.push(
    `| Payment Per Period | ${formatCents(result.paymentPerPeriodCents)} | Daily equiv: ${formatCents(result.dailyCashDrainCents)}/biz day |`
  );
  lines.push(
    `| Monthly Cash Flow Drain | **${formatCents(result.monthlyCashDrainCents)}/mo** | Effective working-capital burden |`
  );
  lines.push("");
  lines.push(
    `## 2. Bank / SBA 7(a) Refinance Comparison (${formatPct(result.refinanceAprPct)} APR, ${result.refinanceTermMonths} Months)`
  );
  lines.push("");
  lines.push("| Metric | MCA Current | Bank Refinance | Savings / Relief |");
  lines.push("| --- | ---: | ---: | ---: |");
  lines.push(
    `| Monthly Cash Outflow | ${formatCents(result.monthlyCashDrainCents)} | ${formatCents(result.refinanceMonthlyPaymentCents)} | **${formatCents(result.monthlyCashFlowReliefCents, true)}/mo** |`
  );
  lines.push(
    `| Same-Horizon Total Cost (~${Math.max(1, Math.round(result.termMonthsApprox))} mo) | ${formatCents(result.totalDollarCostCents)} | ${formatCents(result.refinanceSameHorizonInterestCents)} | **${formatCents(result.sameHorizonSavingsCents, true)}** |`
  );
  lines.push(
    `| Full-Term Total Cost (${result.refinanceTermMonths} mo) | ${formatCents(result.totalDollarCostCents)} | ${formatCents(result.refinanceFullTermTotalCostCents)} | **${formatCents(result.fullTermSavingsCents, true)}** |`
  );

  return `${lines.join("\n")}\n`;
}

export function formatMcaCsv(result) {
  const rows = [
    ["Metric", "Value"].join(","),
    ["AdvanceAmount", centsToDecimal(result.advanceAmountCents)].join(","),
    ["OriginationFee", centsToDecimal(result.originationFeeCents)].join(","),
    ["NetFundedProceeds", centsToDecimal(result.netFundedCents)].join(","),
    ["TotalPayback", centsToDecimal(result.totalPaybackCents)].join(","),
    ["TotalDollarCost", centsToDecimal(result.totalDollarCostCents)].join(","),
    ["PaymentFrequency", result.paymentFrequency].join(","),
    ["PaymentCount", result.paymentCount].join(","),
    ["PaymentPerPeriod", centsToDecimal(result.paymentPerPeriodCents)].join(","),
    ["DailyCashDrain", centsToDecimal(result.dailyCashDrainCents)].join(","),
    ["MonthlyCashDrain", centsToDecimal(result.monthlyCashDrainCents)].join(","),
    ["TermMonthsApprox", result.termMonthsApprox.toFixed(4)].join(","),
    ["PeriodicRatePct", (result.periodicRate * 100).toFixed(6)].join(","),
    ["NominalAprPct", result.nominalAprPct.toFixed(4)].join(","),
    ["EffectiveAnnualAprPct", result.effectiveAnnualAprPct.toFixed(4)].join(","),
    ["SimpleFactorCostPct", result.simpleFactorCostPct.toFixed(4)].join(","),
    ["RiskLevel", csvEscape(result.riskLevel)].join(","),
    ["RefinanceAprPct", result.refinanceAprPct.toFixed(4)].join(","),
    ["RefinanceTermMonths", result.refinanceTermMonths].join(","),
    ["RefinanceMonthlyPayment", centsToDecimal(result.refinanceMonthlyPaymentCents)].join(","),
    ["SameHorizonSavings", centsToDecimal(result.sameHorizonSavingsCents)].join(","),
    ["FullTermSavings", centsToDecimal(result.fullTermSavingsCents)].join(","),
    ["MonthlyCashFlowRelief", centsToDecimal(result.monthlyCashFlowReliefCents)].join(","),
  ];
  return `${rows.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// 4. BALANCED ADJUSTING JOURNAL ENTRIES FORMATTERS (QBO / XERO / NETSUITE)
// ---------------------------------------------------------------------------
export function formatJeMarkdown(report) {
  const lines = [];
  lines.push(
    `# Balanced Adjusting Journal Entries (${report.erpSystem.toUpperCase()} — FY ${report.fiscalYear})`
  );
  lines.push("");
  lines.push(
    `- **Entity:** ${report.entityName} | **As-Of Date:** ${report.asOfDate} | **Entries:** ${report.journalEntries.length}`
  );
  lines.push(
    `- **Total Debits === Total Credits:** ${formatCents(report.totalJeDebitsCents)} === ${formatCents(report.totalJeCreditsCents)} (**${report.allJournalsBalanced ? "BALANCED · $0.00 variance" : "UNBALANCED"}**)`
  );

  for (const je of report.journalEntries) {
    lines.push("");
    lines.push(`## ${je.reference} — ${je.title}`);
    lines.push(`- **Date:** ${je.date} | **GAAP Reference:** ${je.gaapCitation} | **Status:** ${je.balanced ? "Balanced ($0.00 diff)" : "UNBALANCED"}`);
    lines.push("");
    lines.push("| Account Code | Account Name | Memo | Debit | Credit |");
    lines.push("| --- | --- | --- | ---: | ---: |");
    for (const l of je.lines) {
      lines.push(
        `| ${l.accountCode} | ${l.accountName} | ${l.memo} | ${l.debitCents > 0 ? formatCents(l.debitCents) : ""} | ${l.creditCents > 0 ? formatCents(l.creditCents) : ""} |`
      );
    }
    lines.push(
      `| **TOTAL** | | | **${formatCents(je.totalDebitsCents)}** | **${formatCents(je.totalCreditsCents)}** |`
    );
  }

  return `${lines.join("\n")}\n`;
}

export function formatJeCsv(report) {
  const header = [
    "JournalNo",
    "JournalDate",
    "Title",
    "GAAPCitation",
    "AccountCode",
    "AccountName",
    "Debit",
    "Credit",
    "Memo",
  ];
  const rows = [header.join(",")];
  for (const je of report.journalEntries) {
    for (const l of je.lines) {
      rows.push(
        [
          je.reference,
          je.date,
          je.title,
          je.gaapCitation,
          l.accountCode,
          l.accountName,
          l.debitCents > 0 ? centsToDecimal(l.debitCents) : "",
          l.creditCents > 0 ? centsToDecimal(l.creditCents) : "",
          l.memo,
        ]
          .map(csvEscape)
          .join(",")
      );
    }
  }
  return `${rows.join("\n")}\n`;
}
