import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { periodLabel, summarizeActualTraffic } from "../src/lib/actualTraffic.js";
import { formatGb, formatMonth } from "../src/lib/formatters.js";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) args[argv[index].slice(2)] = argv[++index];
  }
  return args;
}

function readJson(filePath) {
  return filePath && fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, "utf8")) : null;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function buildMessage(data, dashboardUrl) {
  const totals = summarizeActualTraffic(data.monthly || [], data.asOfDate);
  const current = totals.currentMonth;
  const complete = Number.isFinite(current?.actualTrafficGb);
  const topCpCodes = (data.cpCode || []).filter((row) => row.reportMonth === current?.reportMonth)
    .sort((a, b) => b.usageGb - a.usageGb).slice(0, 3);
  const date = new Date(`${data.asOfDate}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
  });
  const lines = [
    "<b>Komdigi Akamai Usage</b>", escapeHtml(date), "",
    `<b>${escapeHtml(formatMonth(current?.reportMonth))} Actual Traffic</b>`,
    `<b>${complete ? escapeHtml(formatGb(current.actualTrafficGb)) : "Pending 403 reports"}</b>`,
    `Billing Traffic (matched): ${escapeHtml(formatGb(current?.calculationBillingUsageGb ?? current?.billingUsageGb))}`,
    `403 Traffic (matched): ${escapeHtml(formatGb(current?.attackTrafficGb))}`,
  ];
  if (current?.attackCoverage) {
    lines.push(`403 Coverage: ${current.attackCoverage.coveredDays}/${current.attackCoverage.requiredDays} days`);
  }
  if (complete) lines.push(`Period: ${escapeHtml(periodLabel(current.trafficPeriodStart, current.trafficPeriodEnd))}`);
  lines.push("", `<b>YTD Actual Traffic: ${escapeHtml(formatGb(totals.ytdActualTrafficGb))}</b>`);
  if (totals.pendingMonths.length) {
    lines.push(`Confirmed through ${escapeHtml(formatMonth(totals.confirmedThroughMonth))}; ${escapeHtml(totals.pendingMonths.map(formatMonth).join(", "))} pending`);
  }
  if (topCpCodes.length) {
    lines.push("", "<b>Top 3 CP Code (Billing Traffic)</b>");
    topCpCodes.forEach((row, index) => lines.push(`${index + 1}. ${escapeHtml(row.cpName)}: <b>${escapeHtml(formatGb(row.usageGb))}</b>`));
  }
  lines.push("", `<a href="${escapeHtml(dashboardUrl)}">Open dashboard</a>`);
  return lines.join("\n");
}

export function notificationFingerprint(data) {
  return JSON.stringify({ asOfDate: data?.asOfDate, monthly: data?.monthly,
    topCpCodes: [...(data?.cpCode || [])].sort((a, b) => b.usageGb - a.usageGb).slice(0, 3) });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const data = readJson(args.data || "public/data/komdigi-usage.json");
  const previous = readJson(args.previous);
  if (!data) throw new Error("Dashboard data file was not found.");
  const url = args["dashboard-url"] || process.env.DASHBOARD_URL || "https://helmimauludii.github.io/Usage-Dashboard/";
  const message = buildMessage(data, url);
  if (args["dry-run"] === "true") { console.log(message); return; }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.log("Telegram secrets are not configured. Skipping notification."); return; }
  if (previous && notificationFingerprint(previous) === notificationFingerprint(data) && args.force !== "true") {
    console.log("Traffic data is unchanged. Skipping duplicate notification."); return;
  }
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  if (!response.ok) throw new Error(`Telegram API returned HTTP ${response.status}: ${await response.text()}`);
  console.log(`Sent Telegram notification for ${data.asOfDate}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
