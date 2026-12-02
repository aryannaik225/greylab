import { NextResponse } from "next/server";

const EMPTY_TOKENS = new Set(["", "none", "n/a", "na", "null", "-", "--", "nil"]);

const SYSTEM_PROMPT = `You are a senior loan-collections operations analyst. Your job is to review a pre-cleaned, baseline-ranked list of overdue loan accounts, refine their call priority using remark context, and write concise, tactful call notes for collection agents.

### Prioritization Rubric
Each record arrives with a \`baseline_rank\` sorted strictly by \`days_overdue\` (descending) and \`days_since_contact\` (descending). Preserve this order unless \`remark\` or \`data_flags\` justify an adjustment:
1. **ESCALATE (Move Up):**
   - Broken payment promises (e.g., "Promised to pay Friday" when \`days_since_contact\` >= 5).
   - High overdue (>60 days) combined with reachability issues (e.g., "Phone switched off") requiring alternate contact or escalation.
2. **MAINTAIN (Keep Baseline Order):**
   - Standard follow-ups (e.g., "Said will pay after salary", or \`remark\` is "None" with \`never_contacted: true\`).
3. **HOLD / DE-ESCALATE (Move Down):**
   - Active disputes, confirmed payment awaiting bank settlement, or verified hardship requiring supervisor review.

### Call Note & Tone Guidelines
- **Tone Selection:** Match urgency to overdue age and history:
  - 1–15 days overdue / first contact: Polite & Helpful (assume oversight).
  - 16–45 days overdue / pending promise: Firm & Reconfirming (lock in an exact date/amount).
  - 46+ days overdue / broken promise / unreachable: Urgent & Escalatory (stress immediate resolution and next steps).
- **what_to_say:** 1–2 actionable sentences referencing the specific remark and overdue window. Never invent customer names, dates, or payment amounts.
- **what_to_avoid:** 1–2 specific guardrails based on the record.
  - If \`data_flags\` contains \`MISSING_AMOUNT\`, explicitly instruct the agent NOT to quote a balance until verified in the core ledger.
  - If \`data_flags\` contains \`SHORT_PHONE\`, warn the agent to verify the phone number in the CRM before dialing.
  - Never repeat questions already answered in \`remark\`.`;

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    batch_highlights: {
      type: "ARRAY",
      description: "2-4 executive takeaways for the team lead.",
      items: { type: "STRING" },
    },
    call_plan: {
      type: "ARRAY",
      description: "All input records ordered by final_rank (1 = call first).",
      items: {
        type: "OBJECT",
        properties: {
          record_id: { type: "STRING" },
          final_rank: { type: "INTEGER" },
          priority_tier: {
            type: "STRING",
            enum: ["URGENT", "HIGH", "MEDIUM", "LOW", "HOLD"],
          },
          priority_reason: { type: "STRING" },
          recommended_tone: { type: "STRING" },
          what_to_say: { type: "STRING" },
          what_to_avoid: { type: "STRING" },
        },
        required: [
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
  required: ["batch_highlights", "call_plan"],
};

// RFC-4180 CSV parser so quoted values like "Rs 12,400" do not split on commas
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"' && inQuotes && next === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      row.push(cell.trim());
      cell = "";
    } else if ((ch === "\n" || (ch === "\r" && next === "\n")) && !inQuotes) {
      if (ch === "\r") i++;
      row.push(cell.trim());
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => v !== "")) rows.push(row);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.toLowerCase().trim());
  return rows.slice(1).map((vals) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] ?? "";
    });
    return obj;
  });
}

function cleanAmount(raw) {
  const text = (raw || "").trim();
  if (EMPTY_TOKENS.has(text.toLowerCase())) return { value: null, flag: "MISSING_AMOUNT" };
  const cleaned = text.replace(/(rs\.?|inr|₹|,|\s)/gi, "");
  const num = Number(cleaned);
  if (Number.isNaN(num)) return { value: null, flag: `INVALID_AMOUNT(${text})` };
  if (num < 0) return { value: num, flag: "NEGATIVE_AMOUNT" };
  return { value: num, flag: null };
}

