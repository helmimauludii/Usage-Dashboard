import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { attackCoverage, calculateActualMonthly, mergeAttackReports, parseAttackCsv, summarizeActualTraffic, validateAttackBillingScope } from "../src/lib/actualTraffic.js";
import { buildMessage, notificationFingerprint } from "./send-telegram-notification.mjs";

const history = JSON.parse(fs.readFileSync(new URL("../data/komdigi-traffic-history.json", import.meta.url)));
const scopeConfig = JSON.parse(fs.readFileSync(new URL("../data/komdigi-attack-scope.json", import.meta.url)));
const cpCodes = ["123", "456"];
const csv = ({ start = "2026-12-16", end = "2026-12-17", bytes = 3205040059, origin = 84867022, code = 403, scope = cpCodes, empty = false } = {}) => [
  "#METADATA_START", "groupBy,responseCode", `start,${start}T00:00:00+07:00`,
  `end,${end}T00:00:00+07:00`, `rowCount,${empty ? 0 : 1}`, `responseCode,${code}`, `cpcode,${scope.join(",")}`,
  "#METADATA_END", "#COLUMN_START", "responseCode,edgeBytesSum,originBytesSum", "#COLUMN_END",
  "#DATA_START", ...(empty ? [] : [`${code},${bytes},${origin}`]), "#DATA_END",
].join("\n");
const parse = (options) => parseAttackCsv(csv(options), "Traffic_bytes_by_response_1797524157.csv", cpCodes);
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-7, `${value} != ${expected}`);
const billing = [{ reportMonth: "2026-12", usageGb: 100, reportGeneratedDate: "2026-12-17", dataStatus: "Collecting Data" }];
const daily = [{ reportMonth: "2026-12", usageDate: "2026-12-16", statisticType: "Bytes", uom: "GB", value: 90 }];

test("403 parser uses only edge bytes, decimal GB and Jakarta period metadata", () => {
  const report = parse();
  near(report.attackTrafficGb, 3.205040059);
  assert.equal(report.periodStart, "2026-12-16");
  assert.equal(report.periodEnd, "2026-12-17");
  assert.throws(() => parse({ code: 404 }), /403/);
  assert.throws(() => parse({ scope: ["999"] }), /scope/);
  assert.throws(() => parse({ bytes: "NaN" }), /edgeBytes/);
  assert.throws(() => parse({ bytes: "" }), /edgeBytes/);
  assert.throws(() => parse({ start: "2026-11-30", end: "2026-12-02" }), /one calendar month/);
  assert.equal(parse({ empty: true }).edgeBytes, 0);
  assert.throws(() => parseAttackCsv(csv().replace("#DATA_END", ""), "report.csv", cpCodes), /DATA/);
});

test("approved active scope is accepted only after December 20, never arbitrary customer subsets", () => {
  const active = scopeConfig.reportScopes[0].cpCodes;
  const read = (scope, start = "2026-12-21", end = "2026-12-22") => parseAttackCsv(
    csv({ scope, start, end }), "Error 403 Bytes_bytes_by_response_1797894722.csv", scopeConfig);
  assert.equal(read(active).scopeId, "active-komdigi-from-2026-12-21");
  assert.equal(read(scopeConfig.cpCodes).scopeId, undefined);
  assert.throws(() => read(active, "2026-12-20", "2026-12-21"), /scope/);
  assert.throws(() => read(active.slice(1)), /scope/);
  assert.throws(() => read([...active, "other-customer"]), /scope/);
});

test("active scopes cannot exclude a billing CP Code with non-zero traffic", () => {
  const report = { ...parse({ start: "2026-12-21", end: "2026-12-22" }), scopeId: "active" };
  const days = [{ ...daily[0], usageDate: "2026-12-21", reportGeneratedDate: "2026-12-23" }];
  const cp = [{ reportMonth: "2026-12", cpCode: "123", usageGb: 10 },
    { reportMonth: "2026-12", cpCode: "999", usageGb: 0 }];
  assert.doesNotThrow(() => validateAttackBillingScope([report], cp, days));
  assert.throws(() => validateAttackBillingScope([report], [...cp, { ...cp[1], usageGb: 1 }], days), /999/);
  assert.throws(() => validateAttackBillingScope([report], [], days), /required/);
});

