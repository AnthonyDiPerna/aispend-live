# AI Spend Live

**Release 0.8.0** turns your AI coding subscriptions into a **zero-command, local multi-provider Autopilot** across **Claude**, **Codex**, **Antigravity (AGY)**, **Pi (`aispend-pi-guard`)**, and **optional custom tools** (Cursor, GitHub Copilot, Windsurf, Gemini CLI, OpenCode, or any custom plan) — with **automatic Orchestrator / Implementor / Verifier role routing**, a **self-starting native Pi package**, **staggered reset balancing**, and an **empirical 24h-vs-7d Token Efficiency & Leak Scorecard** that proves your workflow is getting leaner with real local data.

No mode-picking, no cloud accounts, no proxies, and zero prompt text ever leaves your machine.

---

## Quick Start: Zero Dependencies — Unzip & Run

Requires Node 22+ (`>=22.5.0`). Root `package.json` has **zero external npm dependencies**, so every CLI check and local dashboard runs immediately:

```bash
# 1. Inspect live quotas, Auto-Role Split, Surface Verdict & Reset Schedule (1s)
npm run check

# 2. Prove efficiency: 7-day vs 24h tok/turn benchmark & ranked Token Leaks
npm run waste

# 3. Just work — Zero-Command Autopilot (pick either workflow):
npm run go          # Turn-1 Autopilot in Pi (or winning native CLI if Pi isn't set up yet)
npm run go:native   # Spawns the winning native CLI (AGY / Codex / Claude) with right model & effort
```

### Native Pi Package Setup (One-Time, Optional)

`integrations/pi` is a standard, **self-bootstrapping Pi package** (`aispend-pi-guard`). Once installed in Pi, opening `pi` (or `pi-guard`) in **any folder on your machine** automatically starts the loopback controller on `127.0.0.1:9021` in ~200ms with **Autopilot ON from Turn 1** — zero `/guard` commands or second terminals needed:

```bash
# Option A: One-command local Pi runtime + move-proof pi-guard PATH shim (Windows, macOS, Linux)
npm run pi:setup

# Option B: Already have Pi installed globally? Register package or refresh pi-guard shim
pi install ./integrations/pi
npm run pi:install -- --apply
```

---

## How Autopilot Optimizes Spend Without Getting in Your Way

- **Automatic Role Tiering (Plan Frontier · Build Fast · Cross-Verify)**:
  - **Orchestrator (Plan & Design)**: Routes architecture, specs, and root-cause debugging to Frontier models (`Carbon`, `Opus`, `Fable`, `Sol`) at high effort.
  - **Implementor (Fast Build)**: Routes 70–80% of coding volume to fast, token-sipping workhorses (`gemini-4-neon-medium`, `gpt-6.1-terra`, `claude-sonnet`) at **medium effort** on whichever open quota has the highest reset urgency — moving faster while burning expiring surplus before reset.
  - **Verifier & Grunt**: Routes test/diff verification and mechanical edits to fast tiers (`Flash`, `Luna`, `Haiku`) on a **separate open quota** so reviews cross-check without draining your primary build meter.
- **Native CLI vs. Pi Guard Surface Verdict**:
  - Tells you honestly when **staying in Native CLI** (`npm run go:native`) wins — e.g., when a single plan has healthy surplus and direct prompt-cache + native `/swarm` tools shine — versus when **Pi Guard** (`npm run go`) saves more quota — e.g., when allowances are fragmented (`<35%` across tools) or `>150k` context bloat makes Pi's automatic **16k tool-output trimming**, **120k context compaction**, and **silent-refusal failover** cheaper.
- **7-Day vs. 24h Empirical Efficiency Scorecard (`npm run waste`)**:
  - Compares your last 24 hours against your prior 7-day baseline using ratios that don't lie when workday volume changes: **mean & median tokens/turn**, **preventable waste %**, **workhorse vs. frontier model share**, and **projected allowance captured at reset**.
  - Scans deduplicated turn logs for **7 concrete token leaks**:
    1. **Context gravity** (`5+` consecutive turns replaying `>150k` tokens → `/clear`, `/new`, `/compact`)
    2. **Codex `272k` 2x input-weight cliff crossings**
    3. **Overpowered speed/effort** (`/fast` 2x–8x or `xhigh` effort on `<400`-output-token routine edits)
    4. **Subagent fork bloat** (`>180k` turn-1 cache writes inherited from giant parent threads)
    5. **Zero-output retry & tool-loop churn**
    6. **Cold prefix-cache gaps** (`<50%` cache reuse on multi-turn threads)
    7. **Expiring paid surplus left on the table** (`≥25%` projected unspent at reset while another plan runs hot)
