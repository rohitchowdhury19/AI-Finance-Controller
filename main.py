"""CLI & Server entrypoint for the Razorpay AI Finance Controller."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from razorpay_controller.agent import run_finance_controller
from razorpay_controller.models import format_inr
from razorpay_controller.qa_agent import SettlementQAAgent
from razorpay_controller.server import serve
from razorpay_controller.synthetic_generator import (
    generate_razorpay_batch,
    load_batch_from_dir,
    save_batch_to_dir,
)


def cmd_run(args: argparse.Namespace) -> None:
    if args.input_dir:
        batch = load_batch_from_dir(Path(args.input_dir), include_ground_truth=True)
    else:
        batch = generate_razorpay_batch(seed=args.seed, target_recon_records=args.records)
        if args.save_data:
            save_batch_to_dir(batch, Path(args.save_data))

    run = run_finance_controller(batch, run_id=f"CLI-SEED-{args.seed}", evaluate_ground_truth=True)
    v = run.verification
    cs = run.cash_summary
    ta = run.tax_audit

    print("=" * 72)
    print(f"RAZORPAY AI FINANCE CONTROLLER | CLOSE REPORT ({batch.rate_card.as_of_date})")
    print("=" * 72)
    print(f"Batch Volume       : {v.total_recon_records} Razorpay rows ({batch.stats()['total_records']} total source records)")
    print(f"Match Rate         : {v.match_rate_pct}% ({v.cleanly_matched_count} settled + {v.in_transit_count} T+2 in-transit)")
    print(f"Rupee Coverage     : {v.rupee_coverage_pct}% ({format_inr(v.rupee_verified_paise)} / {format_inr(v.rupee_total_paise)})")
    print(f"Exceptions Raised  : {v.total_exceptions_raised} ({v.open_exceptions_count} open | Exposure: {format_inr(v.unresolved_exposure_paise)})")
    print(f"Throughput         : {v.throughput_records_per_sec} records/sec ({v.elapsed_ms} ms)")
    print(f"Cleared Bank Cash  : {format_inr(cs.actual_cleared_cash_paise)} (+ {format_inr(cs.confirmed_in_transit_t2_paise)} T+2 pipeline)")
    print(f"Day-14 Cash (Base) : {format_inr(cs.day_14_base_cash_paise)} (Min: {format_inr(cs.min_projected_cash_paise)} on {cs.min_projected_cash_date})")
    print(f"MDR Overcharge     : {format_inr(ta.total_mdr_overcharge_paise)} | GST ITC at Risk: {format_inr(ta.total_itc_at_risk_paise)}")
    print("-" * 72)
    print("Conservation Checks:")
    for chk in v.conservation_checks:
        print(f"  [{'PASS' if chk['passed'] else 'FAIL'}] {chk['name']} -> {chk['detail']}")

    if v.ground_truth_benchmark:
        gt = v.ground_truth_benchmark
        print("-" * 72)
        print("Ground-Truth Oracle Benchmark:")
        print(f"  Auto-Match Precision       : {gt['auto_match_precision_pct']}% (Unsafe guesses: {gt['false_positive_unsafe_matches']})")
        print(f"  Clean Match Recall         : {gt['clean_match_recall_pct']}% (False alarms: {gt['false_alarm_on_clean']})")
        print(f"  Exception Detection Recall : {gt['exception_detection_recall_pct']}% ({gt['true_positive_exceptions']} caught / {gt['false_negative_missed_exceptions']} missed)")
        print(f"  Exception Category Accuracy: {gt['exception_category_accuracy_pct']}%")

    print("-" * 72)
    print("Honest Exception Summary:")
    for exc in run.all_exceptions:
        print(f"  {exc.exception_id} | {exc.severity:4s} | {exc.category:24s} | {format_inr(exc.exposure_paise):>14s} | {exc.primary_ref}")

    if args.out_dir:
        out = Path(args.out_dir)
        out.mkdir(parents=True, exist_ok=True)
        for name, content in run.export_artifacts().items():
            (out / name).write_text(content, encoding="utf-8")
        (out / "journal_entries.json").write_text(
            json.dumps([j.to_dict() for j in run.journal_entries], indent=2), encoding="utf-8"
        )
        (out / "verification_report.json").write_text(
            json.dumps(run.verification.to_dict(), indent=2), encoding="utf-8"
        )
        print(f"\nExported close pack to {out.resolve()}")


def cmd_qa(args: argparse.Namespace) -> None:
    batch = generate_razorpay_batch(seed=args.seed, target_recon_records=args.records)
    run = run_finance_controller(batch, run_id=f"QA-SEED-{args.seed}", evaluate_ground_truth=True)
    qa = SettlementQAAgent(run)
    result = qa.answer(args.question)
    print(result["answer"])
    print("\n--- Tool Calls Used ---")
    for tc in result["tool_calls"]:
        print(f"* {tc['tool']}({tc['args']})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Razorpay AI Finance Controller")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="Run full close loop and print verification benchmark")
    p_run.add_argument("--seed", type=int, default=42)
    p_run.add_argument("--records", type=int, default=120)
    p_run.add_argument("--input-dir", type=str, default="")
    p_run.add_argument("--save-data", type=str, default="data/sample_batch")
    p_run.add_argument("--out-dir", type=str, default="data/close_pack")
    p_run.set_defaults(func=cmd_run)

    p_qa = sub.add_parser("qa", help="Ask a grounded finance-ops question")
    p_qa.add_argument("question", type=str)
    p_qa.add_argument("--seed", type=int, default=42)
    p_qa.add_argument("--records", type=int, default=120)
    p_qa.set_defaults(func=cmd_qa)

    p_srv = sub.add_parser("serve", help="Start the local Web Workbench UI & REST API")
    p_srv.add_argument("--host", type=str, default="127.0.0.1")
    p_srv.add_argument("--port", type=int, default=8765)
    p_srv.set_defaults(func=lambda a: serve(host=a.host, port=a.port))

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