test("full-scope backfill and approved daily scope extend actual traffic without overlap", () => {
  const full = parseAttackCsv(csv({ start: "2026-12-01", end: "2026-12-21", bytes: 56880000000,
    scope: scopeConfig.cpCodes }), "backfill.csv", scopeConfig, "2026-12-21T09:00:00Z");
  const day = parseAttackCsv(csv({ start: "2026-12-21", end: "2026-12-22", bytes: 2e9,
    scope: scopeConfig.reportScopes[0].cpCodes }), "daily.csv", scopeConfig, "2026-12-22T00:00:00Z");
  const result = attackCoverage([full, day], "2026-12-01", "2026-12-22");
  assert.equal(result.complete, true);
  near(result.attackTrafficGb, 58.88);
});

test("repeated and revised reports replace a period once; old versions cannot overwrite newer ones", () => {
  const first = parse();
  const revised = { ...first, edgeBytes: 4e9, reportGeneratedAt: "2026-12-18T00:00:00Z" };
  const merged = mergeAttackReports([first], [revised, first]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].edgeBytes, 4e9);
});

test("daily and MTD overlaps cannot double count, and gaps remain explicit", () => {
  const first = parse({ start: "2026-12-01", end: "2026-12-02", bytes: 1e9 });
  const second = parse({ start: "2026-12-02", end: "2026-12-03", bytes: 2e9 });
  const mtd = parse({ start: "2026-12-01", end: "2026-12-03", bytes: 3e9 });
  const coverage = attackCoverage([first, second, mtd], "2026-12-01", "2026-12-03");
  assert.equal(coverage.complete, true);
  assert.equal(coverage.attackTrafficGb, 3);
  assert.equal(coverage.sourceFiles.length, 1);
  const incomplete = attackCoverage([first], "2026-12-01", "2026-12-03");
  assert.deepEqual(incomplete.missingDates, ["2026-12-02"]);
  assert.equal(incomplete.complete, false);
});

test("actual uses matching cumulative billing and does not sum snapshots or future month-end rows", () => {
  const reports = [parse({ start: "2026-12-01", end: "2026-12-17", bytes: 10e9 })];
  const rows = calculateActualMonthly(billing, [...daily,
    { ...daily[0], usageDate: "2026-12-15", value: 70 },
    { ...daily[0], usageDate: "2026-12-31", value: 100 }], reports, { rows: [] });
  assert.equal(rows[0].usageGb, 80);
  assert.equal(rows[0].billingUsageGb, 100);
  assert.equal(rows[0].calculationBillingUsageGb, 90);
  assert.equal(rows[0].trafficPeriodEnd, "2026-12-17");
  const again = calculateActualMonthly(rows, daily, reports, { rows: [] });
  assert.equal(again[0].usageGb, 80);
  assert.equal(again[0].billingUsageGb, 100);
  assert.throws(() => calculateActualMonthly(billing, daily,
    [parse({ start: "2026-12-01", end: "2026-12-17", bytes: 200e9 })], { rows: [] }), /exceeds/);
});

test("MTD minus a fully covered tail produces the exact billing-period 403 traffic", () => {
  const total = parse({ start: "2026-12-01", end: "2026-12-17", bytes: 40767562961 });
  const sixteenth = parse({ start: "2026-12-16", end: "2026-12-17", bytes: 3205040059 });
  const coverage = attackCoverage([total, sixteenth], "2026-12-01", "2026-12-16");
  assert.equal(coverage.complete, true);
  assert.equal(coverage.coveredDays, 15);
  assert.equal(coverage.edgeBytes, 37562522902);
  near(coverage.attackTrafficGb, 37.562522902);
  assert.equal(coverage.derivations[0].excludedEdgeBytes, 3205040059);
  assert.equal(attackCoverage([total], "2026-12-01", "2026-12-16").complete, false);
  const result = calculateActualMonthly(billing, [{ ...daily[0], usageDate: "2026-12-15", value: 3234.84 }],
    [total, sixteenth], { rows: [] });
  near(result[0].actualTrafficGb, 3197.277477098);
  const message = buildMessage({ asOfDate: "2026-12-17", monthly: result, cpCode: [] }, "https://example.com/");
  assert.match(message, /Billing Traffic: 3,234.84 GB/);
  assert.match(message, /3,197.28 GB/);
  assert.doesNotMatch(message, /Pending/);
  assert.throws(() => attackCoverage([{ ...total, edgeBytes: 1 }, sixteenth],
    "2026-12-01", "2026-12-16"), /tail traffic exceeds/);
});

