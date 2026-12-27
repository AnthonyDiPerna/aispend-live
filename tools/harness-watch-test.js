"use strict";
// The quiet watchdog, on invented logs in a temporary home folder. Nothing real is read or changed.
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const w = require("./harness-watch.js");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "aispend-watch-"));
const env = { CODEX_HOME: path.join(home, "codex") };
const now = Date.now();
const MIN = 60000;
const DAY = 24 * 60 * MIN;
const SECRET = "zebra-secret";

const claudeFile = path.join(home, ".claude", "projects", `H--devland-${SECRET}`, "a.jsonl");
const codexFile = path.join(home, "codex", "sessions", "2026", "12", "26", "rollout-a.jsonl");
const write = (file, rows, flag = "w") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""), { flag });
};
const iso = (ms) => new Date(ms).toISOString();
let serial = 0;
const calls = (at, list, context = 1000) => {
  const id = `msg_${++serial}`;
  return list.map((c) => ({ type: "assistant", timestamp: iso(at), message: { id, usage: { input_tokens: 10, cache_read_input_tokens: context }, content: [{ type: "tool_use", id: c.id, name: c.name || "Bash", input: { command: c.command, run_in_background: c.background } }] } }));
};
const answer = (at, id, text = "ok", more = {}) => ({ type: "user", timestamp: iso(at), ...more, message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: Boolean(more.isError) }] } });
const fresh = (days = 7) => {
  const state = w.newState();
  w.scan(state, { home, env, now, days });
  return state;
};
const total = (state, kind) => Object.values(state.days).reduce((sum, d) => ({ n: sum.n + (d.n[kind] || 0), ms: sum.ms + (d.ms[kind] || 0) }), { n: 0, ms: 0 });

