import React from "react";
import { formatINR } from "../engine/models.js";

export default function KpisPanel({ runState }) {
  const { verification: v, cash_summary: cs, tax_audit: ta, batch_stats: stats } = runState;
  const gt = v.ground_truth_benchmark || {};
  const totalTaxLeak = ta.total_mdr_overcharge_paise + ta.total_itc_at_risk_paise;

  return (
    <section className="kpi-drawer-grid">
      <div className="kpi-card">
        <div className="kpi-label">Match Rate (Closed + T+2)</div>
        <div className="kpi-value">{v.match_rate_pct}%</div>
        <div className="kpi-sub">
          {v.cleanly_matched_count} settled + {v.in_transit_count} T+2 / {v.total_recon_records}{" "}
          txns
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-label">Auto-Match Precision (Oracle)</div>
        <div
          className={`kpi-value ${
            gt.auto_match_precision_pct !== undefined ? "emerald" : "navy"
          }`}
        >
          {gt.auto_match_precision_pct !== undefined
            ? `${gt.auto_match_precision_pct}%`
            : "No Oracle"}
        </div>
        <div className="kpi-sub">
          {gt.exception_detection_recall_pct !== undefined
            ? `Exc Recall: ${gt.exception_detection_recall_pct}% • ${gt.false_positive_unsafe_matches} unsafe`
            : `${v.unsafe_auto_guesses ?? 0} unsafe guesses • ${
                v.ambiguous_refused_count ?? 0
              } ambiguous refused`}
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-label">Honest Exceptions (Open)</div>
        <div className="kpi-value crimson">
          {v.open_exceptions_count} / {v.total_exceptions_raised}
        </div>
        <div className="kpi-sub">
          Open Exposure: {formatINR(v.unresolved_exposure_paise)}
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-label">Cleared Cash + T+2 Pipeline</div>
        <div className="kpi-value navy">{formatINR(cs.actual_cleared_cash_paise)}</div>
        <div className="kpi-sub">
          + {formatINR(cs.confirmed_in_transit_t2_paise)} T+2 in transit
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-label">MDR Overcharge & ITC at Risk</div>
        <div className="kpi-value amber">{formatINR(totalTaxLeak)}</div>
        <div className="kpi-sub">
          MDR +{formatINR(ta.total_mdr_overcharge_paise)} • ITC risk{" "}
          {formatINR(ta.total_itc_at_risk_paise)}
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-label">Throughput & Latency</div>
        <div className="kpi-value">
          {Math.round(v.throughput_records_per_sec).toLocaleString()} rec/s
        </div>
        <div className="kpi-sub">
          {v.elapsed_ms} ms ({stats.total_records} total rows)
        </div>
      </div>
    </section>
  );
}
