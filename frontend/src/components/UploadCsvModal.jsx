import React, { useEffect, useState } from "react";
import { extractSingleTableCsvFromPdf, parseFinanceBatchPdf } from "../engine/pdfParser.js";

export default function UploadCsvModal({ open, onClose, onSubmitCustom }) {
  const [erpCsv, setErpCsv] = useState("");
  const [reconCsv, setReconCsv] = useState("");
  const [bankCsv, setBankCsv] = useState("");
  const [gstCsv, setGstCsv] = useState("");
  const [pdfStatus, setPdfStatus] = useState("");
  const [pdfError, setPdfError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function readSingleFile(e, setter) {
    const input = e.target;
    const f = input.files?.[0];
    if (!f) return;
    setPdfError("");
    setPdfStatus("");
    if (f.name.toLowerCase().endsWith(".pdf")) {
      setBusy(true);
      try {
        const buf = await f.arrayBuffer();
        const csvText = await extractSingleTableCsvFromPdf(buf);
        if (!csvText.trim()) {
          setPdfError(`No CSV rows could be extracted from ${f.name}.`);
        } else {
          setter(csvText);
          const rowCount = Math.max(0, csvText.trim().split(/\r?\n/).length - 1);
          setPdfStatus(`Extracted ${rowCount} rows from ${f.name}`);
        }
      } catch (err) {
        setPdfError(`Failed to parse PDF ${f.name}: ${err.message}`);
      } finally {
        setBusy(false);
        input.value = "";
      }
    } else {
      setter(await f.text());
      input.value = "";
    }
  }

  async function handleUnifiedPdf(e) {
    const input = e.target;
    const f = input.files?.[0];
    if (!f) return;
    setPdfError("");
    setPdfStatus("");
    setBusy(true);
    try {
      const buf = await f.arrayBuffer();
      const parsed = await parseFinanceBatchPdf(buf);
      setErpCsv(parsed.erpCsv);
      setReconCsv(parsed.reconCsv);
      setBankCsv(parsed.bankCsv);
      setGstCsv(parsed.gstCsv);
      const { erp, recon, bank, gst } = parsed.counts;
      if (erp + recon + bank + gst === 0) {
        setPdfError("No [ERP_ORDERS] / [RAZORPAY_RECON] / [BANK_STATEMENT] / [GST_INVOICES] tables found in PDF.");
      } else {
        setPdfStatus(
          `Parsed ${f.name}: ${erp} ERP orders • ${recon} Razorpay recon • ${bank} bank lines • ${gst} GST invoices`
        );
      }
    } catch (err) {
      setPdfError(`Failed to parse PDF ${f.name}: ${err.message}`);
    } finally {
      setBusy(false);
      input.value = "";
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h3>Run Close Loop on Custom CSV / PDF Batch</h3>
          <button type="button" className="btn btn-sm btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="muted">
          Upload a unified Finance-Ops PDF (like <code>sample_razorpay_batch.pdf</code>) to
          auto-extract all 4 tables, or upload/paste individual <code>.csv</code> /{" "}
          <code>.pdf</code> files below.
        </p>

        <div
          style={{
            background: "var(--rzp-blue-soft)",
            border: "1px solid var(--border)",
            borderRadius: 10,
            padding: "10px 12px",
            marginBottom: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div>
              <strong style={{ color: "var(--rzp-navy)" }}>Quick Upload: Unified Batch PDF (.pdf)</strong>
              <div className="muted">Auto-extracts ERP Orders, Razorpay Recon, Bank Statement & GST Invoices</div>
            </div>
            <input
              type="file"
              accept=".pdf,application/pdf"
              aria-label="Upload Unified Batch PDF"
              onChange={handleUnifiedPdf}
              disabled={busy}
            />
          </div>
          {busy && <div className="muted" style={{ marginTop: 6 }}>Extracting PDF tables...</div>}
          {pdfStatus && (
            <div style={{ marginTop: 6, color: "#0d9464", fontWeight: 600, fontSize: 12 }}>
              {pdfStatus}
            </div>
          )}
          {pdfError && (
            <div style={{ marginTop: 6, color: "#cf2e3a", fontWeight: 600, fontSize: 12 }}>
              {pdfError}
            </div>
          )}
        </div>

        <div className="upload-grid">
          <label>
            <span>
              ERP Orders (<code>.csv</code> or <code>.pdf</code>)
            </span>
            <input type="file" accept=".csv,.pdf" onChange={(e) => readSingleFile(e, setErpCsv)} />
            <textarea
              rows={4}
              value={erpCsv}
              onChange={(e) => setErpCsv(e.target.value)}
              placeholder="erp_ref,order_id,customer_id,txn_type,expected_amount_paise,method,captured_date,captured_at,erp_status"
            />
          </label>
          <label>
            <span>
              Razorpay Recon (<code>.csv</code> or <code>.pdf</code>)
            </span>
            <input type="file" accept=".csv,.pdf" onChange={(e) => readSingleFile(e, setReconCsv)} />
            <textarea
              rows={4}
              value={reconCsv}
              onChange={(e) => setReconCsv(e.target.value)}
              placeholder="entity_id,txn_type,order_id,method,card_network,is_international,amount_paise,fee_paise,tax_paise,tds_paise,credit_paise,debit_paise,settlement_id,settlement_utr,captured_at,settled_at"
            />
          </label>
          <label>
            <span>
              Bank Statement (<code>.csv</code> or <code>.pdf</code>)
            </span>
            <input type="file" accept=".csv,.pdf" onChange={(e) => readSingleFile(e, setBankCsv)} />
            <textarea
              rows={4}
              value={bankCsv}
              onChange={(e) => setBankCsv(e.target.value)}
              placeholder="bank_txn_id,value_date,narration,utr,credit_paise,debit_paise,closing_balance_paise"
            />
          </label>
          <label>
            <span>
              GST Invoices (<code>.csv</code> or <code>.pdf</code>)
            </span>
            <input type="file" accept=".csv,.pdf" onChange={(e) => readSingleFile(e, setGstCsv)} />
            <textarea
              rows={4}
              value={gstCsv}
              onChange={(e) => setGstCsv(e.target.value)}
              placeholder="tax_invoice_id,settlement_id,invoice_date,sac_code,taxable_fee_paise,cgst_paise,sgst_paise,igst_paise,total_gst_paise,gstr2b_status"
            />
          </label>
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || (!erpCsv.trim() && !reconCsv.trim())}
            onClick={() => onSubmitCustom({ erpCsv, reconCsv, bankCsv, gstCsv })}
          >
            Execute Custom Close
          </button>
        </div>
      </div>
    </div>
  );
}
