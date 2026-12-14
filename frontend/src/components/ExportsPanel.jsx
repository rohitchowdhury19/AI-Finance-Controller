import React from "react";
import { exceptionsToCsv, matchesToCsv } from "../engine/controller.js";
import { downloadTextFile } from "./OverviewTab.jsx";

export default function ExportsPanel({ runState }) {
  return (
    <div className="card">
      <div className="card-header">
        <h2>Audit-Ready Close Pack Exports</h2>
      </div>
      <div className="export-list">
        <button
          type="button"
          className="export-item"
          onClick={() =>
            downloadTextFile("close_report.md", runState.close_markdown, "text/markdown")
          }
        >
          <div>
            <strong>Executive Close Report (.md)</strong>
            <div className="muted">
              Full reconciliation scorecard, honest exceptions, tax audit & forecast
            </div>
          </div>
          <span className="btn btn-sm btn-primary">Download</span>
        </button>

        <button
          type="button"
          className="export-item"
          onClick={() =>
            downloadTextFile(
              "exceptions.csv",
              exceptionsToCsv(runState.exceptions),
              "text/csv"
            )
          }
        >
          <div>
            <strong>Exceptions Register (.csv)</strong>
            <div className="muted">All unresolved discrepancies with exposure, UTR & owner</div>
          </div>
          <span className="btn btn-sm btn-secondary">Download</span>
        </button>

        <button
          type="button"
          className="export-item"
          onClick={() =>
            downloadTextFile(
              "matched_ledger.csv",
              matchesToCsv(runState.matches),
              "text/csv"
            )
          }
        >
          <div>
            <strong>3-Way Matched Ledger (.csv)</strong>
            <div className="muted">
              ERP ↔ Razorpay ↔ Bank verified lines + T+2 in-transit
            </div>
          </div>
          <span className="btn btn-sm btn-secondary">Download</span>
        </button>

        <button
          type="button"
          className="export-item"
          onClick={() =>
            downloadTextFile(
              "journal_entries.json",
              JSON.stringify(runState.journal_entries, null, 2),
              "application/json"
            )
          }
        >
          <div>
            <strong>Double-Entry Journal Entries (.json)</strong>
            <div className="muted">
              Balanced ERP entries (NetSuite / Zoho Books / Tally ready)
            </div>
          </div>
          <span className="btn btn-sm btn-secondary">Download</span>
        </button>

        <button
          type="button"
          className="export-item"
          onClick={() =>
            downloadTextFile(
              "verification_report.json",
              JSON.stringify(runState.verification, null, 2),
              "application/json"
            )
          }
        >
          <div>
            <strong>Verification & Benchmark Proof (.json)</strong>
            <div className="muted">
              Conservation drift checks + ground-truth precision/recall metrics
            </div>
          </div>
          <span className="btn btn-sm btn-secondary">Download</span>
        </button>
      </div>

      <h3 className="subhead mt-16">Live Close Markdown Preview</h3>
      <pre className="md-preview">{runState.close_markdown}</pre>
    </div>
  );
}
