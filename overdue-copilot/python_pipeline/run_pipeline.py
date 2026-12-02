import html
import json
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any

from cleaner import load_and_clean_csv
from prompt_config import RESPONSE_SCHEMA, SYSTEM_PROMPT, build_user_prompt

OLLAMA_URL = "http://localhost:11434/api/chat"
OLLAMA_MODEL = "llama3.2:3b"


def call_llm(ai_payload: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Send PII-stripped records to local Ollama (llama3.1) using native JSON Schema
    structured outputs. Swap with the commented blocks below for cloud APIs.
    """
    user_prompt = build_user_prompt(ai_payload)

    # --- OPTION A: Local Ollama (Active) ---
    request_body = {
        "model": OLLAMA_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
        "format": RESPONSE_SCHEMA,
        "stream": False,
        "options": {
            "temperature": 0.1,  # Low temperature for consistent ranking and tone
            "num_ctx": 2048,
        },
    }

    req = urllib.request.Request(
        OLLAMA_URL,
        data=json.dumps(request_body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        # 120s timeout accounts for cold-loading llama3.1 into memory on first run
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw_response = json.loads(resp.read().decode("utf-8"))
            content = raw_response["message"]["content"]
            return json.loads(content)
    except urllib.error.URLError as exc:
        raise RuntimeError(
            f"Could not reach Ollama at {OLLAMA_URL}. "
            "Ensure Ollama is running ('ollama serve') and 'llama3.1' is pulled."
        ) from exc

    # --- OPTION B: OpenAI-Compatible Cloud API (Uncomment to switch) ---
    # import os
    # from openai import OpenAI
    #
    # client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    # response = client.chat.completions.create(
    #     model="gpt-4o-mini",
    #     temperature=0.1,
    #     messages=[
    #         {"role": "system", "content": SYSTEM_PROMPT},
    #         {"role": "user", "content": user_prompt},
    #     ],
    #     response_format={
    #         "type": "json_schema",
    #         "json_schema": {
    #             "name": "overdue_call_plan",
    #             "strict": True,
    #             "schema": RESPONSE_SCHEMA,
    #         },
    #     },
    # )
    # return json.loads(response.choices[0].message.content)

    # --- OPTION C: Google Gemini API (Uncomment to switch) ---
    # import os
    # from google import genai
    # from google.genai import types
    #
    # client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
    # response = client.models.generate_content(
    #     model="gemini-2.5-flash",
    #     contents=user_prompt,
    #     config=types.GenerateContentConfig(
    #         system_instruction=SYSTEM_PROMPT,
    #         temperature=0.1,
    #         response_mime_type="application/json",
    #         response_schema=RESPONSE_SCHEMA,
    #     ),
    # )
    # return json.loads(response.text)


def safe_merge_results(
    full_records: list[dict[str, Any]], ai_result: dict[str, Any]
) -> list[dict[str, Any]]:
    """
    Re-attach local PII (customer name & phone) by record_id.
    Defensively appends any record omitted by a local 8B model so no account is lost.
    """
    lookup = {rec["record_id"]: rec for rec in full_records}
    seen_ids: set[str] = set()
    merged: list[dict[str, Any]] = []

    for item in sorted(
        ai_result.get("call_plan", []), key=lambda x: x.get("final_rank", 999)
    ):
        rec_id = item.get("record_id")
        if rec_id not in lookup or rec_id in seen_ids:
            continue
        seen_ids.add(rec_id)
        base = lookup[rec_id]
        merged.append(
            {
                "final_rank": len(merged) + 1,
                "priority_tier": item["priority_tier"],
                "customer": base["customer"],
                "phone": base["phone"],
                "amount_due": base["amount_due"],
                "days_overdue": base["days_overdue"],
                "last_contact_date": base["last_contact_date"] or "Never",
                "remark": base["remark"],
                "priority_reason": item["priority_reason"],
                "recommended_tone": item["recommended_tone"],
                "what_to_say": item["what_to_say"],
                "what_to_avoid": item["what_to_avoid"],
                "data_flags": base["data_flags"],
            }
        )

    # Fallback if local model skipped any record_id
    for rec in full_records:
        if rec["record_id"] not in seen_ids:
            merged.append(
                {
                    "final_rank": len(merged) + 1,
                    "priority_tier": "MEDIUM",
                    "customer": rec["customer"],
                    "phone": rec["phone"],
                    "amount_due": rec["amount_due"],
                    "days_overdue": rec["days_overdue"],
                    "last_contact_date": rec["last_contact_date"] or "Never",
                    "remark": rec["remark"],
                    "priority_reason": "Fallback baseline order (omitted by model).",
                    "recommended_tone": "Polite & Firm",
                    "what_to_say": "Follow up on overdue balance and confirm payment date.",
                    "what_to_avoid": "Do not quote unverified figures if flags exist.",
                    "data_flags": rec["data_flags"],
                }
            )

    return merged


def render_html_summary(
    merged_plan: list[dict[str, Any]],
    highlights: list[str],
    duplicates: list[dict[str, Any]],
    run_date: date,
) -> str:
    """Build an email-ready HTML summary report for the team lead."""
    total_due = sum(r["amount_due"] for r in merged_plan if r["amount_due"] is not None)
    urgent_count = sum(
        1 for r in merged_plan if r["priority_tier"] in {"URGENT", "HIGH"}
    )
    flagged_count = sum(1 for r in merged_plan if r["data_flags"])

    highlights_html = "".join(f"<li>{html.escape(h)}</li>" for h in highlights)

    rows_html = []
    for r in merged_plan:
        amt_str = (
            f"Rs {r['amount_due']:,.0f}"
            if r["amount_due"] is not None
            else "<em>MISSING</em>"
        )
        flags_str = ", ".join(r["data_flags"]) if r["data_flags"] else "OK"
        rows_html.append(
            f"""
            <tr>
              <td><strong>#{r["final_rank"]}</strong> ({html.escape(r["priority_tier"])})</td>
              <td><strong>{html.escape(r["customer"])}</strong><br><small>{html.escape(r["phone"])}</small></td>
              <td>{amt_str}</td>
              <td>{r["days_overdue"]}d<br><small>Last: {html.escape(r["last_contact_date"])}</small></td>
              <td><em>{html.escape(r["remark"])}</em><br><small>{html.escape(r["priority_reason"])}</small></td>
              <td>
                <strong>Tone:</strong> {html.escape(r["recommended_tone"])}<br>
                <strong>Say:</strong> {html.escape(r["what_to_say"])}<br>
                <strong>Avoid:</strong> {html.escape(r["what_to_avoid"])}
              </td>
              <td><small>{html.escape(flags_str)}</small></td>
            </tr>
            """
        )

    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body {{ font-family: Arial, sans-serif; color: #1f2937; line-height: 1.45; }}
    .stats {{ background: #f3f4f6; padding: 12px 16px; border-radius: 6px; margin-bottom: 16px; }}
    table {{ border-collapse: collapse; width: 100%; font-size: 13px; }}
    th, td {{ border: 1px solid #d1d5db; padding: 8px 10px; text-align: left; vertical-align: top; }}
    th {{ background: #111827; color: #ffffff; }}
    tr:nth-child(even) {{ background: #f9fafb; }}
  </style>
</head>
<body>
  <h2>Morning Overdue Loans Call Plan &mdash; {run_date.isoformat()}</h2>
  <div class="stats">
    <strong>Accounts to Call:</strong> {len(merged_plan)} &nbsp;|&nbsp;
    <strong>Known Overdue Value:</strong> Rs {total_due:,.0f} &nbsp;|&nbsp;
    <strong>Urgent/High Priority:</strong> {urgent_count} &nbsp;|&nbsp;
    <strong>Data Flags:</strong> {flagged_count} &nbsp;|&nbsp;
    <strong>Duplicates Filtered:</strong> {len(duplicates)}
  </div>
  <h3>Executive Highlights</h3>
  <ul>{highlights_html}</ul>
  <h3>Prioritized Call Sheet</h3>
  <table>
    <thead>
      <tr>
        <th>Rank</th>
        <th>Customer</th>
        <th>Amount Due</th>
        <th>Overdue</th>
        <th>Context &amp; Reason</th>
        <th>Agent Call Script</th>
        <th>Flags</th>
      </tr>
    </thead>
    <tbody>
      {"".join(rows_html)}
    </tbody>
  </table>
</body>
</html>"""


if __name__ == "__main__":
    today = date.today()
    full_records, ai_payload, duplicates = load_and_clean_csv(
        "overdue_loans.csv", today
    )

    print(
        f"Loaded {len(full_records)} unique records ({len(duplicates)} duplicates removed)."
    )
    print(f"Querying local Ollama ({OLLAMA_MODEL})...")

    ai_result = call_llm(ai_payload)
    merged_plan = safe_merge_results(full_records, ai_result)

    print("\n=== EXECUTIVE HIGHLIGHTS ===")
    for bullet in ai_result.get("batch_highlights", []):
        print(f"- {bullet}")

    print("\n=== PRIORITIZED CALL PLAN ===")
    for entry in merged_plan:
        amt = (
            f"Rs {entry['amount_due']:,.0f}"
            if entry["amount_due"] is not None
            else "MISSING"
        )
        print(
            f"\n#{entry['final_rank']} [{entry['priority_tier']}] "
            f"{entry['customer']} ({entry['phone']}) | Due: {amt} | {entry['days_overdue']}d overdue"
        )
        print(f"   Reason : {entry['priority_reason']}")
        print(f"   Tone   : {entry['recommended_tone']}")
        print(f"   Say    : {entry['what_to_say']}")
        print(f"   Avoid  : {entry['what_to_avoid']}")
        if entry["data_flags"]:
            print(f"   Flags  : {', '.join(entry['data_flags'])}")

    html_report = render_html_summary(
        merged_plan,
        ai_result.get("batch_highlights", []),
        duplicates,
        today,
    )
    out_path = Path("morning_summary.html")
    out_path.write_text(html_report, encoding="utf-8")
    print(f"\nSaved email preview to {out_path.resolve()}")
