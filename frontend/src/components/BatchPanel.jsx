import React from "react";

export default function BatchPanel({
  runState,
  batchSize,
  onBatchSizeChange,
  seed,
  onSeedChange,
  onRunBatch,
  onOpenUpload,
}) {
  const { rate_card: rc, verification: v, batch_stats: stats, run_id: runId } = runState;
  const gt = v.ground_truth_benchmark || {};

  return (
    <div className="stack-16">
      <div className="card">
        <div className="card-header">
          <h2>Active Run & Verification Status</h2>
          <span className="mono-tag">{runId}</span>
        </div>
        <div className="muted" style={{ marginBottom: 12 }}>
          {rc.merchant_name} ({rc.merchant_id}) • As of {rc.as_of_date} • {stats.total_records}{" "}
          source records
        </div>
        <div className="pill-row">
          <span className={`status-pill ${v.all_conservation_passed ? "pass" : "fail"}`}>
            {v.all_conservation_passed ? "CONSERVATION: 0 DRIFT PASS" : "CONSERVATION: CHECK FAIL"}
          </span>
          <span className="status-pill info">
            {gt.auto_match_precision_pct !== undefined
              ? `PRECISION: ${gt.auto_match_precision_pct}% (${gt.false_positive_unsafe_matches} UNSAFE)`
              : `CUSTOM BATCH (${v.unsafe_auto_guesses ?? 0} UNSAFE • NO ORACLE)`}
          </span>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Synthetic Close Loop Runner</h2>
        </div>
        <div className="batch-form">
          <label className="batch-field">
            <span>Batch Size</span>
            <select
              aria-label="Batch Size"
              value={batchSize}
              onChange={(e) => onBatchSizeChange(Number(e.target.value))}
            >
              <option value={50}>50+ Recon Rows (Track Min Bar)</option>
              <option value={60}>60 Recon Rows (Quick)</option>
              <option value={120}>120 Recon Rows (Standard)</option>
              <option value={250}>250 Recon Rows (High Vol)</option>
              <option value={500}>500 Recon Rows (Stress)</option>
            </select>
          </label>

          <label className="batch-field">
            <span>Deterministic Seed</span>
            <input
              type="number"
              value={seed}
              min={1}
              max={9999}
              title="Deterministic Seed"
              aria-label="Deterministic Seed"
              onChange={(e) => onSeedChange(e.target.value)}
            />
          </label>

          <button type="button" className="btn btn-primary" onClick={onRunBatch}>
            Run Close Loop
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Custom CSV / PDF Batch Ingestion</h2>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>
          Upload a unified Finance-Ops PDF or individual ERP Orders, Razorpay Recon, Bank Statement,
          and GST Invoice CSV/PDF files.
        </p>
        <button type="button" className="btn btn-secondary" onClick={onOpenUpload}>
          Upload CSV / PDF
        </button>
      </div>
    </div>
  );
}
