import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { calculateQuota } from "../src/lib/quota.js";

test("September correction survives repeated imports and updates quota totals", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "komdigi-correction-"));
  try {
    const output = path.join(directory, "usage.json");
    const summary = path.join(directory, "Summary-2026-09-30.csv");
    const existing = JSON.parse(
      fs.readFileSync(new URL("../public/data/komdigi-usage.json", import.meta.url), "utf8"),
    );
    fs.writeFileSync(output, JSON.stringify(existing));
    fs.writeFileSync(summary, "report month,usage gb\n2026-09,143430.522\n");
    const generate = (args = []) => {
      execFileSync(process.execPath, [
        new URL("./generate-dashboard-data.mjs", import.meta.url).pathname,
        "--existing", output, "--out", output, ...args,
      ]);
      return JSON.parse(fs.readFileSync(output, "utf8"));
    };
    generate(["--summary", summary]);
    const result = generate();
    const september = result.monthly.find((row) => row.reportMonth === "2026-09");
    assert.equal(september.usageGb, 4049);
    assert.equal(september.usageCorrection.reportedUsageGb, 143430.522);
    assert.match(september.usageCorrection.reason, /attack traffic/);
    assert.deepEqual(
      result.monthly.filter((row) => row.reportMonth !== "2026-09"),
      existing.monthly.filter((row) => row.reportMonth !== "2026-09"),
    );
    assert.deepEqual(result.dailyUsage, existing.dailyUsage);
    assert.deepEqual(result.cpCode, existing.cpCode);
    const quota = calculateQuota(result.customer, result.monthly, result.asOfDate);
    const expectedYtd = existing.monthly.reduce(
      (sum, row) => sum + (row.reportMonth === "2026-09" ? 4049 : row.usageGb), 0,
    );
    assert.equal(quota.ytdUsageGb, expectedYtd);
    assert.equal(quota.remainingQuotaGb, quota.annualQuotaGb - expectedYtd);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