test("missing 403 days do not produce a misleading actual or full YTD total", () => {
  const rows = calculateActualMonthly(billing, daily, [parse()], { rows: [] });
  assert.equal(rows[0].usageGb, null);
  assert.equal(rows[0].trafficStatus, "pending-attack-data");
  assert.equal(rows[0].attackCoverage.coveredDays, 1);
  const totals = summarizeActualTraffic([
    { reportMonth: "2025-12", actualTrafficGb: 999 },
    { reportMonth: "2026-11", actualTrafficGb: 50, billingUsageGb: 60, attackTrafficGb: 10 },
    ...rows,
    { reportMonth: "2027-01", actualTrafficGb: 999 },
  ], "2026-12-17");
  assert.equal(totals.ytdActualTrafficGb, 50);
  assert.deepEqual(totals.pendingMonths, ["2026-12"]);
  assert.equal(totals.confirmedThroughMonth, "2026-11");
});

test("workbook history replaces old manual September correction and preserves the January start", () => {
  const rows = calculateActualMonthly(history.rows.map((row) => ({ reportMonth: row.reportMonth,
    usageGb: 999, usageCorrection: { reportedUsageGb: 1000 } })), [], [], history);
  near(rows.reduce((sum, row) => sum + row.usageGb, 0), 34491.07153069302);
  near(rows.find((row) => row.reportMonth === "2026-09").usageGb, 4049.309067039023);
  assert.equal(rows[0].trafficPeriodStart, "2026-01-19");
  assert.equal(rows[0].usageCorrection, undefined);
});

