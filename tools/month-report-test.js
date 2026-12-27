"use strict";

const assert = require("assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { localDateKey } = require("./ai-spend-dashboard-server.js");
const { buildMonthReport, formatReport, readCommits, readPrompts } = require("./month-report.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "month-report-"));
try {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const repo = path.join(root, "repo");
  const lines = (file, rows) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  };
  lines(path.join(root, ".claude", "history.jsonl"), [
    { display: "SECRET make sure it works on a phone", timestamp: now - DAY, sessionId: "a", project: repo },
    { display: "SECRET the door is still broken", timestamp: now - 2 * DAY, sessionId: "a", project: repo },
    { display: "/clear", timestamp: now - DAY, sessionId: "a", project: repo },
    { display: "SECRET too old", timestamp: now - 90 * DAY, sessionId: "a", project: repo },
    "not json",
  ]);
  const codexRow = { text: "SECRET go ahead", ts: Math.floor(now / 1000) - 60, session_id: "b" };
  lines(path.join(root, ".codex", "history.jsonl"), [codexRow]);
  lines(path.join(root, "moved-codex", "history.jsonl"), [codexRow, { ...codexRow, ts: codexRow.ts + 5 }]);

  const prompts = readPrompts(now - 14 * DAY, { home: root, codexHome: path.join(root, "moved-codex") });
  assert.equal(prompts.length, 4, "commands, old rows, bad lines and copies in a moved Codex folder are left out");

  fs.mkdirSync(path.join(repo, "sub"), { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
  git("init");
  for (const name of ["one", "two"]) {
    fs.writeFileSync(path.join(repo, name), name);
    git("add", name);
    git("commit", "-m", name);
  }
  const commits = readCommits([repo, path.join(repo, "sub"), path.join(root, "gone"), root, ""], now - 14 * DAY);
  assert.equal(commits.total, 2, "a repository is counted once, however many of its folders were used");
  assert.equal(commits.repos, 1);

  const summary = {
    generatedAt: new Date(now).toISOString(),
    totals: { eventCount: 200, totalTokens: 1000, sessionCount: 3, unknownCostTokens: 100, costUsd: 12.4, tokens: { outputTokens: 10 } },
    providerTotals: [{ provider: "codex", eventCount: 150, totalTokens: 800 }, { provider: "claude", eventCount: 50, tokens: { totalTokens: 200 } }, { provider: "pi", eventCount: 0, totalTokens: 0 }],
    modelTotals: [{ provider: "codex", model: "m", totalTokens: 1000, costUsd: 12.4 }],
    daily: [
      { date: localDateKey(now), provider: "codex", eventCount: 150, totalTokens: 800 },
      { date: localDateKey(now - 10 * DAY), provider: "claude", eventCount: 50, totalTokens: 200 },
    ],
  };
  const report = buildMonthReport({ summary, prompts, commits, days: 14 });
  assert.equal(report.total.turnsPerPrompt, 50);
  assert.equal(report.total.commitsPer100Prompts, 50);
  assert.equal(report.total.pricedTokensPct, 90);
  assert.equal(report.total.tokensPerTurn, 5);
  assert.deepEqual(report.tools.map((t) => [t.provider, t.turns, t.tokensPerTurn]), [["codex", 150, 5], ["claude", 50, 4]], "a tool that was not used gets no row");
  assert.equal(report.tools.reduce((n, t) => n + t.prompts, 0), prompts.length);
  assert.equal(report.weeks.length, 2);
  assert.equal(report.weeks[0].turns, 50);
  assert.equal(report.weeks[0].turnsPerPrompt, null, "a week without prompts has no ratio");
  assert.equal(report.weeks[1].turns, 150);
  assert.equal(report.weeks[1].prompts, 4);
  assert.equal(report.weeks[1].commits, 2);
  for (const text of [JSON.stringify(report), JSON.stringify(prompts), formatReport(report)]) assert(!text.includes("SECRET"), "prompt text never leaves the reader");
  assert.match(formatReport(report), /50 turns for each prompt/);
  console.log("Month report tests passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
