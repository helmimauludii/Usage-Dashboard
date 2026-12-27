# Komdigi Akamai Traffic Monitoring

Customer-facing dashboard for billing traffic, response 403 attack traffic, and actual traffic. Quotas, allocations, projections, and remaining balances are not shown in the dashboard or Telegram notifications.

## Actual Traffic

`Actual GB = Billing GB - (response 403 edgeBytesSum / 1,000,000,000)`

- The authoritative January-November 2026 history is transcribed from `Usage 19 Jan 26 to Nov 26.xlsx` into `data/komdigi-traffic-history.json`, retaining source cells and full numeric precision. January covers January 19-31. December's blank inputs and formula-derived zero in the workbook are not imported as actual usage.
- The prior fixed September override is superseded by the workbook: 143,510.76 GB billing minus 139,461.450932961 GB attack traffic = 4,049.309067039023 GB actual.
- Daily 403 reports are read from the same IMAP mailbox, with subjects `Error 403 Bytes` and `Traffic by Hostname`. A sender-based search also discovers reports with renamed titles or filenames. Messages matching multiple searches are processed only once. Only CSVs from `noreply@akamai.com`, filtered to 403, grouped by response code, and matching `data/komdigi-attack-scope.json` are accepted. Origin bytes and other error codes are excluded. Collection logs include provider type and search/attachment counts, never account credentials.
- Report start/end metadata defines the period, in whole Jakarta days; the end is exclusive. Daily and MTD reports are supported within a calendar month. Identical periods are replaced by their newest report; overlapping periods are selected without double counting.
- If an MTD report extends beyond the billing cutoff, a shorter period can be derived by subtracting reports that fully cover the excluded tail. The exact byte subtraction and all source files are retained in the coverage provenance. No proportional estimates are used.
- Cumulative daily billing snapshots supply a matching completed-day cutoff. Future month-end placeholders and incomplete current-day Summary totals are excluded from the actual calculation. The raw latest billing total remains visible separately.
- Customer-facing summaries show Billing Traffic, Attack Traffic, Actual Traffic and a readable date range without internal matching labels or day-coverage counters. Raw latest billing and coverage details remain in the data record; the latest billing summary is visible in Data Status.
- When billing advances ahead of 403 reports, actual traffic stays on the latest completed common period instead of losing the already confirmed current-month result. The displayed period always follows the figures.
- Actual usage stays `null`/Pending when any required 403 date is missing. Confirmed YTD totals exclude pending months and explicitly state their coverage. Zero-byte reports count as received; a missing report never becomes zero traffic.
- Normalized 403 reports persist in `attackReports` in the dashboard JSON so short email search windows do not lose historical deductions. The collector searches the last 62 days by default to cover month rollover.
- CP Code breakdowns remain billing traffic: the supplied 403 report is aggregated across CP Codes and cannot support per-CP actual deductions.

To import a local 403 report:

```bash
npm run data:komdigi -- --existing public/data/komdigi-usage.json \
  --attack-csv "/path/to/Traffic by Hostname_bytes_by_response_1797524157.csv" \
  --out public/data/komdigi-usage.json
```

The scheduled workflow passes a JSON manifest (`--attack-manifest`) of all matching attachments. Existing IMAP and Telegram secrets are reused. Optional repository variables: `AKAMAI_ATTACK_SUBJECT_FILTER` (an additional subject; both known titles remain enabled) and `AKAMAI_ATTACK_SEARCH_SINCE_DAYS` (default `62`). `data/komdigi-attack-scope.json` allows the original full customer scope and an explicitly approved active scope from December 21, 2026. Arbitrary subsets are rejected. Active-scope reports covering the latest billing date must include every CP Code with non-zero billing traffic; otherwise ingestion stops with an actionable error instead of silently undercounting attack traffic. If the Akamai CP Code filter changes, review and update the approved scope first.

Runs are scheduled for 08:30, 09:00, 09:30, and 23:45 WIB. Build, commit and deploy precede Telegram, so notification failures cannot prevent publishing traffic data. Manual runs can disable notification with `send_notification=false`. Late 403 changes can trigger an updated notification even if the billing report date is unchanged; unchanged traffic is deduplicated.

## Current App

The static prototype in `prototype/index.html` has been converted into a maintainable React + Vite app.