test("generator preserves history and 403 ledger across a new billing import", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "komdigi-actual-"));
  try {
    const output = path.join(directory, "usage.json");
    const summary = path.join(directory, "Summary-2026-09-30.csv");
    const existing = {
      monthly: [...history.rows.map((row) => ({ reportMonth: row.reportMonth, usageGb: 999 })), ...billing],
      dailyUsage: daily,
      cpCode: [{ reportMonth: "2026-12", cpCode: "123", cpName: "example.com", usageGb: 10 }],
      attackReports: [parse()],
    };
    fs.writeFileSync(output, JSON.stringify(existing));
    fs.writeFileSync(summary, "report month,usage gb\n2026-09,143430.522\n");
    const generate = (args = []) => {
      execFileSync(process.execPath, [new URL("./generate-dashboard-data.mjs", import.meta.url).pathname,
        "--existing", output, "--out", output, ...args]);
      return JSON.parse(fs.readFileSync(output));
    };
    generate(["--summary", summary]);
    const result = generate();
    near(result.monthly.find((row) => row.reportMonth === "2026-09").usageGb, 4049.309067039023);
    near(summarizeActualTraffic(result.monthly, "2026-12-17").ytdActualTrafficGb, 34491.07153069302);
    assert.deepEqual(result.attackReports, existing.attackReports || []);
    assert.deepEqual(result.cpCode, existing.cpCode);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("Telegram reports actual traffic and pending coverage without any quota language", () => {
  const rows = calculateActualMonthly([...history.rows.map((row) => ({ reportMonth: row.reportMonth })), ...billing], daily, [parse()], history);
  const data = { asOfDate: "2026-12-17", monthly: rows, cpCode: [] };
  const text = buildMessage(data, "https://example.com/");
  assert.match(text, /34,491.07 GB/);
  assert.match(text, /Traffic data pending/);
  assert.doesNotMatch(text, /quota|allocation|remaining|46 TB|controlled pace|matched|coverage|\d+\/\d+ days/i);
  const updated = { ...data, monthly: rows.map((row) => ({ ...row, actualTrafficGb: row.actualTrafficGb === null ? 1 : row.actualTrafficGb })) };
  assert.notEqual(notificationFingerprint(data), notificationFingerprint(updated));
});

test("production message advances to the 40.77 GB report only when billing covers December 16", () => {
  const reports = [parse({ start: "2026-12-01", end: "2026-12-17", bytes: 40767562961 })];
  const rows = calculateActualMonthly([{ reportMonth: "2026-12", usageGb: 3306.642,
    reportGeneratedDate: "2026-12-18", dataStatus: "Collecting Data" }],
    [{ ...daily[0], usageDate: "2026-12-16", value: 3306.642 }], reports, { rows: [] });
  near(rows[0].attackTrafficGb, 40.767562961);
  near(rows[0].actualTrafficGb, 3265.874437039);
  const text = buildMessage({ asOfDate: "2026-12-18", monthly: rows, cpCode: [] }, "https://example.com/");
  assert.match(text, /Period: 1-16 Dec 2026/);
  assert.match(text, /Attack Traffic: 40.77 GB/);
  assert.match(text, /3,265.87 GB/);
  assert.doesNotMatch(text, /matched|coverage|\d+\/\d+ days/i);
});

test("a later billing report retains the latest complete actual period while attack data catches up", () => {
  const reports = [parse({ start: "2026-12-01", end: "2026-12-17", bytes: 40767562961 })];
  const rows = calculateActualMonthly([{ reportMonth: "2026-12", usageGb: 3500,
    reportGeneratedDate: "2026-12-19", dataStatus: "Collecting Data" }], [
      { ...daily[0], usageDate: "2026-12-16", value: 3306.642 },
      { ...daily[0], usageDate: "2026-12-17", value: 3400 },
    ], reports, { rows: [] });
  near(rows[0].actualTrafficGb, 3265.874437039);
  assert.equal(rows[0].trafficPeriodEnd, "2026-12-17");
  assert.equal(rows[0].billingUsageGb, 3500);
  assert.equal(rows[0].pendingTrafficPeriodEnd, "2026-12-18");
  const message = buildMessage({ asOfDate: "2026-12-19", monthly: rows, cpCode: [] }, "https://example.com/");
  assert.match(message, /Newer Actual Traffic is pending attack reports/);
});

test("December screenshot backfills match billing periods and combine with later daily emails", () => {
  const backfill = { ...parse({ start: "2026-12-01", end: "2026-12-21", bytes: 56880000000 }),
    sourceType: "user-confirmed-screenshot", displayPrecisionGb: 0.01,
    edgeBytesDerivedFromDisplayedGb: true };
  const old = parse({ start: "2026-12-01", end: "2026-12-17", bytes: 40767562961 });
  const month = [{ ...billing[0], reportGeneratedDate: "2026-12-21", usageGb: 4035.298 }];
  const days = [{ ...daily[0], usageDate: "2026-12-16", value: 3405.058 },
    { ...daily[0], usageDate: "2026-12-19", value: 3974.774 }];
  const pending = calculateActualMonthly(month, days, [old, backfill], { rows: [] });
  assert.equal(pending[0].trafficPeriodEnd, "2026-12-17");
  const through19 = { ...backfill, periodEnd: "2026-12-20", edgeBytes: 55050000000,
    attackTrafficGb: 55.05, sourceFile: "December-1-19-screenshot.png" };
  const current = calculateActualMonthly(month, days, [old, through19, backfill], { rows: [] });
  near(current[0].actualTrafficGb, 3919.724);
  assert.equal(current[0].trafficPeriodEnd, "2026-12-20");
  const message = buildMessage({ asOfDate: "2026-12-21", monthly: current, cpCode: [] }, "https://example.com/");
  assert.match(message, /Period: 1-19 Dec 2026/);
  assert.match(message, /Attack Traffic: 55.05 GB/);
  assert.match(message, /3,919.72 GB/);
  const matched = calculateActualMonthly(month,
    [...days, { ...daily[0], usageDate: "2026-12-20", value: 4000 }], [old, through19, backfill], { rows: [] });
  near(matched[0].actualTrafficGb, 3943.12);
  assert.equal(matched[0].trafficPeriodEnd, "2026-12-21");
  const nextDay = parse({ start: "2026-12-21", end: "2026-12-22", bytes: 2e9 });
  const coverage = attackCoverage([old, through19, backfill, nextDay], "2026-12-01", "2026-12-22");
  near(coverage.attackTrafficGb, 58.88);
  assert.equal(coverage.complete, true);
});
