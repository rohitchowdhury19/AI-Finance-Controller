import React from "react";
import { formatINR } from "../engine/models.js";

function CashSvgChart({ days }) {
  if (!days || !days.length) return null;

  const W = 980;
  const H = 260;
  const padL = 86;
  const padR = 24;
  const padT = 20;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = days.flatMap((d) => [
    d.closing_conservative_paise,
    d.closing_base_paise,
    d.closing_optimistic_paise,
  ]);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = Math.max(rawMax - rawMin, 100);
  const minV = rawMin - span * 0.08;
  const maxV = rawMax + span * 0.08;
  const rangeV = Math.max(maxV - minV, 1);

  const xAt = (i) => padL + (i / Math.max(days.length - 1, 1)) * plotW;
  const yAt = (v) => padT + plotH - ((v - minV) / rangeV) * plotH;

  const linePath = (key) =>
    days.map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(d[key]).toFixed(1)}`).join(" ");

  const areaBand =
    days
      .map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(d.closing_optimistic_paise).toFixed(1)}`)
      .join(" ") +
    " " +
    days
      .slice()
      .reverse()
      .map((d, i) => `L${xAt(days.length - 1 - i).toFixed(1)},${yAt(d.closing_conservative_paise).toFixed(1)}`)
      .join(" ") +
    " Z";

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxHeight: 280 }}>
        {days.map((d, i) =>
          !d.is_working_day ? (
            <rect
              key={`hol-${d.date}`}
              x={(xAt(i) - 18).toFixed(1)}
              y={padT}
              width="36"
              height={plotH}
              fill="#fef3c7"
              opacity="0.65"
            />
          ) : null
        )}

        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = minV + t * rangeV;
          const y = Number(yAt(val).toFixed(1));
          return (
            <g key={`grid-${t}`}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#e2e8f0" strokeDasharray="3,3" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="10.5"
                fill="#5b6b82"
                fontFamily="monospace"
              >
                {formatINR(val).replace(/\.00$/, "")}
              </text>
            </g>
          );
        })}

        <path d={areaBand} fill="#3395ff" opacity="0.14" />
        <path
          d={linePath("closing_conservative_paise")}
          fill="none"
          stroke="#94a3b8"
          strokeWidth="1.6"
          strokeDasharray="4,4"
        />
        <path
          d={linePath("closing_optimistic_paise")}
          fill="none"
          stroke="#0d9464"
          strokeWidth="1.6"
          strokeDasharray="4,4"
        />
        <path d={linePath("closing_base_paise")} fill="none" stroke="#2b84ea" strokeWidth="3" />

        {days.map((d, i) => (
          <circle
            key={`pt-${d.date}`}
            cx={xAt(i).toFixed(1)}
            cy={yAt(d.closing_base_paise).toFixed(1)}
            r="4.5"
            fill="#2b84ea"
            stroke="#fff"
            strokeWidth="1.5"
          >
            <title>
              {`${d.date} (${d.holiday_reason})\nBase: ${formatINR(d.closing_base_paise)}\nConservative: ${formatINR(
                d.closing_conservative_paise
              )}\nOptimistic: ${formatINR(d.closing_optimistic_paise)}`}
            </title>
          </circle>
        ))}

        {days.map((d, i) => (
          <text
            key={`lbl-${d.date}`}
            x={xAt(i).toFixed(1)}
            y={H - 16}
            textAnchor="middle"
            fontSize="10"
            fill={d.is_working_day ? "#475569" : "#b45309"}
          >
            {d.date.slice(5)}
          </text>
        ))}
      </svg>

      <div className="funnel-legend" style={{ marginTop: 6 }}>
        <span>
          <span className="dot" style={{ background: "#2b84ea" }} />
          Base Forecast
        </span>
        <span>
          <span className="dot" style={{ background: "#0d9464" }} />
          Optimistic (incl. Recovery)
        </span>
        <span>
          <span className="dot" style={{ background: "#94a3b8" }} />
          Conservative Stress
        </span>
        <span>
          <span className="dot" style={{ background: "#f59e0b" }} />
          Shaded: Bank Holiday / 2nd Sat / Sun (No Settlement)
        </span>
      </div>
    </div>
  );
}

export default function CashForecastTab({ runState }) {
  const cs = runState.cash_summary;

  return (
    <section className="tab-panel">
      <div className="cash-bridge-grid">
        <div className="kpi-card">
          <div className="kpi-label">Opening Balance</div>
          <div className="kpi-value">{formatINR(cs.opening_balance_paise)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Verified Bank Credits</div>
          <div className="kpi-value emerald">+{formatINR(cs.verified_bank_credits_paise)}</div>
          <div className="kpi-sub">Unreconciled: {formatINR(cs.unreconciled_bank_credits_paise)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Cleared Bank Cash</div>
          <div className="kpi-value navy">{formatINR(cs.actual_cleared_cash_paise)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Confirmed T+2 Float</div>
          <div className="kpi-value" style={{ color: "var(--rzp-blue)" }}>
            +{formatINR(cs.confirmed_in_transit_t2_paise)}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Cash at Risk (Excluded)</div>
          <div className="kpi-value crimson">{formatINR(cs.at_risk_missing_or_overdue_paise)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Day-14 Base Forecast</div>
          <div className="kpi-value emerald">{formatINR(cs.day_14_base_cash_paise)}</div>
          <div className="kpi-sub">
            Min: {formatINR(cs.min_projected_cash_paise)} ({cs.min_projected_cash_date})
          </div>
        </div>
      </div>

      <div className="card mt-16">
        <div className="card-header">
          <h2>14-Day RBI Working-Day Cash Trajectory (Conservative / Base / Optimistic)</h2>
          <span className="mono-tag">Skips Sundays, 2nd/4th Sat & RBI Holidays</span>
        </div>
        <CashSvgChart days={cs.forecast_14d} />
      </div>

      <div className="card mt-16">
        <div className="card-header">
          <h2>Daily Liquidity & T+2 Settlement Schedule</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>RBI Calendar</th>
                <th className="num">Opening</th>
                <th className="num">Confirmed T+2</th>
                <th className="num">Projected Net</th>
                <th className="num">Refund Drag</th>
                <th className="num">Outflows</th>
                <th className="num">Conservative</th>
                <th className="num">Base Closing</th>
                <th className="num">Optimistic</th>
              </tr>
            </thead>
            <tbody>
              {cs.forecast_14d.map((d) => (
                <tr
                  key={d.date}
                  style={!d.is_working_day ? { background: "#f8f9fc", color: "var(--muted)" } : undefined}
                >
                  <td className="mono">{d.date}</td>
                  <td>{d.holiday_reason}</td>
                  <td className="num">{formatINR(d.opening_cash_paise)}</td>
                  <td className="num" style={{ color: "var(--rzp-blue)" }}>
                    {formatINR(d.confirmed_t2_settlements_paise)}
                  </td>
                  <td className="num">{formatINR(d.projected_new_settlements_paise)}</td>
                  <td className="num">-{formatINR(d.projected_refund_drag_paise)}</td>
                  <td
                    className="num"
                    style={{ color: d.scheduled_outflows_paise ? "var(--crimson)" : "inherit" }}
                  >
                    -{formatINR(d.scheduled_outflows_paise)}
                  </td>
                  <td className="num">{formatINR(d.closing_conservative_paise)}</td>
                  <td className="num">
                    <strong>{formatINR(d.closing_base_paise)}</strong>
                  </td>
                  <td className="num">{formatINR(d.closing_optimistic_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
