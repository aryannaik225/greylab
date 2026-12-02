# Overdue-Loans Morning Copilot

An automated daily collections workflow that transforms raw overdue-loan spreadsheets into a cleaned, deduplicated, and prioritized call sheet with tailored agent scripts and a team-lead summary.

Instead of relying on an LLM for math or sorting, this system uses a **hybrid architecture**: deterministic code handles parsing, validation, and baseline ordering, while the LLM handles semantic judgment on free-text remarks.

---

## Architecture & Core Design

```text
Raw CSV ─▶ Deterministic Cleaner & Deduplicator ─▶ PII Masking ─▶ Two-Tier Prioritization (LLM) ─▶ Local PII Merge & Report
```

### 1. Deterministic Cleaning & Deduplication
Before any AI inference occurs, raw spreadsheet inputs are normalized:
- **Currency & Numbers:** Strips currency prefixes (`Rs`, `INR`, `₹`) and commas; distinguishes `0` from missing balances (`MISSING_AMOUNT`).
- **Recency Calculation:** Converts relative or yearless dates (`12-Nov`) into `days_since_contact` and flags never-contacted accounts.
- **Deduplication & Hygiene:** Removes repeated entries matching on customer/amount/overdue days and flags malformed phone numbers (`SHORT_PHONE`, scientific notation) prior to dialing.

### 2. PII Masking
Customer names and phone numbers are stripped locally and replaced with ephemeral tokens (`CUST_001`, `CUST_002`, etc.) before sending records to the LLM. Once structured call notes are returned, PII is re-attached locally by `record_id` to build the final call sheet and executive highlights.

### 3. Two-Tier Prioritization
- **Tier 1 (Code — Baseline Order):** Sorts records deterministically by `days_overdue` (descending), then `never_contacted` (true first), then `days_since_contact` (descending).
- **Tier 2 (AI — Contextual Refinement):** Evaluates the baseline rank alongside `remark` and `data_flags` using a reusable system prompt and strict JSON Schema output:
  - **Escalate:** Broken payment promises or severe overdue accounts with reachability issues.
  - **Maintain:** Standard follow-ups (e.g., awaiting salary date).
  - **Hold:** Active billing disputes or verified hardship requiring supervisor review.

---

## Repository Structure

```text
├── public/
│   └── overdue_loans.csv       # Default dataset loaded by the web demo
├── src/
│   └── app/
│       ├── api/process/route.js # Serverless cleaning, PII masking & Gemini API pipeline
│       └── page.js              # Interactive UI with CSV upload & email export
└── python-pipeline/
    ├── cleaner.py               # Standalone normalization & deduplication module
    ├── prompt_config.py         # Reusable system prompt & strict JSON schema
    ├── run_pipeline.py          # CLI runner (Ollama local + cloud API adapters)
    └── overdue_loans.csv        # Sample input dataset
```

---

## Running the Project

### 1. Next.js Web Demo (Vercel)
```bash
npm install
```
Create a `.env.local` file in the root directory:
```env
GEMINI_API_KEY=your_google_ai_studio_api_key
```
Start the development server:
```bash
npm run dev
```
Open `http://localhost:3000` to run the pre-loaded dataset or upload a custom `.csv`.

### 2. Standalone Python CLI Pipeline
Uses Python's standard library (zero external dependencies) and connects to a local Ollama instance (`llama3.1` or `llama3.2:3b`), with drop-in adapters in `run_pipeline.py` for OpenAI and Gemini APIs.

```bash
cd python-pipeline
ollama pull llama3.2:3b
python run_pipeline.py
```
Outputs the prioritized call sheet to the terminal and generates an email-ready `morning_summary.html` report.

---

## Production Extension (Scheduled Morning Run)
To run unattended every morning:
1. Trigger `run_pipeline.py` via cron or GitHub Actions at 8:00 AM.
2. Fetch the daily `.csv` attachment via the **Gmail API** (`users.messages.list` + `attachments.get`).
3. Dispatch the generated `morning_summary.html` report directly to the team lead via Gmail API or SMTP.