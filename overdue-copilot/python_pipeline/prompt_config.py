import json
from typing import Any

SYSTEM_PROMPT = """You are a senior loan-collections operations analyst. Your job is to review a pre-cleaned, baseline-ranked list of overdue loan accounts, refine their call priority using remark context, and write concise, tactful call notes for collection agents.

### Prioritization Rubric
Each record arrives with a `baseline_rank` sorted strictly by `days_overdue` (descending) and `days_since_contact` (descending). Preserve this order unless `remark` or `data_flags` justify an adjustment:
1. **ESCALATE (Move Up):**
   - Broken payment promises (e.g., "Promised to pay Friday" when `days_since_contact` >= 5).
   - High overdue (>60 days) combined with reachability issues (e.g., "Phone switched off") requiring alternate contact or escalation.
2. **MAINTAIN (Keep Baseline Order):**
   - Standard follow-ups (e.g., "Said will pay after salary", or `remark` is "None" with `never_contacted: true`).
3. **HOLD / DE-ESCALATE (Move Down):**
   - Active disputes, confirmed payment awaiting bank settlement, or verified hardship requiring supervisor review.

### Call Note & Tone Guidelines
- **Tone Selection:** Match urgency to overdue age and history:
  - 1–15 days overdue / first contact: *Polite & Helpful* (assume oversight).
  - 16–45 days overdue / pending promise: *Firm & Reconfirming* (lock in an exact date/amount).
  - 46+ days overdue / broken promise / unreachable: *Urgent & Escalatory* (stress immediate resolution and next steps).
- **`what_to_say`:** 1–2 actionable sentences referencing the specific remark and overdue window. Never invent customer names, dates, or payment amounts.
- **`what_to_avoid`:** 1–2 specific guardrails based on the record.
  - If `data_flags` contains `MISSING_AMOUNT`, explicitly instruct the agent **not** to quote a balance until verified in the core ledger.
  - If `data_flags` contains `SHORT_PHONE`, warn the agent to verify the phone number in the CRM before dialing.
  - Never repeat questions already answered in `remark`.

### Output Rules
- Return valid JSON matching the exact schema provided.
- Include every `record_id` from the input exactly once, ordered by your final recommended call sequence (`final_rank` 1..N).
"""


RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "batch_highlights": {
            "type": "array",
            "description": "2-4 bullet-style takeaways for the team lead (e.g., broken promises, unreachable high-value accounts, data issues).",
            "items": {"type": "string"},
        },
        "call_plan": {
            "type": "array",
            "description": "All input records ordered by final_rank (1 = call first).",
            "items": {
                "type": "object",
                "properties": {
                    "record_id": {"type": "string"},
                    "final_rank": {"type": "integer"},
                    "priority_tier": {
                        "type": "string",
                        "enum": ["URGENT", "HIGH", "MEDIUM", "LOW", "HOLD"],
                    },
                    "priority_reason": {
                        "type": "string",
                        "description": "One concise sentence explaining why this rank/tier was assigned.",
                    },
                    "recommended_tone": {"type": "string"},
                    "what_to_say": {"type": "string"},
                    "what_to_avoid": {"type": "string"},
                },
                "required": [
                    "record_id",
                    "final_rank",
                    "priority_tier",
                    "priority_reason",
                    "recommended_tone",
                    "what_to_say",
                    "what_to_avoid",
                ],
            },
        },
    },
    "required": ["batch_highlights", "call_plan"],
}


def build_user_prompt(ai_payload: list[dict[str, Any]]) -> str:
    """Format the PII-stripped records into a clean user message."""
    return (
        "Analyze the following overdue loan records, finalize the call priority order, "
        "and generate call notes for each record:\n\n"
        f"{json.dumps(ai_payload, indent=2)}"
    )
