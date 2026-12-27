"use strict";

// The quiet watchdog. Reads the logs that Claude Code and Codex already write, finds what cost time or tokens over and over,
// and says which one change to the setup would stop it. It never sits between you and an agent: no hooks, no proxy, no
// controller, no model calls, no network.
//
//   npm run watch                      the three things worth changing, from the last 7 days
//   npm run watch -- --all             everything it found
//   npm run watch -- --days 14 --json
//   npm run watch -- --apply <id>      make the suggested change (a copy of the old file is kept); --undo <id> takes it back
//   npm run watch -- --did <id>        "I changed that myself": from now on it compares before and after
//   npm run watch -- --dismiss <id>    never mention this again
//   npm run watch -- --live            stay open and speak up only when somebody has to do something
//
// What is kept between runs (~/.aispend-live/watch/state.json) are numbers per day. Command lines, paths, prompts and answers
// are looked at to sort them and then forgotten; the only words kept are names of programs that were not found.

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DAY = 24 * 60 * 60 * 1000;
const STATE_VERSION = 1;
const KEEP_DAYS = 60;
const SLOW_SECONDS = 60;
const BIG_CONTEXT = 200000; // tokens read again on every single turn
const BIG_OUTPUT = 30000; // characters of text from one tool call
const IDLE_GAP = 5 * 60 * 1000; // a longer silence is not working time

// ---- sorting -------------------------------------------------------------------------------------------------------

const LONG_PROGRAM = /^(pytest|jest|vitest|cargo|gradlew?|mvn|dotnet|cmake|make|ninja|tsc|webpack|jekyll|bundle|godot[\w.-]*|unity|xcodebuild|docker|ffmpeg|blender|npx)$/i;
const PACKAGE_JOB = /^(npm|yarn|pnpm|bun)\s+(run|t|test|ci|i|install|build)\b|^go\s+(test|build)\b/i;
const RUNS_SCRIPT = /^(node|python[\d.]*|py)\b|^(bash|sh|pwsh|powershell)\s+(?:-\w+\s+)*[^\s-]\S*\.(sh|ps1)\b/i;
const SEARCH = /^(find|rg|fd|du|tree)\b|^grep\s+(-\w+\s+)*-\w*[rR]|^ls\s+(-\w+\s+)*-\w*R|^Get-ChildItem\b.*-Recurse/i;
const PAUSE = /^(?:sleep|Start-Sleep)\s+(?:-\w+\s+)?(\d+)?/i;

