"use strict";

// What did a month of AI coding buy? Joins three things that already sit on this computer:
// the usage logs (tokens, turns, API list price), the prompt histories the command line tools keep,
// and the commits in the repositories those prompts were typed in.
// Prompt text is only measured (count and length). It is never printed or written out.
//
//   npm run month                      last 30 days, as a table
//   npm run month -- --days 14         another range (the logs of Claude Code go back 30 days by default)
//   npm run month -- --json            the same numbers as JSON
//   npm run month -- --repo <folder>   count commits here too (repeatable)

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSummary, localDateKey, parseAllUsage } = require("./ai-spend-dashboard-server.js");

const DAY = 24 * 60 * 60 * 1000;
// Commands that steer the tool and ask the agent for nothing.
const NOT_A_PROMPT = /^\/(clear|exit|quit|model|usage|compact|resume|login|logout|mcp|context|status|cost|fast|effort|config|rewind|help)\b|^(quit|exit)$/i;

function readLines(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n");
  } catch {
    return [];
  }
}

function promptSources(home, codexHome) {
  const codexFiles = [...new Set([path.join(home, ".codex", "history.jsonl"), path.join(codexHome, "history.jsonl")].map((f) => path.resolve(f)))];
  return [
    { provider: "claude", files: [path.join(home, ".claude", "history.jsonl")], read: (j) => ({ text: j.display, ms: j.timestamp, session: j.sessionId, folder: j.project }) },
    { provider: "codex", files: codexFiles, read: (j) => ({ text: j.text, ms: j.ts * 1000, session: j.session_id }) },
    { provider: "agy", files: [path.join(home, ".gemini", "antigravity-cli", "history.jsonl")], read: (j) => ({ text: j.display || j.text, ms: +new Date(j.timestamp), session: j.conversationId, folder: j.workspace }) },
  ];
}

