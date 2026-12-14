import React, { useEffect, useMemo, useRef, useState } from "react";
import { answerFinanceQuestion } from "../engine/qaAgent.js";

export default function QaPanel({ runState, externalHistory, onAsk }) {
  const [input, setInput] = useState("");
  const [localHistory, setLocalHistory] = useState([]);
  const histRef = useRef(null);

  const history = externalHistory !== undefined ? externalHistory : localHistory;

  const missingBatch = useMemo(
    () => runState.settlements.find((s) => s.bank_status === "BANK_CREDIT_MISSING"),
    [runState.settlements]
  );

  const forecastDate =
    runState.cash_summary.forecast_14d[
      Math.min(5, Math.max(0, runState.cash_summary.forecast_14d.length - 1))
    ]?.date || runState.cash_summary.as_of_date;

  const prompts = useMemo(
    () => [
      "Summarize match rate, precision, and open exceptions",
      missingBatch
        ? `Explain settlement ${missingBatch.settlement_id}`
        : "Show settlement batches with bank discrepancies",
      "Which UPI payments are flagged ambiguous and why?",
      "Break down MDR overcharges and GST ITC at risk",
      `What is our projected cash position on ${forecastDate} and RBI holidays?`,
    ],
    [missingBatch, forecastDate]
  );

  useEffect(() => {
    if (histRef.current) {
      histRef.current.scrollTop = histRef.current.scrollHeight;
    }
  }, [history.length]);

  function askQuestion(questionText) {
    const q = questionText.trim();
    if (!q) return;
    if (onAsk) {
      onAsk(q);
      return;
    }
    const result = answerFinanceQuestion(runState, q);
    setLocalHistory((prev) => [...prev, { role: "user", text: q }, { role: "agent", result }]);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!input.trim()) return;
    askQuestion(input);
    setInput("");
  }

  return (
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
          placeholder={`Ask about a settlement ID, UTR, MDR overcharge, ambiguous UPI, or cash on ${forecastDate}...`}
          required
        />
        <button type="submit" className="btn btn-primary">
          Ask Controller
        </button>
      </form>
    </div>
  );
}
