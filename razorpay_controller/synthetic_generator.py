"""Deterministic Razorpay synthetic finance-ops batch generator with ground-truth oracle."""

from __future__ import annotations

import csv
import json
import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from .models import (
    BankStatementRow,
    ERPOrderRecord,
    GSTTaxLineRow,
    RateCard,
    RazorpayReconRow,
    add_rbi_working_days,
    calc_bps_fee,
    calc_gst_on_fee,
    parse_date,
)

DEFAULT_RATE_CARD = {
    "merchant_id": "merch_RzpDemoFin2026",
    "merchant_name": "Kaveri Commerce Pvt Ltd",
    "gstin": "29AABCK1234F1Z5",
    "razorpay_gstin": "29AABCR4375C1Z8",
    "as_of_date": "2026-12-09",
    "opening_bank_balance_paise": 250000000,  # ₹25,00,000.00
    "settlement_cycle_days": 2,
    "gst_bps": 1800,
    "mdr_bps": {
        "upi": 0,
        "card_rupay_debit": 0,
        "card_domestic": 200,
        "card_amex": 295,
        "card_international": 300,
        "netbanking": 185,
        "wallet": 200,
    },
    "instant_refund_fee_paise": 999,
    "rbi_holidays": [
        "2026-12-16",  # Simulated regional RBI bank clearing holiday in forecast window
        "2026-12-25",  # Christmas
    ],
    "expected_daily_gross_paise": 42000000,  # ₹4,20,000/day baseline GMV
    "expected_refund_rate_bps": 350,  # 3.5% refund rate
    "scheduled_outflows": [
        {"date": "2026-12-11", "label": "AWS & Cloud Infra Autopay", "amount_paise": 18500000},
        {"date": "2026-12-15", "label": "Advance Tax & TDS Challan 281", "amount_paise": 32000000},
        {"date": "2026-12-20", "label": "GST GSTR-3B Net Liability", "amount_paise": 24500000},
    ],
}


@dataclass
class SyntheticBatch:
    rate_card: RateCard
    erp_orders: list[ERPOrderRecord]
    razorpay_recon: list[RazorpayReconRow]
    bank_statement: list[BankStatementRow]
    gst_invoices: list[GSTTaxLineRow]
    ground_truth: dict[str, Any]

    def stats(self) -> dict[str, int]:
        return {
            "erp_orders": len(self.erp_orders),
            "razorpay_recon": len(self.razorpay_recon),
            "bank_statement": len(self.bank_statement),
            "gst_invoices": len(self.gst_invoices),
            "total_records": (
                len(self.erp_orders)
                + len(self.razorpay_recon)
                + len(self.bank_statement)
                + len(self.gst_invoices)
            ),
        }


def _rate_card_from_dict(d: dict[str, Any]) -> RateCard:
    return RateCard(**d)


def _rand_id(rng: random.Random, prefix: str, length: int = 12) -> str:
    alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    return f"{prefix}_{''.join(rng.choice(alphabet) for _ in range(length))}"


