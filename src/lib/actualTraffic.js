import { splitCsvLine } from "./csv.js";

const DAY = 86400000;

export function nextDate(date) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
}

export function periodLabel(start, end) {
  if (!start || !end) return "Reporting period pending";
  const firstDay = new Date(`${start}T00:00:00Z`);
  const lastDay = new Date(Date.parse(`${end}T00:00:00Z`) - DAY);
  const format = (date, options) => date.toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
  const sameYear = firstDay.getUTCFullYear() === lastDay.getUTCFullYear();
  const sameMonth = sameYear && firstDay.getUTCMonth() === lastDay.getUTCMonth();
  const first = format(firstDay, { day: "numeric", ...(!sameMonth && { month: "short" }), ...(!sameYear && { year: "numeric" }) });
  const last = format(lastDay, { day: "numeric", month: "short", year: "numeric" });
  return `${first}${sameMonth ? "-" : " - "}${last}`;
}

export function summarizeActualTraffic(rows, asOfDate) {
  const monthly = rows.filter((row) => row.reportMonth.startsWith(asOfDate.slice(0, 4)) &&
    row.reportMonth <= asOfDate.slice(0, 7)).sort((a, b) => a.reportMonth.localeCompare(b.reportMonth));
  const confirmed = monthly.filter((row) => Number.isFinite(row.actualTrafficGb));
  return {
    currentMonth: monthly.at(-1),
    ytdActualTrafficGb: confirmed.reduce((sum, row) => sum + row.actualTrafficGb, 0),
    ytdBillingUsageGb: confirmed.reduce((sum, row) => sum + (row.calculationBillingUsageGb ?? row.billingUsageGb), 0),
    ytdAttackTrafficGb: confirmed.reduce((sum, row) => sum + row.attackTrafficGb, 0),
    confirmedThroughMonth: confirmed.at(-1)?.reportMonth,
    periodStart: confirmed[0]?.trafficPeriodStart,
    periodEnd: confirmed.at(-1)?.trafficPeriodEnd,
    pendingMonths: monthly.filter((row) => !Number.isFinite(row.actualTrafficGb)).map((row) => row.reportMonth),
  };
}

function monthEnd(month) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}

function reportDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid attack report timestamp.");
  const local = new Date(date.getTime() + 7 * 3600000).toISOString();
  if (!local.endsWith("T00:00:00.000Z")) {
    throw new Error("Attack report periods must cover whole days in Asia/Jakarta.");
  }
  return local.slice(0, 10);
}

export function parseAttackCsv(text, sourceFile, expectedCpCodes, receivedAt) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const section = (name) => {
    const start = lines.indexOf(`#${name}_START`);
    const end = lines.indexOf(`#${name}_END`);
    if (start < 0 || end <= start) throw new Error(`Missing attack report ${name} section.`);
    return lines.slice(start + 1, end).filter(Boolean).map(splitCsvLine);
  };
  const metadata = Object.fromEntries(section("METADATA").map(([key, ...values]) => [key, values]));
  const periodStart = reportDate(metadata.start?.[0]);
  const periodEnd = reportDate(metadata.end?.[0]);
  const cpCodes = [...new Set(metadata.cpcode || [])].sort();
  if (metadata.groupBy?.[0] !== "responseCode" || metadata.responseCode?.join() !== "403") {
    throw new Error("Attack report must be grouped by responseCode and filtered to 403.");
  }
  const allowedScopes = Array.isArray(expectedCpCodes) ? [{ cpCodes: expectedCpCodes }] :
    [{ cpCodes: expectedCpCodes.cpCodes }, ...(expectedCpCodes.reportScopes || [])];
  const acceptedScope = allowedScopes.find((scope) =>
    JSON.stringify(cpCodes) === JSON.stringify([...scope.cpCodes].sort()) &&
    (!scope.validFrom || periodStart >= scope.validFrom) &&
    (!scope.validUntil || periodEnd <= scope.validUntil));
  if (!acceptedScope) {
    throw new Error(`Attack report CP Code scope does not match Komdigi: ${sourceFile}`);
  }
  if (periodStart >= periodEnd || periodEnd > monthEnd(periodStart.slice(0, 7))) {
    throw new Error("Attack reports must stay within one calendar month.");
  }
  const [headers] = section("COLUMN");
  const data = section("DATA");
  const codeIndex = headers.indexOf("responseCode");
  const bytesIndex = headers.indexOf("edgeBytesSum");
  if (codeIndex < 0 || bytesIndex < 0 || data.length > 1 || Number(metadata.rowCount?.[0]) !== data.length) {
    throw new Error("Attack report columns or row count are invalid.");
  }
  let edgeBytes = 0;
  for (const row of data) {
    if (row[codeIndex] !== "403") throw new Error("Unexpected response code in 403 report.");
    if (!/^\d+$/.test(row[bytesIndex] || "")) throw new Error("Invalid edgeBytesSum.");
    const bytes = Number(row[bytesIndex]);
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Invalid edgeBytesSum.");
    edgeBytes += bytes;
  }
  if (!Number.isSafeInteger(edgeBytes)) throw new Error("Attack byte total exceeds safe precision.");
  const epoch = sourceFile.match(/_(\d{10})\.csv$/)?.[1];
  const reportGeneratedAt = epoch ? new Date(Number(epoch) * 1000).toISOString() : receivedAt;
  if (!reportGeneratedAt || !Number.isFinite(Date.parse(reportGeneratedAt))) {
    throw new Error("Attack report creation/receipt time is required.");
  }
  return { periodStart, periodEnd, responseCode: 403, edgeBytes, attackTrafficGb: edgeBytes / 1e9,
    cpCodes, sourceFile, reportGeneratedAt, ...(acceptedScope.id ? { scopeId: acceptedScope.id } : {}) };
}