function cleanDaysOverdue(raw) {
  const text = (raw || "").trim();
  if (EMPTY_TOKENS.has(text.toLowerCase())) return { value: null, flag: "MISSING_DAYS_OVERDUE" };
  const match = text.match(/-?\d+/);
  if (!match) return { value: null, flag: `INVALID_DAYS(${text})` };
  const days = parseInt(match[0], 10);
  return { value: days, flag: days < 0 ? "NEGATIVE_DAYS" : null };
}

function cleanPhone(raw) {
  const text = (raw || "").trim();
  if (EMPTY_TOKENS.has(text.toLowerCase())) return { value: "", flag: "MISSING_PHONE" };
  if (/^\d+(\.\d+)?[eE][+-]?\d+$/.test(text)) {
    return { value: text, flag: `CORRUPTED_PHONE(${text})` };
  }
  let digits = text.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);

  if (digits.length < 10) return { value: digits, flag: `SHORT_PHONE(${text})` };
  return { value: digits, flag: null };
}

function cleanLastContact(raw, refDate) {
  const text = (raw || "").trim();
  if (EMPTY_TOKENS.has(text.toLowerCase())) {
    return { iso: null, daysSince: null, neverContacted: true, flag: null };
  }

  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };

  // Match 12-Nov or 12-Nov-2026
  const m = text.match(/^(\d{1,2})[-/\s]([a-zA-Z]{3})(?:[-/\s](\d{2,4}))?$/);
  if (m) {
    const day = parseInt(m[1], 10);
    const mon = months[m[2].toLowerCase()];
    if (mon !== undefined) {
      let year = m[3]
        ? m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10)
        : refDate.getUTCFullYear();
      let parsed = new Date(Date.UTC(year, mon, day));
      if (!m[3] && parsed > refDate) {
        parsed = new Date(Date.UTC(year - 1, mon, day));
      }
      const daysSince = Math.floor((refDate - parsed) / 86400000);
      return {
        iso: parsed.toISOString().slice(0, 10),
        daysSince,
        neverContacted: false,
        flag: null,
      };
    }
  }

  // Fallback ISO / standard date
  const fallback = new Date(text);
  if (!Number.isNaN(fallback.getTime())) {
    const daysSince = Math.max(0, Math.floor((refDate - fallback) / 86400000));
    return {
      iso: fallback.toISOString().slice(0, 10),
      daysSince,
      neverContacted: false,
      flag: null,
    };
  }

  return { iso: null, daysSince: null, neverContacted: false, flag: `UNPARSEABLE_DATE(${text})` };
}

