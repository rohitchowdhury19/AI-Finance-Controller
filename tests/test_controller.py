"""Comprehensive unit, benchmark, and HTTP integration tests for Razorpay AI Finance Controller."""

from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer

from razorpay_controller.agent import run_finance_controller
from razorpay_controller.models import (
    add_rbi_working_days,
    calc_bps_fee,
    calc_gst_on_fee,
    format_inr,
    is_rbi_working_day,
)
from razorpay_controller.qa_agent import SettlementQAAgent
from razorpay_controller.server import ControllerState, make_handler
from razorpay_controller.synthetic_generator import generate_razorpay_batch


class FinanceControllerTests(unittest.TestCase):
    def test_indian_rupee_formatting_and_paise_math(self) -> None:
        self.assertEqual(format_inr(123456789), "₹12,34,567.89")
        self.assertEqual(format_inr(-45000), "-₹450.00")
        self.assertEqual(format_inr(0), "₹0.00")
        fee = calc_bps_fee(1000000, 200)  # ₹10,000 * 2.00% = ₹200
        self.assertEqual(fee, 20000)
        self.assertEqual(calc_gst_on_fee(fee, 1800), 3600)  # 18% GST = ₹36

    def test_rbi_working_day_calendar_and_t2_rollover(self) -> None:
        holidays = {date(2026, 12, 16)}
        # 2026-12-05 is 1st Saturday -> working day
        self.assertTrue(is_rbi_working_day(date(2026, 12, 5), holidays))
        # 2026-12-06 is Sunday -> non-working
        self.assertFalse(is_rbi_working_day(date(2026, 12, 6), holidays))
        # 2026-12-12 is 2nd Saturday -> RBI bank holiday
        self.assertFalse(is_rbi_working_day(date(2026, 12, 12), holidays))
        # 2026-12-16 is explicit RBI holiday
        self.assertFalse(is_rbi_working_day(date(2026, 12, 16), holidays))
        # Payment captured Thu Dec 10 -> Fri Dec 11 (+1), skips Sat Dec 12 & Sun Dec 13 -> Mon Dec 14 (+2)
        self.assertEqual(add_rbi_working_days(date(2026, 12, 10), 2, holidays), date(2026, 12, 14))

    def test_multi_seed_and_scale_oracle_accuracy(self) -> None:
        for seed, size in [(42, 120), (7, 60), (99, 250), (123, 500)]:
            with self.subTest(seed=seed, size=size):
                batch = generate_razorpay_batch(seed=seed, target_recon_records=size)
                run = run_finance_controller(batch, run_id=f"TEST-{seed}-{size}", evaluate_ground_truth=True)
                v = run.verification
                gt = v.ground_truth_benchmark

                self.assertGreaterEqual(v.total_recon_records, size)
                self.assertTrue(v.all_conservation_passed, f"Conservation failed: {v.conservation_checks}")
                self.assertEqual(v.unsafe_auto_guesses, 0)
                self.assertGreaterEqual(v.ambiguous_refused_count, 1)
                self.assertEqual(gt["false_positive_unsafe_matches"], 0, f"Unsafe guesses: {gt['unsafe_match_ids']}")
                self.assertEqual(gt["auto_match_precision_pct"], 100.0)
                self.assertEqual(gt["clean_match_recall_pct"], 100.0, f"False alarms: {gt['false_alarm_ids']}")
                self.assertEqual(gt["exception_detection_recall_pct"], 100.0, f"Missed: {gt['missed_exception_ids']}")
                self.assertEqual(gt["exception_category_accuracy_pct"], 100.0)

    def test_ambiguous_refusal_and_human_resolution(self) -> None:
        batch = generate_razorpay_batch(seed=42, target_recon_records=120)
        run = run_finance_controller(batch, run_id="TEST-RES", evaluate_ground_truth=True)
        ambig = [e for e in run.all_exceptions if e.category == "AMBIGUOUS_CANDIDATE"]
        self.assertGreaterEqual(len(ambig), 4)
        for e in ambig:
            self.assertEqual(e.resolution_status, "OPEN")
            self.assertEqual(len(e.candidate_ids), 2)

        before_open = run.verification.open_exceptions_count
        before_matched = run.verification.cleanly_matched_count
        target_exc = ambig[0]
        chosen_cand = target_exc.candidate_ids[0]
        event = run.resolve_exception(
            target_exc.exception_id,
            action="RESOLVE_MATCH",
            candidate_id=chosen_cand,
            note="Verified UPI VPA in Razorpay dashboard",
        )
        self.assertEqual(event["resolution_status"], "RESOLVED_MATCH")
        self.assertEqual(run.verification.open_exceptions_count, before_open - 1)
        self.assertEqual(run.verification.cleanly_matched_count, before_matched + 1)
        self.assertTrue(run.verification.all_conservation_passed)
        # Claimed candidate should be removed from peer ambiguous exceptions and blocked from double-matching
        for peer in run.all_exceptions:
            if peer.exception_id != target_exc.exception_id and peer.category == "AMBIGUOUS_CANDIDATE":
                self.assertNotIn(chosen_cand, peer.candidate_ids)
        with self.assertRaises(ValueError):
            run.resolve_exception(ambig[1].exception_id, action="RESOLVE_MATCH", candidate_id=chosen_cand)

        # Test Escalation ticket generation for BANK_CREDIT_MISSING
        missing = next(e for e in run.all_exceptions if e.category == "BANK_CREDIT_MISSING")
        esc_evt = run.resolve_exception(missing.exception_id, action="ESCALATE_RAZORPAY")
        self.assertEqual(esc_evt["resolution_status"], "ESCALATED_RAZORPAY")
        self.assertEqual(esc_evt["ticket_payload"]["settlement_id"], missing.settlement_id)
        self.assertEqual(esc_evt["ticket_payload"]["utr"], missing.utr)

    def test_cash_forecast_respects_rbi_holidays(self) -> None:
        batch = generate_razorpay_batch(seed=42, target_recon_records=120)
        run = run_finance_controller(batch)
        days = run.cash_summary.forecast_14d
        self.assertEqual(len(days), 14)
        for d in days:
            if not d.is_working_day:
                self.assertEqual(d.confirmed_t2_settlements_paise, 0)
                self.assertEqual(d.projected_new_settlements_paise, 0)
            self.assertLessEqual(d.closing_conservative_paise, d.closing_base_paise)
            self.assertLessEqual(d.closing_base_paise, d.closing_optimistic_paise)

    def test_grounded_qa_agent(self) -> None:
        batch = generate_razorpay_batch(seed=42, target_recon_records=120)
        run = run_finance_controller(batch)
        qa = SettlementQAAgent(run)

        missing_setl = next(
            s.settlement_id
            for s in run.recon_result.settlements.values()
            if s.bank_status == "BANK_CREDIT_MISSING"
        )
        r1 = qa.answer(f"Explain settlement {missing_setl}")
        self.assertIn(missing_setl, r1["answer"])
        self.assertEqual(r1["tool_calls"][0]["tool"], "lookup_entity")

        r2 = qa.answer("What is our projected cash on 2026-12-15?")
        self.assertIn("2026-12-15", r2["answer"])
        self.assertEqual(r2["tool_calls"][0]["tool"], "cash_position_and_forecast")

        r3 = qa.answer("Show MDR overcharge and GST ITC at risk")
        self.assertIn("700.00", r3["answer"])
        self.assertEqual(r3["tool_calls"][0]["tool"], "tax_and_mdr_summary")

        r4 = qa.answer("Which UPI payments are flagged ambiguous and why?")
        self.assertEqual(r4["tool_calls"][0]["tool"], "query_exceptions")
        self.assertEqual(r4["tool_calls"][0]["args"]["category"], "AMBIGUOUS_CANDIDATE")

        r5 = qa.answer("Summarize match rate, precision, and open exceptions")
        self.assertEqual(r5["tool_calls"][0]["tool"], "batch_metrics")
        self.assertIn("100.0%", r5["answer"])

        inv_id = run.batch.gst_invoices[0].tax_invoice_id
        r6 = qa.answer(f"Explain invoice {inv_id}")
        self.assertEqual(r6["tool_calls"][0]["tool"], "lookup_entity")
        self.assertIn(inv_id, r6["answer"])

    def test_http_server_end_to_end(self) -> None:
        state = ControllerState()
        srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(state))
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            with urllib.request.urlopen(f"{base}/api/state") as resp:
                self.assertEqual(resp.status, 200)
                st = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(st["verification"]["total_recon_records"], 120)

            req_qa = urllib.request.Request(
                f"{base}/api/qa",
                data=json.dumps({"question": "Summarize match rate and precision"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_qa) as resp:
                qa_res = json.loads(resp.read().decode("utf-8"))
                self.assertIn("100.0%", qa_res["answer"])

            with urllib.request.urlopen(f"{base}/api/export/close_report.md") as resp:
                md = resp.read().decode("utf-8")
                self.assertIn("Razorpay AI Finance Controller", md)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