def generate_razorpay_batch(
    seed: int = 42,
    target_recon_records: int = 120,
    as_of_str: str = "2026-12-09",
) -> SyntheticBatch:
    """
    Generate a rich synthetic Razorpay finance-ops batch with controlled anomalies
    and a separate ground_truth manifest for precision/recall measurement.
    """
    if target_recon_records < 50:
        raise ValueError("target_recon_records must be at least 50.")

    rng = random.Random(seed)
    rc_dict = dict(DEFAULT_RATE_CARD)
    rc_dict["as_of_date"] = as_of_str
    rate_card = _rate_card_from_dict(rc_dict)
    holidays = rate_card.holiday_dates
    as_of_date = parse_date(as_of_str)

    # Window spans 10 days ending on as_of_date
    start_date = as_of_date - timedelta(days=10)

    erp_orders: list[ERPOrderRecord] = []
    recon_rows: list[RazorpayReconRow] = []
    bank_rows: list[BankStatementRow] = []
    gst_rows: list[GSTTaxLineRow] = []

    truth_records: dict[str, dict[str, Any]] = {}

    order_seq = 1001
    erp_seq = 5001
    cust_seq = 200

    # Payment instruments distribution
    instruments = [
        ("upi", "", False, 35),
        ("card", "VISA", False, 25),
        ("card", "Mastercard", False, 15),
        ("card", "RuPay", False, 10),
        ("netbanking", "", False, 8),
        ("card", "Amex", False, 4),
        ("card", "VISA", True, 3),
    ]
    weights = [w for _, _, _, w in instruments]

    def pick_instrument() -> tuple[str, str, bool]:
        choice = rng.choices(instruments, weights=weights, k=1)[0]
        return choice[0], choice[1], choice[2]

    def next_order_id() -> str:
        nonlocal order_seq
        order_seq += 1
        return f"order_Rzp{order_seq:06d}"

    def next_erp_ref() -> str:
        nonlocal erp_seq
        erp_seq += 1
        return f"ERP-INV-{erp_seq:05d}"

    def next_customer() -> str:
        nonlocal cust_seq
        cust_seq += 1
        return f"CUST-{cust_seq:04d}"

    # Group clean settled rows by settlement date
    settled_buckets: dict[str, list[RazorpayReconRow]] = {}
    settlement_meta: dict[str, dict[str, Any]] = {}

    def assign_settlement_bucket(s_date: date, row: RazorpayReconRow, bucket_tag: str = "NORMAL") -> None:
        key = f"{s_date.isoformat()}::{bucket_tag}"
        if key not in settlement_meta:
            utr_suffix = rng.randint(100000, 999999)
            settlement_meta[key] = {
                "settlement_id": _rand_id(rng, "setl", 10),
                "utr": f"RZPX{s_date.strftime('%y%m%d')}{utr_suffix}",
                "settled_at": s_date.isoformat(),
                "bucket_tag": bucket_tag,
            }
        meta = settlement_meta[key]
        row.settlement_id = meta["settlement_id"]
        row.settlement_utr = meta["utr"]
        row.settled_at = meta["settled_at"]
        settled_buckets.setdefault(key, []).append(row)

    # Reserve exact slot counts for structured edge cases and anomalies
    scale = max(1, target_recon_records // 120)
    n_ambig_pairs = 2 * scale  # 2 pairs = 4 recon rows
    n_amount_mismatch = 2 * scale
    n_mdr_overcharge = 3 * scale
    n_bank_missing_txns = 3  # 1 settlement batch of 3 txns
    n_bank_short_txns = 3    # 1 settlement batch of 3 txns
    n_orphan_gateway = 3 * scale
    n_overdue = 2 * scale
    n_chargebacks = 1 * scale
    n_duplicate_erp = 1 * scale
    n_fallback_clean = 4 * scale
    n_refunds_clean = max(8, int(target_recon_records * 0.08))
    n_in_transit = max(10, int(target_recon_records * 0.10))

    special_count = (
        n_ambig_pairs * 2
        + n_amount_mismatch
        + n_mdr_overcharge
        + n_bank_missing_txns
        + n_bank_short_txns
        + n_orphan_gateway
        + n_overdue
        + n_chargebacks
        + n_fallback_clean
        + n_refunds_clean
        + n_in_transit
    )
    n_clean_settled = max(20, target_recon_records - special_count)

    # Helper to make realistic INR paise amounts (like ₹1,499.00, ₹8,950.00, ₹24,500.00)
    def pick_amount_paise() -> int:
        base = rng.choice([799, 1299, 1999, 2450, 3499, 4850, 6999, 9500, 12500, 18900, 27500, 42000])
        jitter = rng.randint(0, 49) * 10
        return (base + jitter) * 100

    # Settled capture dates: days where T+2 working days <= as_of_date
    settled_capture_dates: list[date] = []
    in_transit_capture_dates: list[date] = []
    for delta in range(0, 11):
        d = start_date + timedelta(days=delta)
        s_d = add_rbi_working_days(d, rate_card.settlement_cycle_days, holidays)
        if s_d <= as_of_date:
            settled_capture_dates.append(d)
        else:
            in_transit_capture_dates.append(d)

    if not settled_capture_dates:
        settled_capture_dates = [as_of_date - timedelta(days=4)]
    if not in_transit_capture_dates:
        in_transit_capture_dates = [as_of_date]

    # 1. Clean Settled Payments
    clean_settled_orders: list[tuple[ERPOrderRecord, RazorpayReconRow]] = []
    for i in range(n_clean_settled):
        cap_d = settled_capture_dates[i % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        hh = rng.randint(9, 21)
        mm = rng.randint(0, 59)
        cap_ts = f"{cap_d.isoformat()}T{hh:02d}:{mm:02d}:12+05:30"
        method, net, is_intl = pick_instrument()
        amt = pick_amount_paise()
        oid = next_order_id()
        eref = next_erp_ref()
        cust = next_customer()

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=cust,
            txn_type="sale",
            expected_amount_paise=amt,
            method=method,
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay_row = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method=method,
            card_network=net,
            is_international=is_intl,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        fee = rate_card.expected_fee_paise(pay_row)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay_row.fee_paise = fee
        pay_row.tax_paise = tax
        pay_row.credit_paise = amt - fee - tax
        assign_settlement_bucket(s_d, pay_row, "NORMAL")

        erp_orders.append(erp)
        recon_rows.append(pay_row)
        clean_settled_orders.append((erp, pay_row))
        truth_records[pay_row.entity_id] = {
            "expected_status": "MATCHED",
            "expected_erp_ref": eref,
            "has_exception": False,
        }

    # 2. Clean Settled Refunds (mix of normal ₹0 fee & instant ₹9.99 + GST refunds)
    for i in range(n_refunds_clean):
        cap_d = settled_capture_dates[(i + 2) % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        cap_ts = f"{cap_d.isoformat()}T14:{10 + i % 40:02d}:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        amt = rng.choice([129900, 249900, 399900, 549900, 899900])
        is_instant = (i % 3 == 0)
        method = rng.choice(["upi", "card", "netbanking"])

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="refund",
            expected_amount_paise=amt,
            method=method,
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="refund_initiated",
        )
        rfnd = RazorpayReconRow(
            entity_id=_rand_id(rng, "rfnd"),
            txn_type="refund",
            order_id=oid,
            method=method,
            card_network="VISA" if method == "card" else "",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
            instant_refund=is_instant,
            notes="Instant refund" if is_instant else "Standard refund",
        )
        fee = rate_card.expected_fee_paise(rfnd)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        rfnd.fee_paise = fee
        rfnd.tax_paise = tax
        rfnd.debit_paise = amt + fee + tax
        assign_settlement_bucket(s_d, rfnd, "NORMAL")

        erp_orders.append(erp)
        recon_rows.append(rfnd)
        truth_records[rfnd.entity_id] = {
            "expected_status": "MATCHED",
            "expected_erp_ref": eref,
            "has_exception": False,
        }

    # 3. Clean Unsettled T+2 In-Transit Payments
    for i in range(n_in_transit):
        cap_d = in_transit_capture_dates[i % len(in_transit_capture_dates)]
        cap_ts = f"{cap_d.isoformat()}T{10 + (i % 10):02d}:22:45+05:30"
        method, net, is_intl = pick_instrument()
        amt = pick_amount_paise()
        oid = next_order_id()
        eref = next_erp_ref()

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method=method,
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method=method,
            card_network=net,
            is_international=is_intl,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
            notes="Awaiting T+2 RBI settlement",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = amt - fee - tax

        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "IN_TRANSIT_T2",
            "expected_erp_ref": eref,
            "has_exception": False,
        }

    # 4. Unambiguous Deterministic Fallback Matches (missing order_id in ERP, unique amount+method+day)
    unique_fallback_amounts = [3178900, 4432100, 5611700, 7284300, 8134900, 9123700, 6341900, 4782300]
    for i in range(n_fallback_clean):
        cap_d = settled_capture_dates[i % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        cap_ts = f"{cap_d.isoformat()}T16:{10 + i:02d}:00+05:30"
        amt = unique_fallback_amounts[i % len(unique_fallback_amounts)] + (i * 100)
        oid = next_order_id()
        eref = next_erp_ref()

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id="",  # Dropped webhook order_id in ERP
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method="netbanking",
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
            notes="Webhook dropped order_id; unique amount fallback eligible",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method="netbanking",
            card_network="",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = amt - fee - tax
        assign_settlement_bucket(s_d, pay, "NORMAL")

        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "MATCHED_FALLBACK",
            "expected_erp_ref": eref,
            "has_exception": False,
        }

    # --- ANOMALIES & UNRESOLVABLE EXCEPTIONS ---

    # 5. AMBIGUOUS_CANDIDATE (Same amount + same method + same date + dropped order_id)
    ambig_amounts = [249900, 499900, 749900, 999900]
    for p_idx in range(n_ambig_pairs):
        cap_d = settled_capture_dates[(p_idx + 1) % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        amt = ambig_amounts[p_idx % len(ambig_amounts)]
        for dup_k in range(2):
            cap_ts = f"{cap_d.isoformat()}T11:{20 + dup_k * 3:02d}:00+05:30"
            eref = next_erp_ref()
            oid = next_order_id()
            erp = ERPOrderRecord(
                erp_ref=eref,
                order_id="",  # Missing order_id in ERP
                customer_id=next_customer(),
                txn_type="sale",
                expected_amount_paise=amt,
                method="upi",
                captured_date=cap_d.isoformat(),
                captured_at=cap_ts,
                erp_status="captured",
                notes="Webhook dropped order_id",
            )
            pay = RazorpayReconRow(
                entity_id=_rand_id(rng, "pay"),
                txn_type="payment",
                order_id=oid,
                method="upi",
                card_network="",
                is_international=False,
                amount_paise=amt,
                fee_paise=0,
                tax_paise=0,
                tds_paise=0,
                credit_paise=amt,
                debit_paise=0,
                settlement_id="",
                settlement_utr="",
                captured_at=cap_ts,
                settled_at="",
            )
            assign_settlement_bucket(s_d, pay, "NORMAL")
            erp_orders.append(erp)
            recon_rows.append(pay)
            truth_records[pay.entity_id] = {
                "expected_status": "EXCEPTION",
                "expected_category": "AMBIGUOUS_CANDIDATE",
                "has_exception": True,
            }

    # 6. AMOUNT_MISMATCH (Partial capture / coupon discrepancy)
    for i in range(n_amount_mismatch):
        cap_d = settled_capture_dates[i % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        cap_ts = f"{cap_d.isoformat()}T15:10:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        erp_amt = 1850000 if i % 2 == 0 else 1240000
        rzp_amt = 1825000 if i % 2 == 0 else 1285000  # ₹250 short or ₹450 over

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=erp_amt,
            method="card",
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method="card",
            card_network="VISA",
            is_international=False,
            amount_paise=rzp_amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = rzp_amt - fee - tax
        assign_settlement_bucket(s_d, pay, "NORMAL")

        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "AMOUNT_MISMATCH",
            "has_exception": True,
        }

    # 7. MDR_OVERCHARGE (Wrong MDR rate tier billed by Razorpay)
    for i in range(n_mdr_overcharge):
        cap_d = settled_capture_dates[(i + 1) % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        cap_ts = f"{cap_d.isoformat()}T13:45:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        if i % 2 == 0:
            # Domestic VISA billed at 2.95% instead of 2.00%
            method, net, amt, wrong_bps = "card", "VISA", 2500000, 295
        else:
            # UPI billed at 1.50% instead of 0%
            method, net, amt, wrong_bps = "upi", "", 1500000, 150

        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method=method,
            captured_date=cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        wrong_fee = calc_bps_fee(amt, wrong_bps)
        wrong_tax = calc_gst_on_fee(wrong_fee, rate_card.gst_bps)
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method=method,
            card_network=net,
            is_international=False,
            amount_paise=amt,
            fee_paise=wrong_fee,
            tax_paise=wrong_tax,
            tds_paise=0,
            credit_paise=amt - wrong_fee - wrong_tax,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        assign_settlement_bucket(s_d, pay, "NORMAL")
        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "MDR_OVERCHARGE",
            "has_exception": True,
        }

    # 8. BANK_CREDIT_MISSING (Dedicated settlement batch marked processed, never hit bank)
    missing_cap_d = settled_capture_dates[min(2, len(settled_capture_dates) - 1)]
    missing_s_d = add_rbi_working_days(missing_cap_d, rate_card.settlement_cycle_days, holidays)
    for i in range(n_bank_missing_txns):
        cap_ts = f"{missing_cap_d.isoformat()}T17:0{i}:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        amt = 1650000 + i * 250000
        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method="card",
            captured_date=missing_cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method="card",
            card_network="Mastercard",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = amt - fee - tax
        assign_settlement_bucket(missing_s_d, pay, "BANK_MISSING")
        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "BANK_CREDIT_MISSING",
            "has_exception": True,
        }

    # 9. BANK_SHORT_CREDIT (Dedicated settlement batch credited ₹2,000 short by bank/nodal)
    short_cap_d = settled_capture_dates[min(3, len(settled_capture_dates) - 1)]
    short_s_d = add_rbi_working_days(short_cap_d, rate_card.settlement_cycle_days, holidays)
    for i in range(n_bank_short_txns):
        cap_ts = f"{short_cap_d.isoformat()}T18:1{i}:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        amt = 2100000 + i * 100000
        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method="netbanking",
            captured_date=short_cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method="netbanking",
            card_network="",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = amt - fee - tax
        assign_settlement_bucket(short_s_d, pay, "BANK_SHORT")
        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "BANK_SHORT_CREDIT",
            "has_exception": True,
        }

    # 10. ORPHAN_GATEWAY_TXN (Payment Links / Unauthorized refunds missing in ERP)
    for i in range(n_orphan_gateway):
        cap_d = settled_capture_dates[i % len(settled_capture_dates)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        cap_ts = f"{cap_d.isoformat()}T19:0{i % 9}:00+05:30"
        is_rfnd = (i % 3 == 2)
        amt = 980000 if not is_rfnd else 450000
        row = RazorpayReconRow(
            entity_id=_rand_id(rng, "rfnd" if is_rfnd else "pay"),
            txn_type="refund" if is_rfnd else "payment",
            order_id=next_order_id(),  # exists on Razorpay, missing in ERP
            method="upi" if not is_rfnd else "card",
            card_network="" if not is_rfnd else "VISA",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0 if is_rfnd else amt,
            debit_paise=amt if is_rfnd else 0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
            notes="Payment Link / direct gateway refund missing in ERP",
        )
        assign_settlement_bucket(s_d, row, "NORMAL")
        recon_rows.append(row)
        truth_records[row.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "ORPHAN_GATEWAY_TXN",
            "has_exception": True,
        }

    # 11. CHARGEBACK_DISPUTE_HOLD (adj_ debit inside a normal settlement batch)
    for i in range(n_chargebacks):
        cap_d = settled_capture_dates[min(1, len(settled_capture_dates) - 1)]
        s_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        adj = RazorpayReconRow(
            entity_id=_rand_id(rng, "adj"),
            txn_type="adjustment",
            order_id="",
            method="adjustment",
            card_network="",
            is_international=False,
            amount_paise=1500000,  # ₹15,000.00 chargeback debit
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=1500000,
            settlement_id="",
            settlement_utr="",
            captured_at=f"{cap_d.isoformat()}T20:00:00+05:30",
            settled_at="",
            notes="Chargeback dispute reserve hold (Case CB-2026-881)",
        )
        assign_settlement_bucket(s_d, adj, "NORMAL")
        recon_rows.append(adj)
        truth_records[adj.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "CHARGEBACK_DISPUTE_HOLD",
            "has_exception": True,
        }

    # 12. SETTLEMENT_OVERDUE (Captured > 3 RBI working days ago, still has no settlement_id)
    overdue_cap_d = settled_capture_dates[0]
    for i in range(n_overdue):
        cap_ts = f"{overdue_cap_d.isoformat()}T10:1{i}:00+05:30"
        oid = next_order_id()
        eref = next_erp_ref()
        amt = 3450000 + i * 500000
        erp = ERPOrderRecord(
            erp_ref=eref,
            order_id=oid,
            customer_id=next_customer(),
            txn_type="sale",
            expected_amount_paise=amt,
            method="card",
            captured_date=overdue_cap_d.isoformat(),
            captured_at=cap_ts,
            erp_status="captured",
        )
        pay = RazorpayReconRow(
            entity_id=_rand_id(rng, "pay"),
            txn_type="payment",
            order_id=oid,
            method="card",
            card_network="VISA",
            is_international=False,
            amount_paise=amt,
            fee_paise=0,
            tax_paise=0,
            tds_paise=0,
            credit_paise=0,
            debit_paise=0,
            settlement_id="",
            settlement_utr="",
            captured_at=cap_ts,
            settled_at="",
            notes="Risk hold / delayed settlement past T+2",
        )
        fee = rate_card.expected_fee_paise(pay)
        tax = calc_gst_on_fee(fee, rate_card.gst_bps)
        pay.fee_paise = fee
        pay.tax_paise = tax
        pay.credit_paise = amt - fee - tax
        erp_orders.append(erp)
        recon_rows.append(pay)
        truth_records[pay.entity_id] = {
            "expected_status": "EXCEPTION",
            "expected_category": "SETTLEMENT_OVERDUE",
            "has_exception": True,
        }

    # 13. DUPLICATE_ERP_ENTRY (ERP recorded twice for same order_id, Razorpay once)
    for i in range(n_duplicate_erp):
        if clean_settled_orders:
            orig_erp, orig_pay = clean_settled_orders[i]
            dup_erp = ERPOrderRecord(
                erp_ref=next_erp_ref(),
                order_id=orig_erp.order_id,
                customer_id=orig_erp.customer_id,
                txn_type=orig_erp.txn_type,
                expected_amount_paise=orig_erp.expected_amount_paise,
                method=orig_erp.method,
                captured_date=orig_erp.captured_date,
                captured_at=orig_erp.captured_at,
                erp_status=orig_erp.erp_status,
                notes="Duplicate webhook retry booked in ERP",
            )
            erp_orders.append(dup_erp)
            truth_records[dup_erp.erp_ref] = {
                "expected_status": "EXCEPTION",
                "expected_category": "DUPLICATE_ERP_ENTRY",
                "has_exception": True,
            }

    # Build Bank Statement & GSTR-2B / Tax Invoice rows from settled_buckets
    running_balance = rate_card.opening_bank_balance_paise
    sorted_keys = sorted(settled_buckets.keys(), key=lambda k: settlement_meta[k]["settled_at"])

    # Pick one NORMAL bucket with positive tax to omit from GSTR-2B to simulate ITC_MISSING_INVOICE
    itc_missing_key: str | None = None
    for key in sorted_keys:
        if settlement_meta[key]["bucket_tag"] == "NORMAL":
            total_tax = sum(r.tax_paise for r in settled_buckets[key])
            if total_tax > 0:
                itc_missing_key = key
                break

    bank_seq = 1
    inv_seq = 1
    for key in sorted_keys:
        rows_in_bucket = settled_buckets[key]
        meta = settlement_meta[key]
        net_payout = sum(r.credit_paise - r.debit_paise for r in rows_in_bucket)
        total_fee = sum(r.fee_paise for r in rows_in_bucket)
        total_tax = sum(r.tax_paise for r in rows_in_bucket)

        # GST Tax Invoice / GSTR-2B row (skip the simulated missing GSTR-2B batch)
        if total_tax > 0 and key != itc_missing_key:
            cgst = total_tax // 2
            sgst = total_tax - cgst
            gst_rows.append(
                GSTTaxLineRow(
                    tax_invoice_id=f"RZP-GST-2612-{inv_seq:03d}",
                    settlement_id=meta["settlement_id"],
                    invoice_date=meta["settled_at"],
                    sac_code="998599",
                    taxable_fee_paise=total_fee,
                    cgst_paise=cgst,
                    sgst_paise=sgst,
                    igst_paise=0,
                    total_gst_paise=total_tax,
                    gstr2b_status="AVAILABLE",
                )
            )
            inv_seq += 1
        elif key == itc_missing_key and total_tax > 0:
            truth_records[meta["settlement_id"]] = {
                "expected_status": "EXCEPTION",
                "expected_category": "ITC_MISSING_INVOICE",
                "has_exception": True,
            }

        tag = meta["bucket_tag"]
        if tag == "BANK_MISSING":
            # Intentionally skip emitting bank credit!
            continue

        credit_amt = net_payout
        if tag == "BANK_SHORT":
            credit_amt = max(0, net_payout - 200000)  # ₹2,000.00 short credit

        if credit_amt > 0:
            running_balance += credit_amt
            bank_rows.append(
                BankStatementRow(
                    bank_txn_id=f"HDFC-{bank_seq:04d}",
                    value_date=meta["settled_at"],
                    narration=f"NEFT/CR/RAZORPAY/{meta['utr']}/{meta['settlement_id']}",
                    utr=meta["utr"],
                    credit_paise=credit_amt,
                    debit_paise=0,
                    closing_balance_paise=running_balance,
                )
            )
            bank_seq += 1

    # Add 14. ORPHAN_BANK_CREDIT (unrecognized NEFT credit)
    orphan_credit = 7450000  # ₹74,500.00
    running_balance += orphan_credit
    orphan_bank_id = f"HDFC-{bank_seq:04d}"
    bank_rows.append(
        BankStatementRow(
            bank_txn_id=orphan_bank_id,
            value_date=(as_of_date - timedelta(days=2)).isoformat(),
            narration="NEFT/CR/MISC-9912/UNLINKED-NODAL",
            utr="MISC261207991200",
            credit_paise=orphan_credit,
            debit_paise=0,
            closing_balance_paise=running_balance,
        )
    )
    truth_records[orphan_bank_id] = {
        "expected_status": "EXCEPTION",
        "expected_category": "ORPHAN_BANK_CREDIT",
        "has_exception": True,
    }

    # Shuffle recon_rows and erp_orders deterministically so matching isn't order-dependent
    rng.shuffle(recon_rows)
    rng.shuffle(erp_orders)

    # Derive daily gross baseline from actual generated payments
    pay_rows_all = [r for r in recon_rows if r.txn_type == "payment"]
    distinct_cap_days = max(1, len({r.captured_date for r in pay_rows_all}))
    total_pay_gross = sum(r.amount_paise for r in pay_rows_all)
    if total_pay_gross > 0:
        rate_card.expected_daily_gross_paise = round(total_pay_gross / distinct_cap_days)

    ground_truth = {
        "seed": seed,
        "target_recon_records": target_recon_records,
        "actual_recon_records": len(recon_rows),
        "records": truth_records,
    }

    return SyntheticBatch(
        rate_card=rate_card,
        erp_orders=erp_orders,
        razorpay_recon=recon_rows,
        bank_statement=bank_rows,
        gst_invoices=gst_rows,
        ground_truth=ground_truth,
    )


def save_batch_to_dir(batch: SyntheticBatch, out_dir: Path) -> None:
    """Persist batch datasets (and ground truth separately) to CSV/JSON files."""
    out_dir.mkdir(parents=True, exist_ok=True)

    (out_dir / "rate_card.json").write_text(
        json.dumps(batch.rate_card.to_dict(), indent=2), encoding="utf-8"
    )
    (out_dir / "ground_truth.json").write_text(
        json.dumps(batch.ground_truth, indent=2), encoding="utf-8"
    )

    def write_csv(filename: str, rows: list[dict[str, Any]]) -> None:
        if not rows:
            (out_dir / filename).write_text("", encoding="utf-8")
            return
        fieldnames = list(rows[0].keys())
        with (out_dir / filename).open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)

    write_csv("erp_orders.csv", [r.to_dict() for r in batch.erp_orders])
    write_csv("razorpay_recon.csv", [r.to_dict() for r in batch.razorpay_recon])
    write_csv("bank_statement.csv", [r.to_dict() for r in batch.bank_statement])
    write_csv("razorpay_gst_invoices.csv", [r.to_dict() for r in batch.gst_invoices])