- **Full Per-Harness Tuning Knobs (6 live levers per subscription)**:
  - **Antigravity (AGY)**: Separate **Gemini** & **Claude/GPT** quotas (including untouched `100%` rolling windows), `/swarm` worker sizing, `Neon` + `Hydrogen`/`Flash` pairing, effort suffixes (`-xhigh`/`-high`/`-medium`), 5-hour burst protection, and `/compact` + `/goal` surplus scheduling.
  - **Codex CLI**: `/fast` speed tier (2x priority / 8x ultrafast vs standard), reasoning effort, `Sol`/`Astra` → `Terra`/`Luna` stepping, `272k` cliff guard, subagent/auto-review routing, and banked reset credit inventory + expiry tracking.
  - **Claude Code**: Opus/Fable vs Sonnet/Haiku split (or overflow to AGY's separate Claude/GPT quota), effort level, subagent fan-out cap, `/clear` context hygiene, 5m/1h cache TTL batching, and scoped vs account-wide weekly tracking.
- **Cross-Window Load Spreader**: Opening multiple guarded Pi windows automatically spreads active leases across open subscriptions instead of piling every window onto `#1`.

See the [release history](CHANGELOG.md), [Pi package & setup guide](integrations/pi/README.md), and [native repo hooks](integrations/native/README.md).

---

## All Scripts

```powershell
# Zero-command Autopilot & launchers
npm run go                     # Start/sync controller (Autopilot ON) & open guarded Pi in cwd
npm run go:native              # Start/sync controller & spawn winning native CLI (pass -- --hooks to add repo hooks)
npm run pi:setup               # One-command cross-OS local Pi runtime + move-proof pi-guard PATH shim
npm run pi:install             # Preview (or -- --apply) native Pi package & pi-guard PATH setup
npm run guard:restart          # Cleanly restart local controller on port 9021 (Windows, macOS, Linux)
npm run launch                 # Inspect or spawn (-- --run) specific --role plan|implement|review or --tool

# Multi-subscription check-in & token efficiency proof
npm run check                  # Fast 1s check-in via controller, or auto-fallback to live collectors
npm run check:live             # Force direct read-only live poll of Claude + Codex + AGY
npm run check:watch            # Auto-refreshing terminal cockpit (60s)
npm run waste                  # 7-day vs 24h empirical token efficiency scorecard & ranked leak audit

# Local web dashboards & controllers
npm run dashboard              # 3-provider Command Center at http://127.0.0.1:9020/
npm run summary                # CLI token & model summary (-- --days 7|30)
npm run guard                  # Guard controller UI at http://127.0.0.1:9021/
npm run guard:demo             # Synthetic Guard playground at http://127.0.0.1:9022/

# Sanitized exports & site preview
npm run demo:export            # Sanitized public/demo-data.json (-- --days 30)
npm run guard:snapshot         # Sanitized public/guard-snapshot.json (-- --live)
npm run guard:export           # Rebuild static public/guard.html playground
npm run history:export -- --out <ledger.json>
npm run site:preview           # Preview public/ at http://127.0.0.1:9023/

# Automated test suites (100% offline, zero paid model calls)
npm test                       # Dashboard & merging history ledger tests
npm run test:guard             # Guard, collectors, optimizer, autopilot, role router, waste & launcher tests
npm run test:optimizer         # Standalone multi-subscription optimizer & plain-English copy tests
npm run test:public-demo       # Public demo breakdown, efficiency scorecard & strict zero-PII tests
npm run test:pi                # Real Pi runtime offline RPC integration suite (18 cases)
```

---

## Supported Local Sources & Privacy

By default `aispend-live` reads local logs and read-only CLI quota endpoints on `127.0.0.1`:

```text
%USERPROFILE%\.claude\projects
%USERPROFILE%\.claude\sessions
%USERPROFILE%\.codex\sessions          (or $CODEX_HOME)
%USERPROFILE%\.codex\session_index.jsonl
%USERPROFILE%\.codex\state_5.sqlite
%USERPROFILE%\.gemini\antigravity-cli
%USERPROFILE%\.aispend-live\guard\custom-providers.json   (optional Cursor/Copilot/Windsurf/custom plans)
```

- **Zero PII by construction**: No prompt text, session titles, raw session IDs, filesystem paths, or credentials ever appear in dashboard payloads, snapshots, or public exports.
- **Nulls, never fake dollars**: Models without verified API pricing (`claude-fable-5-2`, `gpt-6.2-*`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon`, `gemini-4-hydrogen`, `gemini-3.8-flash`) stay in token totals with explicit `"unpriced"` labels rather than fabricated dollar bills.
- **Durable History Ledger**: `npm run history:export -- --out D:\aispend-ledger\ledger.json` merges daily aggregates idempotently so year-long analysis survives Claude Code's 30-day log cleanup.

## License

MIT.