/** The commands that are really run, one per entry: no pasted scripts, no quoted text, no variable settings in front. */
function steps(command) {
  return String(command || "")
    .slice(0, 200000)
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|$)|$)/g, "$3\n")
    .replace(/@'\r?\n[\s\S]*?\n'@|@"\r?\n[\s\S]*?\n"@/g, " ")
    .replace(/(\s-l?c\s+)(["'])([\s\S]*?)\2/g, "$1; $3 ;") // bash -c "..." does run its text
    .replace(/"([\w:./\\~$ -]*[\\/][\w. -]+)"/g, (all, file) => file.replace(/ /g, "_")) // a quoted path stays a path
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
    .split(/[;\n|&]+|\$\(|`/)
    .map((step) => step.trim().replace(/^(?:(?:do|then|else|time|nohup|exec|command|!|\(|\{|timeout\s+(?:-\w+\s+)*\S+|[A-Za-z_]\w*=\S*)(?:\s+|$))+/, ""))
    .map((step) => step.replace(/^[^\s]*[\\/](?=[^\s\\/]+(\s|$))/, "").replace(/^([\w.-]+?)\.(exe|cmd|bat)\b/i, "$1"))
    .filter(Boolean);
}

/** Why a command may have taken long. Only looked at for commands that did. */
function slowKind(command) {
  const all = steps(command);
  if (all.some((step) => PAUSE.test(step) && Number((PAUSE.exec(step) || [])[1] || 5) >= 5)) return "waiting";
  if (all.some((step) => LONG_PROGRAM.test(step.split(/\s/)[0]) || PACKAGE_JOB.test(step) || RUNS_SCRIPT.test(step) || /\.(sh|ps1)$/i.test(step.split(/\s/)[0]))) return "longJobs";
  if (all.some((step) => SEARCH.test(step))) return "searches";
  return "otherSlow";
}

const NOT_FOUND_PATH = /No such file or directory|File does not exist|cannot find the (path|file)|Cannot find path|ENOENT|FileNotFoundError/i;
const NOT_FOUND_PROGRAM = /(?:^|\n|: )(?:line \d+: )?([\w.-]{1,24}): command not found|'?([\w.-]{1,24})'? is not recognized as|The term '([\w.-]{1,24})' is not recognized|(Python) was not found; run without arguments/i;
const ENCODING = /UnicodeEncodeError|'charmap' codec|UnicodeDecodeError/;

/** Sorts a failed or suspicious tool result. Returns null for a result that is simply an answer. */
function failureKind(text, isError) {
  const head = String(text || "").slice(0, 6000);
  const program = NOT_FOUND_PROGRAM.exec(head);
  if (program) return { kind: "missingPrograms", word: (program[1] || program[2] || program[3] || program[4]).toLowerCase() };
  if (ENCODING.test(head)) return { kind: "encoding" };
  if (isError && /message for you came first|doesn't want to proceed|interrupted by user/i.test(head)) return null; // a person stepped in
  if (NOT_FOUND_PATH.test(head) && (isError || head.length < 2000)) return { kind: "wrongPaths" };
  if (isError) return { kind: "otherFailures" };
  return null;
}

function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("\n");
}

// ---- adapters: one log line in, simple events out --------------------------------------------------------------------
// call {id, shell, command, background, asks} | result {id, text, isError, seconds?, approved?} | turn {id, context} | compact

function claudeEvents(record) {
  const out = [];
  if (record.type === "system" && record.subtype === "compact_boundary") out.push({ type: "compact" });
  const message = record.message;
  if (!message) return out;
  if (record.type === "assistant") {
    const usage = message.usage;
    if (usage && message.id) out.push({ type: "turn", id: message.id, context: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) });
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part.type !== "tool_use") continue;
      const input = part.input || {};
      out.push({ type: "call", id: part.id, shell: /^(Bash|PowerShell)$/.test(part.name), command: input.command, background: Boolean(input.run_in_background), asks: part.name === "AskUserQuestion" });
    }
  } else if (record.type === "user" && Array.isArray(message.content)) {
    for (const part of message.content) if (part.type === "tool_result") out.push({ type: "result", id: part.tool_use_id, text: resultText(part.content), isError: Boolean(part.is_error), approved: /^user/.test((record.permissionDecision || {}).source || "") });
  }
  return out;
}

function codexEvents(record) {
  const p = record.payload || {};
  if (record.type === "compacted") return [{ type: "compact" }];
  if (record.type === "event_msg" && p.type === "token_count") {
    const last = p.info && p.info.last_token_usage;
    return last ? [{ type: "turn", id: `${p.info.total_token_usage && p.info.total_token_usage.total_tokens}`, context: last.input_tokens || 0 }] : [];
  }
  if (record.type !== "response_item") return [];
  if (p.type === "custom_tool_call" || p.type === "function_call") {
    const input = String(p.input || p.arguments || "");
    const commands = [...input.matchAll(/["']?\b(?:cmd|command)["']?\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\n/g, "\n").replace(/\\(.)/g, "$1"));
    return [{ type: "call", id: p.call_id, shell: /exec|shell/.test(p.name || ""), command: commands.join("\n"), background: false }];
  }
  if (p.type === "custom_tool_call_output" || p.type === "function_call_output") {
    const text = resultText(p.output);
    const wall = /Wall time:? ([\d.]+) seconds/.exec(text);
    const exit = /"exit_code":\s*(\d+)|exited with code (\d+)/.exec(text);
    return [{ type: "result", id: p.call_id, text, isError: Boolean(exit && Number(exit[1] || exit[2]) !== 0), seconds: wall ? Number(wall[1]) : undefined }];
  }
  return [];
}

function sources(home = os.homedir(), env = process.env) {
  const codex = env.CODEX_HOME || path.join(home, ".codex");
  return [
    { tool: "claude", root: path.join(home, ".claude", "projects"), events: claudeEvents },
    { tool: "codex", root: path.join(codex, "sessions"), events: codexEvents },
  ];
}

function listLogs(root, sinceMs) {
  const files = [];
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 6) visit(file, depth + 1);
      } else if (entry.name.endsWith(".jsonl")) {
        try {
          const stat = fs.statSync(file);
          if (stat.mtimeMs >= sinceMs) files.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {}
      }
    }
  };
  visit(root, 0);
  return files;
}

// ---- counting --------------------------------------------------------------------------------------------------------

const shortId = (text) => crypto.createHash("sha1").update(String(text)).digest("base64").slice(0, 8);
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function emptyDay() {
  return { activeMs: 0, turns: 0, context: 0, bigTurns: 0, bigContext: 0, compactions: 0, n: {}, ms: {}, words: {} };
}

function add(day, kind, count, ms = 0, word) {
  day.n[kind] = (day.n[kind] || 0) + count;
  if (ms) day.ms[kind] = (day.ms[kind] || 0) + ms;
  if (word) day.words[word] = (day.words[word] || 0) + count;
}

/** Follows one log file. `carry` is what has to survive until the next look: calls without an answer, and where time was last. */
class Follower {
  constructor(state, tool, carry = {}) {
    this.state = state;
    this.tool = tool;
    this.open = carry.open || {};
    this.last = carry.last || 0;
    this.spent = carry.spent || 0;
  }

  day(ms) {
    const key = `${dayOf(ms)}|${this.tool}`;
    return (this.state.days[key] ||= emptyDay());
  }

  event(e, at) {
    const day = this.day(at);
    if (this.last && at > this.last && at - this.last < IDLE_GAP) day.activeMs += at - this.last;
    if (at > this.last) this.last = at;
    if (e.type === "compact") day.compactions += 1;
    if (e.type === "turn") {
      if (!this.fresh(e.id, at)) return;
      day.turns += 1;
      day.context += e.context;
      if (e.context > BIG_CONTEXT) {
        day.bigTurns += 1;
        day.bigContext += e.context - BIG_CONTEXT;
      }
    }
    if (e.type === "call") {
      this.open[e.id] = { at, slow: e.shell && !e.background ? slowKind(e.command) : "", asks: e.asks || undefined };
      this.spent = Math.max(this.spent, at);
    }
    if (e.type === "result") {
      const call = this.open[e.id];
      delete this.open[e.id];
      if (!call || !this.fresh(e.id, at)) return;
      // Several calls sent together run one after another, or side by side. Either way every stretch of time is given to one
      // call only: the first to answer after it. Otherwise a quick command behind a slow one would look slow as well.
      const from = Math.max(call.at, this.spent, e.seconds === undefined ? 0 : at - e.seconds * 1000);
      const ms = Math.max(0, at - from);
      this.spent = Math.max(this.spent, at);
      if (ms >= IDLE_GAP && !call.asks) day.activeMs += ms; // the clock above took this for a silence
      if (e.approved) add(day, "approvals", 1); // the time went into waiting for a person, not into the command
      else if (call.slow && ms >= SLOW_SECONDS * 1000) add(day, call.slow, 1, ms);
      if (call.asks) add(day, "questions", 1, at - call.at);
      const failure = failureKind(e.text, e.isError);
      if (failure) {
        add(day, failure.kind, 1, 0, failure.word);
      } else if (e.text.length > BIG_OUTPUT) add(day, "bigOutputs", 1, 0);
      if (e.text.length > BIG_OUTPUT) day.outputTokens = (day.outputTokens || 0) + Math.round(e.text.length / 4);
    }
  }

  /** Copied and continued sessions repeat old lines in a new file. Every id counts once. */
  fresh(id, at) {
    const key = shortId(`${this.tool}:${id}`);
    if (this.state.seenSet.has(key)) return false;
    this.state.seenSet.add(key);
    (this.state.seen[dayOf(at)] ||= []).push(key);
    return true;
  }

  carry() {
    const keep = Object.entries(this.open).filter(([, call]) => this.last - call.at < DAY).slice(-40);
    return { open: Object.fromEntries(keep), last: this.last, spent: this.spent };
  }
}

/** Reads the part of a file that is new since `offset`, line by line, without holding the file in memory. */
function readNew(file, offset, onLine) {
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
    let parts = [];
    let position = offset;
    let done = offset;
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (!n) break;
      let start = 0;
      for (;;) {
        const end = chunk.subarray(0, n).indexOf(10, start);
        if (end < 0) break;
        const tail = chunk.subarray(start, end);
        onLine(parts.length ? Buffer.concat([...parts, tail]) : tail);
        parts = [];
        start = end + 1;
        done = position + start;
      }
      if (start < n) parts.push(Buffer.from(chunk.subarray(start, n)));
      position += n;
    }
    return done; // an unfinished last line is read again next time
  } finally {
    fs.closeSync(fd);
  }
}

const WORTH = [Buffer.from('"tool_use"'), Buffer.from('"tool_result"'), Buffer.from('"usage"'), Buffer.from("compact"), Buffer.from("tool_call"), Buffer.from("function_call"), Buffer.from('"token_count"')];
const HUGE = 400000; // mostly a picture in base64: only its frame matters

function parseLine(line) {
  if (line.length < 20) return null;
  const head = line.length > HUGE ? line.subarray(0, 4000) : line;
  if (!WORTH.some((word) => head.includes(word)) && line.length <= HUGE) return null;
  if (line.length > HUGE) {
    const text = head.toString("utf8") + line.subarray(-3000).toString("utf8");
    const id = /"tool_use_id":"([^"]+)"/.exec(text);
    const at = /"timestamp":"([^"]+)"/.exec(text);
    if (id && at) return { type: "user", timestamp: at[1], message: { content: [{ type: "tool_result", tool_use_id: id[1], content: "" }] } };
  }
  try {
    return JSON.parse(line.toString("utf8"));
  } catch {
    return null;
  }
}

function scan(state, { home, env, now = Date.now(), days = 7, onProgress } = {}) {
  const sinceMs = now - days * DAY;
  // Asked for more days than were ever read: start over, or the older days would silently be missing.
  if (state.since && sinceMs < state.since - DAY) Object.assign(state, { files: {}, days: {}, seen: {}, since: 0 });
  state.seenSet = new Set(Object.values(state.seen).flat());
  const logs = sources(home, env).flatMap((source) => listLogs(source.root, sinceMs).map((log) => ({ ...log, source })));
  const todo = logs.filter((log) => {
    const known = state.files[shortId(log.file)];
    return !known || known.offset < log.size;
  });
  const total = todo.reduce((sum, log) => sum + log.size - ((state.files[shortId(log.file)] || {}).offset || 0), 0);
  let read = 0;
  for (const log of todo) {
    const key = shortId(log.file);
    const known = state.files[key] && state.files[key].offset <= log.size ? state.files[key] : { offset: 0 };
    const follower = new Follower(state, log.source.tool, known.carry);
    const offset = readNew(log.file, known.offset, (line) => {
      const record = parseLine(line);
      const at = record && Date.parse(record.timestamp || 0);
      if (!(at >= sinceMs - DAY) || at > now + DAY) return;
      for (const event of log.source.events(record)) follower.event(event, at);
    });
    state.files[key] = { offset, at: log.mtimeMs, carry: follower.carry() };
    read += log.size - known.offset;
    if (onProgress) onProgress(read, total);
  }
  const oldest = dayOf(now - KEEP_DAYS * DAY);
  for (const day of Object.keys(state.days)) if (day < oldest) delete state.days[day];
  const oldestSeen = dayOf(now - 15 * DAY);
  for (const day of Object.keys(state.seen)) if (day < oldestSeen) delete state.seen[day];
  for (const [key, file] of Object.entries(state.files)) if (now - file.at > KEEP_DAYS * DAY) delete state.files[key];
  delete state.seenSet;
  state.since = Math.min(state.since || sinceMs, sinceMs);
  return { files: logs.length, bytes: read };
}

function sum(state, from, to) {
  const total = { ...emptyDay(), outputTokens: 0, days: new Set(), tools: {} };
  for (const [key, day] of Object.entries(state.days)) {
    const [date, tool] = key.split("|");
    if (date < dayOf(from) || date > dayOf(to)) continue;
    total.days.add(date);
    total.tools[tool] = (total.tools[tool] || 0) + day.turns;
    for (const field of ["activeMs", "turns", "context", "bigTurns", "bigContext", "compactions"]) total[field] += day[field];
    total.outputTokens += day.outputTokens || 0;
    for (const group of ["n", "ms", "words"]) for (const [name, value] of Object.entries(day[group])) total[group][name] = (total[group][name] || 0) + value;
  }
  total.days = total.days.size;
  return total;
}

// ---- advice ------------------------------------------------------------------------------------------------------------
// Every entry: what is measured, when it is worth a word, and the one change that helps. `change` is what --apply does.

const OTHER_NAME = { python: ["py", "python3"], python3: ["py", "python"], pip: ["pip3"], pip3: ["pip"], node: ["bun"], grep: ["rg"], pkill: ["taskkill"] };

/** Does calling this name start a program? The first match on the search path decides: on Windows that can be the "python" that only opens the Store. */
function onPath(name, env = process.env) {
  const ends = process.platform === "win32" ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  const there = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false })); // existsSync does not see the Store's placeholders
  for (const dir of String(env.PATH || env.Path || "").split(path.delimiter)) {
    if (dir && ends.some((end) => there(path.join(dir, name + end)))) return !(/WindowsApps/i.test(dir) && /^python/i.test(name));
  }
  return false;
}
const insteadOf = (name) => (OTHER_NAME[name] || []).find((other) => onPath(other));

const ADVICE = [
  {
    id: "waiting",
    title: "Agents wait by sleeping",
    measure: (t) => ({ n: t.n.waiting || 0, ms: t.ms.waiting || 0 }),
    worth: (m) => m.ms > 20 * 60000,
    say: (m, t) => `${m.n} commands sat in "sleep" or a waiting loop for over a minute, ${hours(m.ms)} in all${ofWork(m, t)}. Nothing else happens in a session meanwhile.`,
    change: { file: "instructions", text: "Don't wait with `sleep` or a polling loop in the foreground. Start long work in the background and go on with something else; the tool reports when it is done." },
  },
  {
    id: "long-jobs",
    title: "Builds, tests and scripts hold the session up",
    measure: (t) => ({ n: t.n.longJobs || 0, ms: t.ms.longJobs || 0 }),
    worth: (m) => m.ms > 30 * 60000,
    say: (m, t) => `${m.n} builds, test runs or other scripts took over a minute in the foreground, ${hours(m.ms)} in all${ofWork(m, t)}.`,
    change: { file: "instructions", text: "Run builds, test suites and other scripts that take over a minute in the background, and split independent parts so they run side by side." },
  },
  {
    id: "searches",
    title: "Searches cover too much",
    measure: (t) => ({ n: t.n.searches || 0, ms: t.ms.searches || 0 }),
    worth: (m) => m.ms > 15 * 60000,
    say: (m, t) => `${m.n} file searches took over a minute each, ${hours(m.ms)} in all${ofWork(m, t)}.`,
    change: { file: "instructions", text: "Search in the smallest folder that can hold the answer, and leave out build output, caches and node_modules." },
  },
  {
    id: "missing-programs",
    title: "Agents call programs this computer does not have",
    measure: (t) => {
      // One slip is a typing mistake. And what has been installed since is no longer missing.
      const words = Object.entries(t.words).filter(([word, n]) => n >= 3 && word.length > 1 && !onPath(word)).sort((a, b) => b[1] - a[1]).slice(0, 4);
      return { n: words.reduce((all, [, n]) => all + n, 0), ms: 0, words };
    },
    worth: (m) => m.n >= 5,
    say: (m, t) => `${m.n} calls went to a program that is not there: ${m.words.map(([word, n]) => `${word} (${n})`).join(", ")}.`,
    change: {
      file: "instructions",
      text: (m) => `Not installed on this computer: ${m.words.map(([word]) => `\`${word}\`${insteadOf(word) ? ` (use \`${insteadOf(word)}\`)` : ""}`).join(", ")}.`,
    },
  },
  {
    id: "encoding",
    title: "Python stumbles over special characters",
    measure: (t) => ({ n: t.n.encoding || 0, ms: 0 }),
    worth: (m) => m.n >= 3,
    say: (m, t) => `${m.n} commands failed or printed an error because of characters outside the old Windows alphabet.`,
    change: { file: "settings", env: ["PYTHONUTF8", "1"] },
  },
  {
    id: "wrong-paths",
    title: "Agents guess where files are",
    measure: (t) => ({ n: t.n.wrongPaths || 0, ms: 0, share: t.turns ? (t.n.wrongPaths || 0) / t.turns : 0 }),
    worth: (m) => m.n >= 40,
    say: (m, t) => `${m.n} reads or commands named a file or folder that does not exist.`,
    change: { file: "instructions", text: "The shell's working folder can change between calls. Use absolute paths, and list a folder before naming files in it." },
  },
  {
    id: "long-talks",
    title: "Conversations grow too long",
    measure: (t) => ({ n: t.bigTurns, ms: 0, share: t.turns ? t.bigTurns / t.turns : 0, tokens: t.bigContext, of: t.context }),
    worth: (m) => m.share > 0.25 && m.n > 200,
    say: (m, t) => `${percent(m.share)} of all turns read more than ${tokens(BIG_CONTEXT)} tokens of earlier conversation again. What lies above that line is ${percent(m.of ? m.tokens / m.of : 0)} of everything that was read.`,
    habit: "Start a new session for a new topic, and let the agent write what it must remember into a file first.",
  },
  {
    id: "big-outputs",
    title: "Commands print too much into the conversation",
    measure: (t) => ({ n: t.n.bigOutputs || 0, ms: 0, tokens: t.outputTokens }),
    worth: (m) => m.n >= 20,
    say: (m, t) => `${m.n} results were longer than ${BIG_OUTPUT.toLocaleString("en-US")} characters, about ${tokens(m.tokens)} tokens, and each stays in the conversation from then on.`,
    change: { file: "instructions", text: "Send long output to a file and show only the lines that matter." },
  },
  {
    id: "approvals",
    title: "You are asked for permission again and again",
    measure: (t) => ({ n: t.n.approvals || 0, ms: 0 }),
    worth: (m) => m.n >= 20,
    say: (m, t) => `${m.n} commands waited until you allowed them.`,
    habit: "Type /fewer-permission-prompts in Claude Code: it looks for harmless commands you keep allowing and proposes a list to allow for good.",
  },
  {
    id: "questions",
    title: "Agents stood waiting for an answer from you",
    measure: (t) => ({ n: t.n.questions || 0, ms: t.ms.questions || 0 }),
    worth: (m) => m.ms > 60 * 60000,
    say: (m, t) => `${m.n} questions waited ${hours(m.ms)} in all.`,
    habit: "Keep `npm run watch -- --live` open: it tells you when a session needs an answer.",
  },
];

const hours = (ms) => (ms >= 3600000 ? `${(ms / 3600000).toFixed(1)} hours` : `${Math.round(ms / 60000)} minutes`);
const ofWork = (m, t) => (t.activeMs > 3600000 ? ` (${percent(m.ms / t.activeMs)} of the working time)` : "");
const percent = (share) => (share > 0 && share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`);
const tokens = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
const changeText = (advice, measured) => {
  if (!advice.change) return "";
  if (advice.change.env) return `${advice.change.env[0]}=${advice.change.env[1]}`;
  return typeof advice.change.text === "function" ? advice.change.text(measured) : advice.change.text;
};

/** How much of it there is per hour of work, so a quiet week does not look like a success. */
function rate(measured, total, id) {
  if (id === "long-talks") return measured.share;
  const worked = total.activeMs / 3600000;
  if (worked < 1) return null;
  return (measured.ms ? measured.ms / 60000 : measured.n) / worked;
}

function report(state, { now = Date.now(), days = 7 } = {}) {
  const from = now - (days - 1) * DAY;
  const total = sum(state, from, now);
  const found = [];
  const followed = [];
  for (const advice of ADVICE) {
    const note = state.advice[advice.id] || {};
    const measured = advice.measure(total);
    if (note.did) {
      const after = sum(state, Math.max(note.did + DAY, from), now); // the day of the change itself counts for neither side
      const rateAfter = note.did + DAY <= now ? rate(advice.measure(after), after, advice.id) : null;
      followed.push({ id: advice.id, title: advice.title, since: note.did, before: note.before, after: rateAfter, change: rateAfter === null || !note.before ? null : rateAfter / note.before - 1 });
      continue;
    }
    if (note.dismissed || !advice.worth(measured)) continue;
    found.push({ id: advice.id, title: advice.title, detail: advice.say(measured, total), ms: measured.ms || 0, n: measured.n, change: changeText(advice, measured), where: advice.change ? advice.change.file : "habit", habit: advice.habit || "" });
  }
  // Measured time first; what can only be counted comes after it.
  found.sort((a, b) => b.ms - a.ms || b.n - a.n);
  return { days, daysWithWork: total.days, workedMs: total.activeMs, turns: total.turns, turnsByTool: total.tools, compactions: total.compactions, found, followed };
}

// ---- making the change ---------------------------------------------------------------------------------------------------

const START = "<!-- aispend watch: start -->";
const END = "<!-- aispend watch: end -->";

function targets(home = os.homedir(), env = process.env) {
  return { claudeInstructions: path.join(home, ".claude", "CLAUDE.md"), codexInstructions: path.join(env.CODEX_HOME || path.join(home, ".codex"), "AGENTS.md"), settings: path.join(home, ".claude", "settings.json") };
}

function save(file, text, now) {
  let kept = "";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    kept = `${file}.before-aispend-${now}`;
    fs.copyFileSync(file, kept);
  }
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
  return kept;
}

function withLine(text, id, line) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const mark = `<!-- ${id} -->`;
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  let lines = start >= 0 && end > start ? text.slice(start + START.length, end).split(/\r?\n/).filter((l) => l.trim() && !l.includes(mark)) : [];
  if (line) lines = [...lines, `- ${line} ${mark}`];
  const block = lines.length ? [START, ...lines, END].join(eol) : "";
  if (start >= 0 && end > start) {
    const rest = text.slice(0, start) + block + text.slice(end + END.length);
    return block ? rest : rest.replace(/(\r?\n){2,}$/, eol);
  }
  if (!block) return text;
  return `${text}${text && !text.endsWith("\n") ? eol : ""}${text ? eol : ""}${block}${eol}`;
}

/** Only ever called because somebody typed --apply or --undo. */
function apply(state, id, { home, env, now = Date.now(), undo = false, days = 7 } = {}) {
  const advice = ADVICE.find((a) => a.id === id);
  if (!advice) throw new Error(`There is no advice called "${id}". Known: ${ADVICE.map((a) => a.id).join(", ")}`);
  if (!advice.change) throw new Error(`"${advice.title}" is a habit, not a setting: ${advice.habit}`);
  const to = targets(home, env);
  const total = sum(state, now - (days - 1) * DAY, now);
  const measured = advice.measure(total);
  const files = [];
  if (advice.change.env) {
    const text = fs.existsSync(to.settings) ? fs.readFileSync(to.settings, "utf8") : "{}\n";
    const settings = JSON.parse(text);
    const [name, value] = advice.change.env;
    if (undo) {
      if (settings.env) delete settings.env[name];
      if (settings.env && !Object.keys(settings.env).length) delete settings.env;
    } else settings.env = { ...settings.env, [name]: value };
    files.push({ file: to.settings, kept: save(to.settings, `${JSON.stringify(settings, null, 2)}\n`, now) });
  } else {
    // Codex only gets the line if its folder is there.
    for (const file of [to.claudeInstructions, to.codexInstructions]) {
      if (!fs.existsSync(path.dirname(file))) continue;
      const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const next = withLine(text, id, undo ? "" : changeText(advice, measured));
      if (next !== text) files.push({ file, kept: save(file, next, now) });
    }
  }
  if (undo) delete state.advice[id];
  else state.advice[id] = { did: now, before: rate(measured, total, id) };
  return files;
}

function mark(state, id, how, { now = Date.now(), days = 7 } = {}) {
  const advice = ADVICE.find((a) => a.id === id);
  if (!advice) throw new Error(`There is no advice called "${id}". Known: ${ADVICE.map((a) => a.id).join(", ")}`);
  const total = sum(state, now - (days - 1) * DAY, now);
  state.advice[id] = how === "did" ? { did: now, before: rate(advice.measure(total), total, id) } : { dismissed: now };
}

// ---- live: speak only when somebody has to do something --------------------------------------------------------------------

const LIVE = { everyMs: 30000, askMinutes: 5, runMinutes: 20, sameFailures: 5, freeGb: 5, perHour: 3, againMs: 60 * 60 * 1000 };

/** What is worth interrupting a person for, right now. `sessions` are Followers with a name; pure, so it can be tested. */
function urgent({ sessions, freeGb, now, limits = LIVE }) {
  const out = [];
  for (const s of sessions) {
    for (const call of Object.values(s.open)) {
      const minutes = (now - call.at) / 60000;
      if (call.asks && minutes >= limits.askMinutes) out.push({ key: `ask:${s.name}`, text: `${s.name} has been waiting ${Math.round(minutes)} minutes for your answer.` });
      else if (call.slow && minutes >= limits.runMinutes) out.push({ key: `run:${s.name}`, text: `${s.name}: one command has been running for ${Math.round(minutes)} minutes, or is waiting for your permission.` });
    }
    if (s.inARow >= limits.sameFailures) out.push({ key: `fail:${s.name}`, text: `${s.name}: ${s.inARow} commands in a row have failed.` });
  }
  if (freeGb !== null && freeGb < limits.freeGb) out.push({ key: "disk", text: `Only ${freeGb.toFixed(1)} GB left on the disk that holds the agents' logs.` });
  return out;
}

/** Few words: nothing twice within the hour, and no more than `perHour` in all. */
class Manners {
  constructor(limits = LIVE) {
    this.limits = limits;
    this.said = new Map();
    this.times = [];
  }

  allow(key, now) {
    this.times = this.times.filter((t) => now - t < 3600000);
    if (now - (this.said.get(key) ?? -Infinity) < this.limits.againMs || this.times.length >= this.limits.perHour) return false;
    this.said.set(key, now);
    this.times.push(now);
    return true;
  }
}

function sessionName(tool, file) {
  const label = tool === "claude" ? "Claude Code" : "Codex";
  const folder = path.basename(path.dirname(file));
  const project = tool === "claude" && !/^subagents$/.test(folder) ? folder.replace(/^[A-Za-z]--/, "").split("-").filter(Boolean).slice(-2).join("-") : "";
  return project ? `${label} (${project})` : label;
}

function live({ home, env, limits = LIVE, notify, log = console.log } = {}) {
  const followed = new Map();
  const manners = new Manners(limits);
  const look = () => {
    const now = Date.now();
    for (const source of sources(home, env)) {
      for (const { file, size } of listLogs(source.root, now - 3 * 3600000)) {
        if (/[\\/]subagents[\\/]/.test(file)) continue; // their parent waits for them, not you
        let f = followed.get(file);
        if (!f) followed.set(file, (f = { follower: new Follower({ days: {}, seen: {}, seenSet: new Set() }, source.tool), offset: Math.max(0, size - 2 * 1024 * 1024), inARow: 0, name: sessionName(source.tool, file) }));
        if (size <= f.offset) continue;
        f.offset = readNew(file, f.offset, (line) => {
          const record = parseLine(line);
          const at = record && Date.parse(record.timestamp || 0);
          if (!at) return;
          for (const event of source.events(record)) {
            if (event.type === "result" && f.follower.open[event.id]) f.inARow = failureKind(event.text, event.isError) ? f.inARow + 1 : 0;
            f.follower.event(event, at);
          }
        });
      }
    }
    let freeGb = null;
    try {
      const disk = fs.statfsSync(home || os.homedir());
      freeGb = (disk.bavail * disk.bsize) / 1e9;
    } catch {}
    // A session that has said nothing for hours was closed with a call left open.
    const sessions = [...followed.values()].filter((f) => now - f.follower.last < 3 * 3600000).map((f) => ({ name: f.name, open: f.follower.open, inARow: f.inARow }));
    for (const item of urgent({ sessions, freeGb, now, limits })) {
      if (!manners.allow(item.key, now)) continue;
      log(`${new Date(now).toLocaleTimeString()}  ${item.text}`);
      if (notify) Promise.resolve(notify("AI Spend Live", item.text)).catch(() => {});
    }
  };
  look();
  return setInterval(look, limits.everyMs);
}

// ---- files and words -----------------------------------------------------------------------------------------------------

const stateFile = (home = os.homedir(), env = process.env) => path.join(env.AI_SPEND_WATCH_DIR || path.join(home, ".aispend-live", "watch"), "state.json");
const newState = () => ({ version: STATE_VERSION, files: {}, days: {}, seen: {}, advice: {} });

function loadState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    if (state.version === STATE_VERSION) return state;
  } catch {}
  return newState();
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temp, file);
}

function wrap(text, indent, width = 96) {
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines[lines.length - 1].length + word.length + 1 > width - indent) lines.push("");
    lines[lines.length - 1] += (lines[lines.length - 1] ? " " : "") + word;
  }
  return lines.map((line) => " ".repeat(indent) + line).join("\n");
}

