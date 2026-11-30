#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_STANDALONE_MCA,
  VALID_ERP_SYSTEMS,
  analyzeMca,
  createSamplePortfolioWorkspace,
  formatJeCsv,
  formatJeMarkdown,
  formatMaturityCsv,
  formatMaturityMarkdown,
  formatMcaCsv,
  formatMcaMarkdown,
  formatRollforwardCsv,
  formatRollforwardMarkdown,
  normalizeMcaJson,
  normalizeWorkspaceJson,
  runPortfolioReport,
  serializeReportJson,
} from "../src/index.mjs";

const VERSION = "1.0.0";

function printHelp() {
  console.log(`asc470-debt v${VERSION}
Zero-dependency, 100% offline Node.js CLI for GAAP multi-loan debt schedules,
ASC 470-10-50-1 5-year maturity footnotes, ASC 470-10-45-1 covenant breach
CPLTD acceleration, ASC 835-30 debt issuance cost amortization, Actual/360 vs.
Actual/365 accrued interest, balanced QBO/Xero/NetSuite adjusting JEs, and
MCA Factor-Rate True-APR IRR analysis.

USAGE:
  asc470-debt <command> [file.json] [options]

COMMANDS:
  rollforward [portfolio.json]   Master multi-loan FY rollforward (Beg + Draws - Principal = End,
                                 $0.00 tie-out), daily accrued interest & ASC 835-30 DIC
  maturity [portfolio.json]      ASC 470-10-50-1 5-year maturity footnote (Yr 1..5 + Thereafter
                                 === Ending Principal), CPLTD vs. LTD & covenant acceleration
  mca-apr [mca.json]             MCA Factor-Rate True Effective APR IRR solver + SBA/Bank
                                 refinance savings & monthly cash-flow relief calculator
  je [portfolio.json]            Balanced QBO / Xero / NetSuite adjusting journal entries
                                 (Accrued Interest, ASC 835-30 DIC, CPLTD Reclass, Debt Service)
  sample                         Print ready-to-edit sample portfolio JSON (or --mca for MCA JSON)

COMMON OPTIONS:
  --json                         Shorthand for --format json
  --csv                          Shorthand for --format csv
  --format <markdown|json|csv>   Output format (default: "markdown")
  --erp <qbo|xero|netsuite>      Override ERP chart of accounts (default from JSON or "qbo")
  --fiscal-year <YYYY>           Override fiscal year
  --as-of <YYYY-MM-DD>           Override balance-sheet as-of date
  --include-schedule             Include full periodic amortization rows in JSON output
  -o, --output <path>            Write output to file instead of stdout
  -h, --help                     Show help
  -v, --version                  Show version

MATURITY & JE OPTIONS:
  --fail-on-covenant             Exit with code 2 if any facility has covenant breach acceleration
  --prior-cpltd <dollars>        Override prior-year CPLTD balance in dollars (for JE-3 delta)
  --prior-accrued <dollars>      Override prior-year accrued interest payable in dollars

MCA-APR OPTIONS (works with or without a JSON file):
  --advance <dollars>            Gross advance amount in dollars (default: 85000)
  --factor <rate>                Factor rate, e.g. 1.38 (default: 1.38)
  --fee <pct>                    Upfront origination fee %, e.g. 3 (default: 3.0)
  --freq <daily_business|weekly> ACH debit frequency (default: "daily_business")
  --payments <count>             Number of ACH payments (default: 180)
  --refi-apr <pct>               Comparison bank/SBA loan APR % (default: 10.5)
  --refi-months <months>         Comparison bank/SBA term in months (default: 24)
  --refi-fee <pct>               Comparison bank/SBA origination fee % (default: 2.0)

SAMPLE OPTIONS:
  --mca                          Output standalone MCA sample JSON instead of 5-loan portfolio

EXAMPLES:
  asc470-debt sample -o portfolio.json
  asc470-debt rollforward samples/portfolio-2026.json
  asc470-debt rollforward samples/portfolio-2026.json --csv -o out/rollforward.csv
  asc470-debt maturity samples/portfolio-2026.json --json
  asc470-debt je samples/portfolio-2026.json --erp netsuite --csv -o out/je-netsuite.csv
  asc470-debt mca-apr --advance 85000 --factor 1.38 --fee 3 --payments 120
  asc470-debt mca-apr --advance 85000 --factor 1.38 --fee 3 --payments 180 --json

Interactive browser workbench: https://debtschedule.hanzilla.co`);
}

