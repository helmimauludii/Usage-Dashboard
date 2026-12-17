import { AlertTriangle, CalendarClock, Database, FileText, Gauge, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CpCodeBars, CpCodeTable, MonthlyDetailTable, MonthlyUsageChart } from "./components/Charts";
import { KpiCard } from "./components/KpiCard";
import { periodLabel, summarizeActualTraffic } from "./lib/actualTraffic";
import { formatGb, formatMonth } from "./lib/formatters";
import "./styles.css";

export default function App() {
  const [data, setData] = useState(null);
  const [loadStatus, setLoadStatus] = useState("loading");
  const [activeTab, setActiveTab] = useState("overview");
  const [cpCodeFilter, setCpCodeFilter] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/komdigi-usage.json`, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const loaded = await response.json();
        if (!controller.signal.aborted) {
          setData(loaded);
          setLoadStatus("ready");
        }
      } catch {
        if (!controller.signal.aborted) setLoadStatus("error");
      }
    }
    load();
    return () => controller.abort();
  }, []);

  const monthly = useMemo(() => [...(data?.monthly || [])]
    .sort((a, b) => a.reportMonth.localeCompare(b.reportMonth)), [data]);
  const totals = useMemo(() => data ? summarizeActualTraffic(monthly, data.asOfDate) : null, [data, monthly]);
  const cpCodes = useMemo(() => {
    const rows = data?.cpCode || [];
    const latest = rows.map((row) => row.reportGeneratedDate).filter(Boolean).sort().at(-1);
    return rows.filter((row) => row.reportGeneratedDate === latest).sort((a, b) => b.usageGb - a.usageGb);
  }, [data]);

  if (!data) return (
    <main className="app-shell">
      <h1>Komdigi Akamai Usage Dashboard</h1>
      <p>{loadStatus === "loading" ? "Loading data..." : "Data could not be loaded. Please refresh to retry."}</p>
    </main>
  );

  const current = totals.currentMonth;
  const complete = Number.isFinite(current?.actualTrafficGb);
  const coverage = current?.attackCoverage;
  const period = periodLabel(current?.trafficPeriodStart, current?.trafficPeriodEnd);
  const confirmedNote = `Confirmed through ${formatMonth(totals.confirmedThroughMonth)}`;
  const pendingNote = totals.pendingMonths.length ? `${totals.pendingMonths.map(formatMonth).join(", ")} pending` : "";
  const ytdStart = monthly.find((row) => row.reportMonth.startsWith(data.asOfDate.slice(0, 4)))?.trafficPeriodStart;
  const cpCodeDate = cpCodes[0]?.reportGeneratedDate;
  const cpCodeTotal = cpCodes.reduce((sum, row) => sum + row.usageGb, 0);
  const filteredCpCodes = cpCodes.filter((row) => `${row.cpCode} ${row.cpName}`.toLowerCase().includes(cpCodeFilter.toLowerCase().trim()));
  const reports = data.attackReports || [];
  const latestAttack = reports.map((row) => row.periodEnd).sort().at(-1);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <div className="eyebrow"><Gauge size={16} />Komdigi Usage Monitoring</div>
          <h1>Komdigi Akamai Usage Dashboard</h1>
          <p>{data.customer.productName} · Contract {data.customer.contractId}</p>
        </div>
        <div className="asof-box readonly">
          <span>Last updated</span><strong>{data.asOfDate}</strong>
        </div>
      </header>

      <nav className="tabs" aria-label="Dashboard views">
        {[["overview", "Overview", Gauge], ["cpCode", "CP Code", Database], ["data", "Data Status", FileText]].map(([id, label, Icon]) => (
          <button key={id} className={activeTab === id ? "active" : ""} aria-pressed={activeTab === id} onClick={() => setActiveTab(id)}>
            <Icon size={16} />{label}
          </button>
        ))}
      </nav>

      <div className="main-column">
        {activeTab === "overview" && <>
          <section className="monthly-hero traffic-hero">
            <div className="monthly-primary">
              <div className="label">Current Month Actual Traffic</div>
              <h2>{formatMonth(current?.reportMonth)}</h2>
              <div className={`hero-metric${complete ? "" : " traffic-pending"}`}>{formatGb(current?.actualTrafficGb)}</div>
              <p>{complete ? period : "Waiting for complete 403 reports for the matching billing period."}</p>
            </div>
            <dl className="traffic-breakdown">
              <div><dt>Latest Billing Traffic</dt><dd>{formatGb(current?.billingUsageGb)}</dd></div>
              <div><dt>Billing for Calculation</dt><dd>{formatGb(current?.calculationBillingUsageGb ?? current?.billingUsageGb)}</dd></div>
              <div><dt>403 Traffic (Matched Period)</dt><dd>{formatGb(current?.attackTrafficGb)}</dd></div>
              <div><dt>403 Coverage</dt><dd>{coverage ? `${coverage.coveredDays}/${coverage.requiredDays} days` : "Confirmed"}</dd></div>
              <p>{period}</p>
            </dl>
          </section>

          <section className="traffic-summary-grid">
            <KpiCard label="YTD Actual Traffic" value={formatGb(totals.ytdActualTrafficGb)} subtext={`${confirmedNote}${pendingNote ? `; ${pendingNote}` : ""}. Period starts ${ytdStart || "pending"}.`} />
            <KpiCard label="YTD Billing Traffic" value={formatGb(totals.ytdBillingUsageGb)} subtext={confirmedNote} />
            <KpiCard label="YTD 403 Traffic Excluded" value={formatGb(totals.ytdAttackTrafficGb)} subtext="Same confirmed periods as YTD actual traffic." />
          </section>

          <section className="panel">
            <div className="panel-header"><div><div className="label">Monthly Trend</div><h2>Actual traffic</h2></div></div>
            <MonthlyUsageChart rows={monthly} />
          </section>

          <section className="panel">
            <div className="panel-header"><div><div className="label">Monthly Detail</div><h2>Billing, attack and actual traffic</h2></div></div>
            <MonthlyDetailTable rows={monthly} />
            <p className="panel-subtitle traffic-table-note">Actual traffic = Billing traffic − 403 edge traffic. Pending months are excluded from confirmed YTD totals.</p>
          </section>
        </>}

        {activeTab === "cpCode" && <>
          <section className="cp-code-hero">
            <div className="cp-code-spotlight">
              <div className="label">Top CP Code · Billing Traffic</div>
              <h2>{cpCodes[0]?.cpName || "No CP Code data available"}</h2>
              <div className="spotlight-metric">{cpCodes[0] ? formatGb(cpCodes[0].usageGb) : "-"}</div>
              <p>CP Code billing traffic includes 403 traffic. The 403 report provides a combined total.</p>
            </div>
            <div className="cp-code-actions"><div className="cp-search">
              <Search size={16} /><input value={cpCodeFilter} onChange={(event) => setCpCodeFilter(event.target.value)} placeholder="Search CP Code or domain" aria-label="Search CP Code or domain" />
            </div></div>
          </section>
          <section className="traffic-summary-grid">
            <KpiCard label="CP Code Report Date" value={cpCodeDate || "-"} subtext={cpCodes[0]?.sourceFile || "No report available."} />
            <KpiCard label="CP Code Billing Total" value={formatGb(cpCodeTotal)} subtext={`${cpCodes.length} CP Codes in the latest detail report.`} />
            <KpiCard label="Visible CP Codes" value={filteredCpCodes.length} subtext="Matching the current filter." />
          </section>
          {cpCodeDate && cpCodeDate < data.asOfDate && <div className="logic-note"><AlertTriangle size={18} /><p>CP Code detail is dated {cpCodeDate}; the latest billing report is dated {data.asOfDate}.</p></div>}
          <section className="panel">
            <div className="panel-header"><div><div className="label">Top CP Codes</div><h2>Billing traffic distribution</h2></div></div>
            <CpCodeBars rows={filteredCpCodes} />
          </section>
          <section className="panel">
            <div className="panel-header"><div><div className="label">CP Code Detail</div><h2>Breakdown by billing traffic</h2></div></div>
            <CpCodeTable rows={filteredCpCodes} />
          </section>
        </>}

        {activeTab === "data" && <section className="panel">
          <div className="panel-header"><div><div className="label">Data Status</div><h2>Billing and 403 reports</h2></div></div>
          <div className="status-grid">
            <div><strong>{monthly.length}</strong><span>Monthly records</span></div>
            <div><strong>{reports.length}</strong><span>403 reporting periods</span></div>
            <div><strong>{totals.pendingMonths.length}</strong><span>Months awaiting 403 data</span></div>
          </div>
          <div className="logic-note"><AlertTriangle size={18} /><p>Actual traffic uses billing and response 403 edge traffic for matching periods. Overlapping daily and month-to-date 403 reports are counted once.</p></div>
          <div className="pipeline-card"><CalendarClock size={18} /><div>
            <strong>403 Coverage</strong>
            <span>{coverage ? `${coverage.coveredDays}/${coverage.requiredDays} days matched for ${period}.` : "Historical periods confirmed from the supplied workbook."}</span>
            {coverage?.missingDates.length > 0 && <span>Missing dates: {coverage.missingDates.join(", ")}</span>}
            {latestAttack && <span>Latest received period: {periodLabel(reports.find((row) => row.periodEnd === latestAttack).periodStart, latestAttack)}</span>}
          </div></div>
          <div className="source-list"><div className="label">Source Files</div><p>{(data.sourceFiles || []).join(", ")}</p></div>
        </section>}
      </div>
    </main>
  );
}
