"""Local HTTP API and Web Workbench server for Razorpay AI Finance Controller."""

from __future__ import annotations

import csv
import io
import json
import mimetypes
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .agent import FinanceControllerRun, run_finance_controller
from .models import BankStatementRow, ERPOrderRecord, GSTTaxLineRow, RateCard, RazorpayReconRow
from .qa_agent import SettlementQAAgent
from .synthetic_generator import (
    DEFAULT_RATE_CARD,
    SyntheticBatch,
    generate_razorpay_batch,
    save_batch_to_dir,
)

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
FRONTEND_DIST_DIR = FRONTEND_DIR / "dist"
DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "sample_batch"


class ControllerState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.run_seq = 1
        batch = generate_razorpay_batch(seed=42, target_recon_records=120)
        save_batch_to_dir(batch, DATA_DIR)
        self.current_run: FinanceControllerRun = run_finance_controller(
            batch, run_id="RUN-001", evaluate_ground_truth=True
        )

    def run_synthetic(self, seed: int, target_records: int) -> dict[str, Any]:
        with self.lock:
            self.run_seq += 1
            batch = generate_razorpay_batch(seed=seed, target_recon_records=target_records)
            self.current_run = run_finance_controller(
                batch, run_id=f"RUN-{self.run_seq:03d}", evaluate_ground_truth=True
            )
            return self.current_run.to_summary_dict()

    def run_custom_csv(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            self.run_seq += 1
            rc_raw = payload.get("rate_card_json")
            has_custom_rc = isinstance(rc_raw, str) and bool(rc_raw.strip())
            rc_dict = json.loads(rc_raw) if has_custom_rc else dict(DEFAULT_RATE_CARD)

            def parse_csv_str(text: str) -> list[dict[str, str]]:
                if not text or not text.strip():
                    return []
                return list(csv.DictReader(io.StringIO(text.strip())))

            erp_raw = [r for r in parse_csv_str(payload.get("erp_orders_csv", "")) if r.get("erp_ref", "").strip()]
            recon_raw = [r for r in parse_csv_str(payload.get("razorpay_recon_csv", "")) if r.get("entity_id", "").strip()]
            bank_raw = [r for r in parse_csv_str(payload.get("bank_statement_csv", "")) if r.get("bank_txn_id", "").strip()]
            gst_raw = [r for r in parse_csv_str(payload.get("gst_invoices_csv", "")) if r.get("tax_invoice_id", "").strip()]

            dates = [
                d[:10]
                for d in (
                    [r.get("captured_date") or r.get("captured_at", "")[:10] for r in erp_raw]
                    + [r.get("settled_at") or r.get("captured_at", "")[:10] for r in recon_raw]
                    + [r.get("value_date", "") for r in bank_raw]
                    + [r.get("invoice_date", "") for r in gst_raw]
                )
                if len(d) >= 10
            ]
            inferred_as_of = max(dates) if dates else rc_dict["as_of_date"]

            erp_orders = [
                ERPOrderRecord(
                    erp_ref=r["erp_ref"],
                    order_id=r.get("order_id", ""),
                    customer_id=r.get("customer_id", ""),
                    txn_type=r.get("txn_type") or "sale",
                    expected_amount_paise=int(r.get("expected_amount_paise") or 0),
                    method=r.get("method") or "upi",
                    captured_date=r.get("captured_date") or (r.get("captured_at", "")[:10] or inferred_as_of),
                    captured_at=r.get("captured_at") or f"{r.get('captured_date') or inferred_as_of}T12:00:00+05:30",
                    erp_status=r.get("erp_status", "captured"),
                    notes=r.get("notes", ""),
                )
                for r in erp_raw
            ]
            recon_rows = [
                RazorpayReconRow(
                    entity_id=r["entity_id"],
                    txn_type=r.get("txn_type") or "payment",
                    order_id=r.get("order_id", ""),
                    method=r.get("method") or "upi",
                    card_network=r.get("card_network", ""),
                    is_international=r.get("is_international", "false").lower() == "true",
                    amount_paise=int(r.get("amount_paise") or 0),
                    fee_paise=int(r.get("fee_paise") or 0),
                    tax_paise=int(r.get("tax_paise") or 0),
                    tds_paise=int(r.get("tds_paise") or 0),
                    credit_paise=int(r.get("credit_paise") or 0),
                    debit_paise=int(r.get("debit_paise") or 0),
                    settlement_id=r.get("settlement_id", ""),
                    settlement_utr=r.get("settlement_utr", ""),
                    captured_at=r.get("captured_at") or f"{inferred_as_of}T12:00:00+05:30",
                    settled_at=r.get("settled_at", ""),
                    instant_refund=r.get("instant_refund", "false").lower() == "true",
                    notes=r.get("notes", ""),
                )
                for r in recon_raw
            ]
            bank_rows = [
                BankStatementRow(
                    bank_txn_id=r["bank_txn_id"],
                    value_date=r.get("value_date") or inferred_as_of,
                    narration=r.get("narration", ""),
                    utr=r.get("utr", ""),
                    credit_paise=int(r.get("credit_paise") or 0),
                    debit_paise=int(r.get("debit_paise") or 0),
                    closing_balance_paise=int(r.get("closing_balance_paise") or 0),
                )
                for r in bank_raw
            ]
            gst_rows = [
                GSTTaxLineRow(
                    tax_invoice_id=r["tax_invoice_id"],
                    settlement_id=r.get("settlement_id", ""),
                    invoice_date=r.get("invoice_date") or inferred_as_of,
                    sac_code=r.get("sac_code", "998599"),
                    taxable_fee_paise=int(r.get("taxable_fee_paise") or 0),
                    cgst_paise=int(r.get("cgst_paise") or 0),
                    sgst_paise=int(r.get("sgst_paise") or 0),
                    igst_paise=int(r.get("igst_paise") or 0),
                    total_gst_paise=int(r.get("total_gst_paise") or 0),
                    gstr2b_status=r.get("gstr2b_status", "AVAILABLE"),
                )
                for r in gst_raw
            ]

            if not has_custom_rc:
                inferred_opening = (
                    bank_rows[0].closing_balance_paise - bank_rows[0].credit_paise + bank_rows[0].debit_paise
                    if bank_rows and bank_rows[0].closing_balance_paise > 0
                    else 0
                )
                pay_rows = [r for r in recon_rows if r.txn_type == "payment"]
                rfnd_rows = [r for r in recon_rows if r.txn_type == "refund"]
                tot_pay = sum(r.amount_paise for r in pay_rows)
                tot_rfnd = sum(r.amount_paise for r in rfnd_rows)
                cap_days = max(1, len({r.captured_date for r in pay_rows}))
                rc_dict.update(
                    {
                        "merchant_id": "CUSTOM-BATCH",
                        "merchant_name": "Custom Uploaded Batch",
                        "as_of_date": inferred_as_of,
                        "opening_bank_balance_paise": inferred_opening,
                        "expected_daily_gross_paise": round(tot_pay / cap_days) if tot_pay > 0 else 0,
                        "expected_refund_rate_bps": min(5000, round((tot_rfnd / tot_pay) * 10000)) if tot_pay > 0 else 0,
                        "scheduled_outflows": [],
                    }
                )
            rate_card = RateCard(**rc_dict)
            batch = SyntheticBatch(
                rate_card=rate_card,
                erp_orders=erp_orders,
                razorpay_recon=recon_rows,
                bank_statement=bank_rows,
                gst_invoices=gst_rows,
                ground_truth={},
            )
            self.current_run = run_finance_controller(
                batch, run_id=f"CUSTOM-{self.run_seq:03d}", evaluate_ground_truth=False
            )
            return self.current_run.to_summary_dict()


def make_handler(state: ControllerState):
    class FinanceHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return  # silence noisy stderr request logging

        def _send_cors_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors_headers()
            self.end_headers()

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data).encode("utf-8")
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_file(self, path: Path, content_type: str) -> None:
            if not path.exists():
                self.send_error(HTTPStatus.NOT_FOUND, "File not found")
                return
            body = path.read_bytes()
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            dist_root = FRONTEND_DIST_DIR if FRONTEND_DIST_DIR.exists() else FRONTEND_DIR
            if path == "/" or path == "/index.html":
                self._send_file(dist_root / "index.html", "text/html; charset=utf-8")
                return
            if path.startswith("/assets/"):
                rel = path.lstrip("/")
                target = (dist_root / rel).resolve()
                if str(target).startswith(str(dist_root.resolve())) and target.is_file():
                    ctype, _ = mimetypes.guess_type(str(target))
                    self._send_file(target, ctype or "application/octet-stream")
                    return

            if path == "/api/state":
                with state.lock:
                    self._send_json(state.current_run.to_summary_dict())
                return

            if path.startswith("/api/export/"):
                fname = path.split("/api/export/", 1)[1]
                with state.lock:
                    run = state.current_run
                    artifacts = run.export_artifacts()
                    if fname in artifacts:
                        content = artifacts[fname].encode("utf-8")
                        ctype = "text/csv; charset=utf-8" if fname.endswith(".csv") else "text/markdown; charset=utf-8"
                    elif fname == "journal_entries.json":
                        content = json.dumps([j.to_dict() for j in run.journal_entries], indent=2).encode("utf-8")
                        ctype = "application/json; charset=utf-8"
                    elif fname == "verification_report.json":
                        content = json.dumps(run.verification.to_dict(), indent=2).encode("utf-8")
                        ctype = "application/json; charset=utf-8"
                    else:
                        self.send_error(HTTPStatus.NOT_FOUND, "Unknown export")
                        return
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return

            self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json_body()
            except json.JSONDecodeError as exc:
                self._send_json({"error": f"Invalid JSON: {exc}"}, status=400)
                return

            try:
                if path == "/api/run-batch":
                    seed = int(body.get("seed", 42))
                    target = int(body.get("target_records", 120))
                    if target < 50 or target > 2000:
                        self._send_json({"error": "target_records must be between 50 and 2000"}, status=400)
                        return
                    self._send_json(state.run_synthetic(seed=seed, target_records=target))
                    return

                if path == "/api/upload-batch":
                    self._send_json(state.run_custom_csv(body))
                    return

                if path == "/api/exceptions/resolve":
                    with state.lock:
                        event = state.current_run.resolve_exception(
                            exception_id=str(body["exception_id"]),
                            action=str(body["action"]),
                            candidate_id=body.get("candidate_id"),
                            note=str(body.get("note", "")),
                        )
                        summary = state.current_run.to_summary_dict()
                    self._send_json({"event": event, "state": summary})
                    return

                if path == "/api/qa":
                    q = str(body.get("question", "")).strip()
                    if not q:
                        self._send_json({"error": "question is required"}, status=400)
                        return
                    with state.lock:
                        qa = SettlementQAAgent(state.current_run)
                        ans = qa.answer(q)
                    self._send_json(ans)
                    return

                self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")
            except (KeyError, ValueError) as exc:
                self._send_json({"error": str(exc)}, status=400)

    return FinanceHandler


def serve(host: str = "127.0.0.1", port: int = 8765) -> None:
    state = ControllerState()
    server = ThreadingHTTPServer((host, port), make_handler(state))
    print(f"Razorpay AI Finance Controller running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
    finally:
        server.server_close()