// Returns one row per typed prompt, without its text.
function readPrompts(sinceMs, options) {
  const opts = options || {};
  const home = opts.home || os.homedir();
  const codexHome = opts.codexHome || process.env.CODEX_HOME || path.join(home, ".codex");
  const rows = [];
  for (const source of promptSources(home, codexHome)) {
    const seen = new Set();
    for (const file of source.files) {
      for (const line of readLines(file)) {
        if (!line.trim()) continue;
        let item;
        try {
          item = source.read(JSON.parse(line));
        } catch {
          continue;
        }
        const text = String(item.text || "").trim();
        if (!text || !(item.ms >= sinceMs) || NOT_A_PROMPT.test(text)) continue;
        const key = `${item.session}:${item.ms}:${text.length}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({
          provider: source.provider,
          ms: item.ms,
          date: localDateKey(item.ms),
          words: text.split(/\s+/).length,
          folder: item.folder || "",
        });
      }
    }
  }
  return rows.sort((a, b) => a.ms - b.ms);
}

function git(folder, args) {
  try {
    return execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000, maxBuffer: 1 << 26 });
  } catch {
    return "";
  }
}

// Commits by day in every repository a prompt was typed in, each hash counted once.
function readCommits(folders, sinceMs) {
  const roots = new Set();
  for (const folder of new Set(folders.filter(Boolean))) {
    if (!fs.existsSync(folder)) continue;
    const root = git(folder, ["rev-parse", "--show-toplevel"]).trim();
    if (root) roots.add(root);
  }
  const days = new Map();
  const hashes = new Set();
  const active = new Set();
  for (const root of roots) {
    for (const line of git(root, ["log", "--all", "--no-merges", `--since=${new Date(sinceMs).toISOString()}`, "--pretty=%H %ct"]).split("\n")) {
      const [hash, seconds] = line.split(" ");
      if (!seconds || hashes.has(hash)) continue;
      hashes.add(hash);
      active.add(root);
      const date = localDateKey(Number(seconds) * 1000);
      days.set(date, (days.get(date) || 0) + 1);
    }
  }
  return { total: hashes.size, repos: active.size, days };
}

const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : 0);
const share = (part, whole) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);

function measure(prompts, usage, commits) {
  const n = prompts.length;
  return {
    prompts: n,
    medianWords: median(prompts.map((p) => p.words)),
    turns: usage.turns,
    tokens: usage.tokens,
    commits,
    turnsPerPrompt: n ? Math.round(usage.turns / n) : null,
    commitsPer100Prompts: n ? Math.round((100 * commits) / n) : null,
  };
}

function buildMonthReport({ summary, prompts, commits, days }) {
  const usageByDay = new Map();
  for (const row of summary.daily || []) {
    const day = usageByDay.get(row.date) || { turns: 0, tokens: 0 };
    day.turns += row.eventCount || 0;
    day.tokens += row.totalTokens || 0;
    usageByDay.set(row.date, day);
  }
  const end = Date.parse(summary.generatedAt);
  const weeks = [];
  for (let last = end; last > end - days * DAY; last -= 7 * DAY) {
    const count = Math.min(7, Math.round((last - (end - days * DAY)) / DAY));
    const dates = Array.from({ length: count }, (_, i) => localDateKey(last - i * DAY)).reverse();
    const usage = { turns: 0, tokens: 0 };
    let made = 0;
    for (const date of dates) {
      usage.turns += (usageByDay.get(date) || {}).turns || 0;
      usage.tokens += (usageByDay.get(date) || {}).tokens || 0;
      made += commits.days.get(date) || 0;
    }
    weeks.unshift({ from: dates[0], to: dates[dates.length - 1], ...measure(prompts.filter((p) => dates.includes(p.date)), usage, made) });
  }
  const totals = summary.totals;
  // Claude and Antigravity report cache reads apart from input; Codex counts them inside it.
  const k = totals.tokens;
  const reused = (k.cacheReadInputTokens || 0) + (k.cachedInputTokens || 0);
  const read = (k.inputTokens || 0) + (k.cacheCreationInputTokens || 0) + (k.cacheCreation1hInputTokens || 0) + (k.cacheReadInputTokens || 0);
  return {
    generatedAt: summary.generatedAt,
    days,
    total: {
      ...measure(prompts, { turns: totals.eventCount, tokens: totals.totalTokens }, commits.total),
      tokensPerTurn: totals.eventCount ? Math.round(totals.totalTokens / totals.eventCount) : null,
      sessions: totals.sessionCount,
      outputTokens: k.outputTokens,
      cacheReusePct: share(reused, read),
      repos: commits.repos,
      listPriceUsd: Math.round(totals.costUsd),
      pricedTokensPct: share(totals.totalTokens - totals.unknownCostTokens, totals.totalTokens),
    },
    tools: (summary.providerTotals || []).filter((p) => p.eventCount).map((p) => {
      const tokens = p.totalTokens == null ? p.tokens.totalTokens : p.totalTokens;
      return { provider: p.provider, prompts: prompts.filter((x) => x.provider === p.provider).length, turns: p.eventCount, tokens, tokensPerTurn: Math.round(tokens / p.eventCount) };
    }),
    models: (summary.modelTotals || []).map((m) => ({ provider: m.provider, model: m.model, tokens: m.totalTokens, sharePct: share(m.totalTokens, totals.totalTokens), listPriceUsd: Math.round(m.costUsd || 0) })),
    weeks,
  };
}

const big = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : String(n));

const TOOL_NAMES = { claude: "Claude Code", codex: "Codex", agy: "Antigravity", pi: "pi" };

function formatReport(report) {
  const t = report.total;
  const pad = (v, w) => String(v == null ? "-" : v).padStart(w);
  const lines = [
    `Last ${report.days} days on this computer`,
    "",
    `  You typed      ${t.prompts.toLocaleString("en-US")} prompts, half of them ${t.medianWords} words or shorter`,
    `  Agents took    ${t.turns.toLocaleString("en-US")} turns in ${t.sessions.toLocaleString("en-US")} sessions (${t.turnsPerPrompt == null ? "-" : t.turnsPerPrompt} turns for each prompt)`,
    `  They used      ${big(t.tokens)} tokens and wrote ${big(t.outputTokens)} of them (${big(t.tokensPerTurn || 0)} tokens for each turn)`,
    `  API list price $${t.listPriceUsd.toLocaleString("en-US")} for the ${t.pricedTokensPct}% of tokens with a published price`,
    `  You committed  ${t.commits.toLocaleString("en-US")} times in ${t.repos} repositories (${t.commitsPer100Prompts == null ? "-" : t.commitsPer100Prompts} for each 100 prompts)`,
    "",
    "  Tool                      Prompts  Turns  Tokens/turn    Tokens",
    ...report.tools.map((x) => `  ${(TOOL_NAMES[x.provider] || x.provider).padEnd(24)}  ${pad(x.prompts, 7)} ${pad(x.turns, 6)} ${pad(big(x.tokensPerTurn), 12)} ${pad(big(x.tokens), 9)}`),
    "",
    "  Week                      Prompts  Turns  Turns/prompt   Tokens  Commits",
  ];
  for (const w of report.weeks) {
    lines.push(`  ${w.from} to ${w.to}  ${pad(w.prompts, 7)} ${pad(w.turns, 6)} ${pad(w.turnsPerPrompt, 13)} ${pad(big(w.tokens), 8)} ${pad(w.commits, 8)}`);
  }
  lines.push("", "  Tokens per turn is mostly how much context each turn carries, so shorter threads bring it down.", "  A commit count says how often work was saved, not what it was worth.");
  return lines.join("\n");
}

function parseArgs(argv) {
  const out = { days: 30, json: false, repos: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--days") out.days = Math.max(1, Number(argv[++i]) || 30);
    else if (argv[i] === "--json") out.json = true;
    else if (argv[i] === "--repo") out.repos.push(String(argv[++i] || ""));
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = buildSummary(await parseAllUsage({ days: args.days }), { days: args.days });
  const sinceMs = Date.parse(summary.generatedAt) - args.days * DAY;
  const prompts = readPrompts(sinceMs);
  const commits = readCommits([...prompts.map((p) => p.folder), ...args.repos], sinceMs);
  const report = buildMonthReport({ summary, prompts, commits, days: args.days });
  console.log(args.json ? JSON.stringify(report, null, 2) : formatReport(report));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

module.exports = { buildMonthReport, formatReport, readCommits, readPrompts };
