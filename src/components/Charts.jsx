import { formatGb, formatMonth, integerFmt, numberFmt } from "../lib/formatters";

export function MonthlyUsageChart({ rows }) {
  const maxUsage = Math.max(...rows.map((row) => row.usageGb || 0), 1);

  return (
    <div className="chart" role="img" aria-label="Monthly usage trend chart">
      {rows.map((row) => {
        const complete = Number.isFinite(row.usageGb);
        const height = complete ? Math.max(3, (row.usageGb / maxUsage) * 100) : 0;

        return (
          <div className="chart-column" key={row.reportMonth}>
            <div className="chart-value">{complete ? numberFmt.format(row.usageGb) : "Pending"}</div>
            <div className="chart-bar-track">
              <div className="chart-bar" style={{ height: `${height}%` }} />
            </div>
            <div className="chart-label">{formatMonth(row.reportMonth).split(" ")[0]}</div>
          </div>
        );
      })}
    </div>
  );
}

export function CpCodeBars({ rows }) {
  const topRows = [...rows].sort((a, b) => b.usageGb - a.usageGb).slice(0, 10);
  const maxUsage = Math.max(...topRows.map((row) => row.usageGb), 1);
  const totalUsage = topRows.reduce((sum, row) => sum + Number(row.usageGb || 0), 0);

  if (topRows.length === 0) {
    return <div className="empty-state">No CP Code data imported yet.</div>;
  }

  return (
    <div className="ranked-bars">
      {topRows.map((row, index) => {
        const share = totalUsage > 0 ? (row.usageGb / totalUsage) * 100 : 0;
        return (
        <div className="ranked-row" key={`${row.cpCode}-${row.cpName}`}>
          <div className="ranked-label">
            <span className="rank-number">{index + 1}</span>
            <div>
              <strong>{row.cpName}</strong>
              <span>{row.cpCode}</span>
            </div>
          </div>
          <div className="ranked-track">
            <div className="ranked-fill" style={{ width: `${(row.usageGb / maxUsage) * 100}%` }} />
          </div>
          <div className="ranked-value">
            <strong>{formatGb(row.usageGb)}</strong>
            <span>{numberFmt.format(share)}% of top 10</span>
          </div>
        </div>
        );
      })}
    </div>
  );
}

export function MonthlyDetailTable({ rows }) {
  return (
    <div className="table-wrap">
      <table className="monthly-detail-table">
        <thead>
          <tr>
            <th>Month</th>
            <th>Actual Traffic GB</th>
            <th>Billing GB</th>
            <th>403 Traffic GB</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const complete = Number.isFinite(row.usageGb);
            return (
              <tr key={row.reportMonth}>
                <td>{formatMonth(row.reportMonth)}
                  {row.trafficPeriodStart === "2026-01-19" && <small className="table-note">19–31 Jan</small>}
                </td>
                <td><strong>{complete ? numberFmt.format(row.usageGb) : "Pending"}</strong></td>
                <td>{row.billingUsageGb == null ? "—" : numberFmt.format(row.calculationBillingUsageGb ?? row.billingUsageGb)}</td>
                <td>{row.attackTrafficGb == null ? "Pending" : numberFmt.format(row.attackTrafficGb)}</td>
                <td>
                  <span className="status-pill">{complete ? "Actual confirmed" : "403 data incomplete"}</span>
                  {row.attackCoverage && <small className="table-note">{row.attackCoverage.coveredDays}/{row.attackCoverage.requiredDays} days matched</small>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CpCodeTable({ rows }) {
  const totalUsage = rows.reduce((sum, row) => sum + row.usageGb, 0);

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>CP Code</th>
            <th>Name / Domain</th>
            <th>Month</th>
            <th>Billing GB</th>
            <th>Hits</th>
            <th>Share</th>
          </tr>
        </thead>
        <tbody>
          {[...rows]
            .sort((a, b) => b.usageGb - a.usageGb)
            .map((row) => {
              const share = totalUsage > 0 ? (row.usageGb / totalUsage) * 100 : 0;
              return (
                <tr key={`${row.reportMonth}-${row.cpCode}-${row.cpName}`}>
                  <td>{row.cpCode}</td>
                  <td>{row.cpName}</td>
                  <td>{formatMonth(row.reportMonth)}</td>
                  <td>{numberFmt.format(row.usageGb)}</td>
                  <td>{integerFmt.format(row.hits || 0)}</td>
                  <td>{numberFmt.format(share)}%</td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}