export function validateAttackBillingScope(reports, cpCodeRows, dailyRows) {
  for (const report of reports.filter((row) => row.scopeId)) {
    const month = report.periodStart.slice(0, 7);
    const latestDay = dailyRows.filter((row) => row.reportMonth === month && row.statisticType === "Bytes" &&
      row.uom === "GB" && row.usageDate < row.reportGeneratedDate).map((row) => row.usageDate).sort().at(-1);
    if (!latestDay || report.periodEnd < nextDate(latestDay)) continue;
    const active = cpCodeRows.filter((row) => row.reportMonth === month && row.usageGb > 0);
    if (!active.length) throw new Error(`Billing CP Code data is required to validate 403 scope for ${month}.`);
    const missing = [...new Set(active.filter((row) => !report.cpCodes.includes(String(row.cpCode))).map((row) => row.cpCode))];
    if (missing.length) throw new Error(`403 report excludes billing CP Codes with traffic: ${missing.join(", ")}. Update the scheduled report scope.`);
  }
}

export function mergeAttackReports(existing, incoming) {
  const reports = new Map();
  for (const report of [...existing, ...incoming]) {
    const key = `${report.periodStart}|${report.periodEnd}`;
    const previous = reports.get(key);
    if (!previous || report.reportGeneratedAt >= previous.reportGeneratedAt) reports.set(key, report);
  }
  return [...reports.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart) ||
    a.periodEnd.localeCompare(b.periodEnd));
}

export function attackCoverage(reports, start, end) {
  const candidates = reports.filter((r) => r.periodStart >= start && r.periodEnd <= end);
  // A newer MTD report can extend beyond the billing cutoff. Its prefix is
  // exact only when reports fully account for the excluded tail.
  for (const report of reports.filter((r) => r.periodStart >= start && r.periodStart < end && r.periodEnd > end)) {
    const sameScope = reports.filter((r) => JSON.stringify(r.cpCodes) === JSON.stringify(report.cpCodes));
    const tail = attackCoverage(sameScope, end, report.periodEnd);
    if (!tail.complete) continue;
    const edgeBytes = report.edgeBytes - tail.edgeBytes;
    if (edgeBytes < 0) throw new Error("403 tail traffic exceeds the full report total.");
    candidates.push({ ...report, periodEnd: end, edgeBytes,
      sourceFiles: [...new Set([report.sourceFile, ...tail.sourceFiles])],
      derivation: { totalSourceFile: report.sourceFile, excludedPeriodStart: end,
        excludedPeriodEnd: report.periodEnd, excludedEdgeBytes: tail.edgeBytes },
    });
  }
  // Choose a non-overlapping set with maximum day coverage. MTD and daily reports
  // can coexist, but overlapping bytes must never be subtracted twice.
  const best = new Map([[end, { days: 0, reports: [] }]]);
  const dates = [];
  for (let date = start; date < end; date = nextDate(date)) dates.push(date);
  for (const date of [...dates].reverse()) {
    let choice = best.get(nextDate(date));
    for (const report of candidates.filter((r) => r.periodStart === date)
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))) {
      const tail = best.get(report.periodEnd);
      const days = (Date.parse(report.periodEnd) - Date.parse(date)) / DAY + tail.days;
      if (days > choice.days || (days === choice.days && 1 + tail.reports.length < choice.reports.length)) {
        choice = { days, reports: [report, ...tail.reports] };
      }
    }
    best.set(date, choice);
  }
  const selected = best.get(start) || { days: 0, reports: [] };
  const missingDates = dates.filter((date) => !selected.reports.some((r) => r.periodStart <= date && date < r.periodEnd));
  const edgeBytes = selected.reports.reduce((sum, r) => sum + r.edgeBytes, 0);
  return {
    periodStart: start, periodEnd: end, coveredDays: selected.days, requiredDays: dates.length,
    missingDates, complete: dates.length > 0 && missingDates.length === 0,
    edgeBytes, attackTrafficGb: edgeBytes / 1e9,
    sourceFiles: [...new Set(selected.reports.flatMap((r) => r.sourceFiles || [r.sourceFile]))],
    derivations: selected.reports.filter((r) => r.derivation).map((r) => r.derivation),
  };
}