try {
  // Only programs that are really run are sorted; pasted scripts, quoted text and folder names are not.
  const kinds = {
    'cat > a.gd <<\'E\'\nextends godot\nsleep 100\nnpm test\nE\necho done': "otherSlow",
    'git commit -m "npm run build; sleep 90"': "otherSlow",
    "cd /x/godot; sed -n 1,3p make.txt": "otherSlow",
    "for i in 1 2; do grep -q x $O && break; sleep 5; done": "waiting",
    'timeout 580 bash -c "until grep -q x $O; do sleep 5; done"': "waiting",
    "Start-Sleep -Seconds 90; Get-Content x": "waiting",
    "sleep 1; ls": "otherSlow",
    "A=1 B=2 npm run build 2>&1 | tail -3": "longJobs",
    '"C:/Program Files/Python/python.exe" tools/a.py': "longJobs",
    "/c/godot/Godot_v4.7.2-stable_win64_console.exe --headless": "longJobs",
    "timeout 400 sh tools/record.sh": "longJobs",
    "find / -name x": "searches",
    "grep -n x a.txt": "otherSlow",
    "grep -rn x src": "searches",
  };
  for (const [command, kind] of Object.entries(kinds)) assert.equal(w.slowKind(command), kind, command);

  // Failures. A person who stepped in is not a failure.
  assert.deepEqual(w.failureKind("/usr/bin/bash: line 3: jq: command not found", false), { kind: "missingPrograms", word: "jq" });
  assert.equal(w.failureKind("Python was not found; run without arguments to install from the Microsoft Store", true).word, "python");
  assert.equal(w.failureKind("File does not exist.", true).kind, "wrongPaths");
  assert.equal(w.failureKind("The user doesn't want to proceed with this tool use.", true), null);
  assert.equal(w.failureKind("all good", false), null);

  // Three commands sent together, the first takes five minutes: only that one was slow.
  const t = now - DAY;
  write(claudeFile, [
    { type: "user", timestamp: iso(t - 1000), message: { role: "user", content: `please fix ${SECRET}` } },
    ...calls(t, [{ id: "a1", command: `npm test ${SECRET}` }, { id: "a2", command: "npm run lint" }, { id: "a3", command: `cat H:/${SECRET}/x` }], 250000),
    answer(t + 5 * MIN, "a1"),
    answer(t + 5 * MIN + 500, "a2"),
    answer(t + 5 * MIN + 900, "a3", `cat: H:/${SECRET}/x: No such file or directory`, { isError: true }),
    ...calls(t + 6 * MIN, [{ id: "b1", command: "npm test", background: true }]),
    answer(t + 16 * MIN, "b1"),
    ...calls(t + 17 * MIN, [{ id: "c1", command: "npm run deploy" }]),
    answer(t + 27 * MIN, "c1", "ok", { permissionDecision: { decision: "accept", source: "user_temporary" } }),
  ]);
  // A continued session repeats the old lines in a new file.
  fs.copyFileSync(claudeFile, path.join(path.dirname(claudeFile), "b.jsonl"));
  let state = fresh();
  assert.deepEqual(total(state, "longJobs"), { n: 1, ms: 5 * MIN });
  assert.equal(total(state, "wrongPaths").n, 1);
  assert.equal(total(state, "approvals").n, 1);
  let r = w.report(state, { now });
  assert.equal(r.turns, 3);

  // Codex tells the time itself, and its commands sit inside a small program.
  write(codexFile, [
    { timestamp: iso(t), type: "response_item", payload: { type: "custom_tool_call", call_id: "x1", name: "exec", input: 'text(await tools.exec_command({cmd:"npm test \\"a b\\""}))' } },
    { timestamp: iso(t + 10 * MIN), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "x1", output: [{ type: "input_text", text: 'Script completed\nWall time 120 seconds\n{"exit_code":0}' }] } },
    { timestamp: iso(t + 10 * MIN), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: 5 }, last_token_usage: { input_tokens: 300000 } } } },
  ]);
  w.scan(state, { home, env, now });
  assert.deepEqual(total(state, "longJobs"), { n: 2, ms: 7 * MIN });
  assert.equal(w.report(state, { now }).turnsByTool.codex, 1);

  // Reading on from where it stopped, even in the middle of a line, gives the same as reading everything at once.
  const more = `${calls(t + 40 * MIN, [{ id: "d1", command: "sleep 100" }]).map((x) => JSON.stringify(x)).join("\n")}\n${JSON.stringify(answer(t + 42 * MIN, "d1"))}\n`;
  fs.appendFileSync(claudeFile, more.slice(0, 400));
  w.scan(state, { home, env, now });
  fs.appendFileSync(claudeFile, more.slice(400));
  w.scan(state, { home, env, now });
  assert.deepEqual(total(state, "waiting"), { n: 1, ms: 2 * MIN });
  assert.deepEqual(state.days, fresh().days);

  // Asking for more days than were read before starts over instead of leaving a hole.
  write(path.join(path.dirname(claudeFile), "old.jsonl"), [...calls(now - 10 * DAY, [{ id: "o1", command: "sleep 200" }]), answer(now - 10 * DAY + 3 * MIN, "o1")]);
  const wide = fresh(2);
  w.scan(wide, { home, env, now, days: 14 });
  assert.equal(total(wide, "waiting").n, 2);

  // Nothing of what was said, typed or named is kept.
  assert.ok(!JSON.stringify(state).includes(SECRET) && !JSON.stringify(w.report(state, { now })).includes(SECRET));

  // Plenty of waiting: it is reported first, with its share of the time.
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push(...calls(t + i * 4 * MIN, [{ id: `s${i}`, command: "sleep 120" }]), answer(t + i * 4 * MIN + 2 * MIN, `s${i}`, i % 5 ? "ok" : "UnicodeEncodeError: 'charmap' codec can't encode"));
  write(path.join(path.dirname(claudeFile), "c.jsonl"), rows);
  state = fresh();
  r = w.report(state, { now });
  assert.equal(r.found[0].id, "waiting");
  assert.match(r.found[0].detail, /1\.0 hours in all \(\d+% of the working time\)/);
  assert.ok(r.found.some((f) => f.id === "encoding"));
  assert.match(w.print(r), /--apply waiting/);

  // --apply adds one line to the instructions of both tools, once; --undo gives the old text back.
  const instructions = path.join(home, ".claude", "CLAUDE.md");
  const mine = "# My rules\r\n\r\nBe brief.\r\n";
  fs.writeFileSync(instructions, mine);
  w.apply(state, "waiting", { home, env, now });
  w.apply(state, "searches", { home, env, now });
  w.apply(state, "waiting", { home, env, now });
  const text = fs.readFileSync(instructions, "utf8");
  assert.ok(text.startsWith(mine));
  assert.equal(text.split("<!-- waiting -->").length, 2);
  assert.equal(fs.readFileSync(path.join(env.CODEX_HOME, "AGENTS.md"), "utf8").split("<!-- waiting -->").length, 2);
  w.apply(state, "waiting", { home, env, now, undo: true });
  assert.ok(!fs.readFileSync(instructions, "utf8").includes("<!-- waiting -->"));
  w.apply(state, "searches", { home, env, now, undo: true });
  assert.equal(fs.readFileSync(instructions, "utf8"), mine);

  const settings = path.join(home, ".claude", "settings.json");
  fs.writeFileSync(settings, '{\n  "model": "opus"\n}\n');
  const [changed] = w.apply(state, "encoding", { home, env, now });
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), { model: "opus", env: { PYTHONUTF8: "1" } });
  assert.equal(fs.readFileSync(changed.kept, "utf8"), '{\n  "model": "opus"\n}\n');
  w.apply(state, "encoding", { home, env, now, undo: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), { model: "opus" });
  assert.throws(() => w.apply(state, "long-talks", { home, env, now }), /habit/);
  assert.throws(() => w.apply(state, "nonsense", { home, env, now }), /Known/);

  // A change is followed by a comparison per hour of work, and no longer proposed. What was waved away stays away.
  w.mark(state, "waiting", "did", { now });
  w.mark(state, "encoding", "dismiss", { now });
  r = w.report(state, { now });
  assert.ok(!r.found.some((f) => ["waiting", "encoding"].includes(f.id)));
  assert.equal(r.followed[0].change, null, "too early on the first day");
  const later = now + 4 * DAY;
  const rest = [];
  for (let i = 0; i < 40; i++) rest.push(...calls(later + i * 2 * MIN, [{ id: `n${i}`, command: i ? "ls" : "sleep 120" }]), answer(later + i * 2 * MIN + (i ? 1000 : 2 * MIN), `n${i}`));
  write(path.join(path.dirname(claudeFile), "d.jsonl"), rest);
  w.scan(state, { home, env, now: later + 2 * 60 * MIN });
  r = w.report(state, { now: later + 2 * 60 * MIN });
  assert.ok(r.followed[0].change < -0.5, `less than before: ${r.followed[0].change}`);

  // Live: silent unless somebody has to act, never twice in an hour, never more than three an hour.
  const quiet = { name: "Codex", inARow: 0, open: { a: { at: now - 3 * MIN, slow: "longJobs" }, b: { at: now - 2 * MIN, asks: true }, c: { at: now - 300 * MIN, slow: "" } } };
  assert.deepEqual(w.urgent({ sessions: [quiet], freeGb: 50, now }), []);
  const loud = { name: "Claude Code (x)", inARow: 6, open: { a: { at: now - 30 * MIN, slow: "otherSlow" }, b: { at: now - 9 * MIN, asks: true } } };
  assert.deepEqual(w.urgent({ sessions: [loud], freeGb: 2, now }).map((u) => u.key.split(":")[0]).sort(), ["ask", "disk", "fail", "run"]);
  const manners = new w.Manners();
  assert.deepEqual(["a", "a", "b", "c", "d"].map((key) => manners.allow(key, now)), [true, false, true, true, false]);
  assert.equal(manners.allow("a", now + 61 * MIN), true);

  // It stays on this computer.
  assert.ok(!/\bfetch\(|require\("(node:)?(http|https|net|dgram|child_process)"\)/.test(fs.readFileSync(path.join(__dirname, "harness-watch.js"), "utf8")));
  console.log("Harness watch: sorting, shared time, repeats, reading on, privacy, apply and undo, before and after, live manners passed");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