export function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  const booleanKeys = new Set([
    "help",
    "version",
    "json",
    "csv",
    "include-schedule",
    "fail-on-covenant",
    "mca",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      flags.help = true;
    } else if (token === "-v" || token === "--version") {
      flags.version = true;
    } else if (token === "-o" || token === "--output") {
      flags.output = argv[++i];
    } else if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (booleanKeys.has(key)) {
          if (
            next !== undefined &&
            ["true", "false", "1", "0", "yes", "no"].includes(next.toLowerCase())
          ) {
            flags[key] = ["true", "1", "yes"].includes(next.toLowerCase());
            i += 1;
          } else {
            flags[key] = true;
          }
        } else if (next === undefined || next.startsWith("-")) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function resolveFormat(flags) {
  if (flags.json) return "json";
  if (flags.csv) return "csv";
  const fmt = String(flags.format || "markdown").toLowerCase();
  if (!["markdown", "json", "csv"].includes(fmt)) {
    throw new RangeError(
      `Invalid --format "${fmt}". Expected "markdown", "json", or "csv".`
    );
  }
  return fmt;
}

function parseNumberOption(raw, flagName, min = 0) {
  const cleaned = String(raw).replace(/[$,\s%]/g, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < min) {
    throw new RangeError(
      `Invalid --${flagName} "${raw}". Expected a number >= ${min}.`
    );
  }
  return n;
}

function readJsonFile(filePath, label) {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new SyntaxError(`Invalid JSON in ${label} "${filePath}": ${err.message}`);
  }
}

function writeOut(content, outputPath) {
  if (outputPath) {
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, "utf8");
  } else {
    process.stdout.write(content);
  }
}

function loadWorkspace(positionals, flags) {
  const jsonPath = positionals[0] || flags.input;
  const workspace = jsonPath
    ? normalizeWorkspaceJson(readJsonFile(jsonPath, "portfolio"))
    : createSamplePortfolioWorkspace();

  if (flags.erp !== undefined) {
    const erp = String(flags.erp).toLowerCase();
    if (!VALID_ERP_SYSTEMS.has(erp)) {
      throw new RangeError(
        `Invalid --erp "${flags.erp}". Expected "qbo", "xero", or "netsuite".`
      );
    }
    workspace.erpSystem = erp;
  }
  if (flags["fiscal-year"] !== undefined) {
    const fy = Math.round(parseNumberOption(flags["fiscal-year"], "fiscal-year", 1900));
    workspace.fiscalYear = fy;
    if (flags["as-of"] === undefined && !jsonPath) {
      workspace.asOfDate = `${fy}-12-31`;
    }
  }
  if (flags["as-of"] !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(flags["as-of"]))) {
      throw new RangeError(
        `Invalid --as-of "${flags["as-of"]}". Expected YYYY-MM-DD.`
      );
    }
    workspace.asOfDate = String(flags["as-of"]);
  }
  if (flags["prior-cpltd"] !== undefined) {
    workspace.priorCpltdCents = Math.round(
      parseNumberOption(flags["prior-cpltd"], "prior-cpltd", 0) * 100
    );
  }
  if (flags["prior-accrued"] !== undefined) {
    workspace.priorAccruedInterestCents = Math.round(
      parseNumberOption(flags["prior-accrued"], "prior-accrued", 0) * 100
    );
  }

  return workspace;
}

