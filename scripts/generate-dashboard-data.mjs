import fs from "node:fs";
import path from "node:path";
import { defaultCustomer } from "../src/data/sampleData.js";
import { parseAkamaiCsv } from "../src/lib/csv.js";
import { calculateActualMonthly, mergeAttackReports, parseAttackCsv, validateAttackBillingScope } from "../src/lib/actualTraffic.js";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    args[key] = argv[index + 1];
    index += 1;
  }
  return args;
}

function readCsvIfProvided(filePath, fileType) {
  if (!filePath) return { rows: [], sourceFile: null };
  const text = fs.readFileSync(filePath, "utf8");
  const sourceFile = path.basename(filePath);
  return {
    rows: parseAkamaiCsv(text, fileType, sourceFile),
    sourceFile,
  };
}

function readExistingDataIfProvided(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      monthly: [],
      dailyUsage: [],
      cpCode: [],
      sourceFiles: [],
      ingestionRuns: [],
      attackReports: [],
    };
  }

  const existing = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return {
    monthly: existing.monthly || [],
    dailyUsage: existing.dailyUsage || [],
    cpCode: existing.cpCode || [],
    sourceFiles: existing.sourceFiles || [],
    ingestionRuns: existing.ingestionRuns || [],
    attackReports: existing.attackReports || [],
  };
}

function mergeByKey(existingRows, newRows, keyFields) {
  const merged = new Map();
  existingRows.forEach((row) => {
    merged.set(keyFields.map((field) => row[field]).join("|"), row);
  });
  newRows.forEach((row) => {
    merged.set(keyFields.map((field) => row[field]).join("|"), row);
  });
  return [...merged.values()];
}

function latestAsOf(rows) {
  return [...rows]
    .map((row) => row.reportGeneratedDate)
    .filter(Boolean)
    .sort()
    .at(-1);
}

const args = parseArgs(process.argv.slice(2));
const outPath = args.out || "public/data/komdigi-usage.json";
const existing = readExistingDataIfProvided(args.existing || outPath);
const backfill = readCsvIfProvided(args.backfill, "summary");
const dailySummary = readCsvIfProvided(args.summary, "summary");
const dailyUsage = readCsvIfProvided(args.daily, "daily");
const cpCode = readCsvIfProvided(args["cp-code"], "cpCode");
const history = JSON.parse(fs.readFileSync(new URL("../data/komdigi-traffic-history.json", import.meta.url), "utf8"));
const scope = JSON.parse(fs.readFileSync(new URL("../data/komdigi-attack-scope.json", import.meta.url), "utf8"));
const attackFiles = args["attack-manifest"] ? JSON.parse(fs.readFileSync(args["attack-manifest"], "utf8")) : [];
if (args["attack-csv"]) attackFiles.push({ path: args["attack-csv"] });
const incomingAttackReports = attackFiles.map((file) => parseAttackCsv(
  fs.readFileSync(file.path, "utf8"), path.basename(file.path), scope, file.receivedAt,
));
const attackReports = mergeAttackReports(existing.attackReports, incomingAttackReports);

const baseMonthlyRows = backfill.rows.length > 0 ? backfill.rows : existing.monthly;
const dailyRows = dailyUsage.rows.length > 0 ? dailyUsage.rows : existing.dailyUsage;
const cpCodeRows = mergeByKey(cpCode.rows.length > 0 ? [] : existing.cpCode, cpCode.rows, ["reportMonth", "cpCode", "cpName"]).sort(
  (a, b) => b.usageGb - a.usageGb,
);
validateAttackBillingScope(attackReports, cpCodeRows, dailyRows);
const monthly = calculateActualMonthly(
  mergeByKey(baseMonthlyRows, dailySummary.rows, ["reportMonth"]), dailyRows, attackReports, history,
).sort((a, b) => a.reportMonth.localeCompare(b.reportMonth));
for (const row of monthly.filter((row) => row.pendingTrafficPeriodEnd)) {
  console.warn(`::warning::Actual traffic for ${row.reportMonth} is behind billing. Check newer 403 reports and their CP Code scope.`);
}
const sourceFiles = [...new Set([...existing.sourceFiles, history.sourceFile, ...attackReports.map((r) => r.sourceFile), backfill.sourceFile, dailySummary.sourceFile, dailyUsage.sourceFile, cpCode.sourceFile].filter(Boolean))];
const ingestionRuns = [
  ...existing.ingestionRuns,
  { fileType: "backfill-summary", sourceFile: backfill.sourceFile, status: backfill.sourceFile ? "success" : "skipped", rowCount: backfill.rows.length },
  { fileType: "daily-summary", sourceFile: dailySummary.sourceFile, status: dailySummary.sourceFile ? "success" : "skipped", rowCount: dailySummary.rows.length },
  { fileType: "daily-usage", sourceFile: dailyUsage.sourceFile, status: dailyUsage.sourceFile ? "success" : "skipped", rowCount: dailyRows.length },
  { fileType: "cp-code", sourceFile: cpCode.sourceFile, status: cpCode.sourceFile ? "success" : "skipped", rowCount: cpCodeRows.length },
  { fileType: "attack-403", status: incomingAttackReports.length ? "success" : "no-new-reports", rowCount: incomingAttackReports.length },
].slice(-40);

const output = {
  schemaVersion: 2,
  customer: defaultCustomer,
  asOfDate: latestAsOf([...monthly, ...dailyRows, ...cpCodeRows]),
  generatedAt: new Date().toISOString(),
  sourceFiles,
  monthly,
  dailyUsage: dailyRows,
  cpCode: cpCodeRows,
  attackReports,
  ingestionRuns,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`Wrote ${outPath}`);