function print(r, { all = false } = {}) {
  const out = [];
  const byTool = Object.entries(r.turnsByTool).filter(([, n]) => n).map(([tool, n]) => `${{ claude: "Claude Code", codex: "Codex" }[tool]} ${n.toLocaleString("en-US")}`);
  out.push("", `  Last ${r.days} days: ${hours(r.workedMs)} of agent work, ${r.turns.toLocaleString("en-US")} turns${byTool.length ? ` (${byTool.join(", ")})` : ""}`, "");
  if (!r.turns) out.push("  No logs from Claude Code or Codex in this time.");
  else if (!r.found.length) out.push("  Nothing worth changing.");
  const shown = all ? r.found : r.found.slice(0, 3);
  shown.forEach((f, i) => {
    out.push(`  ${i + 1}. ${f.title}   [${f.id}]`, wrap(f.detail, 5));
    if (f.where === "habit") out.push(wrap(`Habit: ${f.habit}`, 5));
    else out.push(wrap(`${f.where === "settings" ? "Setting" : "Line for the agents' instructions"}: ${f.change}`, 5), `     npm run watch -- --apply ${f.id}`);
    out.push("");
  });
  if (r.found.length > shown.length) out.push(`  ${r.found.length - shown.length} more with --all.`, "");
  for (const f of r.followed) {
    const when = dayOf(new Date(f.since).getTime());
    const verdict = f.change === null ? "too early to tell" : `${Math.abs(Math.round(f.change * 100))}% ${f.change <= 0 ? "less" : "more"} per hour of work than before`;
    out.push(`  Changed on ${when}: ${f.title.toLowerCase()} [${f.id}]: ${verdict}`);
  }
  if (r.followed.length) out.push("");
  return out.join("\n");
}