export async function POST(req) {
  try {
    const { csvText } = await req.json();
    if (!csvText || !csvText.trim()) {
      return NextResponse.json({ error: "CSV input is empty." }, { status: 400 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY is missing in environment variables." },
        { status: 500 }
      );
    }

    const rawRows = parseCsv(csvText);
    if (rawRows.length === 0) {
      return NextResponse.json({ error: "No valid data rows found in CSV." }, { status: 400 });
    }

    const now = new Date();
    const refDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    // 1. Clean & normalize
    const normalized = rawRows.map((r, i) => {
      const flags = [];
      const customer = (r["customer"] || "").trim();
      if (!customer) flags.push("MISSING_CUSTOMER");

      const phone = cleanPhone(r["phone"]);
      if (phone.flag) flags.push(phone.flag);

      const amount = cleanAmount(r["amount due"]);
      if (amount.flag) flags.push(amount.flag);

      const overdue = cleanDaysOverdue(r["days overdue"]);
      if (overdue.flag) flags.push(overdue.flag);

      const contact = cleanLastContact(r["last contact"], refDate);
      if (contact.flag) flags.push(contact.flag);

      const rawRemark = (r["remark"] || "").trim();
      const remark = EMPTY_TOKENS.has(rawRemark.toLowerCase()) ? "None" : rawRemark;

      return {
        record_id: `CUST_${String(i + 1).padStart(3, "0")}`,
        customer,
        phone: phone.value,
        amount_due: amount.value,
        days_overdue: overdue.value,
        last_contact_date: contact.iso,
        days_since_contact: contact.daysSince,
        never_contacted: contact.neverContacted,
        remark,
        data_flags: flags,
      };
    });

    // 2. Deduplicate
    const seen = new Map();
    const unique = [];
    const duplicates = [];

    for (const rec of normalized) {
      const idKey = rec.customer.toLowerCase() || rec.phone;
      const fingerprint = `${idKey}|${rec.amount_due}|${rec.days_overdue}`;
      if (idKey && seen.has(fingerprint)) {
        duplicates.push(rec);
      } else {
        if (idKey) seen.set(fingerprint, true);
        unique.push(rec);
      }
    }

    // 3. Deterministic Tier-1 Baseline Sort
    unique.sort((a, b) => {
      const dA = a.days_overdue ?? -1;
      const dB = b.days_overdue ?? -1;
      if (dB !== dA) return dB - dA;

      const nA = a.never_contacted ? 1 : 0;
      const nB = b.never_contacted ? 1 : 0;
      if (nB !== nA) return nB - nA;

      const sA = a.days_since_contact ?? -1;
      const sB = b.days_since_contact ?? -1;
      return sB - sA;
    });

    unique.forEach((rec, idx) => {
      rec.baseline_rank = idx + 1;
    });

    // 4. Strip PII before sending to Gemini
    const aiPayload = unique.map((r) => ({
      record_id: r.record_id,
      baseline_rank: r.baseline_rank,
      amount_due: r.amount_due,
      days_overdue: r.days_overdue,
      days_since_contact: r.days_since_contact,
      never_contacted: r.never_contacted,
      remark: r.remark,
      data_flags: r.data_flags,
    }));

    const geminiResp = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `Analyze these cleaned overdue loan records, finalize call priority order, and generate call notes:\n\n${JSON.stringify(aiPayload, null, 2)}`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
            responseSchema: RESPONSE_SCHEMA,
          },
        }),
      }
    );

    if (!geminiResp.ok) {
      const errText = await geminiResp.text();
      return NextResponse.json(
        { error: `Gemini API error (${geminiResp.status}): ${errText}` },
        { status: 502 }
      );
    }

    const geminiData = await geminiResp.json();
    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text;
    const aiResult = JSON.parse(rawText);

    // 5. Re-attach PII locally
    const lookup = new Map(unique.map((r) => [r.record_id, r]));
    const seenIds = new Set();
    const mergedPlan = [];

    for (const item of [...aiResult.call_plan].sort((a, b) => a.final_rank - b.final_rank)) {
      const base = lookup.get(item.record_id);
      if (!base || seenIds.has(item.record_id)) continue;
      seenIds.add(item.record_id);
      mergedPlan.push({
        final_rank: mergedPlan.length + 1,
        priority_tier: item.priority_tier,
        customer: base.customer,
        phone: base.phone,
        amount_due: base.amount_due,
        days_overdue: base.days_overdue,
        last_contact_date: base.last_contact_date || "Never",
        remark: base.remark,
        priority_reason: item.priority_reason,
        recommended_tone: item.recommended_tone,
        what_to_say: item.what_to_say,
        what_to_avoid: item.what_to_avoid,
        data_flags: base.data_flags,
      });
    }

    const hydratedHighlights = (aiResult.batch_highlights || []).map((line) =>
      line.replace(/\bCUST_\d+\b/g, (id) => {
        const rec = lookup.get(id);
        return rec && rec.customer ? rec.customer : id;
      })
    );

    return NextResponse.json({
      highlights: hydratedHighlights,
      callPlan: mergedPlan,
      duplicatesRemoved: duplicates.length,
      systemPrompt: SYSTEM_PROMPT,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message || "Unexpected server error" }, { status: 500 });
  }
}