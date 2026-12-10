import React, { useState } from "react";
import CashForecastTab from "./components/CashForecastTab.jsx";
import ExceptionsTab from "./components/ExceptionsTab.jsx";
import OverviewTab from "./components/OverviewTab.jsx";
import QaAndExportsTab from "./components/QaAndExportsTab.jsx";
import SettlementsTab from "./components/SettlementsTab.jsx";
import TaxAuditTab from "./components/TaxAuditTab.jsx";
import UploadCsvModal from "./components/UploadCsvModal.jsx";
import { resolveExceptionInState, runFinanceController } from "./engine/controller.js";
import { buildCustomBatchFromCsv, generateRazorpayBatch } from "./engine/generator.js";
import { formatINR } from "./engine/models.js";

function createInitialState() {
  const batch = generateRazorpayBatch(42, 120);
  return runFinanceController(batch, "RUN-001");
}

export default function App() {
  const [runSeq, setRunSeq] = useState(1);
  const [batchSize, setBatchSize] = useState(120);
  const [seed, setSeed] = useState(42);
  const [runState, setRunState] = useState(createInitialState);
  const [activeTab, setActiveTab] = useState("overview");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [toast, setToast] = useState("");

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(""), 3200);
  }

  function handleRunBatch() {
    const numericSeed = Number(seed) || 42;
    const numericSize = Number(batchSize) || 120;
    const nextSeq = runSeq + 1;
    const batch = generateRazorpayBatch(numericSeed, numericSize);
    const next = runFinanceController(batch, `RUN-${String(nextSeq).padStart(3, "0")}`);
    setRunSeq(nextSeq);
    setRunState(next);
    showToast(
      `Closed ${next.verification.total_recon_records} Razorpay records at ${next.verification.throughput_records_per_sec} rec/sec`
    );
  }

  function handleCustomBatch(csvBundle) {
    const nextSeq = runSeq + 1;
    const batch = buildCustomBatchFromCsv(csvBundle);
    const next = runFinanceController(batch, `CUSTOM-${String(nextSeq).padStart(3, "0")}`);
    setRunSeq(nextSeq);
    setRunState(next);
    setUploadOpen(false);
    showToast("Custom CSV batch reconciled!");
  }

  function handleResolveException(exceptionId, action, candidateId = null) {
    const { nextState, event } = resolveExceptionInState(runState, exceptionId, action, candidateId);
    setRunState(nextState);
    showToast(`${exceptionId} updated to ${event.resolution_status}`);
    return event;
  }

  const { rate_card: rc, verification: v, cash_summary: cs, tax_audit: ta, batch_stats: stats } =
    runState;
  const gt = v.ground_truth_benchmark || {};
  const totalTaxLeak = ta.total_mdr_overcharge_paise + ta.total_itc_at_risk_paise;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="rzp-mark" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                <path d="M14.5 2L5 14h6.5L9.5 22 19 10h-6.5L14.5 2z" fill="#3395FF" />
              </svg>
            </div>
            <div>
              <div className="brand-title">Razorpay AI Finance Controller</div>
              <div className="brand-sub">
                {rc.merchant_name} ({rc.merchant_id}) • As of {rc.as_of_date} • {stats.total_records}{" "}
                source records
              </div>
            </div>
          </div>

          <div className="topbar-controls">
            <span className={`status-pill ${v.all_conservation_passed ? "pass" : "fail"}`}>
              {v.all_conservation_passed ? "CONSERVATION: 0 DRIFT PASS" : "CONSERVATION: CHECK FAIL"}
            </span>
            <span className="status-pill info">
              {gt.auto_match_precision_pct !== undefined
                ? `PRECISION: ${gt.auto_match_precision_pct}% (${gt.false_positive_unsafe_matches} UNSAFE)`
                : `CUSTOM BATCH (${v.unsafe_auto_guesses ?? 0} UNSAFE • NO ORACLE)`}
            </span>

            <div className="batch-controls">
              <select
                aria-label="Batch Size"
                value={batchSize}
                onChange={(e) => setBatchSize(Number(e.target.value))}
              >
                <option value={120}>120 Recon Rows (Standard)</option>
                <option value={250}>250 Recon Rows (High Vol)</option>
                <option value={500}>500 Recon Rows (Stress)</option>
              </select>
              <input
                type="number"
                value={seed}
                min={1}
                max={9999}
                title="Deterministic Seed"
                onChange={(e) => setSeed(e.target.value)}
              />
              <button type="button" className="btn btn-primary" onClick={handleRunBatch}>
                Run Close Loop
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setUploadOpen(true)}
              >
                Upload CSV / PDF
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="container">
        <section className="kpi-grid">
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
            <div className={`kpi-value ${gt.auto_match_precision_pct !== undefined ? "emerald" : "navy"}`}>
              {gt.auto_match_precision_pct !== undefined
                ? `${gt.auto_match_precision_pct}%`
                : "No Oracle"}
            </div>
            <div className="kpi-sub">
              {gt.exception_detection_recall_pct !== undefined
                ? `Exc Recall: ${gt.exception_detection_recall_pct}% • ${gt.false_positive_unsafe_matches} unsafe`
                : `${v.unsafe_auto_guesses ?? 0} unsafe guesses • ${v.ambiguous_refused_count ?? 0} ambiguous refused`}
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

        <nav className="tabs" role="tablist">
          <button
            type="button"
            className={`tab-btn ${activeTab === "overview" ? "active" : ""}`}
            onClick={() => setActiveTab("overview")}
          >
            Overview & Verification
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "exceptions" ? "active" : ""}`}
            onClick={() => setActiveTab("exceptions")}
          >
            Honest Exceptions <span className="badge">{v.open_exceptions_count}</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "settlements" ? "active" : ""}`}
            onClick={() => setActiveTab("settlements")}
          >
            Settlements & 3-Way Ledger
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "tax" ? "active" : ""}`}
            onClick={() => setActiveTab("tax")}
          >
            Tax-Line, MDR & GSTR-2B
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "cash" ? "active" : ""}`}
            onClick={() => setActiveTab("cash")}
          >
            Cash Position & 14d Forecast
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "qa" ? "active" : ""}`}
            onClick={() => setActiveTab("qa")}
          >
            Settlement Q&A & Exports
          </button>
        </nav>

        {activeTab === "overview" && <OverviewTab runState={runState} />}
        {activeTab === "exceptions" && (
          <ExceptionsTab runState={runState} onResolve={handleResolveException} />
        )}
        {activeTab === "settlements" && <SettlementsTab runState={runState} />}
        {activeTab === "tax" && <TaxAuditTab runState={runState} />}
        {activeTab === "cash" && <CashForecastTab runState={runState} />}
        {activeTab === "qa" && <QaAndExportsTab runState={runState} />}
      </main>

      <UploadCsvModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSubmitCustom={handleCustomBatch}
      />

      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
