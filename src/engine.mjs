/**
 * asc470-debt-schedule-mca-apr-cli — Core Debt Schedule, ASC 470, ASC 835-30 & MCA IRR Engine
 *
 * Pure zero-dependency ESM implementation with 100% integer-cent mathematical parity
 * with DebtScheduleSheet (https://debtschedule.hanzilla.co).
 *
 * Supports:
 * - Multi-loan FY Rollforward (Beg + Draws - Principal Paid = Ending, $0.00 tie-out)
 * - Facility types: fixed_term, floating_sofr (+ rate floor), io_balloon,
 *   equipment_note, sba_eidl (3.75% + deferred interest priority), revolving_loc, mca_factor
 * - ASC 470-10-50-1 5-Year Maturity Footnote (Yr 1..5 + Thereafter === Ending Principal)
 * - ASC 470-10-45-1 Covenant Violation Without Waiver CPLTD acceleration
 * - ASC 835-30 Unamortized Debt Issuance Cost contra-liability amortization
 * - Actual/360 vs. Actual/365 daily accrued interest & per-diem calculation
 * - Balanced QBO / Xero / NetSuite adjusting journal entries (DR === CR to $0.00)
 * - MCA Factor-Rate True Effective APR IRR Solver (monotonic bisection to 1e-12)
 *   + SBA 7(a) / Bank Term Loan Refinance Savings Calculator
 */

export const FACILITY_TYPE_LABELS = {
  fixed_term: "Fixed-Rate Term Loan",
  floating_sofr: "SOFR / Prime Floating Loan",
  io_balloon: "Interest-Only + Balloon Note",
  equipment_note: "Equipment Financing Note",
  sba_eidl: "SBA EIDL 3.75% 30-Yr Loan",
  revolving_loc: "Revolving Line of Credit (LOC)",
  mca_factor: "MCA / Factor-Rate Advance",
};

export const VALID_FACILITY_TYPES = new Set(Object.keys(FACILITY_TYPE_LABELS));
export const VALID_DAY_COUNTS = new Set(["actual_365", "actual_360"]);
export const VALID_ERP_SYSTEMS = new Set(["qbo", "xero", "netsuite"]);
export const VALID_MCA_FREQUENCIES = new Set(["daily_business", "weekly"]);

export const DEFAULT_STANDALONE_MCA = {
  advanceAmountCents: 8500000, // $85,000
  factorRate: 1.38,
  originationFeePct: 3.0,
  paymentFrequency: "daily_business",
  paymentCount: 180, // 180 business days (~8.57 months)
  refinanceAprPct: 10.5,
  refinanceTermMonths: 24,
  refinanceOrigFeePct: 2.0,
};

export function roundCents(val) {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val);
}

