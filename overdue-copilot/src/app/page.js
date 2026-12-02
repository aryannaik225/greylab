"use client";

import { useEffect, useState } from "react";

const TIER_STYLES = {
  URGENT: "bg-red-500/20 text-red-200 border-red-400/40",
  HIGH: "bg-amber-500/20 text-amber-200 border-amber-400/40",
  MEDIUM: "bg-sky-500/20 text-sky-200 border-sky-400/40",
  LOW: "bg-emerald-500/20 text-emerald-200 border-emerald-400/40",
  HOLD: "bg-zinc-600/30 text-zinc-200 border-zinc-400/40",
};

export default function Home() {
  const [csvText, setCsvText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [copied, setCopied] = useState(false);

  async function loadDefaultCsv() {
    try {
      const res = await fetch("/overdue_loans.csv");
      if (!res.ok) throw new Error("Could not load /overdue_loans.csv from public folder.");
      const text = await res.text();
      setCsvText(text);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadDefaultCsv();
  }, []);

  async function handleFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  }

  async function runPipeline() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to process CSV");
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function buildPlainTextEmail() {
    if (!result) return "";
    const totalDue = result.callPlan.reduce((acc, r) => acc + (r.amount_due || 0), 0);
    const lines = [
      `Subject: Morning Overdue Loans Call Plan (${new Date().toISOString().slice(0, 10)})`,
      ``,
      `Hi Team Lead,`,
      ``,
      `Here is today's cleaned & prioritized overdue-loan call sheet:`,
      `- Accounts to Call: ${result.callPlan.length} (${result.duplicatesRemoved} duplicate removed)`,
      `- Known Overdue Value: Rs ${totalDue.toLocaleString("en-IN")}`,
      ``,
      `Executive Highlights:`,
      ...result.highlights.map((h) => `• ${h}`),
      ``,
      `Prioritized Call List:`,
      ...result.callPlan.map(
        (r) =>
          `#${r.final_rank} [${r.priority_tier}] ${r.customer} (${r.phone || "No Phone"}) | ` +
          `Due: ${r.amount_due !== null ? `Rs ${r.amount_due.toLocaleString("en-IN")}` : "MISSING"} | ` +
          `${r.days_overdue}d overdue\n` +
          `   Tone: ${r.recommended_tone}\n` +
          `   Say: ${r.what_to_say}\n` +
          `   Avoid: ${r.what_to_avoid}`
      ),
    ];
    return lines.join("\n");
  }

  function copyEmail() {
    navigator.clipboard.writeText(buildPlainTextEmail());
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const totalDue = result
    ? result.callPlan.reduce((sum, r) => sum + (r.amount_due || 0), 0)
    : 0;
  const urgentCount = result
    ? result.callPlan.filter((r) => r.priority_tier === "URGENT" || r.priority_tier === "HIGH").length
    : 0;

  return (
    <main className="min-h-screen bg-[#0B0D12] text-zinc-100 py-8 px-4 sm:px-8">
      <div className="max-w-5xl mx-auto space-y-8">
        {/* Header */}
        <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-white/10 pb-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              Overdue-Loans Morning Copilot
            </h1>
            <p className="text-base text-zinc-300 mt-1.5">
              Deterministic CSV Cleaning &amp; Deduplication → PII Masking → AI Call Notes
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <label className="cursor-pointer rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-medium text-zinc-100 hover:bg-white/10 transition">
              Upload CSV
              <input type="file" accept=".csv" onChange={handleFileUpload} className="hidden" />
            </label>
            <button
              onClick={runPipeline}
              disabled={loading}
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 transition shadow-lg shadow-indigo-600/20"
            >
              {loading ? "Processing..." : "Run Morning Pipeline"}
            </button>
          </div>
        </header>

        {/* Input Section */}
        <section className="rounded-2xl bg-[#12161F] border border-white/10 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-zinc-200">
              Dataset Input (<code className="text-indigo-300">/overdue_loans.csv</code>)
            </span>
            <button
              onClick={loadDefaultCsv}
              className="text-sm font-medium text-indigo-400 hover:text-indigo-300"
            >
              Reset Default Dataset
            </button>
          </div>
          <textarea
            rows={6}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className="w-full rounded-xl bg-[#0B0D12] border border-white/10 p-4 font-mono text-sm leading-relaxed text-zinc-100 focus:outline-none focus:border-indigo-500"
          />
          {error && (
            <div className="rounded-xl bg-red-500/15 border border-red-400/30 p-4 text-sm text-red-200">
              {error}
            </div>
          )}
        </section>

        {result && (
          <section className="space-y-8">
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="rounded-2xl bg-[#12161F] border border-white/10 p-5">
                <div className="text-sm text-zinc-400">Accounts to Call</div>
                <div className="text-3xl font-semibold text-white mt-1">{result.callPlan.length}</div>
              </div>
              <div className="rounded-2xl bg-[#12161F] border border-white/10 p-5">
                <div className="text-sm text-zinc-400">Known Overdue</div>
                <div className="text-3xl font-semibold text-white mt-1">
                  Rs {totalDue.toLocaleString("en-IN")}
                </div>
              </div>
              <div className="rounded-2xl bg-[#12161F] border border-white/10 p-5">
                <div className="text-sm text-zinc-400">Urgent / High</div>
                <div className="text-3xl font-semibold text-amber-300 mt-1">{urgentCount}</div>
              </div>
              <div className="rounded-2xl bg-[#12161F] border border-white/10 p-5">
                <div className="text-sm text-zinc-400">Duplicates Removed</div>
                <div className="text-3xl font-semibold text-white mt-1">{result.duplicatesRemoved}</div>
              </div>
            </div>

            {/* Executive Highlights */}
            <div className="rounded-2xl bg-[#12161F] border border-white/10 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-white">
                  Team Lead Executive Highlights
                </h2>
                <div className="flex gap-2.5">
                  <button
                    onClick={() => setShowPrompt(!showPrompt)}
                    className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-sm text-zinc-200 hover:bg-white/10"
                  >
                    {showPrompt ? "Hide Prompt" : "View Reusable Prompt"}
                  </button>
                  <button
                    onClick={copyEmail}
                    className="rounded-lg bg-emerald-600/20 border border-emerald-400/40 px-3.5 py-2 text-sm font-medium text-emerald-200 hover:bg-emerald-600/30"
                  >
                    {copied ? "Copied Email!" : "Copy Team Lead Email"}
                  </button>
                </div>
              </div>

              <ul className="list-disc list-inside space-y-2 text-base leading-relaxed text-zinc-200">
                {result.highlights.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>

              {showPrompt && (
                <pre className="mt-4 rounded-xl bg-[#0B0D12] border border-white/10 p-4 text-sm leading-relaxed text-zinc-200 whitespace-pre-wrap font-mono">
                  {result.systemPrompt}
                </pre>
              )}
            </div>

            {/* Prioritized Call Sheet */}
            <div className="space-y-4">
              <h2 className="text-lg font-semibold text-white">
                Prioritized Call Sheet
              </h2>

              {result.callPlan.map((row) => (
                <div
                  key={row.final_rank}
                  className="rounded-2xl bg-[#12161F] border border-white/10 p-6 space-y-4"
                >
                  {/* Card Top Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-xl font-bold text-indigo-400">#{row.final_rank}</span>
                      <span
                        className={`text-xs font-semibold tracking-wide px-3 py-1 rounded-full border ${
                          TIER_STYLES[row.priority_tier] || TIER_STYLES.MEDIUM
                        }`}
                      >
                        {row.priority_tier}
                      </span>
                      <span className="text-lg font-semibold text-white">{row.customer}</span>
                      <span className="text-sm font-mono text-zinc-300 bg-white/5 px-2.5 py-0.5 rounded-md">
                        {row.phone || "No Phone"}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 text-base">
                      <span className="text-zinc-200">
                        Due:{" "}
                        <strong className="text-white">
                          {row.amount_due !== null
                            ? `Rs ${row.amount_due.toLocaleString("en-IN")}`
                            : "MISSING"}
                        </strong>
                      </span>
                      <span className="text-sm text-zinc-300">
                        {row.days_overdue}d overdue · Last: {row.last_contact_date}
                      </span>
                    </div>
                  </div>

                  {/* Remark & Priority Reason */}
                  <p className="text-base leading-relaxed text-zinc-200">
                    <strong className="text-white">Remark:</strong> &ldquo;{row.remark}&rdquo; —{" "}
                    <span className="text-zinc-300">{row.priority_reason}</span>
                  </p>

                  {/* Call Guidance */}
                  <div className="grid md:grid-cols-3 gap-4 text-sm leading-relaxed">
                    <div className="rounded-xl bg-[#0B0D12] border border-white/10 p-4">
                      <div className="text-indigo-300 font-semibold mb-1.5">Recommended Tone</div>
                      <div className="text-zinc-100 text-base">{row.recommended_tone}</div>
                    </div>
                    <div className="rounded-xl bg-[#0B0D12] border border-white/10 p-4">
                      <div className="text-emerald-300 font-semibold mb-1.5">What to Say</div>
                      <div className="text-zinc-100 text-base">{row.what_to_say}</div>
                    </div>
                    <div className="rounded-xl bg-[#0B0D12] border border-white/10 p-4">
                      <div className="text-rose-300 font-semibold mb-1.5">What to Avoid</div>
                      <div className="text-zinc-100 text-base">{row.what_to_avoid}</div>
                    </div>
                  </div>

                  {/* Data Flags */}
                  {row.data_flags?.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {row.data_flags.map((flag, i) => (
                        <span
                          key={i}
                          className="text-xs font-mono px-2.5 py-1 rounded-md bg-amber-500/15 text-amber-200 border border-amber-400/30"
                        >
                          FLAG: {flag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}