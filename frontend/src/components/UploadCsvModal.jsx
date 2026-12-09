import React, { useState } from "react";

export default function UploadCsvModal({ open, onClose, onSubmitCustom }) {
  const [erpCsv, setErpCsv] = useState("");
  const [reconCsv, setReconCsv] = useState("");
  const [bankCsv, setBankCsv] = useState("");
  const [gstCsv, setGstCsv] = useState("");

  if (!open) return null;

  async function readFile(e, setter) {
    const f = e.target.files?.[0];
    if (!f) return;
    setter(await f.text());
  }

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Run Close Loop on Custom CSV Batch</h3>
          <button type="button" className="btn btn-sm btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="muted">
          Paste or upload CSV contents matching the Razorpay/ERP/Bank schema (or leave optional
          fields blank to test partial feeds).
        </p>
        <div className="upload-grid">
          <label>
            <span>
              ERP Orders CSV (<code>erp_orders.csv</code>)
            </span>
            <input type="file" accept=".csv" onChange={(e) => readFile(e, setErpCsv)} />
            <textarea
              rows={4}
              value={erpCsv}
              onChange={(e) => setErpCsv(e.target.value)}
              placeholder="erp_ref,order_id,customer_id,txn_type,expected_amount_paise,method,captured_date,captured_at,erp_status"
            />
          </label>
          <label>
            <span>
              Razorpay Recon CSV (<code>razorpay_recon.csv</code>)
            </span>
            <input type="file" accept=".csv" onChange={(e) => readFile(e, setReconCsv)} />
            <textarea
              rows={4}
              value={reconCsv}
              onChange={(e) => setReconCsv(e.target.value)}
              placeholder="entity_id,txn_type,order_id,method,card_network,is_international,amount_paise,fee_paise,tax_paise,tds_paise,credit_paise,debit_paise,settlement_id,settlement_utr,captured_at,settled_at"
            />
          </label>
          <label>
            <span>
              Bank Statement CSV (<code>bank_statement.csv</code>)
            </span>
            <input type="file" accept=".csv" onChange={(e) => readFile(e, setBankCsv)} />
            <textarea
              rows={4}
              value={bankCsv}
              onChange={(e) => setBankCsv(e.target.value)}
              placeholder="bank_txn_id,value_date,narration,utr,credit_paise,debit_paise,closing_balance_paise"
            />
          </label>
          <label>
            <span>
              GST Invoices CSV (<code>razorpay_gst_invoices.csv</code>)
            </span>
            <input type="file" accept=".csv" onChange={(e) => readFile(e, setGstCsv)} />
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
            onClick={() => onSubmitCustom({ erpCsv, reconCsv, bankCsv, gstCsv })}
          >
            Execute Custom Close
          </button>
        </div>
      </div>
    </div>
  );
}