export function runCli(argv = process.argv.slice(2)) {
  if (
    argv.length === 0 ||
    argv[0] === "-h" ||
    argv[0] === "--help" ||
    argv[0] === "help"
  ) {
    printHelp();
    return 0;
  }
  if (argv[0] === "-v" || argv[0] === "--version") {
    console.log(VERSION);
    return 0;
  }

  const command = argv[0].toLowerCase();
  const { flags, positionals } = parseFlags(argv.slice(1));
  if (flags.help) {
    printHelp();
    return 0;
  }

  try {
    if (command === "sample") {
      const payload = flags.mca
        ? DEFAULT_STANDALONE_MCA
        : createSamplePortfolioWorkspace();
      writeOut(`${JSON.stringify(payload, null, 2)}\n`, flags.output);
      return 0;
    }

    if (command === "rollforward" || command === "rf") {
      const format = resolveFormat(flags);
      const workspace = loadWorkspace(positionals, flags);
      const report = runPortfolioReport(workspace);
      const out =
        format === "json"
          ? serializeReportJson(report, Boolean(flags["include-schedule"]))
          : format === "csv"
          ? formatRollforwardCsv(report)
          : formatRollforwardMarkdown(report);
      writeOut(out, flags.output);
      return 0;
    }

    if (command === "maturity" || command === "asc470") {
      const format = resolveFormat(flags);
      const workspace = loadWorkspace(positionals, flags);
      const report = runPortfolioReport(workspace);
      const out =
        format === "json"
          ? serializeReportJson(report, Boolean(flags["include-schedule"]))
          : format === "csv"
          ? formatMaturityCsv(report)
          : formatMaturityMarkdown(report);
      writeOut(out, flags.output);
      if (flags["fail-on-covenant"] && report.totalCovenantAcceleratedCents > 0) {
        return 2;
      }
      return 0;
    }

    if (command === "je" || command === "journals") {
      const format = resolveFormat(flags);
      const workspace = loadWorkspace(positionals, flags);
      const report = runPortfolioReport(workspace);
      const out =
        format === "json"
          ? `${JSON.stringify(
              {
                entityName: report.entityName,
                fiscalYear: report.fiscalYear,
                asOfDate: report.asOfDate,
                erpSystem: report.erpSystem,
                allJournalsBalanced: report.allJournalsBalanced,
                totalJeDebitsCents: report.totalJeDebitsCents,
                totalJeCreditsCents: report.totalJeCreditsCents,
                journalEntries: report.journalEntries,
              },
              null,
              2
            )}\n`
          : format === "csv"
          ? formatJeCsv(report)
          : formatJeMarkdown(report);
      writeOut(out, flags.output);
      return 0;
    }

    if (command === "mca-apr" || command === "mca") {
      const format = resolveFormat(flags);
      const jsonPath = positionals[0] || flags.input;
      const input = jsonPath
        ? normalizeMcaJson(readJsonFile(jsonPath, "mca"))
        : { ...DEFAULT_STANDALONE_MCA };

      if (flags.advance !== undefined) {
        input.advanceAmountCents = Math.round(
          parseNumberOption(flags.advance, "advance", 1) * 100
        );
      }
      if (flags.factor !== undefined) {
        input.factorRate = parseNumberOption(flags.factor, "factor", 1.0);
      }
      if (flags.fee !== undefined) {
        input.originationFeePct = parseNumberOption(flags.fee, "fee", 0);
      }
      if (flags.freq !== undefined) {
        const f = String(flags.freq).toLowerCase();
        if (f === "weekly") {
          input.paymentFrequency = "weekly";
        } else if (f === "daily_business" || f === "daily") {
          input.paymentFrequency = "daily_business";
        } else {
          throw new RangeError(
            `Invalid --freq "${flags.freq}". Expected "daily_business" or "weekly".`
          );
        }
      }
      if (flags.payments !== undefined) {
        input.paymentCount = Math.round(
          parseNumberOption(flags.payments, "payments", 1)
        );
      }
      if (flags["refi-apr"] !== undefined) {
        input.refinanceAprPct = parseNumberOption(flags["refi-apr"], "refi-apr", 0);
      }
      if (flags["refi-months"] !== undefined) {
        input.refinanceTermMonths = Math.round(
          parseNumberOption(flags["refi-months"], "refi-months", 6)
        );
      }
      if (flags["refi-fee"] !== undefined) {
        input.refinanceOrigFeePct = parseNumberOption(
          flags["refi-fee"],
          "refi-fee",
          0
        );
      }

      const result = analyzeMca(input);
      const out =
        format === "json"
          ? `${JSON.stringify(result, null, 2)}\n`
          : format === "csv"
          ? formatMcaCsv(result)
          : formatMcaMarkdown(result);
      writeOut(out, flags.output);
      return 0;
    }

    throw new Error(
      `Unknown command "${command}". Run "asc470-debt --help" for usage.`
    );
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
}

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const code = runCli(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