Implemented:
- Dashboard with current-month actual traffic, confirmed YTD billing/403/actual totals, monthly history, and CP Code billing detail.
- Read-only Komdigi customer dashboard powered by `public/data/komdigi-usage.json`.
- One-time YTD/monthly Summary backfill plus daily Summary merge by month.
- Daily CSV parsing for current-month cumulative snapshots only, not YTD calculations.
- CP Code CSV parsing with chart and detail table.
- Source reconciliation and incomplete-coverage indicators.
- Validation messages for missing required CSV columns.

## Run Locally

```bash
npm install
npm run dev
```

Then open the Vite URL shown in the terminal.

## Build

```bash
npm run build
npm run preview
```

## Generate Dashboard Data

Generate the read-only dashboard JSON from one YTD backfill file plus the latest daily scheduled report exports:

```bash
npm run data:komdigi -- \
  --backfill "/path/to/YTD 2026-Summary-2026-07-06.csv" \
  --summary "/path/to/Daily Usage Komdigi-Summary-2026-07-06.csv" \
  --daily "/path/to/Daily Usage Komdigi-Daily usage-2026-07-06.csv" \
  --cp-code "/path/to/Daily Usage Komdigi-CP Code data-2026-07-06.csv" \
  --out public/data/komdigi-usage.json
```

Merge rule:
- YTD/monthly Summary is used as the historical backfill.
- Daily Summary updates or adds the current reporting month by `reportMonth`.
- Daily usage rows are stored as cumulative snapshots and are not summed into YTD.
- CP Code rows update the current-month breakdown.

Authoritative historical billing and attack figures are applied after the Summary merge so routine imports cannot overwrite the supplied reconciliation.

## Daily Automation

Daily automation is included in `.github/workflows/update-komdigi-data.yml`.

The workflow:
- runs at 08:30, 09:00, 09:30, and 23:45 Jakarta time
- reads the Akamai scheduled-report mailbox over IMAP
- downloads the latest Summary, Daily usage, and CP Code CSV attachments
- merges them into `public/data/komdigi-usage.json`
- builds the dashboard
- commits only the updated dashboard JSON

Configure these GitHub repository secrets:

```text
AKAMAI_IMAP_HOST
AKAMAI_IMAP_PORT
AKAMAI_IMAP_USER
AKAMAI_IMAP_PASSWORD
AKAMAI_IMAP_MAILBOX
```

Optional repository variables:

```text
AKAMAI_MAIL_SUBJECT_FILTER=Daily Usage Komdigi
AKAMAI_SEARCH_SINCE_DAYS=3
```

Raw CSV attachments are downloaded into `data/raw/YYYY-MM-DD/` during the workflow, but CSV files are ignored by git. The dashboard consumes only `public/data/komdigi-usage.json`.

For local testing after setting the same environment variables:

```bash
npm run fetch:akamai -- --out-root data/raw
```

## CSV Inputs

Akamai Control Center > Billing > Scheduled Report sends CSV attachments by email:
- Summary CSV
- Daily usage CSV
- CP Code CSV

Accepted Summary CSV fields are matched by common header names:
- `report month`, `period`, `month`, or `billing month`
- `usage gb`, `total usage gb`, `traffic gb`, `gb`, or `usage`
- Optional: `hits`, `95/5 mbps`, `peak mbps`, `data status`
- Akamai metric-row exports are also supported: `Usage Start Date`, `Units`, `UoM`, `Statistic Type`, and `Usage Data Status`

Accepted Daily CSV fields:
- `Usage Start Date`
- `Usage End Date`
- `Units`
- `UoM`
- `Statistic Type`

Accepted CP Code CSV fields:
- `cp code`
- `usage gb`
- Optional: `cp name`, `domain`, `hits`, `report month`
- Akamai metric-row exports are also supported: `Cp Code`, `Cp Code Name`, `Units`, `UoM`, and `Statistic Type`

## Calculation Rules

- Do not sum cumulative daily usage snapshots.
- Use validated historical reconciliation and matching-period billing less 403 edge traffic for actual totals.
- YTD includes confirmed actual rows in the report's calendar year only.
- Keep partial months explicit; missing 403 data is not zero traffic.
- Do not display quota limits, allocation comparisons, or remaining balances.

## Production Path

The scheduled workflow reads both report subjects, validates and merges traffic, commits the generated JSON, deploys GitHub Pages, and sends Telegram notifications. Raw attachments stay out of git. Calculation and collector tests run with `npm test` before collection.
