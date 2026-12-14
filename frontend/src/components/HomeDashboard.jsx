import React, { useMemo, useState } from "react";
import { formatINR } from "../engine/models.js";

function CashflowBars({ days }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);

  if (!days || !days.length) return null;

  const maxVal = Math.max(
    ...days.map((d) =>
      Math.max(
        d.confirmed_t2_settlements_paise + d.projected_new_settlements_paise,
        d.projected_refund_drag_paise + d.scheduled_outflows_paise
      )
    ),
    1
  );

  return (
    <div className="cashflow-bars-wrap">
      <div className="cashflow-bars-grid">
        {days.map((d, idx) => {
          const inflow = d.confirmed_t2_settlements_paise + d.projected_new_settlements_paise;
          const outflow = d.projected_refund_drag_paise + d.scheduled_outflows_paise;
          const inPx = inflow > 0 ? Math.max(5, Math.round((inflow / maxVal) * 76)) : 0;
          const outPx = outflow > 0 ? Math.max(5, Math.round((outflow / maxVal) * 76)) : 0;
          const isHovered = hoveredIdx === idx;

          return (
            <div
              key={d.date}
              className={`bar-col ${isHovered ? "hovered" : ""} ${!d.is_working_day ? "holiday" : ""}`}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              {isHovered && (
                <div
                  className={`bar-tooltip ${
                    idx <= 1 ? "tooltip-left" : idx >= days.length - 2 ? "tooltip-right" : ""
                  }`}
                >
                  <div className="bar-tooltip-date">
                    {d.date} • {d.is_working_day ? "RBI Open" : d.holiday_reason}
                  </div>
                  <div className="bar-tooltip-row">
                    <span>Inflows</span>
                    <strong>{formatINR(inflow)}</strong>
                  </div>
                  <div className="bar-tooltip-row">
                    <span>Outflows</span>
                    <strong>-{formatINR(outflow)}</strong>
                  </div>
                  <div className="bar-tooltip-row closing">
                    <span>Closing</span>
                    <strong>{formatINR(d.closing_base_paise)}</strong>
                  </div>
                </div>
              )}

              <div className="bar-upper">
                {inPx > 0 && (
                  <div
                    className="bar-pill inflow"
                    style={{ height: `${inPx}px`, opacity: d.is_working_day ? 1 : 0.35 }}
                  />
                )}
              </div>
              <div className="bar-zero-line" />
              <div className="bar-lower">
                {outPx > 0 && (
                  <div
                    className="bar-pill outflow"
                    style={{ height: `${outPx}px`, opacity: d.is_working_day ? 1 : 0.5 }}
                  />
                )}
              </div>
              <div className="bar-label">{d.date.slice(8)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ReconDonut({ cleanlyMatched, inTransit, exceptionsCount, matchPct }) {
  const total = Math.max(cleanlyMatched + inTransit + exceptionsCount, 1);
  const r = 46;
  const circumference = 2 * Math.PI * r;

  const settledLen = (cleanlyMatched / total) * circumference;
  const transitLen = (inTransit / total) * circumference;
  const excLen = Math.max(0, circumference - settledLen - transitLen);

  return (
    <div className="donut-wrap">
      <svg width="128" height="128" viewBox="0 0 128 128" aria-label="Reconciliation breakdown">
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke="#edf2f8"
          strokeWidth="16"
        />
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke="#072654"
          strokeWidth="16"
          strokeDasharray={`${settledLen} ${circumference}`}
          strokeDashoffset="0"
          transform="rotate(-90 64 64)"
        />
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke="#3395ff"
          strokeWidth="16"
          strokeDasharray={`${transitLen} ${circumference}`}
          strokeDashoffset={-settledLen}
          transform="rotate(-90 64 64)"
        />
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="16"
          strokeDasharray={`${excLen} ${circumference}`}
          strokeDashoffset={-(settledLen + transitLen)}
          transform="rotate(-90 64 64)"
        />
        <text x="64" y="59" textAnchor="middle" fontSize="11" fill="#5b6b82" fontWeight="600">
          Match Rate
        </text>
        <text x="64" y="77" textAnchor="middle" fontSize="17" fill="#0f172a" fontWeight="700">
          {matchPct}%
        </text>
      </svg>

      <div className="donut-legend">
        <div className="donut-leg-item">
          <span className="leg-dot" style={{ background: "#072654" }} />
          <span>Settled</span>
          <strong>{cleanlyMatched}</strong>
        </div>
        <div className="donut-leg-item">
          <span className="leg-dot" style={{ background: "#3395ff" }} />
          <span>T+2 Transit</span>
          <strong>{inTransit}</strong>
        </div>
        <div className="donut-leg-item">
          <span className="leg-dot" style={{ background: "#cbd5e1" }} />
          <span>Exceptions</span>
          <strong>{exceptionsCount}</strong>
        </div>
      </div>
    </div>
  );
}

export default function HomeDashboard({
  runState,
  onRunBatch,
  onOpenUpload,
  onOpenDrawer,
  onSearchTransactions,
  qaHistory,
  onAskQa,
  onOpenMobileMenu,
}) {
  const [searchInput, setSearchInput] = useState("");
  const [qaInput, setQaInput] = useState("");

  const {
    rate_card: rc,
    verification: v,
    cash_summary: cs,
    tax_audit: ta,
    batch_stats: stats,
    matches,
  } = runState;
  const gt = v.ground_truth_benchmark || {};
  const totalTaxLeak = ta.total_mdr_overcharge_paise + ta.total_itc_at_risk_paise;
  const recentMatches = useMemo(() => matches.slice(0, 5), [matches]);
  const latestQa = qaHistory.length ? qaHistory[qaHistory.length - 1] : null;

  function handleSearchSubmit(e) {
    e.preventDefault();
    onSearchTransactions(searchInput.trim());
  }

  function handleMiniQaSubmit(e) {
    e.preventDefault();
    const q = qaInput.trim();
    if (!q) return;
    onAskQa(q);
    setQaInput("");
  }

  const sampleForecastDate =
    cs.forecast_14d[Math.min(5, Math.max(0, cs.forecast_14d.length - 1))]?.date ||
    cs.min_projected_cash_date ||
    cs.as_of_date;

  const quickPrompts = [
    "Summarize match rate",
    "MDR & ITC at risk",
    `Cash on ${sampleForecastDate}`,
  ];

  return (
    <main className="home-main">
      <header className="home-topbar">
        <div className="home-heading-wrap">
          <button
            type="button"
            className="mobile-menu-btn"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <div>
            <h1 className="home-title">Home</h1>
            <p className="home-subtitle">
              Track reconciled books, verification proofs, and T+2 cash flow for {rc.merchant_name}.
            </p>
          </div>
        </div>

        <div className="home-topbar-right">
          <form className="home-search-form" onSubmit={handleSearchSubmit}>
            <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.6" />
              <path d="M12.2 12.2L15.5 15.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search order_id, UTR, settlement..."
              aria-label="Search transactions"
            />
          </form>
        </div>
      </header>

      <div className="bento-top-row">
        <section className="hero-balance-card">
          <div className="hero-waves" aria-hidden="true" />
          <div className="hero-top">
            <div>
              <div className="hero-label">Cleared Cash Position</div>
              <div className="hero-amount-row">
                <span className="hero-amount">{formatINR(cs.actual_cleared_cash_paise)}</span>
                <span className="hero-ccy">INR</span>
              </div>
              <div className="hero-sub">
                + {formatINR(cs.confirmed_in_transit_t2_paise)} T+2 confirmed float
              </div>
            </div>

            <button
              type="button"
              className="hero-plus-btn"
              onClick={() => onOpenDrawer("batch")}
              title="Batch Settings & Seed"
              aria-label="Open Batch Settings"
            >
              +
            </button>
          </div>

          <div className="hero-actions">
            <button type="button" className="hero-pill white" onClick={onRunBatch}>
              <span>Run Close</span>
              <span aria-hidden="true">↻</span>
            </button>
            <button type="button" className="hero-pill dark" onClick={onOpenUpload}>
              <span>Upload CSV / PDF</span>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </section>

        <section className="bento-card recon-summary-card">
          <div className="bento-card-head">
            <h2>Reconciliation Summary</h2>
            <button
              type="button"
              className="pill-action-btn"
              onClick={() => onOpenDrawer("overview")}
            >
              + Audit Proof
            </button>
          </div>

          <div className="summary-tiles">
            <button
              type="button"
              className="summary-tile"
              onClick={() => onOpenDrawer("settlements")}
            >
              <div className="tile-head">
                <span className="tile-icon green">✓</span>
                <span>Settled Match</span>
              </div>
              <div className="tile-val">{v.match_rate_pct}%</div>
              <span className="tile-delta mint">
                {v.cleanly_matched_count} + {v.in_transit_count} T+2
              </span>
            </button>

            <button
              type="button"
              className="summary-tile"
              onClick={() => onOpenDrawer("overview")}
            >
              <div className="tile-head">
                <span className="tile-icon forest">◎</span>
                <span>Oracle Precision</span>
              </div>
              <div className="tile-val">
                {gt.auto_match_precision_pct !== undefined
                  ? `${gt.auto_match_precision_pct}%`
                  : "Custom"}
              </div>
              <span className="tile-delta mint">
                {gt.false_positive_unsafe_matches ?? v.unsafe_auto_guesses ?? 0} unsafe
              </span>
            </button>

            <button
              type="button"
              className="summary-tile"
              onClick={() => onOpenDrawer("exceptions")}
            >
              <div className="tile-head">
                <span className="tile-icon amber">!</span>
                <span>Open Exceptions</span>
              </div>
              <div className="tile-val">{v.open_exceptions_count}</div>
              <span className="tile-delta warn">
                {formatINR(v.unresolved_exposure_paise)}
              </span>
            </button>
          </div>
        </section>

        <section className="bento-card health-card">
          <div className="bento-card-head">
            <h2>Audit Health</h2>
            <button
              type="button"
              className="pill-action-btn"
              onClick={() => onOpenDrawer("kpis")}
            >
              KPIs ↗
            </button>
          </div>
          <div className="health-status">
            <div className="health-sub">Conservation & Speed ({stats.total_records} rows)</div>
            <div className="health-title">
              {v.all_conservation_passed ? "Excellent" : "Check Needed"}
            </div>
          </div>
          <div className="health-meter">
            <div
              className="health-meter-fill"
              style={{ width: v.all_conservation_passed ? "96%" : "52%" }}
            />
          </div>
          <div className="health-foot">
            <span>{Math.round(v.throughput_records_per_sec).toLocaleString()} rec/s</span>
            <span>{v.elapsed_ms} ms</span>
          </div>
        </section>
      </div>

      <div className="bento-main-grid">
        <div className="bento-col-left">
          <section className="bento-card">
            <div className="bento-card-head">
              <div>
                <div className="bento-sub-label">Day-14 Projected Base Cash</div>
                <div className="cashflow-headline-row">
                  <span className="cashflow-headline">{formatINR(cs.day_14_base_cash_paise)}</span>
                  <div className="cashflow-legend">
                    <span>
                      <i className="leg-dot" style={{ background: "#072654" }} />
                      Settlements
                    </span>
                    <span>
                      <i className="leg-dot" style={{ background: "#3395ff" }} />
                      Outflows & Drag
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                className="pill-action-btn"
                onClick={() => onOpenDrawer("cash")}
              >
                14d Forecast ↗
              </button>
            </div>

            <CashflowBars days={cs.forecast_14d} />
          </section>

          <section className="bento-card">
            <div className="bento-card-head">
              <h2>Recent 3-Way Ledger</h2>
              <button
                type="button"
                className="pill-action-btn"
                onClick={() => onOpenDrawer("settlements")}
              >
                All Settlements ↗
              </button>
            </div>

            <div className="bento-table-wrap">
              <table className="bento-table">
                <thead>
                  <tr>
                    <th>Order / Ref</th>
                    <th>Rule</th>
                    <th>Settlement</th>
                    <th className="num">Net Settled</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recentMatches.map((m) => (
                    <tr
                      key={m.match_id}
                      onClick={() => onSearchTransactions(m.order_id || m.entity_id || m.match_id)}
                      style={{ cursor: "pointer" }}
                    >
                      <td>
                        <div className="td-strong mono">{m.order_id || m.erp_ref}</div>
                        <div className="td-muted mono">{m.entity_id || m.match_id}</div>
                      </td>
                      <td className="mono">{m.match_rule}</td>
                      <td className="mono">{m.settlement_id || "IN_TRANSIT"}</td>
                      <td className="num td-strong">{formatINR(m.net_settled_paise)}</td>
                      <td>
                        <span
                          className={`soft-status-pill ${
                            m.status.includes("BANK_") ? "warn" : "ok"
                          }`}
                        >
                          {m.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <div className="bento-col-right">
          <section className="bento-card ai-card">
            <div className="bento-card-head">
              <h2>AI Assistant</h2>
              <button
                type="button"
                className="pill-action-btn"
                onClick={() => onOpenDrawer("qa")}
              >
                Full Chat ↗
              </button>
            </div>

            <div className="ai-center">
              <div className="ai-orb" aria-hidden="true" />
              <div className="ai-greeting">What can I help with?</div>
              <div className="ai-prompts-row">
                {quickPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="ai-chip"
                    onClick={() => onAskQa(p)}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            {latestQa && latestQa.role === "agent" && (
              <div className="ai-mini-reply">
                <div className="ai-mini-reply-text">{latestQa.result.answer}</div>
                <button
                  type="button"
                  className="ai-expand-link"
                  onClick={() => onOpenDrawer("qa")}
                >
                  Inspect verified tool trace →
                </button>
              </div>
            )}

            <form className="ai-input-box" onSubmit={handleMiniQaSubmit}>
              <input
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder="Ask anything..."
                aria-label="Ask AI Finance Controller"
              />
              <button type="submit" className="ai-send-btn">
                Ask
              </button>
            </form>
          </section>

          <div className="bento-bottom-pair">
            <section className="bento-card">
              <div className="bento-card-head">
                <h2>Statistic</h2>
                <button
                  type="button"
                  className="pill-action-btn"
                  onClick={() => onOpenDrawer("kpis")}
                >
                  KPIs
                </button>
              </div>
              <ReconDonut
                cleanlyMatched={v.cleanly_matched_count}
                inTransit={v.in_transit_count}
                exceptionsCount={v.exception_record_count}
                matchPct={v.match_rate_pct}
              />
            </section>

            <section className="bento-card tax-mini-card">
              <div className="bento-card-head">
                <h2>Tax & Exports</h2>
              </div>
              <div className="tax-mini-body">
                <div className="tax-mini-label">MDR Overcharge & ITC Risk</div>
                <div className="tax-mini-val">{formatINR(totalTaxLeak)}</div>
                <div className="tax-mini-sub">
                  MDR +{formatINR(ta.total_mdr_overcharge_paise)}
                  <br />
                  ITC risk {formatINR(ta.total_itc_at_risk_paise)}
                </div>
              </div>
              <div className="tax-mini-actions">
                <button
                  type="button"
                  className="pill-action-btn"
                  onClick={() => onOpenDrawer("tax")}
                >
                  Tax Audit
                </button>
                <button
                  type="button"
                  className="pill-action-btn"
                  onClick={() => onOpenDrawer("exports")}
                >
                  Exports
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