function parseArgs(argv) {
  const o = { days: 7 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${a} needs a value`);
      return value;
    };
    if (a === "--days") o.days = Math.min(30, Math.max(1, Math.round(Number(next())) || 7));
    else if (["--all", "--json", "--live", "--quiet"].includes(a)) o[a.slice(2)] = true;
    else if (["--apply", "--undo", "--did", "--dismiss"].includes(a)) o[a.slice(2)] = next();
    else if (a === "--per-hour") o.perHour = Math.max(0, Number(next()) || 0);
    else throw new Error(`Unknown option ${a}`);
  }
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  if (o.live) {
    const { defaultActions, DEFAULTS } = require("./guard-watchdog");
    const limits = { ...LIVE, perHour: o.perHour ?? LIVE.perHour };
    console.log(`Watching. At most ${limits.perHour} messages an hour, and only when a session needs you. Ctrl+C ends it.`);
    live({ limits, notify: o.quiet ? null : defaultActions(DEFAULTS).toast });
    return;
  }
  const file = stateFile();
  const state = loadState(file);
  const started = Date.now();
  let shown = 0;
  scan(state, {
    days: o.days,
    onProgress: (read, total) => {
      if (o.json || !process.stderr.isTTY || Date.now() - started < 2000 || Date.now() - shown < 500) return;
      shown = Date.now();
      process.stderr.write(`\r  Reading the logs: ${Math.round((read / Math.max(1, total)) * 100)}%  `);
    },
  });
  if (shown) process.stderr.write("\r                              \r");
  const wrote = [];
  if (o.apply) wrote.push(...apply(state, o.apply, { days: o.days }));
  if (o.undo) wrote.push(...apply(state, o.undo, { undo: true, days: o.days }));
  if (o.did) mark(state, o.did, "did", { days: o.days });
  if (o.dismiss) mark(state, o.dismiss, "dismiss");
  saveState(file, state);
  for (const w of wrote) console.log(`Changed ${w.file}${w.kept ? `\n  the old one: ${w.kept}` : ""}`);
  if (wrote.length) console.log("New sessions pick this up; running ones do not.");
  const r = report(state, { days: o.days });
  console.log(o.json ? JSON.stringify(r, null, 2) : print(r, o));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { steps, slowKind, failureKind, claudeEvents, codexEvents, Follower, scan, report, print, apply, mark, urgent, Manners, newState, loadState, saveState, withLine, parseArgs, ADVICE, LIVE };
