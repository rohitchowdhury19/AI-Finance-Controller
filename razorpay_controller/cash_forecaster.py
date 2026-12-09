"""Cash Position and 14-Day RBI Working-Day Forward Cash Forecaster."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from .models import (
    BankStatementRow,
    CashForecastDay,
    ExceptionItem,
    MatchRecord,
    RateCard,
    RazorpayReconRow,
    add_rbi_working_days,
    calc_bps_fee,
    is_rbi_working_day,
    parse_date,
    round_half_up,
)


@dataclass
class CashPositionSummary:
    as_of_date: str
    opening_balance_paise: int
    verified_bank_credits_paise: int
    unreconciled_bank_credits_paise: int
    total_bank_debits_paise: int
    actual_cleared_cash_paise: int
    confirmed_in_transit_t2_paise: int
    at_risk_missing_or_overdue_paise: int
    effective_liquidity_paise: int
    effective_mdr_plus_gst_bps: int
    forecast_14d: list[CashForecastDay]
    min_projected_cash_paise: int
    min_projected_cash_date: str
    day_14_base_cash_paise: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "as_of_date": self.as_of_date,
            "opening_balance_paise": self.opening_balance_paise,
            "verified_bank_credits_paise": self.verified_bank_credits_paise,
            "unreconciled_bank_credits_paise": self.unreconciled_bank_credits_paise,
            "total_bank_debits_paise": self.total_bank_debits_paise,
            "actual_cleared_cash_paise": self.actual_cleared_cash_paise,
            "confirmed_in_transit_t2_paise": self.confirmed_in_transit_t2_paise,
            "at_risk_missing_or_overdue_paise": self.at_risk_missing_or_overdue_paise,
            "effective_liquidity_paise": self.effective_liquidity_paise,
            "effective_mdr_plus_gst_bps": self.effective_mdr_plus_gst_bps,
            "min_projected_cash_paise": self.min_projected_cash_paise,
            "min_projected_cash_date": self.min_projected_cash_date,
            "day_14_base_cash_paise": self.day_14_base_cash_paise,
            "forecast_14d": [d.to_dict() for d in self.forecast_14d],
        }


def _holiday_label(d: date, holidays: set[date]) -> str:
    if d in holidays:
        return "RBI Bank Holiday"
    if d.weekday() == 6:
        return "Sunday (Bank Closed)"
    if d.weekday() == 5:
        week_of_month = (d.day - 1) // 7 + 1
        if week_of_month == 2:
            return "2nd Saturday (RBI Bank Holiday)"
        if week_of_month == 4:
            return "4th Saturday (RBI Bank Holiday)"
        return "Working Saturday"
    return "RBI Working Day"


def build_cash_position_and_forecast(
    rate_card: RateCard,
    bank_rows: list[BankStatementRow],
    recon_rows: list[RazorpayReconRow],
    matches: list[MatchRecord],
    exceptions: list[ExceptionItem],
    unmatched_bank_ids: set[str],
    horizon_days: int = 14,
) -> CashPositionSummary:
    """Compute exact cleared + T+2 pipeline cash and 14-day RBI business-day forecast."""
    as_of_d = parse_date(rate_card.as_of_date)
    holidays = rate_card.holiday_dates

    # 1. Actual Cleared Bank Cash
    all_bank_credits = sum(b.credit_paise for b in bank_rows)
    all_bank_debits = sum(b.debit_paise for b in bank_rows)
    unreconciled_credits = sum(
        b.credit_paise for b in bank_rows if b.bank_txn_id in unmatched_bank_ids
    )
    verified_credits = all_bank_credits - unreconciled_credits
    actual_cleared_cash = rate_card.opening_bank_balance_paise + all_bank_credits - all_bank_debits

    # 2. Confirmed T+2 In-Transit settlements mapped to exact RBI settlement dates
    confirmed_by_date: dict[str, int] = {}
    in_transit_total = 0
    for m in matches:
        if m.status == "IN_TRANSIT_T2":
            in_transit_total += m.net_settled_paise
            confirmed_by_date[m.expected_settlement_date] = (
                confirmed_by_date.get(m.expected_settlement_date, 0) + m.net_settled_paise
            )

    # 3. Cash at Risk (missing bank credit + short credit + overdue settlement)
    at_risk_cash = sum(
        e.exposure_paise
        for e in exceptions
        if e.category in ("BANK_CREDIT_MISSING", "BANK_SHORT_CREDIT", "SETTLEMENT_OVERDUE")
        and e.resolution_status == "OPEN"
    )

    # 4. Empirical effective MDR + GST bps from batch payments
    total_pay_gross = sum(r.amount_paise for r in recon_rows if r.txn_type == "payment")
    total_pay_deductions = sum(
        r.fee_paise + r.tax_paise for r in recon_rows if r.txn_type == "payment"
    )
    if total_pay_gross > 0:
        eff_bps = round_half_up((Decimal(total_pay_deductions) * Decimal(10000)) / Decimal(total_pay_gross))
    else:
        eff_bps = 175

    # 5. Schedule projected future captures (> as_of_date) onto RBI T+2 settlement dates
    projected_inflows_by_date: dict[str, int] = {}
    projected_refunds_by_date: dict[str, int] = {}

    for offset in range(1, horizon_days + 1):
        cap_d = as_of_d + timedelta(days=offset)
        # Daily GMV captures occur 24x7 on digital rails (even weekends!) and settle T+2 RBI working days
        gross = rate_card.expected_daily_gross_paise
        refund_drag = calc_bps_fee(gross, rate_card.expected_refund_rate_bps)
        mdr_gst_drag = calc_bps_fee(gross, eff_bps)
        net_projected = gross - mdr_gst_drag

        setl_d = add_rbi_working_days(cap_d, rate_card.settlement_cycle_days, holidays)
        s_key = setl_d.isoformat()
        projected_inflows_by_date[s_key] = projected_inflows_by_date.get(s_key, 0) + net_projected
        projected_refunds_by_date[s_key] = projected_refunds_by_date.get(s_key, 0) + refund_drag

    # Outflows lookup
    outflows_by_date: dict[str, list[tuple[str, int]]] = {}
    for item in rate_card.scheduled_outflows:
        outflows_by_date.setdefault(item["date"], []).append(
            (item["label"], int(item["amount_paise"]))
        )

    # 6. Build Day-by-Day Cash Trajectory
    forecast_days: list[CashForecastDay] = []
    base_running = actual_cleared_cash
    cons_running = actual_cleared_cash - unreconciled_credits  # conservative excludes unverified bank credit
    opt_running = actual_cleared_cash

    min_base_cash = base_running
    min_base_date = as_of_d.isoformat()
    recovery_date = add_rbi_working_days(as_of_d, 2, holidays).isoformat()

    for offset in range(1, horizon_days + 1):
        d = as_of_d + timedelta(days=offset)
        d_str = d.isoformat()
        working = is_rbi_working_day(d, holidays)
        reason = _holiday_label(d, holidays)

        conf_t2 = confirmed_by_date.get(d_str, 0) if working else 0
        proj_new = projected_inflows_by_date.get(d_str, 0) if working else 0
        proj_rfnd = projected_refunds_by_date.get(d_str, 0) if working else 0

        day_outflows = outflows_by_date.get(d_str, [])
        outflow_amt = sum(amt for _, amt in day_outflows)
        outflow_note = "; ".join(lbl for lbl, _ in day_outflows)

        # Base case
        base_open = base_running
        base_close = base_open + conf_t2 + proj_new - proj_rfnd - outflow_amt

        # Conservative: 85% projected new collections, 1.5x refund drag, 0 recovery
        cons_proj_new = round_half_up(Decimal(proj_new) * Decimal("0.85"))
        cons_rfnd = round_half_up(Decimal(proj_rfnd) * Decimal("1.50"))
        cons_close = cons_running + conf_t2 + cons_proj_new - cons_rfnd - outflow_amt

        # Optimistic: 110% projected new collections + recovery of missing/overdue cash
        opt_proj_new = round_half_up(Decimal(proj_new) * Decimal("1.10"))
        recovery = at_risk_cash if d_str == recovery_date else 0
        opt_close = opt_running + conf_t2 + opt_proj_new - proj_rfnd + recovery - outflow_amt

        notes_parts = []
        if conf_t2 > 0:
            notes_parts.append("Includes verified T+2 settlement pipeline")
        if not working:
            notes_parts.append("No Razorpay NEFT settlement (bank closed)")
        if outflow_note:
            notes_parts.append(f"Outflow: {outflow_note}")
        if recovery > 0:
            notes_parts.append("Optimistic includes missing/overdue settlement recovery")

        forecast_days.append(
            CashForecastDay(
                date=d_str,
                is_working_day=working,
                holiday_reason=reason,
                opening_cash_paise=base_open,
                confirmed_t2_settlements_paise=conf_t2,
                projected_new_settlements_paise=proj_new,
                projected_refund_drag_paise=proj_rfnd,
                scheduled_outflows_paise=outflow_amt,
                closing_base_paise=base_close,
                closing_conservative_paise=cons_close,
                closing_optimistic_paise=opt_close,
                notes=" | ".join(notes_parts),
            )
        )

        base_running = base_close
        cons_running = cons_close
        opt_running = opt_close

        if base_close < min_base_cash:
            min_base_cash = base_close
            min_base_date = d_str

    return CashPositionSummary(
        as_of_date=rate_card.as_of_date,
        opening_balance_paise=rate_card.opening_bank_balance_paise,
        verified_bank_credits_paise=verified_credits,
        unreconciled_bank_credits_paise=unreconciled_credits,
        total_bank_debits_paise=all_bank_debits,
        actual_cleared_cash_paise=actual_cleared_cash,
        confirmed_in_transit_t2_paise=in_transit_total,
        at_risk_missing_or_overdue_paise=at_risk_cash,
        effective_liquidity_paise=actual_cleared_cash + in_transit_total,
        effective_mdr_plus_gst_bps=eff_bps,
        forecast_14d=forecast_days,
        min_projected_cash_paise=min_base_cash,
        min_projected_cash_date=min_base_date,
        day_14_base_cash_paise=forecast_days[-1].closing_base_paise if forecast_days else actual_cleared_cash,
    )
