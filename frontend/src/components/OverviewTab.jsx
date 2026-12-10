import React from "react";
import { formatINR } from "../engine/models.js";

export function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function OverviewTab({ runState }) {
  const { steps, verification: v, journal_entries: journalEntries, run_id: runId } = runState;
  const total = Math.max(v.total_recon_records, 1);
  const wClean = ((v.cleanly_matched_count / total) * 100).toFixed(1);
  const wTransit = ((v.in_transit_count / total) * 100).toFixed(1);
  const wExc = Math.max(0, 100 - Number(wClean) - Number(wTransit)).toFixed(1);
  const gt = v.ground_truth_benchmark || {};

  return (
    <section className="tab-panel">
      <div className="two-col">
        <div className="card">
          <div className="card-header">
            <h2>6-Step Controller Agent Pipeline</h2>
            <span className="mono-tag">{runId}</span>
          </div>
          <div className="steps-list">
            {steps.map((s) => (
              <div className="step-item" key={s.step_num}>
                <div className="step-num">{s.step_num}</div>
                <div className="step-body">
                  <div className="step-top">
                    <span>{s.name}</span>
                    <span className="step-ms">{s.duration_ms} ms</span>
                  </div>
                  <div className="step-summary">{s.summary}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h2>Verification & Accuracy Proof</h2>
            <span className="mono-tag">NO PEEKING ORACLE</span>
          </div>
          <div className="funnel-box">
            <div className="funnel-bar">
              <div className="funnel-seg" style={{ width: `${wClean}%`, background: "#0d9464" }}>
                {v.cleanly_matched_count}
              </div>
              <div className="funnel-seg" style={{ width: `${wTransit}%`, background: "#2b84ea" }}>
                {v.in_transit_count}
              </div>
              <div className="funnel-seg" style={{ width: `${wExc}%`, background: "#cf2e3a" }}>
                {v.exception_record_count}
              </div>
            </div>
            <div className="funnel-legend">
              <span>
                <span className="dot" style={{ background: "#0d9464" }} />
                Settled & 3-Way Verified ({wClean}%)
              </span>
              <span>
                <span className="dot" style={{ background: "#2b84ea" }} />
                Verified T+2 In-Transit ({wTransit}%)
              </span>
              <span>
                <span className="dot" style={{ background: "#cf2e3a" }} />
                Exception / Refused ({wExc}%)
              </span>
            </div>
          </div>

          <h3 className="subhead">Accounting Conservation Invariants</h3>
          <div className="checks-list">
            {v.conservation_checks.map((c) => (
              <div className="check-row" key={c.name}>
                <div>
                  <strong>{c.name}</strong>
                  <div className="muted">{c.detail}</div>
                </div>
                <span className={`check-badge ${c.passed ? "pass" : "fail"}`}>
                  {c.passed ? "PASS" : "FAIL"}
                </span>
              </div>
            ))}
          </div>

          <h3 className="subhead">Ground-Truth Benchmark</h3>
          {gt.evaluated_records ? (
            <div className="oracle-grid">
              <div className="oracle-box">
                <div className="o-lbl">Precision</div>
                <div className="o-val">{gt.auto_match_precision_pct}%</div>
              </div>
              <div className="oracle-box">
                <div className="o-lbl">Clean Recall</div>
                <div className="o-val">{gt.clean_match_recall_pct}%</div>
              </div>
              <div className="oracle-box">
                <div className="o-lbl">Exc Recall</div>
                <div className="o-val">{gt.exception_detection_recall_pct}%</div>
              </div>
              <div className="oracle-box">
                <div className="o-lbl">Category Acc</div>
                <div className="o-val">{gt.exception_category_accuracy_pct}%</div>
              </div>
            </div>
          ) : (
            <div className="muted">
              No oracle attached on custom batch ({v.unsafe_auto_guesses ?? 0} unsafe guesses •{" "}
              {v.ambiguous_refused_count ?? 0} ambiguous refused). Click <strong>Run Close Loop</strong>{" "}
              for the synthetic Ground-Truth Oracle benchmark.
            </div>
          )}
        </div>
      </div>

      <div className="card mt-16">
        <div className="card-header">
          <h2>Balanced Double-Entry Journal Entries (Ready for ERP)</h2>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() =>
              downloadTextFile(
                "journal_entries.json",
                JSON.stringify(journalEntries, null, 2),
                "application/json"
              )
            }
          >
            Download JEs (.json)
          </button>
        </div>
        <div className="je-grid">
          {journalEntries.map((je) => (
            <div className="je-card" key={je.entry_id}>
              <div className="je-head">
                <strong>
                  {je.entry_id} <span className="muted">({je.posting_date})</span>
                </strong>
                <span className={`check-badge ${je.balanced ? "pass" : "fail"}`}>
                  {je.balanced ? "BALANCED" : "UNBALANCED"}
                </span>
              </div>
              <div className="muted" style={{ marginBottom: 6 }}>
                {je.memo}
              </div>
              <table className="je-lines">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {je.lines.map((l, idx) => (
                    <tr key={`${je.entry_id}-${idx}`}>
                      <td>{l.account}</td>
                      <td className="num">{l.debit_paise ? formatINR(l.debit_paise) : ""}</td>
                      <td className="num">{l.credit_paise ? formatINR(l.credit_paise) : ""}</td>
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 700, background: "#f4f7fc" }}>
                    <td>Total</td>
                    <td className="num">{formatINR(je.total_debit_paise)}</td>
                    <td className="num">{formatINR(je.total_credit_paise)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
