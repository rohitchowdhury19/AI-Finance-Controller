"""Domain models, paise-exact financial math, and RBI banking calendar utilities."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Optional


def round_half_up(value: Decimal) -> int:
    """Round a Decimal to the nearest integer paise using financial half-up rounding."""
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def calc_bps_fee(amount_paise: int, bps: int) -> int:
    """Calculate fee in paise given basis points (100 bps = 1.00%)."""
    if bps <= 0 or amount_paise <= 0:
        return 0
    return round_half_up((Decimal(amount_paise) * Decimal(bps)) / Decimal(10000))


def calc_gst_on_fee(fee_paise: int, gst_bps: int = 1800) -> int:
    """Calculate 18% GST on gateway fee in paise."""
    if fee_paise <= 0:
        return 0
    return round_half_up((Decimal(fee_paise) * Decimal(gst_bps)) / Decimal(10000))


def format_inr(paise: int, include_symbol: bool = True) -> str:
    """Format integer paise in standard Indian Rupee grouping (e.g. ₹12,34,567.89)."""
    sign = "-" if paise < 0 else ""
    abs_p = abs(paise)
    rupees = abs_p // 100
    rem_paise = abs_p % 100
    s = str(rupees)
    if len(s) > 3:
        last3 = s[-3:]
        rest = s[:-3]
        groups = []
        while len(rest) > 2:
            groups.append(rest[-2:])
            rest = rest[:-2]
        if rest:
            groups.append(rest)
        grouped = ",".join(reversed(groups)) + "," + last3
    else:
        grouped = s
    prefix = "₹" if include_symbol else ""
    return f"{sign}{prefix}{grouped}.{rem_paise:02d}"


def parse_date(value: str) -> date:
    """Parse YYYY-MM-DD date strings."""
    return date.fromisoformat(value.strip()[:10])


def is_rbi_working_day(d: date, holidays: set[date]) -> bool:
    """Return True if date is an RBI bank working day (excludes Sun, 2nd/4th Sat, holidays)."""
    if d in holidays:
        return False
    wd = d.weekday()  # Mon=0 .. Sun=6
    if wd == 6:  # Sunday
        return False
    if wd == 5:  # Saturday: 2nd and 4th Saturdays are RBI bank holidays
        week_of_month = (d.day - 1) // 7 + 1
        if week_of_month in (2, 4):
            return False
    return True


def add_rbi_working_days(start_date: date, working_days: int, holidays: set[date]) -> date:
    """Advance start_date by N RBI bank working days."""
    current = start_date
    added = 0
    while added < working_days:
        current += timedelta(days=1)
        if is_rbi_working_day(current, holidays):
            added += 1
    return current


@dataclass
class ERPOrderRecord:
    erp_ref: str
    order_id: str  # may be blank if webhook drop occurred
    customer_id: str
    txn_type: str  # "sale" | "refund"
    expected_amount_paise: int
    method: str  # "upi" | "card" | "netbanking" | "wallet"
    captured_date: str  # YYYY-MM-DD
    captured_at: str  # ISO timestamp
    erp_status: str  # "captured" | "refund_initiated"
    notes: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class RazorpayReconRow:
    entity_id: str  # pay_... / rfnd_... / adj_...
    txn_type: str  # "payment" | "refund" | "adjustment"
    order_id: str  # may be blank on orphan or dropped link
    method: str  # "upi" | "card" | "netbanking" | "wallet" | "adjustment"
    card_network: str  # "" | "VISA" | "Mastercard" | "RuPay" | "Amex"
    is_international: bool
    amount_paise: int  # gross amount in paise (positive)
    fee_paise: int  # MDR/gateway fee in paise
    tax_paise: int  # 18% GST on fee in paise
    tds_paise: int  # optional TDS in paise
    credit_paise: int  # net credit contribution to settlement
    debit_paise: int  # net debit contribution to settlement
    settlement_id: str  # setl_... or "" if unsettled
    settlement_utr: str  # UTR or ""
    captured_at: str  # ISO timestamp
    settled_at: str  # YYYY-MM-DD or ""
    instant_refund: bool = False
    notes: str = ""

    @property
    def captured_date(self) -> str:
        return self.captured_at[:10]

    @property
    def net_settlement_contribution_paise(self) -> int:
        return self.credit_paise - self.debit_paise

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["captured_date"] = self.captured_date
        return d


@dataclass
class BankStatementRow:
    bank_txn_id: str
    value_date: str  # YYYY-MM-DD
    narration: str
    utr: str
    credit_paise: int
    debit_paise: int
    closing_balance_paise: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class GSTTaxLineRow:
    tax_invoice_id: str
    settlement_id: str
    invoice_date: str
    sac_code: str
    taxable_fee_paise: int
    cgst_paise: int
    sgst_paise: int
    igst_paise: int
    total_gst_paise: int
    gstr2b_status: str  # "AVAILABLE" | "PENDING"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class RateCard:
    merchant_id: str
    merchant_name: str
    gstin: str
    razorpay_gstin: str
    as_of_date: str
    opening_bank_balance_paise: int
    settlement_cycle_days: int
    gst_bps: int
    mdr_bps: dict[str, int]
    instant_refund_fee_paise: int
    rbi_holidays: list[str]
    expected_daily_gross_paise: int
    expected_refund_rate_bps: int
    scheduled_outflows: list[dict[str, Any]] = field(default_factory=list)

    @property
    def holiday_dates(self) -> set[date]:
        return {parse_date(h) for h in self.rbi_holidays}

    def expected_fee_paise(self, row: RazorpayReconRow) -> int:
        if row.txn_type == "adjustment":
            return 0
        if row.txn_type == "refund":
            if row.instant_refund:
                return self.instant_refund_fee_paise
            return 0
        # Payment MDR rules
        if row.method == "upi":
            return calc_bps_fee(row.amount_paise, self.mdr_bps.get("upi", 0))
        if row.method == "netbanking":
            return calc_bps_fee(row.amount_paise, self.mdr_bps.get("netbanking", 185))
        if row.method == "wallet":
            return calc_bps_fee(row.amount_paise, self.mdr_bps.get("wallet", 200))
        if row.method == "card":
            if row.is_international:
                return calc_bps_fee(row.amount_paise, self.mdr_bps.get("card_international", 300))
            if row.card_network.lower() == "rupay":
                return calc_bps_fee(row.amount_paise, self.mdr_bps.get("card_rupay_debit", 0))
            if row.card_network.lower() == "amex":
                return calc_bps_fee(row.amount_paise, self.mdr_bps.get("card_amex", 295))
            return calc_bps_fee(row.amount_paise, self.mdr_bps.get("card_domestic", 200))
        return calc_bps_fee(row.amount_paise, 200)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class MatchRecord:
    match_id: str
    erp_ref: Optional[str]
    entity_id: Optional[str]
    order_id: str
    settlement_id: str
    settlement_utr: str
    bank_txn_id: Optional[str]
    txn_type: str
    match_rule: str
    status: str  # "MATCHED" | "MATCHED_FALLBACK" | "IN_TRANSIT_T2" | "MANUALLY_RESOLVED"
    erp_amount_paise: int
    gateway_amount_paise: int
    fee_paise: int
    tax_paise: int
    net_settled_paise: int
    expected_settlement_date: str
    confidence: float
    audit_note: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ExceptionItem:
    exception_id: str
    category: str
    severity: str  # "HIGH" | "MEDIUM" | "LOW"
    source: str  # "3-WAY_RECON" | "BANK_MATCH" | "TAX_AUDIT"
    primary_ref: str
    order_id: str
    settlement_id: str
    utr: str
    exposure_paise: int
    variance_paise: int
    title: str
    description: str
    evidence: dict[str, Any]
    candidate_ids: list[str] = field(default_factory=list)
    recommended_action: str = ""
    owner: str = "Finance Ops"
    resolution_status: str = "OPEN"  # "OPEN" | "RESOLVED_MATCH" | "BOOKED_ADJUSTMENT" | "ESCALATED_RAZORPAY"
    resolution_note: str = ""

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["exposure_inr"] = format_inr(self.exposure_paise)
        d["variance_inr"] = format_inr(self.variance_paise)
        return d


@dataclass
class CashForecastDay:
    date: str
    is_working_day: bool
    holiday_reason: str
    opening_cash_paise: int
    confirmed_t2_settlements_paise: int
    projected_new_settlements_paise: int
    projected_refund_drag_paise: int
    scheduled_outflows_paise: int
    closing_base_paise: int
    closing_conservative_paise: int
    closing_optimistic_paise: int
    notes: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class JournalEntry:
    entry_id: str
    posting_date: str
    memo: str
    lines: list[dict[str, Any]]
    total_debit_paise: int
    total_credit_paise: int
    balanced: bool

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class AgentStepTrace:
    step_num: int
    name: str
    status: str
    duration_ms: float
    summary: str
    metrics: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