export function formatCents(cents, showSign = false) {
  const safe = roundCents(cents);
  const abs = Math.abs(safe) / 100;
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (safe < 0) return `-$${formatted}`;
  if (showSign && safe > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatDollarsWhole(cents, showSign = false) {
  const safe = roundCents(cents);
  const abs = Math.round(Math.abs(safe) / 100);
  const formatted = abs.toLocaleString("en-US");
  if (safe < 0) return `-$${formatted}`;
  if (showSign && safe > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatPct(pctValue, decimals = 2) {
  if (!Number.isFinite(pctValue)) return "0.00%";
  return `${pctValue.toFixed(decimals)}%`;
}

// UTC date parsing to avoid local timezone drift
export function parseIsoDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "").trim());
  if (!m) return new Date(Date.UTC(2026, 11, 31));
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function toIsoDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function daysBetween(startIso, endIso) {
  const a = parseIsoDate(startIso).getTime();
  const b = parseIsoDate(endIso).getTime();
  return Math.round((b - a) / 86400000);
}

export function daysInMonthUtc(year, monthIndex0) {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

export function addMonthsIso(startIso, monthsToAdd, fixedDay) {
  const d = parseIsoDate(startIso);
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const maxDay = daysInMonthUtc(targetYear, targetMonth);
  const desiredDay = fixedDay ?? d.getUTCDate();
  const clampedDay = Math.max(1, Math.min(desiredDay, maxDay));
  return toIsoDate(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function addBusinessDaysIso(startIso, bizDays) {
  const d = parseIsoDate(startIso);
  let remaining = Math.max(0, Math.round(bizDays));
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      remaining--;
    }
  }
  return toIsoDate(d);
}

export function countBusinessDaysBetween(startIso, endIso) {
  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (end.getTime() <= start.getTime()) return 0;
  let count = 0;
  const cur = new Date(start.getTime());
  while (cur.getTime() < end.getTime()) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

export function getEffectiveAnnualRatePct(f) {
  if (f.facilityType === "floating_sofr") {
    const idx = Number.isFinite(f.indexRatePct) ? Number(f.indexRatePct) : 4.35;
    const spread = Number.isFinite(f.spreadPct) ? Number(f.spreadPct) : 2.75;
    const floor = Number.isFinite(f.rateFloorPct) ? Number(f.rateFloorPct) : 0;
    return Math.max(floor, idx + spread);
  }
  if (f.facilityType === "sba_eidl") {
    return Number.isFinite(f.annualRatePct) && f.annualRatePct > 0
      ? f.annualRatePct
      : 3.75;
  }
  return Math.max(0, Number(f.annualRatePct) || 0);
}

export function computeMonthlyPmtCents(principalCents, annualRatePct, amortMonths) {
  if (principalCents <= 0 || amortMonths <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r <= 1e-12) {
    return roundCents(principalCents / amortMonths);
  }
  const factor = Math.pow(1 + r, amortMonths);
  const pmt = (principalCents * (r * factor)) / (factor - 1);
  return roundCents(pmt);
}

export function computeDailyAccruedInterest(
  balanceCents,
  annualRatePct,
  daysAccrued,
  convention = "actual_365"
) {
  if (balanceCents <= 0 || annualRatePct <= 0 || daysAccrued <= 0) {
    return { perDiemCents: 0, accruedCents: 0 };
  }
  const divisor = convention === "actual_360" ? 360 : 365;
  const exactPerDiem = (balanceCents * (annualRatePct / 100)) / divisor;
  return {
    perDiemCents: roundCents(exactPerDiem),
    accruedCents: roundCents(exactPerDiem * daysAccrued),
  };
}

/**
 * Solves exact periodic IRR r such that PV(payment, r, n) = netFunded using
 * monotonic bisection to 1e-12 precision. Guaranteed convergence for any positive cost.
 */
export function solvePeriodicIrr(netFunded, payment, periods) {
  if (netFunded <= 0 || payment <= 0 || periods <= 0) return 0;
  const totalPaid = payment * periods;
  if (totalPaid <= netFunded) return 0;

  let lo = 0;
  let hi = 5.0; // 500% per single period upper bound
  for (let i = 0; i < 90; i++) {
    const mid = (lo + hi) / 2;
    let pv;
    if (mid < 1e-12) {
      pv = payment * periods;
    } else {
      pv = (payment * (1 - Math.pow(1 + mid, -periods))) / mid;
    }
    if (pv > netFunded) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * Full MCA / Factor-Rate True Effective APR Trap Detector + Refinance Savings Analyzer
 */
export function analyzeMca(input) {
  const advanceAmountCents = Math.max(0, roundCents(input.advanceAmountCents));
  const factorRate = Math.max(1.0, Number(input.factorRate) || 1.0);
  const origPct = Math.max(0, Math.min(50, Number(input.originationFeePct) || 0));
  const paymentCount = Math.max(1, Math.round(input.paymentCount || 1));
  const paymentFrequency =
    input.paymentFrequency === "weekly" ? "weekly" : "daily_business";
  const periodsPerYear = paymentFrequency === "weekly" ? 52 : 252;

  const originationFeeCents = roundCents((advanceAmountCents * origPct) / 100);
  const netFundedCents = Math.max(1, advanceAmountCents - originationFeeCents);
  const totalPaybackCents = roundCents(advanceAmountCents * factorRate);
  const totalDollarCostCents = Math.max(0, totalPaybackCents - netFundedCents);

  const exactPaymentPerPeriod = totalPaybackCents / paymentCount;
  const paymentPerPeriodCents = roundCents(exactPaymentPerPeriod);

  const periodicRate = solvePeriodicIrr(
    netFundedCents,
    exactPaymentPerPeriod,
    paymentCount
  );
  const nominalAprPct = periodicRate * periodsPerYear * 100;
  const effectiveAnnualAprPct =
    (Math.pow(1 + periodicRate, periodsPerYear) - 1) * 100;

  const simpleFactorCostPct =
    netFundedCents > 0 ? (totalDollarCostCents / netFundedCents) * 100 : 0;

  const termMonthsApprox = (paymentCount / periodsPerYear) * 12;
  const dailyCashDrainCents =
    paymentFrequency === "daily_business"
      ? paymentPerPeriodCents
      : roundCents(exactPaymentPerPeriod / 5);
  const monthlyCashDrainCents =
    paymentFrequency === "daily_business"
      ? roundCents(exactPaymentPerPeriod * 21)
      : roundCents((exactPaymentPerPeriod * 52) / 12);

  const riskLevel =
    effectiveAnnualAprPct >= 60
      ? "Predatory Trap"
      : effectiveAnnualAprPct >= 30
      ? "High Cost"
      : "Moderate";

  // Refinance comparison vs SBA 7(a) / Bank Term Loan for same advance amount
  const refiApr = Math.max(0, Number(input.refinanceAprPct) || 10.5);
  const refiMonths = Math.max(6, Math.round(input.refinanceTermMonths || 24));
  const refiOrigFeePct = Math.max(0, Number(input.refinanceOrigFeePct) || 0);
  const refiOrigFeeCents = roundCents((advanceAmountCents * refiOrigFeePct) / 100);
  const refiMonthlyPaymentCents = computeMonthlyPmtCents(
    advanceAmountCents,
    refiApr,
    refiMonths
  );
  const refiFullTermTotalCostCents =
    Math.max(0, refiMonthlyPaymentCents * refiMonths - advanceAmountCents) +
    refiOrigFeeCents;

  // Same-horizon term loan comparison (paying off over exact MCA term months)
  const sameHorizonMonths = Math.max(1, Math.round(termMonthsApprox));
  const sameHorizonPmt = computeMonthlyPmtCents(
    advanceAmountCents,
    refiApr,
    sameHorizonMonths
  );
  const refinanceSameHorizonInterestCents =
    Math.max(0, sameHorizonPmt * sameHorizonMonths - advanceAmountCents) +
    refiOrigFeeCents;

  const sameHorizonSavingsCents =
    totalDollarCostCents - refinanceSameHorizonInterestCents;
  const fullTermSavingsCents =
    totalDollarCostCents - refiFullTermTotalCostCents;
  const monthlyCashFlowReliefCents =
    monthlyCashDrainCents - refiMonthlyPaymentCents;

  return {
    advanceAmountCents,
    originationFeeCents,
    netFundedCents,
    totalPaybackCents,
    totalDollarCostCents,
    paymentFrequency,
    paymentCount,
    paymentPerPeriodCents,
    dailyCashDrainCents,
    monthlyCashDrainCents,
    termMonthsApprox,
    periodsPerYear,
    periodicRate,
    nominalAprPct,
    effectiveAnnualAprPct,
    simpleFactorCostPct,
    riskLevel,
    refinancePrincipalCents: advanceAmountCents,
    refinanceAprPct: refiApr,
    refinanceTermMonths: refiMonths,
    refinanceMonthlyPaymentCents: refiMonthlyPaymentCents,
    refinanceSameHorizonInterestCents,
    refinanceFullTermTotalCostCents: refiFullTermTotalCostCents,
    sameHorizonSavingsCents,
    fullTermSavingsCents,
    monthlyCashFlowReliefCents,
  };
}

function emptyBuckets() {
  return {
    year1Cents: 0,
    year2Cents: 0,
    year3Cents: 0,
    year4Cents: 0,
    year5Cents: 0,
    thereafterCents: 0,
    totalCents: 0,
  };
}

function addPrincipalToBucket(buckets, paymentYear, asOfYear, principalCents) {
  if (principalCents === 0) return;
  const delta = paymentYear - asOfYear;
  if (delta <= 1) {
    buckets.year1Cents += principalCents;
  } else if (delta === 2) {
    buckets.year2Cents += principalCents;
  } else if (delta === 3) {
    buckets.year3Cents += principalCents;
  } else if (delta === 4) {
    buckets.year4Cents += principalCents;
  } else if (delta === 5) {
    buckets.year5Cents += principalCents;
  } else {
    buckets.thereafterCents += principalCents;
  }
  buckets.totalCents =
    buckets.year1Cents +
    buckets.year2Cents +
    buckets.year3Cents +
    buckets.year4Cents +
    buckets.year5Cents +
    buckets.thereafterCents;
}

/**
 * Computes ASC 835-30 straight-line Debt Issuance Cost (contra-liability) amortization
 * over the facility's contractual term through fiscalYear / asOfDate.
 */
export function computeDicAmortization(
  origDicCents,
  originationDate,
  maturityDate,
  fiscalYear,
  asOfDate,
  endingPrincipalCents
) {
  const totalDic = Math.max(0, roundCents(origDicCents));
  if (totalDic === 0) {
    return {
      beginningUnamortizedDicCents: 0,
      periodDicAmortizationCents: 0,
      endingUnamortizedDicCents: 0,
    };
  }

  const totalDays = Math.max(1, daysBetween(originationDate, maturityDate));
  const yearStart = `${fiscalYear}-01-01`;
  const priorEnd = `${fiscalYear - 1}-12-31`;

  // Not yet originated as of asOfDate
  if (daysBetween(originationDate, asOfDate) < 0) {
    return {
      beginningUnamortizedDicCents: 0,
      periodDicAmortizationCents: 0,
      endingUnamortizedDicCents: 0,
    };
  }

  const daysBeforeYear = Math.max(
    0,
    Math.min(totalDays, daysBetween(originationDate, priorEnd))
  );
  const priorAmort =
    daysBetween(originationDate, yearStart) > 0
      ? roundCents((totalDic * daysBeforeYear) / totalDays)
      : 0;
  const beginningUnamortizedDicCents =
    daysBetween(originationDate, yearStart) > 0
      ? Math.max(0, totalDic - priorAmort)
      : totalDic;

  if (endingPrincipalCents <= 0) {
    // Fully paid off or matured by asOfDate -> write off remaining unamortized DIC
    return {
      beginningUnamortizedDicCents,
      periodDicAmortizationCents: beginningUnamortizedDicCents,
      endingUnamortizedDicCents: 0,
    };
  }

  const daysElapsedAtAsOf = Math.max(
    0,
    Math.min(totalDays, daysBetween(originationDate, asOfDate))
  );
  const cumAmortAtAsOf = roundCents((totalDic * daysElapsedAtAsOf) / totalDays);
  const endingUnamortizedDicCents = Math.max(0, totalDic - cumAmortAtAsOf);
  const periodDicAmortizationCents = Math.max(
    0,
    beginningUnamortizedDicCents - endingUnamortizedDicCents
  );

  return {
    beginningUnamortizedDicCents,
    periodDicAmortizationCents,
    endingUnamortizedDicCents,
  };
}

/**
 * Computes exact schedule, FY rollforward, as-of accrued interest, ASC 835-30 DIC,
 * and ASC 470 5-year maturity buckets for a single facility.
 */
export function computeFacilitySchedule(facility, fiscalYear, asOfDate) {
  const yearStartIso = `${fiscalYear}-01-01`;
  const asOfYear = parseIsoDate(asOfDate).getUTCFullYear();
  const effectiveAnnualRatePct = getEffectiveAnnualRatePct(facility);

  // Branch A: Revolving Line of Credit (LOC)
  if (facility.facilityType === "revolving_loc") {
    const beg = Math.max(0, roundCents(facility.locBeginningBalanceCents ?? 0));
    const draws = Math.max(0, roundCents(facility.locPeriodDrawsCents ?? 0));
    const rawRepay = Math.max(
      0,
      roundCents(facility.locPeriodRepaymentsCents ?? 0)
    );
    const paid = Math.min(beg + draws, rawRepay);
    const ending = beg + draws - paid;
    const maturityDate = facility.locMaturityDate || `${asOfYear + 1}-09-30`;

    // Days accrued since last monthly sweep/payment date in as-of month
    const payDay = Math.max(1, Math.min(28, facility.paymentDayOfMonth || 15));
    const asOfD = parseIsoDate(asOfDate);
    const lastSweepIso = toIsoDate(
      new Date(
        Date.UTC(
          asOfD.getUTCFullYear(),
          asOfD.getUTCMonth(),
          Math.min(payDay, asOfD.getUTCDate())
        )
      )
    );
    const daysAccruedAtAsOf = Math.max(0, daysBetween(lastSweepIso, asOfDate));
    const accrual = computeDailyAccruedInterest(
      ending,
      effectiveAnnualRatePct,
      daysAccruedAtAsOf,
      facility.dayCountConvention
    );

    // Annual cash interest on average balance using day-count convention
    const avgBal = (beg + ending) / 2;
    const annualDayFactor =
      facility.dayCountConvention === "actual_360" ? 365 / 360 : 1.0;
    const totalAnnualInterest = roundCents(
      avgBal * (effectiveAnnualRatePct / 100) * annualDayFactor
    );
    const periodCashInterestCents = Math.max(
      0,
      totalAnnualInterest - accrual.accruedCents
    );

    const dic = computeDicAmortization(
      facility.debtIssuanceCostCents,
      facility.originationDate,
      maturityDate,
      fiscalYear,
      asOfDate,
      ending
    );

    const contractualMaturities = emptyBuckets();
    if (ending > 0) {
      const matYear = parseIsoDate(maturityDate).getUTCFullYear();
      const daysToMat = daysBetween(asOfDate, maturityDate);
      const bucketYear = daysToMat <= 366 ? asOfYear + 1 : matYear;
      addPrincipalToBucket(contractualMaturities, bucketYear, asOfYear, ending);
    }

    const covenantAcceleratedCents =
      facility.covenantViolationNoWaiver && ending > contractualMaturities.year1Cents
        ? ending - contractualMaturities.year1Cents
        : 0;
    const currentPortionCpltdCents =
      contractualMaturities.year1Cents + covenantAcceleratedCents;
    const longTermGrossCents = Math.max(0, ending - currentPortionCpltdCents);
    const longTermNetCents = Math.max(
      0,
      longTermGrossCents - dic.endingUnamortizedDicCents
    );

    const scheduleRows =
      ending > 0
        ? [
            {
              periodIndex: 1,
              paymentDate: maturityDate,
              fiscalYear: parseIsoDate(maturityDate).getUTCFullYear(),
              beginningBalanceCents: ending,
              paymentCents: ending + accrual.accruedCents,
              interestCents: accrual.accruedCents,
              principalCents: ending,
              deferredInterestPaidCents: 0,
              endingBalanceCents: 0,
            },
          ]
        : [];

    return {
      facility,
      effectiveAnnualRatePct,
      monthlyPaymentCents: roundCents(
        (ending * (effectiveAnnualRatePct / 100)) / 12
      ),
      maturityDate,
      beginningPrincipalCents: beg,
      periodDrawsCents: draws,
      periodPrincipalPaidCents: paid,
      endingPrincipalCents: ending,
      rollforwardTieOutDiffCents: beg + draws - paid - ending,
      periodCashInterestCents,
      periodDeferredInterestPaidCents: 0,
      endingDeferredInterestCents: 0,
      daysAccruedAtAsOf,
      perDiemInterestCents: accrual.perDiemCents,
      accruedInterestAtAsOfCents: accrual.accruedCents,
      ...dic,
      netCarryingValueCents: Math.max(0, ending - dic.endingUnamortizedDicCents),
      contractualMaturities,
      currentPortionCpltdCents,
      longTermGrossCents,
      longTermNetCents,
      covenantAcceleratedCents,
      footnoteTieOutDiffCents: contractualMaturities.totalCents - ending,
      scheduleRows,
    };
  }

  // Branch B: Merchant Cash Advance (MCA) / Factor-Rate Loan
  if (facility.facilityType === "mca_factor") {
    const advance = Math.max(0, roundCents(facility.originalPrincipalCents));
    const factorRate = Math.max(1.0, Number(facility.mcaFactorRate) || 1.35);
    const origFeePct = Math.max(0, Number(facility.mcaOriginationFeePct) || 0);
    const freq = facility.mcaPaymentFrequency || "daily_business";
    const count = Math.max(1, Math.round(facility.mcaPaymentCount || 180));

    const mcaAnalysis = analyzeMca({
      advanceAmountCents: advance,
      factorRate,
      originationFeePct: origFeePct,
      paymentFrequency: freq,
      paymentCount: count,
      refinanceAprPct: facility.mcaRefinanceAprPct ?? 10.5,
      refinanceTermMonths: facility.mcaRefinanceTermMonths ?? 24,
      refinanceOrigFeePct: 2.0,
    });

    // Build exact constant-yield amortization across the N payments on Gross Advance
    const grossPeriodicRate = solvePeriodicIrr(
      advance,
      mcaAnalysis.totalPaybackCents / count,
      count
    );

    const scheduleRows = [];
    let balance = advance;
    let totalPaybackRemaining = mcaAnalysis.totalPaybackCents;
    let curDate = facility.originationDate;

    for (let i = 1; i <= count; i++) {
      if (freq === "daily_business") {
        curDate = addBusinessDaysIso(curDate, 1);
      } else {
        const d = parseIsoDate(curDate);
        d.setUTCDate(d.getUTCDate() + 7);
        curDate = toIsoDate(d);
      }

      const isLast = i === count;
      const payment = isLast
        ? totalPaybackRemaining
        : Math.min(totalPaybackRemaining, mcaAnalysis.paymentPerPeriodCents);
      totalPaybackRemaining = Math.max(0, totalPaybackRemaining - payment);

      const interest = isLast
        ? Math.max(0, payment - balance)
        : Math.min(payment, roundCents(balance * grossPeriodicRate));
      const principal = isLast ? balance : Math.min(balance, payment - interest);
      const nextBalance = Math.max(0, balance - principal);

      scheduleRows.push({
        periodIndex: i,
        paymentDate: curDate,
        fiscalYear: parseIsoDate(curDate).getUTCFullYear(),
        beginningBalanceCents: balance,
        paymentCents: principal + interest,
        interestCents: interest,
        principalCents: principal,
        deferredInterestPaidCents: 0,
        endingBalanceCents: nextBalance,
      });

      balance = nextBalance;
      if (balance <= 0) break;
    }

    const maturityDate =
      scheduleRows.length > 0
        ? scheduleRows[scheduleRows.length - 1].paymentDate
        : facility.originationDate;

    const originatedBeforeYear =
      daysBetween(facility.originationDate, yearStartIso) > 0;
    const originatedByAsOf = daysBetween(facility.originationDate, asOfDate) >= 0;

    let priorPrincipalPaid = 0;
    let periodPrincipalPaidCents = 0;
    let periodCashInterestCents = 0;
    const contractualMaturities = emptyBuckets();

    for (const row of scheduleRows) {
      if (daysBetween(row.paymentDate, yearStartIso) > 0) {
        priorPrincipalPaid += row.principalCents;
      } else if (daysBetween(row.paymentDate, asOfDate) >= 0) {
        periodPrincipalPaidCents += row.principalCents;
        periodCashInterestCents += row.interestCents;
      } else if (originatedByAsOf) {
        addPrincipalToBucket(
          contractualMaturities,
          row.fiscalYear,
          asOfYear,
          row.principalCents
        );
      }
    }

    const beginningPrincipalCents = originatedBeforeYear
      ? Math.max(0, advance - priorPrincipalPaid)
      : 0;
    const periodDrawsCents =
      !originatedBeforeYear && originatedByAsOf ? advance : 0;
    const endingPrincipalCents =
      beginningPrincipalCents + periodDrawsCents - periodPrincipalPaidCents;

    // For MCA origination fee treated as ASC 835-30 debt issuance cost if set
    const dicAmount =
      facility.debtIssuanceCostCents > 0
        ? facility.debtIssuanceCostCents
        : mcaAnalysis.originationFeeCents;
    const dic = computeDicAmortization(
      dicAmount,
      facility.originationDate,
      maturityDate,
      fiscalYear,
      asOfDate,
      endingPrincipalCents
    );

    // Accrual between last ACH pull on/before asOfDate and asOfDate
    const lastPaidRow = [...scheduleRows]
      .reverse()
      .find((r) => daysBetween(r.paymentDate, asOfDate) >= 0);
    const daysAccruedAtAsOf =
      endingPrincipalCents > 0 && lastPaidRow
        ? Math.max(0, daysBetween(lastPaidRow.paymentDate, asOfDate))
        : 0;
    const accrual = computeDailyAccruedInterest(
      endingPrincipalCents,
      mcaAnalysis.nominalAprPct,
      daysAccruedAtAsOf,
      facility.dayCountConvention
    );

    const covenantAcceleratedCents =
      facility.covenantViolationNoWaiver &&
      endingPrincipalCents > contractualMaturities.year1Cents
        ? endingPrincipalCents - contractualMaturities.year1Cents
        : 0;
    const currentPortionCpltdCents =
      contractualMaturities.year1Cents + covenantAcceleratedCents;
    const longTermGrossCents = Math.max(
      0,
      endingPrincipalCents - currentPortionCpltdCents
    );
    const longTermNetCents = Math.max(
      0,
      longTermGrossCents - dic.endingUnamortizedDicCents
    );

    return {
      facility,
      effectiveAnnualRatePct: mcaAnalysis.effectiveAnnualAprPct,
      monthlyPaymentCents: mcaAnalysis.monthlyCashDrainCents,
      maturityDate,
      beginningPrincipalCents,
      periodDrawsCents,
      periodPrincipalPaidCents,
      endingPrincipalCents,
      rollforwardTieOutDiffCents:
        beginningPrincipalCents +
        periodDrawsCents -
        periodPrincipalPaidCents -
        endingPrincipalCents,
      periodCashInterestCents,
      periodDeferredInterestPaidCents: 0,
      endingDeferredInterestCents: 0,
      daysAccruedAtAsOf,
      perDiemInterestCents: accrual.perDiemCents,
      accruedInterestAtAsOfCents: accrual.accruedCents,
      ...dic,
      netCarryingValueCents: Math.max(
        0,
        endingPrincipalCents - dic.endingUnamortizedDicCents
      ),
      contractualMaturities,
      currentPortionCpltdCents,
      longTermGrossCents,
      longTermNetCents,
      covenantAcceleratedCents,
      footnoteTieOutDiffCents:
        contractualMaturities.totalCents - endingPrincipalCents,
      mcaAnalysis,
      scheduleRows,
    };
  }

  // Branch C: Amortizing Loans (Fixed Term, SOFR Floating, IO+Balloon, Equipment Note, SBA EIDL)
  const originalPrincipal = Math.max(0, roundCents(facility.originalPrincipalCents));
  const termMonths = Math.max(1, Math.round(facility.termMonths || 60));
  const ioMonths = Math.max(
    0,
    Math.min(termMonths, Math.round(facility.interestOnlyMonths || 0))
  );
  const maturityMonths =
    facility.balloonMonths &&
    facility.balloonMonths > 0 &&
    facility.balloonMonths < termMonths
      ? Math.round(facility.balloonMonths)
      : termMonths;
  const amortizingMonths = Math.max(1, termMonths - ioMonths);
  const payDay = Math.max(1, Math.min(28, facility.paymentDayOfMonth || 1));
  const extraMonthly = Math.max(
    0,
    roundCents(facility.extraMonthlyPrincipalCents || 0)
  );

  // Level P&I payment after any IO period
  const levelPmtCents =
    ioMonths >= maturityMonths
      ? roundCents((originalPrincipal * (effectiveAnnualRatePct / 100)) / 12)
      : computeMonthlyPmtCents(
          originalPrincipal,
          effectiveAnnualRatePct,
          amortizingMonths
        );

  const scheduleRows = [];
  let balance = originalPrincipal;
  let deferredInterestBal =
    facility.facilityType === "sba_eidl"
      ? Math.max(0, roundCents(facility.deferredInterestStartCents || 0))
      : 0;
  let prevDate = facility.originationDate;

  for (let m = 1; m <= maturityMonths; m++) {
    if (balance <= 0 && deferredInterestBal <= 0) break;
    const payDate = addMonthsIso(facility.originationDate, m, payDay);
    const actualDays = Math.max(28, Math.min(31, daysBetween(prevDate, payDate)));
    const divisor = facility.dayCountConvention === "actual_360" ? 360 : 365;

    // For actual_360 apply actualDays/360 ("banker's year" = ~1.39% more interest than 365)
    // For actual_365 apply standard annualRate / 12 for fixed level amortization consistency
    const periodInterest =
      facility.dayCountConvention === "actual_360"
        ? roundCents((balance * (effectiveAnnualRatePct / 100) * actualDays) / divisor)
        : roundCents((balance * (effectiveAnnualRatePct / 100)) / 12);

    const isIo = m <= ioMonths;
    const isMaturity = m === maturityMonths;

    let principal = 0;
    let deferredPaid = 0;
    let totalPayment = 0;

    if (isMaturity) {
      // Balloon / final payoff clears 100% of remaining principal & deferred interest
      principal = balance;
      deferredPaid = deferredInterestBal;
      totalPayment = periodInterest + deferredPaid + principal;
    } else if (isIo) {
      principal = Math.min(balance, extraMonthly);
      totalPayment = periodInterest + principal;
    } else {
      const scheduledBase = Math.max(levelPmtCents, periodInterest);
      let remainingCashAfterCurrentInterest = Math.max(
        0,
        scheduledBase - periodInterest
      );

      // SBA EIDL rule: cash payment after current interest satisfies historical deferred interest first
      if (deferredInterestBal > 0 && remainingCashAfterCurrentInterest > 0) {
        deferredPaid = Math.min(
          deferredInterestBal,
          remainingCashAfterCurrentInterest
        );
        remainingCashAfterCurrentInterest -= deferredPaid;
      }

      principal = Math.min(balance, remainingCashAfterCurrentInterest + extraMonthly);
      totalPayment = periodInterest + deferredPaid + principal;
    }

    const nextBalance = Math.max(0, balance - principal);
    deferredInterestBal = Math.max(0, deferredInterestBal - deferredPaid);

    scheduleRows.push({
      periodIndex: m,
      paymentDate: payDate,
      fiscalYear: parseIsoDate(payDate).getUTCFullYear(),
      beginningBalanceCents: balance,
      paymentCents: totalPayment,
      interestCents: periodInterest,
      principalCents: principal,
      deferredInterestPaidCents: deferredPaid,
      endingBalanceCents: nextBalance,
    });

    balance = nextBalance;
    prevDate = payDate;
  }

  const maturityDate =
    scheduleRows.length > 0
      ? scheduleRows[scheduleRows.length - 1].paymentDate
      : addMonthsIso(facility.originationDate, maturityMonths, payDay);

  const originatedBeforeYear =
    daysBetween(facility.originationDate, yearStartIso) > 0;
  const originatedByAsOf = daysBetween(facility.originationDate, asOfDate) >= 0;

  let priorPrincipalPaid = 0;
  let periodPrincipalPaidCents = 0;
  let periodCashInterestCents = 0;
  let periodDeferredInterestPaidCents = 0;
  const contractualMaturities = emptyBuckets();

  for (const row of scheduleRows) {
    if (daysBetween(row.paymentDate, yearStartIso) > 0) {
      priorPrincipalPaid += row.principalCents;
    } else if (daysBetween(row.paymentDate, asOfDate) >= 0) {
      periodPrincipalPaidCents += row.principalCents;
      periodCashInterestCents += row.interestCents;
      periodDeferredInterestPaidCents += row.deferredInterestPaidCents;
    } else if (originatedByAsOf) {
      addPrincipalToBucket(
        contractualMaturities,
        row.fiscalYear,
        asOfYear,
        row.principalCents
      );
    }
  }

  const beginningPrincipalCents = originatedBeforeYear
    ? Math.max(0, originalPrincipal - priorPrincipalPaid)
    : 0;
  const periodDrawsCents =
    !originatedBeforeYear && originatedByAsOf ? originalPrincipal : 0;
  const endingPrincipalCents =
    beginningPrincipalCents + periodDrawsCents - periodPrincipalPaidCents;

  // Remaining deferred interest at asOfDate
  const totalDeferredPaidUpToAsOf = scheduleRows
    .filter((r) => daysBetween(r.paymentDate, asOfDate) >= 0)
    .reduce((sum, r) => sum + r.deferredInterestPaidCents, 0);
  const endingDeferredInterestCents =
    facility.facilityType === "sba_eidl"
      ? Math.max(
          0,
          roundCents(facility.deferredInterestStartCents || 0) -
            totalDeferredPaidUpToAsOf
        )
      : 0;

  // Daily Accrued Interest from last payment date on/before asOfDate to asOfDate
  const lastPaidRow = [...scheduleRows]
    .reverse()
    .find((r) => daysBetween(r.paymentDate, asOfDate) >= 0);
  const accrualAnchorDate = lastPaidRow
    ? lastPaidRow.paymentDate
    : facility.originationDate;
  const daysAccruedAtAsOf =
    endingPrincipalCents > 0 && originatedByAsOf
      ? Math.max(0, daysBetween(accrualAnchorDate, asOfDate))
      : 0;

  const accrual = computeDailyAccruedInterest(
    endingPrincipalCents,
    effectiveAnnualRatePct,
    daysAccruedAtAsOf,
    facility.dayCountConvention
  );

  const dic = computeDicAmortization(
    facility.debtIssuanceCostCents,
    facility.originationDate,
    maturityDate,
    fiscalYear,
    asOfDate,
    endingPrincipalCents
  );

  const covenantAcceleratedCents =
    facility.covenantViolationNoWaiver &&
    endingPrincipalCents > contractualMaturities.year1Cents
      ? endingPrincipalCents - contractualMaturities.year1Cents
      : 0;
  const currentPortionCpltdCents =
    contractualMaturities.year1Cents + covenantAcceleratedCents;
  const longTermGrossCents = Math.max(
    0,
    endingPrincipalCents - currentPortionCpltdCents
  );
  const longTermNetCents = Math.max(
    0,
    longTermGrossCents - dic.endingUnamortizedDicCents
  );

  return {
    facility,
    effectiveAnnualRatePct,
    monthlyPaymentCents: levelPmtCents,
    maturityDate,
    beginningPrincipalCents,
    periodDrawsCents,
    periodPrincipalPaidCents,
    endingPrincipalCents,
    rollforwardTieOutDiffCents:
      beginningPrincipalCents +
      periodDrawsCents -
      periodPrincipalPaidCents -
      endingPrincipalCents,
    periodCashInterestCents,
    periodDeferredInterestPaidCents,
    endingDeferredInterestCents,
    daysAccruedAtAsOf,
    perDiemInterestCents: accrual.perDiemCents,
    accruedInterestAtAsOfCents: accrual.accruedCents,
    ...dic,
    netCarryingValueCents: Math.max(
      0,
      endingPrincipalCents - dic.endingUnamortizedDicCents
    ),
    contractualMaturities,
    currentPortionCpltdCents,
    longTermGrossCents,
    longTermNetCents,
    covenantAcceleratedCents,
    footnoteTieOutDiffCents:
      contractualMaturities.totalCents - endingPrincipalCents,
    scheduleRows,
  };
}

export function getErpAccountMap(erp = "qbo") {
  if (erp === "xero") {
    return {
      cash: { code: "1010", name: "Business Bank Account" },
      accruedInterestPayable: { code: "2140", name: "Accrued Interest Payable" },
      cpltd: { code: "2250", name: "Current Portion of Long-Term Debt" },
      longTermDebt: { code: "2500", name: "Long-Term Loans & Notes Payable" },
      unamortizedDic: {
        code: "2510",
        name: "Unamortized Debt Issuance Costs (Contra)",
      },
      interestExpense: { code: "7100", name: "Interest Expense" },
      dicAmortExpense: {
        code: "7110",
        name: "Debt Issuance Cost Amortization",
      },
    };
  }
  if (erp === "netsuite") {
    return {
      cash: { code: "1010", name: "1010 Operating Cash — Corporate" },
      accruedInterestPayable: {
        code: "2140",
        name: "2140 Accrued Interest Payable",
      },
      cpltd: {
        code: "2250",
        name: "2250 Current Portion of Long-Term Debt (ASC 470)",
      },
      longTermDebt: {
        code: "2500",
        name: "2500 Long-Term Debt — Notes & Credit Facilities",
      },
      unamortizedDic: {
        code: "2510",
        name: "2510 Unamortized Debt Issuance Costs (ASC 835-30)",
      },
      interestExpense: { code: "7100", name: "7100 Interest Expense — Debt" },
      dicAmortExpense: {
        code: "7110",
        name: "7110 Interest Expense — Debt Issuance Cost Amort",
      },
    };
  }
  // Default: QuickBooks Online (QBO)
  return {
    cash: { code: "1010", name: "Operating Checking Account" },
    accruedInterestPayable: { code: "2140", name: "Accrued Interest Payable" },
    cpltd: { code: "2250", name: "Current Portion of Long-Term Debt (CPLTD)" },
    longTermDebt: { code: "2500", name: "Long-Term Debt — Notes Payable" },
    unamortizedDic: {
      code: "2510",
      name: "Unamortized Debt Issuance Costs (Contra-Liability)",
    },
    interestExpense: { code: "7100", name: "Interest Expense" },
    dicAmortExpense: {
      code: "7110",
      name: "Debt Issuance Cost Amortization Expense",
    },
  };
}

function buildJe(id, date, title, reference, gaapCitation, lines) {
  const cleanLines = lines.filter((l) => l.debitCents > 0 || l.creditCents > 0);
  const totalDebitsCents = cleanLines.reduce((s, l) => s + l.debitCents, 0);
  const totalCreditsCents = cleanLines.reduce((s, l) => s + l.creditCents, 0);
  return {
    id,
    date,
    title,
    reference,
    gaapCitation,
    lines: cleanLines,
    totalDebitsCents,
    totalCreditsCents,
    balanced: totalDebitsCents === totalCreditsCents,
  };
}

/**
 * Full Corporate Multi-Loan Debt Rollforward, ASC 470 Maturity Footnote,
 * ASC 835-30 DIC Amortization, MCA Trap Summary & Balanced ERP Adjusting JEs.
 */
export function runPortfolioReport(workspace) {
  const {
    entityName = "Operating Entity LLC",
    fiscalYear = 2026,
    asOfDate = `${fiscalYear}-12-31`,
    erpSystem = "qbo",
    facilities = [],
  } = workspace;

  const facilityResults = facilities.map((f) =>
    computeFacilitySchedule(f, fiscalYear, asOfDate)
  );

  const totalBeginningPrincipalCents = facilityResults.reduce(
    (s, r) => s + r.beginningPrincipalCents,
    0
  );
  const totalPeriodDrawsCents = facilityResults.reduce(
    (s, r) => s + r.periodDrawsCents,
    0
  );
  const totalPeriodPrincipalPaidCents = facilityResults.reduce(
    (s, r) => s + r.periodPrincipalPaidCents,
    0
  );
  const totalEndingPrincipalCents = facilityResults.reduce(
    (s, r) => s + r.endingPrincipalCents,
    0
  );
  const portfolioRollforwardTieOutDiffCents =
    totalBeginningPrincipalCents +
    totalPeriodDrawsCents -
    totalPeriodPrincipalPaidCents -
    totalEndingPrincipalCents;

  const totalPeriodCashInterestCents = facilityResults.reduce(
    (s, r) => s + r.periodCashInterestCents,
    0
  );
  const totalAccruedInterestAtAsOfCents = facilityResults.reduce(
    (s, r) => s + r.accruedInterestAtAsOfCents,
    0
  );
  const totalPerDiemInterestCents = facilityResults.reduce(
    (s, r) => s + r.perDiemInterestCents,
    0
  );
  const totalDicAmortizationCents = facilityResults.reduce(
    (s, r) => s + r.periodDicAmortizationCents,
    0
  );
  const totalEndingUnamortizedDicCents = facilityResults.reduce(
    (s, r) => s + r.endingUnamortizedDicCents,
    0
  );

  const totalGaapInterestExpenseCents =
    totalPeriodCashInterestCents +
    totalAccruedInterestAtAsOfCents -
    Math.max(0, roundCents(workspace.priorAccruedInterestCents || 0)) +
    totalDicAmortizationCents;

  const weightedRateNumerator = facilityResults.reduce(
    (s, r) => s + r.endingPrincipalCents * r.effectiveAnnualRatePct,
    0
  );
  const weightedAvgRatePct =
    totalEndingPrincipalCents > 0
      ? weightedRateNumerator / totalEndingPrincipalCents
      : 0;

  const totalMaturities = emptyBuckets();
  for (const r of facilityResults) {
    totalMaturities.year1Cents += r.contractualMaturities.year1Cents;
    totalMaturities.year2Cents += r.contractualMaturities.year2Cents;
    totalMaturities.year3Cents += r.contractualMaturities.year3Cents;
    totalMaturities.year4Cents += r.contractualMaturities.year4Cents;
    totalMaturities.year5Cents += r.contractualMaturities.year5Cents;
    totalMaturities.thereafterCents += r.contractualMaturities.thereafterCents;
  }
  totalMaturities.totalCents =
    totalMaturities.year1Cents +
    totalMaturities.year2Cents +
    totalMaturities.year3Cents +
    totalMaturities.year4Cents +
    totalMaturities.year5Cents +
    totalMaturities.thereafterCents;

  const totalCpltdCents = facilityResults.reduce(
    (s, r) => s + r.currentPortionCpltdCents,
    0
  );
  const totalCovenantAcceleratedCents = facilityResults.reduce(
    (s, r) => s + r.covenantAcceleratedCents,
    0
  );
  const totalLongTermGrossCents = facilityResults.reduce(
    (s, r) => s + r.longTermGrossCents,
    0
  );
  const totalLongTermNetCents = Math.max(
    0,
    totalLongTermGrossCents - totalEndingUnamortizedDicCents
  );
  const totalNetCarryingValueCents = Math.max(
    0,
    totalEndingPrincipalCents - totalEndingUnamortizedDicCents
  );

  const asc470TieOutDiffCents =
    totalMaturities.totalCents - totalEndingPrincipalCents;

  const mcaResults = facilityResults.filter((r) => Boolean(r.mcaAnalysis));
  const mcaFacilitiesCount = mcaResults.length;
  const highestMcaEffectiveAprPct = mcaResults.reduce(
    (max, r) => Math.max(max, r.mcaAnalysis?.effectiveAnnualAprPct || 0),
    0
  );
  const totalMcaSameHorizonSavingsCents = mcaResults.reduce(
    (s, r) => s + Math.max(0, r.mcaAnalysis?.sameHorizonSavingsCents || 0),
    0
  );
  const totalMcaMonthlyReliefCents = mcaResults.reduce(
    (s, r) => s + Math.max(0, r.mcaAnalysis?.monthlyCashFlowReliefCents || 0),
    0
  );

  // Build Balanced Adjusting Journal Entries (DR === CR to $0.00)
  const acct = getErpAccountMap(erpSystem);
  const journalEntries = [];

  // JE-1: Year-End Accrued Interest Payable (As-Of Date)
  if (totalAccruedInterestAtAsOfCents > 0) {
    journalEntries.push(
      buildJe(
        "je-accrued-interest",
        asOfDate,
        `Year-End Accrued Interest Payable (${asOfDate})`,
        `AJE-DEBT-01-${fiscalYear}`,
        "ASC 835-30 / Accrual Basis Matching",
        [
          {
            accountCode: acct.interestExpense.code,
            accountName: acct.interestExpense.name,
            memo: `Accrue daily interest across ${facilityResults.length} active facilities through ${asOfDate}`,
            debitCents: totalAccruedInterestAtAsOfCents,
            creditCents: 0,
          },
          {
            accountCode: acct.accruedInterestPayable.code,
            accountName: acct.accruedInterestPayable.name,
            memo: `Ending accrued interest payable as of ${asOfDate} (auto-reverse Jan 1)`,
            debitCents: 0,
            creditCents: totalAccruedInterestAtAsOfCents,
          },
        ]
      )
    );
  }

  // JE-2: ASC 835-30 Debt Issuance Cost Amortization
  if (totalDicAmortizationCents > 0) {
    journalEntries.push(
      buildJe(
        "je-dic-amort",
        asOfDate,
        `ASC 835-30 Debt Issuance Cost Amortization (FY ${fiscalYear})`,
        `AJE-DEBT-02-${fiscalYear}`,
        "ASC 835-30-45-1A (ASU 2015-03 Contra-Liability)",
        [
          {
            accountCode: acct.dicAmortExpense.code,
            accountName: acct.dicAmortExpense.name,
            memo: `FY ${fiscalYear} amortization of capitalized loan origination & closing costs`,
            debitCents: totalDicAmortizationCents,
            creditCents: 0,
          },
          {
            accountCode: acct.unamortizedDic.code,
            accountName: acct.unamortizedDic.name,
            memo: `Reduce contra-liability unamortized debt issuance costs (Ending: ${formatCents(totalEndingUnamortizedDicCents)})`,
            debitCents: 0,
            creditCents: totalDicAmortizationCents,
          },
        ]
      )
    );
  }

  // JE-3: ASC 470 Current Portion of Long-Term Debt (CPLTD) Reclassification
  const priorCpltd = Math.max(0, roundCents(workspace.priorCpltdCents || 0));
  const cpltdDelta = totalCpltdCents - priorCpltd;
  if (cpltdDelta !== 0) {
    const absDelta = Math.abs(cpltdDelta);
    journalEntries.push(
      buildJe(
        "je-cpltd-reclass",
        asOfDate,
        `ASC 470 Current Portion of Long-Term Debt (CPLTD) Reclass`,
        `AJE-DEBT-03-${fiscalYear}`,
        "ASC 470-10-45-1 / ASC 470-10-50-1",
        cpltdDelta > 0
          ? [
              {
                accountCode: acct.longTermDebt.code,
                accountName: acct.longTermDebt.name,
                memo: `Reclassify next-12-month scheduled principal (${formatCents(totalCpltdCents)} ending vs ${formatCents(priorCpltd)} prior)`,
                debitCents: absDelta,
                creditCents: 0,
              },
              {
                accountCode: acct.cpltd.code,
                accountName: acct.cpltd.name,
                memo: `Establish Current Portion of Long-Term Debt as of ${asOfDate}`,
                debitCents: 0,
                creditCents: absDelta,
              },
            ]
          : [
              {
                accountCode: acct.cpltd.code,
                accountName: acct.cpltd.name,
                memo: `True-up Current Portion of Long-Term Debt down to ${formatCents(totalCpltdCents)} as of ${asOfDate}`,
                debitCents: absDelta,
                creditCents: 0,
              },
              {
                accountCode: acct.longTermDebt.code,
                accountName: acct.longTermDebt.name,
                memo: `Reclassify excess prior CPLTD (${formatCents(priorCpltd)}) back to Long-Term Debt`,
                debitCents: 0,
                creditCents: absDelta,
              },
            ]
      )
    );
  }

  // JE-4: FY Cash Debt Service Reconciliation Summary (Principal + Cash Interest vs Bank)
  const totalCashDebtService =
    totalPeriodPrincipalPaidCents + totalPeriodCashInterestCents;
  if (totalCashDebtService > 0) {
    journalEntries.push(
      buildJe(
        "je-debt-service-summary",
        asOfDate,
        `FY ${fiscalYear} Debt Service Principal vs. Interest Split Verification`,
        `REC-DEBT-04-${fiscalYear}`,
        "GL Tie-Out — Lender Statements / Form 1098-INT",
        [
          {
            accountCode: acct.longTermDebt.code,
            accountName: acct.longTermDebt.name,
            memo: `Total FY ${fiscalYear} principal repayments across all facilities`,
            debitCents: totalPeriodPrincipalPaidCents,
            creditCents: 0,
          },
          {
            accountCode: acct.interestExpense.code,
            accountName: acct.interestExpense.name,
            memo: `Total FY ${fiscalYear} cash interest paid across all facilities`,
            debitCents: totalPeriodCashInterestCents,
            creditCents: 0,
          },
          {
            accountCode: acct.cash.code,
            accountName: acct.cash.name,
            memo: `Total FY ${fiscalYear} cash debt service disbursements`,
            debitCents: 0,
            creditCents: totalCashDebtService,
          },
        ]
      )
    );
  }

  const totalJeDebitsCents = journalEntries.reduce(
    (s, j) => s + j.totalDebitsCents,
    0
  );
  const totalJeCreditsCents = journalEntries.reduce(
    (s, j) => s + j.totalCreditsCents,
    0
  );
  const allJournalsBalanced =
    journalEntries.every((j) => j.balanced) &&
    totalJeDebitsCents === totalJeCreditsCents;

  return {
    entityName,
    fiscalYear,
    asOfDate,
    erpSystem,
    facilityResults,
    totalBeginningPrincipalCents,
    totalPeriodDrawsCents,
    totalPeriodPrincipalPaidCents,
    totalEndingPrincipalCents,
    portfolioRollforwardTieOutDiffCents,
    portfolioRollforwardVerified: portfolioRollforwardTieOutDiffCents === 0,
    totalPeriodCashInterestCents,
    totalAccruedInterestAtAsOfCents,
    totalPerDiemInterestCents,
    totalDicAmortizationCents,
    totalEndingUnamortizedDicCents,
    totalGaapInterestExpenseCents,
    weightedAvgRatePct,
    totalCpltdCents,
    totalCovenantAcceleratedCents,
    totalLongTermGrossCents,
    totalLongTermNetCents,
    totalNetCarryingValueCents,
    totalMaturities,
    asc470TieOutDiffCents,
    asc470TieOutVerified: asc470TieOutDiffCents === 0,
    mcaFacilitiesCount,
    highestMcaEffectiveAprPct,
    totalMcaSameHorizonSavingsCents,
    totalMcaMonthlyReliefCents,
    journalEntries,
    allJournalsBalanced,
    totalJeDebitsCents,
    totalJeCreditsCents,
  };
}

/**
 * Sample 5-Facility Corporate Debt Portfolio (Summit Precision Manufacturing LLC, FY 2026)
 */
export function createSamplePortfolioWorkspace() {
  return {
    id: "ent-summit-2026",
    entityName: "Summit Precision Manufacturing LLC",
    fiscalYear: 2026,
    asOfDate: "2026-12-31",
    erpSystem: "qbo",
    priorCpltdCents: 0,
    priorAccruedInterestCents: 0,
    facilities: [
      {
        id: "fac-sba-7a",
        name: "SBA 7(a) Commercial Term Loan",
        lender: "First Horizon SBA Lending",
        facilityType: "fixed_term",
        originationDate: "2024-06-15",
        originalPrincipalCents: 45000000,
        termMonths: 120,
        interestOnlyMonths: 0,
        annualRatePct: 9.25,
        dayCountConvention: "actual_365",
        paymentDayOfMonth: 15,
        extraMonthlyPrincipalCents: 0,
        debtIssuanceCostCents: 1200000,
        covenantViolationNoWaiver: false,
        notes: "10-year SBA 7(a) expansion loan; payment due 15th of each month.",
      },
      {
        id: "fac-equip-cnc",
        name: "CNC 5-Axis Equipment Note",
        lender: "Key Equipment Finance",
        facilityType: "equipment_note",
        originationDate: "2025-03-01",
        originalPrincipalCents: 18500000,
        termMonths: 60,
        interestOnlyMonths: 0,
        annualRatePct: 7.4,
        dayCountConvention: "actual_360",
        paymentDayOfMonth: 1,
        extraMonthlyPrincipalCents: 0,
        debtIssuanceCostCents: 240000,
        covenantViolationNoWaiver: false,
        notes: "Secured by DMG Mori CNC center; Actual/360 commercial convention.",
      },
      {
        id: "fac-sba-eidl",
        name: "SBA EIDL 3.75% 30-Yr Loan",
        lender: "U.S. Small Business Administration",
        facilityType: "sba_eidl",
        originationDate: "2020-07-01",
        originalPrincipalCents: 25000000,
        termMonths: 360,
        interestOnlyMonths: 0,
        annualRatePct: 3.75,
        dayCountConvention: "actual_365",
        paymentDayOfMonth: 1,
        extraMonthlyPrincipalCents: 0,
        debtIssuanceCostCents: 0,
        deferredInterestStartCents: 420000,
        covenantViolationNoWaiver: false,
        notes:
          "30-yr fixed 3.75% SBA EIDL; payments apply to deferred interest before principal.",
      },
      {
        id: "fac-loc-sofr",
        name: "Working Capital Revolving LOC",
        lender: "Silicon Valley Commercial Bank",
        facilityType: "revolving_loc",
        originationDate: "2025-01-15",
        originalPrincipalCents: 20000000,
        termMonths: 24,
        interestOnlyMonths: 24,
        annualRatePct: 7.6,
        indexRatePct: 4.35,
        spreadPct: 3.25,
        dayCountConvention: "actual_360",
        paymentDayOfMonth: 15,
        extraMonthlyPrincipalCents: 0,
        debtIssuanceCostCents: 180000,
        locCreditLimitCents: 20000000,
        locBeginningBalanceCents: 6500000,
        locPeriodDrawsCents: 8500000,
        locPeriodRepaymentsCents: 5500000,
        locMaturityDate: "2027-09-30",
        covenantViolationNoWaiver: false,
        notes:
          "SOFR + 3.25% (7.60%) revolving line; 16 days accrued Dec 15–Dec 31 on Actual/360.",
      },
      {
        id: "fac-mca-trap",
        name: "RapidAdvance MCA (1.38 Factor)",
        lender: "RapidAdvance Merchant Funding",
        facilityType: "mca_factor",
        originationDate: "2026-09-15",
        originalPrincipalCents: 8500000,
        termMonths: 9,
        interestOnlyMonths: 0,
        annualRatePct: 0,
        dayCountConvention: "actual_365",
        paymentDayOfMonth: 15,
        extraMonthlyPrincipalCents: 0,
        debtIssuanceCostCents: 255000,
        mcaFactorRate: 1.38,
        mcaOriginationFeePct: 3.0,
        mcaPaymentFrequency: "daily_business",
        mcaPaymentCount: 180,
        mcaRefinanceAprPct: 10.5,
        mcaRefinanceTermMonths: 24,
        covenantViolationNoWaiver: false,
        notes:
          "Predatory 1.38 factor MCA ($651.67/business day ACH) — prime refinance candidate.",
      },
    ],
  };
}

/**
 * Helper to resolve either integer-cent keys (*Cents) or dollar keys cleanly.
 */
function pickCents(obj, centsKey, dollarKey, fallback = 0) {
  if (obj && obj[centsKey] !== undefined && obj[centsKey] !== null) {
    return roundCents(Number(obj[centsKey]));
  }
  if (obj && obj[dollarKey] !== undefined && obj[dollarKey] !== null) {
    return roundCents(Number(obj[dollarKey]) * 100);
  }
  return fallback;
}

/**
 * Normalizes a JSON workspace or standalone facility list into a validated EntityWorkspace.
 * Accepts both integer-cent keys (*Cents) and dollar keys (e.g. originalPrincipal, debtIssuanceCost).
 */
export function normalizeWorkspaceJson(raw) {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("Portfolio JSON must be an object or array of facilities.");
  }

  const rawFacilities = Array.isArray(raw) ? raw : raw.facilities;
  if (!Array.isArray(rawFacilities) || rawFacilities.length === 0) {
    throw new TypeError(
      'Portfolio JSON must contain a non-empty "facilities" array.'
    );
  }

  const erpRaw = String(raw.erpSystem || "qbo").toLowerCase();
  const erpSystem = VALID_ERP_SYSTEMS.has(erpRaw) ? erpRaw : "qbo";
  const fiscalYear = Number.isFinite(Number(raw.fiscalYear))
    ? Math.round(Number(raw.fiscalYear))
    : 2026;
  const asOfDate =
    typeof raw.asOfDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.asOfDate)
      ? raw.asOfDate.slice(0, 10)
      : `${fiscalYear}-12-31`;

  const facilities = rawFacilities.map((f, idx) => {
    const fType = String(f.facilityType || "fixed_term").toLowerCase();
    if (!VALID_FACILITY_TYPES.has(fType)) {
      throw new RangeError(
        `Invalid facilityType "${f.facilityType}" on facility #${idx + 1}. Expected one of: ${[...VALID_FACILITY_TYPES].join(", ")}.`
      );
    }
    const dcRaw = String(f.dayCountConvention || "actual_365").toLowerCase();
    const dayCountConvention = VALID_DAY_COUNTS.has(dcRaw)
      ? dcRaw
      : "actual_365";

    return {
      id: String(f.id || `fac-${idx + 1}`),
      name: String(f.name || `Facility #${idx + 1}`),
      lender: String(f.lender || "Commercial Lender"),
      facilityType: fType,
      originationDate: String(f.originationDate || `${fiscalYear}-01-01`).slice(
        0,
        10
      ),
      originalPrincipalCents: pickCents(
        f,
        "originalPrincipalCents",
        "originalPrincipal",
        0
      ),
      termMonths: Number(f.termMonths ?? 60),
      interestOnlyMonths: Number(f.interestOnlyMonths ?? 0),
      balloonMonths:
        f.balloonMonths !== undefined && f.balloonMonths !== null
          ? Number(f.balloonMonths)
          : undefined,
      annualRatePct: Number(f.annualRatePct ?? 0),
      indexRatePct:
        f.indexRatePct !== undefined ? Number(f.indexRatePct) : undefined,
      spreadPct: f.spreadPct !== undefined ? Number(f.spreadPct) : undefined,
      rateFloorPct:
        f.rateFloorPct !== undefined ? Number(f.rateFloorPct) : undefined,
      dayCountConvention,
      paymentDayOfMonth: Number(f.paymentDayOfMonth ?? 1),
      extraMonthlyPrincipalCents: pickCents(
        f,
        "extraMonthlyPrincipalCents",
        "extraMonthlyPrincipal",
        0
      ),
      debtIssuanceCostCents: pickCents(
        f,
        "debtIssuanceCostCents",
        "debtIssuanceCost",
        0
      ),
      covenantViolationNoWaiver: Boolean(f.covenantViolationNoWaiver),
      locCreditLimitCents:
        f.locCreditLimitCents !== undefined || f.locCreditLimit !== undefined
          ? pickCents(f, "locCreditLimitCents", "locCreditLimit", 0)
          : undefined,
      locBeginningBalanceCents:
        f.locBeginningBalanceCents !== undefined ||
        f.locBeginningBalance !== undefined
          ? pickCents(f, "locBeginningBalanceCents", "locBeginningBalance", 0)
          : undefined,
      locPeriodDrawsCents:
        f.locPeriodDrawsCents !== undefined || f.locPeriodDraws !== undefined
          ? pickCents(f, "locPeriodDrawsCents", "locPeriodDraws", 0)
          : undefined,
      locPeriodRepaymentsCents:
        f.locPeriodRepaymentsCents !== undefined ||
        f.locPeriodRepayments !== undefined
          ? pickCents(f, "locPeriodRepaymentsCents", "locPeriodRepayments", 0)
          : undefined,
      locMaturityDate: f.locMaturityDate
        ? String(f.locMaturityDate).slice(0, 10)
        : undefined,
      deferredInterestStartCents: pickCents(
        f,
        "deferredInterestStartCents",
        "deferredInterestStart",
        0
      ),
      mcaFactorRate:
        f.mcaFactorRate !== undefined ? Number(f.mcaFactorRate) : undefined,
      mcaOriginationFeePct:
        f.mcaOriginationFeePct !== undefined
          ? Number(f.mcaOriginationFeePct)
          : undefined,
      mcaPaymentFrequency: f.mcaPaymentFrequency
        ? String(f.mcaPaymentFrequency).toLowerCase()
        : undefined,
      mcaPaymentCount:
        f.mcaPaymentCount !== undefined ? Number(f.mcaPaymentCount) : undefined,
      mcaRefinanceAprPct:
        f.mcaRefinanceAprPct !== undefined
          ? Number(f.mcaRefinanceAprPct)
          : undefined,
      mcaRefinanceTermMonths:
        f.mcaRefinanceTermMonths !== undefined
          ? Number(f.mcaRefinanceTermMonths)
          : undefined,
      notes: f.notes ? String(f.notes) : undefined,
    };
  });

  return {
    id: String(raw.id || "ent-cli"),
    entityName: String(raw.entityName || "Operating Entity LLC"),
    fiscalYear,
    asOfDate,
    erpSystem,
    priorCpltdCents: pickCents(raw, "priorCpltdCents", "priorCpltd", 0),
    priorAccruedInterestCents: pickCents(
      raw,
      "priorAccruedInterestCents",
      "priorAccruedInterest",
      0
    ),
    facilities,
  };
}

/**
 * Normalizes a standalone MCA input JSON (accepts *Cents or dollar keys).
 */
export function normalizeMcaJson(raw) {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("MCA JSON must be an object.");
  }
  const freqRaw = String(
    raw.paymentFrequency || raw.mcaPaymentFrequency || "daily_business"
  ).toLowerCase();
  const paymentFrequency = VALID_MCA_FREQUENCIES.has(freqRaw)
    ? freqRaw
    : freqRaw === "daily"
    ? "daily_business"
    : "daily_business";

  return {
    advanceAmountCents: pickCents(
      raw,
      "advanceAmountCents",
      "advanceAmount",
      pickCents(raw, "originalPrincipalCents", "advance", 8500000)
    ),
    factorRate: Number(raw.factorRate ?? raw.mcaFactorRate ?? 1.38),
    originationFeePct: Number(
      raw.originationFeePct ?? raw.mcaOriginationFeePct ?? 3.0
    ),
    paymentFrequency,
    paymentCount: Number(raw.paymentCount ?? raw.mcaPaymentCount ?? 180),
    refinanceAprPct: Number(
      raw.refinanceAprPct ?? raw.mcaRefinanceAprPct ?? 10.5
    ),
    refinanceTermMonths: Number(
      raw.refinanceTermMonths ?? raw.mcaRefinanceTermMonths ?? 24
    ),
    refinanceOrigFeePct: Number(raw.refinanceOrigFeePct ?? 2.0),
  };
}
