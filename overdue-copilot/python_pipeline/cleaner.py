import csv
import json
import re
from datetime import date, datetime
from pathlib import Path
from typing import Any

DATE_FORMATS = (
    "%d-%b-%Y",  # 12-Nov-2026
    "%d-%b-%y",  # 12-Nov-26
    "%d-%b",  # 12-Nov (year appended before parsing)
    "%d %b",  # 12 Nov (year appended before parsing)
    "%Y-%m-%d",  # 2026-11-12
    "%d/%m/%Y",  # 12/11/2026
    "%d-%m-%Y",  # 12-11-2026
)

EMPTY_TOKENS = {"", "none", "n/a", "na", "null", "-", "--", "nil"}


def clean_amount(raw: str | None) -> tuple[float | None, str | None]:
    """Strip currency symbols/commas and return (amount, flag)."""
    text = (raw or "").strip()
    if text.lower() in EMPTY_TOKENS:
        return None, "MISSING_AMOUNT"

    cleaned = re.sub(r"(?i)(rs\.?|inr|₹|,|\s)", "", text)
    try:
        value = float(cleaned)
        if value < 0:
            return value, "NEGATIVE_AMOUNT"
        return value, None
    except ValueError:
        return None, f"INVALID_AMOUNT({text})"


def clean_days_overdue(raw: str | None) -> tuple[int | None, str | None]:
    """Parse integer days overdue."""
    text = (raw or "").strip()
    if text.lower() in EMPTY_TOKENS:
        return None, "MISSING_DAYS_OVERDUE"

    match = re.search(r"-?\d+", text)
    if not match:
        return None, f"INVALID_DAYS_OVERDUE({text})"

    days = int(match.group())
    if days < 0:
        return days, "NEGATIVE_DAYS_OVERDUE"
    return days, None


def clean_last_contact(
    raw: str | None, reference_date: date
) -> tuple[str | None, int | None, bool, str | None]:
    """
    Parse Last Contact into (iso_date, days_since_contact, never_contacted, flag).
    Appends reference_date.year before parsing yearless strings to avoid Python 3.13+
    DeprecationWarning, and rolls back 1 year if the parsed date lands in the future.
    """
    text = (raw or "").strip()
    if text.lower() in EMPTY_TOKENS:
        return None, None, True, None

    for fmt in DATE_FORMATS:
        try:
            if "%Y" not in fmt and "%y" not in fmt:
                parsed = datetime.strptime(
                    f"{text}-{reference_date.year}", f"{fmt}-%Y"
                ).date()
                if parsed > reference_date:
                    parsed = parsed.replace(year=reference_date.year - 1)
            else:
                parsed = datetime.strptime(text, fmt).date()
            days_since = (reference_date - parsed).days
            return parsed.isoformat(), days_since, False, None
        except ValueError:
            continue

    return None, None, False, f"UNPARSEABLE_DATE({text})"


def clean_phone(raw: str | None) -> tuple[str, str | None]:
    """Strip spaces/dashes, normalize Indian mobile prefixes, and validate 10 digits."""
    text = (raw or "").strip()
    if text.lower() in EMPTY_TOKENS:
        return "", "MISSING_PHONE"

    # Catch Excel scientific notation corruption (e.g., 9.87654E+09)
    if re.fullmatch(r"\d+(\.\d+)?[eE][+-]?\d+", text):
        return text, f"CORRUPTED_PHONE_SCIENTIFIC({text})"

    digits_only = re.sub(r"\D", "", text)

    # Normalize +91 / 91 country code or trunk 0 to 10 digits
    if len(digits_only) == 12 and digits_only.startswith("91"):
        digits_only = digits_only[2:]
    elif len(digits_only) == 11 and digits_only.startswith("0"):
        digits_only = digits_only[1:]

    if len(digits_only) < 10:
        return digits_only, f"SHORT_PHONE({text})"

    return digits_only, None


