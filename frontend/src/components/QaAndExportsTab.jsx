import React, { useMemo, useRef, useState } from "react";
import { exceptionsToCsv, matchesToCsv } from "../engine/controller.js";
import { answerFinanceQuestion } from "../engine/qaAgent.js";
import { downloadTextFile } from "./OverviewTab.jsx";

export default function QaAndExportsTab({ runState }) {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState([]);
  const histRef = useRef(null);

  const missingBatch = useMemo(
    () => runState.settlements.find((s) => s.bank_status === "BANK_CREDIT_MISSING"),
    [runState.settlements]
  );

  const prompts = useMemo(
    () => [
      "Summarize match rate, precision, and open exceptions",
      missingBatch
        ? `Explain settlement ${missingBatch.settlement_id}`
        : "Show settlement batches with bank discrepancies",
      "Which UPI payments are flagged ambiguous and why?",
      "Break down MDR overcharges and GST ITC at risk",
      "What is our projected cash position on 2026-12-15 and RBI holidays?",
    ],
    [missingBatch]
  );

  function askQuestion(questionText) {
    const q = questionText.trim();
    if (!q) return;
    const result = answerFinanceQuestion(runState, q);
    setHistory((prev) => [...prev, { role: "user", text: q }, { role: "agent", result }]);
    setTimeout(() => {
      if (histRef.current) histRef.current.scrollTop = histRef.current.scrollHeight;
    }, 10);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!input.trim()) return;
    askQuestion(input);
    setInput("");
  }

  return (
    <section className="tab-panel">
      <div className="two-col-qa">
        <div className="card">
          <div className="card-header">
            <h2>Settlement & Cash Q&A Agent (Tool-Grounded)</h2>
            <span className="mono-tag">ZERO HALLUCINATED FIGURES</span>
          </div>

          <div className="qa-prompts">
            {prompts.map((p) => (
              <button
                type="button"
                className="chip"
                key={p}
                onClick={() => askQuestion(p)}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="qa-history" ref={histRef}>
            {history.length === 0 ? (
              <div className="empty-state">
                Click a prompt chip above or ask about any settlement ID, UTR, MDR overcharge,
                ambiguous UPI payment, or cash forecast date.
              </div>
            ) : (
              history.map((msg, idx) =>
                msg.role === "user" ? (
                  <div className="qa-msg user" key={idx}>
                    {msg.text}
                  </div>
                ) : (
                  <div className="qa-msg agent" key={idx}>
                    <pre className="qa-answer-body">{msg.result.answer}</pre>
                    <div className="qa-tools">
                      <details>
                        <summary>
                          Verified Tool Trace:{" "}
                          {(msg.result.tool_calls || [])
                            .map((tc) => `${tc.tool}(${JSON.stringify(tc.args)})`)
                            .join(" • ")}
                        </summary>
                        <pre className="evidence-box" style={{ marginTop: 6 }}>
                          {JSON.stringify(msg.result.tool_calls, null, 2)}
                        </pre>
                      </details>
                    </div>
                  </div>
                )
              )
            )}
          </div>

          <form className="qa-form" onSubmit={handleSubmit}>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about a settlement ID, UTR, MDR overcharge, ambiguous UPI, or cash on 2026-12-15..."
              required
            />
            <button type="submit" className="btn btn-primary">
              Ask Controller
            </button>
          </form>
        </div>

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
      </div>
    </section>
  );
}