export function calculateActualMonthly(rows, dailyRows, reports, history) {
  const authoritative = new Map(history.rows.map((row) => [row.reportMonth, row]));
  return rows.map((row) => {
    const { usageCorrection, ...base } = row;
    const historical = authoritative.get(row.reportMonth);
    if (historical) {
      const actualTrafficGb = historical.billingUsageGb - historical.attackTrafficGb;
      return { ...base, usageGb: actualTrafficGb, actualTrafficGb,
        billingUsageGb: historical.billingUsageGb, attackTrafficGb: historical.attackTrafficGb,
        trafficStatus: "complete", trafficPeriodStart: historical.periodStart,
        trafficPeriodEnd: historical.periodEnd,
        actualTrafficSource: { sourceFile: history.sourceFile, sheet: history.sheet, range: historical.sourceRange },
      };
    }
    const billingUsageGb = row.billingUsageGb ?? usageCorrection?.reportedUsageGb ?? row.usageGb;
    const daily = dailyRows.filter((d) => d.reportMonth === row.reportMonth && d.statisticType === "Bytes" &&
      d.uom === "GB" && d.usageDate < row.reportGeneratedDate && d.usageDate.slice(0, 7) === row.reportMonth);
    const dates = [...new Set(daily.map((d) => d.usageDate))].sort();
    const through = dates.at(-1);
    const finalized = row.dataStatus === "Data Finalized";
    const trafficPeriodStart = `${row.reportMonth}-01`;
    let trafficPeriodEnd = finalized ? monthEnd(row.reportMonth) :
      (through ? nextDate(through) : row.trafficPeriodEnd);
    const latestBillingPeriodEnd = trafficPeriodEnd;
    let calculationBillingUsageGb = finalized ? billingUsageGb : (through ?
      daily.filter((d) => d.usageDate === through).reduce((sum, d) => sum + d.value, 0) :
      row.calculationBillingUsageGb);
    let coverage = trafficPeriodEnd ? attackCoverage(reports, trafficPeriodStart, trafficPeriodEnd) : null;
    // Billing and attack reports can arrive at different times. Keep the latest
    // fully supported period visible while newer reporting days are incomplete.
    if (!coverage?.complete && !finalized) {
      for (const date of [...dates].reverse().slice(1)) {
        const candidateEnd = nextDate(date);
        const candidateCoverage = attackCoverage(reports, trafficPeriodStart, candidateEnd);
        if (!candidateCoverage.complete) continue;
        trafficPeriodEnd = candidateEnd;
        calculationBillingUsageGb = daily.filter((d) => d.usageDate === date).reduce((sum, d) => sum + d.value, 0);
        coverage = candidateCoverage;
        break;
      }
    }
    const complete = Boolean(coverage?.complete && Number.isFinite(calculationBillingUsageGb));
    const actualTrafficGb = complete ? calculationBillingUsageGb - coverage.attackTrafficGb : null;
    if (actualTrafficGb !== null && actualTrafficGb < 0) {
      throw new Error(`403 traffic exceeds matching billing traffic for ${row.reportMonth}.`);
    }
    return { ...base, usageGb: actualTrafficGb, actualTrafficGb, billingUsageGb,
      calculationBillingUsageGb: calculationBillingUsageGb ?? null,
      attackTrafficGb: coverage?.coveredDays ? coverage.attackTrafficGb : null,
      trafficStatus: complete ? "complete" : "pending-attack-data",
      trafficPeriodStart, trafficPeriodEnd: trafficPeriodEnd ?? null, attackCoverage: coverage,
      pendingTrafficPeriodEnd: latestBillingPeriodEnd !== trafficPeriodEnd ? latestBillingPeriodEnd : null,
    };
  });
}