def normalize_row(
    idx: int, row: dict[str, str], reference_date: date
) -> dict[str, Any]:
    """Normalize a single CSV row into a structured record."""
    norm_keys = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
    flags: list[str] = []

    customer = norm_keys.get("customer", "")
    if not customer:
        flags.append("MISSING_CUSTOMER")

    phone, phone_flag = clean_phone(norm_keys.get("phone"))
    if phone_flag:
        flags.append(phone_flag)

    amount, amt_flag = clean_amount(norm_keys.get("amount due"))
    if amt_flag:
        flags.append(amt_flag)

    days_overdue, days_flag = clean_days_overdue(norm_keys.get("days overdue"))
    if days_flag:
        flags.append(days_flag)

    last_contact_iso, days_since, never_contacted, date_flag = clean_last_contact(
        norm_keys.get("last contact"), reference_date
    )
    if date_flag:
        flags.append(date_flag)

    remark_raw = norm_keys.get("remark", "")
    remark = "None" if remark_raw.lower() in EMPTY_TOKENS else remark_raw

    return {
        "record_id": f"CUST_{idx:03d}",
        "customer": customer,
        "phone": phone,
        "amount_due": amount,
        "days_overdue": days_overdue,
        "last_contact_date": last_contact_iso,
        "days_since_contact": days_since,
        "never_contacted": never_contacted,
        "remark": remark,
        "data_flags": flags,
    }


def deduplicate_records(
    records: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Remove duplicate entries matching on (customer, amount_due, days_overdue) or
    (phone, amount_due, days_overdue) when customer is missing.
    Keeps the version with fewer data_flags.
    """
    seen: dict[tuple, int] = {}
    unique_records: list[dict[str, Any]] = []
    duplicates: list[dict[str, Any]] = []

    for rec in records:
        identity = rec["customer"].lower().strip() or rec["phone"]
        if not identity:
            unique_records.append(rec)
            continue

        fingerprint = (identity, rec["amount_due"], rec["days_overdue"])
        if fingerprint in seen:
            existing_idx = seen[fingerprint]
            existing = unique_records[existing_idx]
            if len(rec["data_flags"]) < len(existing["data_flags"]):
                duplicates.append(existing)
                unique_records[existing_idx] = rec
            else:
                duplicates.append(rec)
        else:
            seen[fingerprint] = len(unique_records)
            unique_records.append(rec)

    return unique_records, duplicates


def tier1_sort_key(rec: dict[str, Any]) -> tuple:
    """Sort by Days Overdue DESC, Never Contacted DESC, Days Since Contact DESC."""
    days_overdue = rec["days_overdue"] if rec["days_overdue"] is not None else -1
    never_contacted = 1 if rec["never_contacted"] else 0
    days_since = (
        rec["days_since_contact"] if rec["days_since_contact"] is not None else -1
    )
    return (-days_overdue, -never_contacted, -days_since)


def load_and_clean_csv(
    csv_path: str | Path, reference_date: date | None = None
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Returns:
      - full_records: deduplicated, sorted records with PII intact
      - ai_payload: PII-stripped records ready for the LLM
      - duplicates: removed duplicate rows for audit reporting
    """
    ref_date = reference_date or date.today()
    raw_records: list[dict[str, Any]] = []

    with open(csv_path, mode="r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for idx, row in enumerate(reader, start=1):
            if not any((v or "").strip() for v in row.values()):
                continue
            raw_records.append(normalize_row(idx, row, ref_date))

    records, duplicates = deduplicate_records(raw_records)
    records.sort(key=tier1_sort_key)

    for rank, rec in enumerate(records, start=1):
        rec["baseline_rank"] = rank

    ai_payload = [
        {
            "record_id": r["record_id"],
            "baseline_rank": r["baseline_rank"],
            "amount_due": r["amount_due"],
            "days_overdue": r["days_overdue"],
            "days_since_contact": r["days_since_contact"],
            "never_contacted": r["never_contacted"],
            "remark": r["remark"],
            "data_flags": r["data_flags"],
        }
        for r in records
    ]

    return records, ai_payload, duplicates


if __name__ == "__main__":
    full_records, ai_payload, duplicates = load_and_clean_csv("overdue_loans.csv")
    print(
        f"Unique records: {len(full_records)} | Duplicates removed: {len(duplicates)}"
    )
    print(json.dumps(ai_payload, indent=2))