def load_batch_from_dir(in_dir: Path, include_ground_truth: bool = False) -> SyntheticBatch:
    """Load CSV/JSON files from a batch directory."""
    rate_card = _rate_card_from_dict(json.loads((in_dir / "rate_card.json").read_text("utf-8")))

    def read_csv(filename: str) -> list[dict[str, str]]:
        path = in_dir / filename
        if not path.exists():
            return []
        with path.open("r", newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    erp_orders = [
        ERPOrderRecord(
            erp_ref=r["erp_ref"],
            order_id=r["order_id"],
            customer_id=r["customer_id"],
            txn_type=r["txn_type"],
            expected_amount_paise=int(r["expected_amount_paise"]),
            method=r["method"],
            captured_date=r["captured_date"],
            captured_at=r["captured_at"],
            erp_status=r["erp_status"],
            notes=r.get("notes", ""),
        )
        for r in read_csv("erp_orders.csv")
    ]
    recon_rows = [
        RazorpayReconRow(
            entity_id=r["entity_id"],
            txn_type=r["txn_type"],
            order_id=r["order_id"],
            method=r["method"],
            card_network=r["card_network"],
            is_international=r["is_international"].lower() == "true",
            amount_paise=int(r["amount_paise"]),
            fee_paise=int(r["fee_paise"]),
            tax_paise=int(r["tax_paise"]),
            tds_paise=int(r.get("tds_paise") or 0),
            credit_paise=int(r["credit_paise"]),
            debit_paise=int(r["debit_paise"]),
            settlement_id=r["settlement_id"],
            settlement_utr=r["settlement_utr"],
            captured_at=r["captured_at"],
            settled_at=r["settled_at"],
            instant_refund=r.get("instant_refund", "false").lower() == "true",
            notes=r.get("notes", ""),
        )
        for r in read_csv("razorpay_recon.csv")
    ]
    bank_rows = [
        BankStatementRow(
            bank_txn_id=r["bank_txn_id"],
            value_date=r["value_date"],
            narration=r["narration"],
            utr=r["utr"],
            credit_paise=int(r["credit_paise"]),
            debit_paise=int(r["debit_paise"]),
            closing_balance_paise=int(r["closing_balance_paise"]),
        )
        for r in read_csv("bank_statement.csv")
    ]
    gst_rows = [
        GSTTaxLineRow(
            tax_invoice_id=r["tax_invoice_id"],
            settlement_id=r["settlement_id"],
            invoice_date=r["invoice_date"],
            sac_code=r["sac_code"],
            taxable_fee_paise=int(r["taxable_fee_paise"]),
            cgst_paise=int(r["cgst_paise"]),
            sgst_paise=int(r["sgst_paise"]),
            igst_paise=int(r["igst_paise"]),
            total_gst_paise=int(r["total_gst_paise"]),
            gstr2b_status=r["gstr2b_status"],
        )
        for r in read_csv("razorpay_gst_invoices.csv")
    ]
    gt = {}
    if include_ground_truth and (in_dir / "ground_truth.json").exists():
        gt = json.loads((in_dir / "ground_truth.json").read_text("utf-8"))

    return SyntheticBatch(
        rate_card=rate_card,
        erp_orders=erp_orders,
        razorpay_recon=recon_rows,
        bank_statement=bank_rows,
        gst_invoices=gst_rows,
        ground_truth=gt,
    )
