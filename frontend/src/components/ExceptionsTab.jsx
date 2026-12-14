import React, { useEffect, useMemo, useState } from "react";
import { exceptionsToCsv } from "../engine/controller.js";
import { downloadTextFile } from "./OverviewTab.jsx";

export default function ExceptionsTab({ runState, onResolve }) {
  const [filterCat, setFilterCat] = useState("ALL");
  const [selectedId, setSelectedId] = useState(null);
  const [lastTicket, setLastTicket] = useState(null);

  useEffect(() => {
    setSelectedId(null);
    setLastTicket(null);
  }, [runState.run_id]);

  const excs = runState.exceptions;
  const counts = useMemo(() => {
    const c = { ALL: excs.length };
    excs.forEach((e) => {
      c[e.category] = (c[e.category] || 0) + 1;
    });
    return c;
  }, [excs]);

  const filtered = useMemo(
    () => (filterCat === "ALL" ? excs : excs.filter((e) => e.category === filterCat)),
    [excs, filterCat]
  );

  const activeExc =
    filtered.find((e) => e.exception_id === selectedId) || (filtered.length ? filtered[0] : null);

  function handleAction(excId, action, candidateId = null) {
    const evt = onResolve(excId, action, candidateId);
    if (evt && evt.ticket_payload) {
      setLastTicket({ excId, payload: evt.ticket_payload });
    }
  }

  return (
    <section className="tab-panel">
      <div className="card">
        <div className="card-header">
          <h2>Honest Exception Register — Unresolvable & Anomalous Items</h2>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => downloadTextFile("exceptions.csv", exceptionsToCsv(excs), "text/csv")}
          >
            Export Exceptions CSV
          </button>
        </div>

        <div className="filter-bar">
          {Object.entries(counts).map(([cat, cnt]) => (
            <button
              type="button"
              key={cat}
              className={`chip ${filterCat === cat ? "active" : ""}`}
              onClick={() => setFilterCat(cat)}
            >
              {cat} ({cnt})
            </button>
          ))}
        </div>

        <div className="split-workbench">
          <div className="exc-list">
            {filtered.length ? (
              filtered.map((e) => (
                <div
                  key={e.exception_id}
                  className={`exc-row ${activeExc && e.exception_id === activeExc.exception_id ? "selected" : ""}`}
                  onClick={() => setSelectedId(e.exception_id)}
                >
                  <div className="exc-row-top">
                    <span className="mono">
                      <strong>{e.exception_id}</strong> • {e.category}
                    </span>
                    <span>
                      <span className={`sev-tag sev-${e.severity}`}>{e.severity}</span>
                      <span className={`sev-tag res-${e.resolution_status}`}>
                        {e.resolution_status}
                      </span>
                    </span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: "12.5px" }}>{e.title}</div>
                  <div
                    className="muted"
                    style={{ display: "flex", justifyContent: "space-between", marginTop: 2 }}
                  >
                    <span>Ref: {e.primary_ref}</span>
                    <strong style={{ fontFamily: "var(--mono)" }}>{e.exposure_inr}</strong>
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-state">No exceptions in this filter.</div>
            )}
          </div>

          <div className="exc-detail">
            {!activeExc ? (
              <div className="empty-state">
                Select an exception on the left to inspect forensic evidence and resolve or escalate.
              </div>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                  <div>
                    <span className="mono-tag">
                      {activeExc.exception_id} • {activeExc.source}
                    </span>
                    <h3 style={{ margin: "6px 0 4px" }}>{activeExc.title}</h3>
                  </div>
                  <span className={`sev-tag res-${activeExc.resolution_status}`}>
                    {activeExc.resolution_status}
                  </span>
                </div>

                <p style={{ margin: "6px 0 10px" }}>{activeExc.description}</p>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(3,1fr)",
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <div className="oracle-box">
                    <div className="o-lbl">Exposure</div>
                    <div className="o-val" style={{ fontSize: 14 }}>
                      {activeExc.exposure_inr}
                    </div>
                  </div>
                  <div className="oracle-box">
                    <div className="o-lbl">Settlement / UTR</div>
                    <div className="o-val" style={{ fontSize: 12 }}>
                      {activeExc.settlement_id || activeExc.utr || "N/A"}
                    </div>
                  </div>
                  <div className="oracle-box">
                    <div className="o-lbl">Owner</div>
                    <div className="o-val" style={{ fontSize: 13 }}>
                      {activeExc.owner}
                    </div>
                  </div>
                </div>

                <div className="muted" style={{ marginBottom: 5 }}>
                  <strong>Recommended Action:</strong> {activeExc.recommended_action}
                </div>
                <div className="muted" style={{ marginBottom: 4 }}>
                  <strong>Forensic Evidence Payload:</strong>
                </div>
                <pre className="evidence-box">
                  {JSON.stringify(activeExc.evidence, null, 2)}
                </pre>

                <div className="action-box">
                  <strong>Human-in-the-Loop Controller Action</strong>
                  {activeExc.resolution_note && (
                    <div className="muted" style={{ marginTop: 4, color: "var(--emerald)" }}>
                      <strong>Resolution Note:</strong> {activeExc.resolution_note}
                    </div>
                  )}

                  {activeExc.category === "AMBIGUOUS_CANDIDATE" &&
                    activeExc.candidate_ids &&
                    activeExc.candidate_ids.length > 0 &&
                    activeExc.resolution_status === "OPEN" && (
                      <div style={{ marginTop: 8 }}>
                        <div className="muted" style={{ marginBottom: 5 }}>
                          <strong>Disambiguate Candidate:</strong> Pick verified Razorpay payment
                          after checking customer VPA:
                        </div>
                        <div className="action-buttons">
                          {activeExc.candidate_ids.map((cid) => (
                            <button
                              type="button"
                              key={cid}
                              className="btn btn-sm btn-emerald"
                              onClick={() =>
                                handleAction(activeExc.exception_id, "RESOLVE_MATCH", cid)
                              }
                            >
                              Match → {cid}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                  {activeExc.resolution_status === "OPEN" && (
                    <div className="action-buttons">
                      {activeExc.category !== "AMBIGUOUS_CANDIDATE" && (
                        <button
                          type="button"
                          className="btn btn-sm btn-emerald"
                          onClick={() => handleAction(activeExc.exception_id, "RESOLVE_MATCH")}
                        >
                          Verify & Mark Matched
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => handleAction(activeExc.exception_id, "BOOK_ADJUSTMENT")}
                      >
                        Book Adjustment JE
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleAction(activeExc.exception_id, "ESCALATE_RAZORPAY")}
                      >
                        Draft Razorpay Support Ticket
                      </button>
                    </div>
                  )}

                  {lastTicket && lastTicket.excId === activeExc.exception_id && (
                    <div style={{ marginTop: 8 }}>
                      <div className="muted" style={{ marginBottom: 4 }}>
                        <strong>Generated Razorpay Support Ticket:</strong>
                      </div>
                      <pre className="evidence-box">
                        {JSON.stringify(lastTicket.payload, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
