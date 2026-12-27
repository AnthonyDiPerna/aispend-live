# Release history

Dates below identify releases, not reconstructed commit dates. Existing Git
history is preserved. Annotated tags explain the older 0.4 and 0.5 changes.

## 0.9.0 (not released yet)

- **`npm run watch`: a quiet watchdog (`tools/harness-watch.js`)**. It reads the logs that Claude Code and Codex already
  write and lists what cost time or tokens again and again: scripts and waiting loops that hold a session up, wide searches,
  wrong paths, programs that are not installed, very long conversations, oversized output, repeated permission questions.
  Each point comes with one change, usually a line for the agents' instructions.
  - It changes nothing by itself. `--apply <id>` writes the line or setting and keeps a copy of the old file, `--undo <id>`
    takes it back, `--dismiss <id>` ends the subject.
  - After a change it compares the days before and after, per hour of work.
  - `--live` stays open and speaks up only when a session waits for an answer, one command runs for over 20 minutes,
    several commands in a row fail, or the disk is nearly full. At most three messages an hour.
  - It uses no hooks, no controller, no model calls and no network. Between runs it keeps numbers per day and the names of
    programs that were not found, but no prompts, commands or paths.
- **Native hooks no longer stop the work when the controller is not running.** This applies to hooks installed from now on.
  `--strict` brings the old behaviour back. Hooks that are already installed stay strict until they are installed again.
- **Fixed**: the test of the Pi watchdog wrote its made-up alerts into the real alert file.

## 0.8.1 — 2026-12-24

- **`npm run month`: what a month of AI coding bought (`tools/month-report.js`)**: joins the usage logs with the prompt
  histories that Claude Code, Codex and Antigravity keep on disk and with the commits in the repositories those prompts were
  typed in. Shows prompts typed, agent turns per prompt, tokens per turn for each tool, API list price and commits, in total and
  by week. Prompt text
  is only counted and is never printed or saved. `--days`, `--json` and `--repo <folder>` are available.
- **Prices for the current models**, read from the vendors' own pricing pages on 2026-12-24: GPT-6.3 Astra, GPT-6.2 Astra,
  GPT-6.2 Sol, Claude Fable 5.2, Claude Opus 5.6, Claude Sonnet 5.6, and Gemini 4 Neon, Carbon and Hydrogen. Before this,
  usage on most of them was shown without a cost.
- **Fixed**: Claude Opus 5.6 was priced as Claude Opus 5, which is dearer. Codex cache writes on the newer models are now
  charged at their own rate, and the frontier model share counts the newer Astra, Sol, Fable and Carbon models.

## 0.8.0 — 2026-11-30

- **Zero-Command Autopilot & Self-Starting Native Pi Package (`npm run go`, `npm run go:native`, `aispend-pi-guard@0.8.0`)**:
  - Upgraded `integrations/pi` into a standard, self-bootstrapping **Pi package** (`"keywords": ["pi-package"]`, `peerDependencies` for `@earendil-works/pi-coding-agent`, `pi.extensions`, `pi.changelogPath`). Opening `pi` or `pi-guard` in any folder automatically starts the local controller on `127.0.0.1:9021` in ~200ms and enables **Turn-1 Autopilot** (`autopilot: true`, `autoTune: true`, `autoRecover: true`) with zero `/guard` commands required.
  - Added `tools/guard-go.js` (`npm run go`, `npm run go:native`, and `npm run pi:install [-- --apply]`) plus `tools/guard-launch.js` (`npm run launch`).
- **Automatic Orchestrator / Implementor / Verifier Role Router & Native-vs-Pi Surface Verdict (`tools/guard-roles.js`)**:
  - Classifies each task/turn locally (`<1ms`, zero model calls) and pairs roles across open quotas (`Claude`, `Codex`, `AGY Gemini`, and `AGY Claude/GPT`): Frontier models (`Carbon`, `Opus`, `Fable`, `Sol`) for planning, balanced fast workhorses (`gemini-4-neon-medium`, `gpt-6.1-terra`, `sonnet`) at medium effort to build fast and sip tokens while burning urgent surplus, and fast tiers (`Flash`, `Luna`, `Haiku`) on a secondary open quota for verification.
  - Added **Cross-Window Load Spreader** in `usage-guard-server.js` (spreading concurrent Pi windows across open subscriptions via active-lease weighting), **7-Day Reset Burn-Down Schedule**, and **Native CLI vs. Pi Guard Surface Verdict**.
  - Added rate-limited, fail-open **1-line surplus coaching** in `tools/guard-native.js` & `tools/guard-hooks.js` when an active native CLI runs hot while another subscription has surplus.
- **Empirical 24h vs. 7-Day Token Efficiency Scorecard & 7-Detector Waste Audit (`tools/guard-waste.js`, `npm run waste`)**:
  - Benchmarks recent 24h turn logs against your prior 7-day baseline (`tokensPerTurn`, `preventableWastePct`, `workhorseSharePct` vs `frontierSharePct`, and `subscriptionCapturePct`) and ranks **7 preventable token leaks** (context gravity `>150k` streaks, Codex `272k` 2x cliff crossings, `/fast` & `xhigh` on `<400`-output turns, `>180k` subagent fork cache writes, zero-output retry churn, `<50%` cold cache reuse, and expiring paid surplus).
- **Antigravity Untouched 100%-Quota Collector Fix (`tools/usage-collectors.js`)**:
  - Fixed `agyUsage()` where untouched `100%`-remaining rolling quotas (`Claude and GPT models` at `100%`) reported Unix epoch `0` (`1970-01-01T00:00:00Z`) in `agy --print /usage`, previously throwing `Invalid reset or observation time` and hiding active AGY quotas.
- **Interactive CLI Explorer on `www.aispend.live` (`public/index.html`)**:
  - Added the **Interactive CLI Explorer** (`npm run go` with clickable live prompts, `npm run check`, `npm run waste`, `npm run go:native`, `pi install ./integrations/pi`), live Role Matrix & Efficiency Scorecard panels, dynamic Role/Surface updates in the Check-In Simulator, and refreshed sanitized `v0.8.0` exports & source archives.

## 0.7.2 — 2026-11-23

- **Load-Balancing Positioning & Plain-English Copy Scrub**:
  - Updated the website hero (`public/index.html`) to *"Get the most out of your AI subscriptions."* with clear multi-tool load-balancing positioning across Claude, Codex, Antigravity, and other tools.
  - Replaced internal shorthand across the optimizer, terminal CLI, website, Guard UI, local dashboard, docs, and all 5 animated terminal GIFs with clear plain English (`"AGY's separate Claude/GPT quota"`, `"Gemini + Claude/GPT quotas"`, `"Mix big & fast models"`, `"Effort level"`, `"5-hour burst limit"`, `"Keep context lean"`).
- **Custom / Other Subscription Support (`custom-providers.json`)**:
  - Added optional custom subscription quota ingestion (`<stateDir>/custom-providers.json`, `AI_SPEND_CUSTOM_PROVIDERS`, `POST /api/custom-providers`, and `npm run check -- --custom <file>`) so users running **Cursor, GitHub Copilot, Windsurf, Gemini CLI, OpenCode, or any custom plan** can load-balance them alongside Claude, Codex, and Antigravity.
  - Added a lightweight **"Works with other tools too"** callout in the landing-page walkthrough explaining `custom-providers.json` and normalized JSONL imports (`AI_SPEND_IMPORT`).
- **Auto-Animated Interactive Check-In Simulator (`public/index.html`)**:
  - Added a smooth eased `requestAnimationFrame` auto-demo loop cycling through four realistic load-balancing scenarios (*AGY surplus*, *Codex expiring*, *Claude reset*, *All tight*) with live verdict and 6-knob updates.
  - Respects `prefers-reduced-motion: reduce`, displays an unobtrusive status pill (`Auto-demo · drag any slider to take control` / `Your mix · Replay demo`), and hands 100% control to the user the instant any slider or preset is touched.
- **Visual Border Cleanup & Versioned Assets (`0.7.2` / Guard `0.4.2`)**:
  - Removed thick left accent bars across `public/design.css`, `tools/usage-guard.css`, and all 5 rendered terminal GIFs in favor of clean uniform `1px` borders and subtle dark surface tinting.
  - Bumped all cache-busted asset query strings to `?v=0.7.2` and Guard UI to `0.4.2`.

## 0.7.1 — 2026-11-23

- **Expanded Per-Harness Tuning Knobs (6 live levers per subscription)**:
  - Expanded `tools/subscription-optimizer.js` so every provider's `playbook`
    exposes a structured, deterministic `knobs` array (`[{ id, label, state,
    value, reason, command? }]`, states `boost | steady | tighten | off`)
    computed from live allowance windows, reset countdowns, banked resets, and
    24h local `insights`:
    - **Antigravity (AGY)**: `/swarm` sizing, separate Gemini & Claude/GPT
      quotas, mixing big & fast models, effort level (`-xhigh`/`-high`/
      `-medium`), 5-hour burst limit, and `/compact` + `/goal` scheduling.
    - **Codex**: `/fast` speed tier (2x/8x vs standard), reasoning effort,
      model stepping (`Sol`/`Astra` -> `Terra`/`Luna`), `272k` long-context
      cliff guard, subagent/auto-review routing, and banked resets + prefix cache.
    - **Claude**: Opus/Fable vs Sonnet/Haiku tier split (plus AGY Claude/GPT
      overflow), per-turn effort, subagent fan-out cap, context gravity &
      `/clear`, 5m/1h cache TTL batching, and scoped vs account weekly tracking.
  - Updated `tools/checkin-cli.js` to display color-coded `[BOOST]` / `[STEADY]`
    / `[TIGHTEN]` / `[OFF]` tuning knobs cleanly in terminal check-ins.
  - Preserved sanitized `playbook.knobs` inside `public/guard-snapshot.json`
    (`tools/export-guard-snapshot.js`) with zero filesystem paths or PII.
- **Guard UI Polish & Permanent Cache-Busting Fix (Guard 0.4.1)**:
  - Fixed the stale-CSS deployment bug where `guard.html` loaded unversioned
    `usage-guard.css`: `tools/usage-guard.html` and `tools/export-guard-demo.js`
    now emit `usage-guard.css?v=0.7.1`, `public/index.html` bumps all CSS/JSON/
    GIF query strings to `?v=0.7.1`, and `public/.htaccess` sets
    `Cache-Control: no-cache, must-revalidate` for `.html`, `.css`, and `.json`
    while keeping `no-store` on `counter.php` and denying `counter-data.json`.
  - Visually modernized `tools/usage-guard.css` & `tools/usage-guard.html` to
    match the dark obsidian `#050709` / `#0b0e12` aesthetic of `aispend.live`,
    with dark-styled `.cmd-chip` controls, semantic tuning-knob cards, and
    defensive inline separators (`Reset: 24h`, `84.0% · 74.0% usable`) so
    labels never collide visually.
- **Expanded Tuning Knobs Across Local Dashboard & Website**:
  - Rendered live `playbook.knobs` inside each subscription card in
    `tools/ai-spend-dashboard.html`, `tools/usage-guard.html`, and
    `public/index.html`.
  - Added a 6-knob **"All Tuning Knobs for This Harness"** grid inside all four
    `#harnesses` tabs (`Antigravity (AGY)`, `Codex CLI`, `Claude Code`,
    `Pi Guard`) and upgraded the Interactive Quick Check-In Simulator to flip
    all 6 knobs per subscription live as sliders move.

## 0.7.0 — 2026-11-23

- **Multi-Subscription Value Optimizer (`tools/subscription-optimizer.js`)**:
  Evaluates Claude, Codex, and Antigravity (including AGY's separate **Gemini**
  and **Claude/GPT** quotas), banked reset inventory, and 24-hour usage insights.
  Classifies each subscription (`surplus`, `on-pace`, `hot`, `exhausted`,
  `blocked`), computes daily burn targets (`%/day`) and next unlock countdowns,
  and outputs concrete playbooks for AGY `/swarm` sizing, Codex `/fast` &
  reasoning effort, and Claude model tiers/subagents. Bundled into both the
  live controller (`GET /api/state`, `GET /api/checkin`) and the static public
  playground (`public/guard.html`).
- **Native-First Quick Check-In CLI (`npm run check`, `check:live`, `check:watch`)**:
  Reads the running Guard controller or falls back automatically to direct
  read-only Claude/Codex/AGY collectors so a 1-second multi-subscription verdict
  works from any terminal with zero background server required.
- **Full Antigravity (AGY) Telemetry & `/swarm` Capture (`parseAgy`)**:
  Streams `%USERPROFILE%\.gemini\antigravity-cli\brain\*\logs\transcript.jsonl`
  alongside `swarm/members.json`, `subagents/*.json`, and read-only
  `conversation_summaries.db`. Applies accurate disjoint token accounting
  (`input + cache_read + output`), extracts effort suffixes (`-xhigh`, `-high`,
  `-medium`), tracks `/swarm` worker sessions and token share (`swarmStats`),
  and adds AGY to `usage-insights.js`, `export-public-demo.js`, and the local
  dashboard.
- **`/fast` Speed Tier & Effort Telemetry Across Providers**:
  Captures Codex `thread_settings_applied` `service_tier` (`priority` /
  `ultrafast` / `default`) and `cache_write_input_tokens`, plus Claude
  per-turn effort, speed tier, and thinking tokens, aggregated into
  `speedStats`.
- **Parser, Collector & Pi Guard Fixes**:
  - Fix Codex `cacheHitRatio` / `contextTokenRatio` double-counting so Codex
    cache reuse is no longer capped at 50%.
  - Retire stale `gemini-argon:weekly` observations automatically in
    `agyUsage()` when AGY reports `gemini:weekly` without a separate Argon row.
  - Add `xhigh` to Guard `maxThinkingLevel`, recognize newer models
    (`claude-fable-5-2`, `gpt-6.2-*`, `gemini-4-neon`, `gemini-4-carbon`,
    `gemini-4-hydrogen`, `gemini-3.8-flash`) cleanly without inventing unverified
    prices.
  - Fix Pi Guard `/guard-order` and `/guard-block` whitespace split regexes
    (`/[s,]+/` -> `/[\s,]+/`), tighten natural-language routing rule parsing so
    ordinary sentences are not saved as rules, add new model aliases (`neon`,
    `carbon`, `terra`, `spark`), and add `/guard-check`.
- **Local Dashboard & Guard UI Overhaul**:
  - Upgraded `tools/ai-spend-dashboard.html` into a 3-provider Multi-Subscription
    Command Center with live Optimizer cockpit (via same-origin `/api/guard-proxy`),
    true Claude/Codex/Antigravity stacked daily chart (fixing the `"Source A"` /
    `"Source B"` legend bug), resize redraw without re-parsing logs, and
    `/swarm` + `/fast` cards.
  - Upgraded `tools/usage-guard.html` (v0.7.0 / Guard 0.4.0) with the Max-Value
    Playbook panel and `xhigh` reasoning ceiling.
- **Website Overhaul (`www.aispend.live`), Zero-PII Counter & Live Stats**:
  - Overhauled `public/index.html` and `public/design.css` for v0.7.0 with live
    author telemetry + 3-sub allowance strip, sanitized Optimizer snapshot view,
    interactive browser Quick Check-In Simulator, AGY + `/swarm` + `/fast`
    deep-dive telemetry, live GitHub repo stats (10-minute `localStorage` cache
    with graceful fallback), and native-first Quick Start.
  - Added zero-PII aggregate integer counter (`public/counter.php`, atomic
    `flock()` on `.htaccess`-blocked `counter-data.json`, zero cookies/IPs/PII)
    plus `Cache-Control: no-cache, must-revalidate` rules in `public/.htaccess`
    and an in-memory `/counter.php` mock + image MIME types in
    `tools/preview-public.js`.
  - Updated `tools/export-guard-snapshot.js` to include sanitized Optimizer
    guidance while preserving strict path scrubbing, and updated
    `tools/package-guard-preview.ps1` allowlist for all 0.7.0 modules.

## 0.6.4 — 2026-11-14

- Route Antigravity through the optional pi-antigravity-bridge, which uses the
  CLI's official `agy acp` server. The launcher loads the bridge when it is
  installed in the runtime folder and defaults its engine to acp.
- Group local CLI bridges (`claude-code`, `antigravity`, `antigravity-acp`) as
  subscription routes by provider id. Pi holds no OAuth token for a bridge, so
  the previous OAuth-only test filed their models under paid API and left them
  unroutable.
- Document Argon window matching, the bridge's tool-loop and cost limits, and
  the unpublished policy position on driving `agy` from another agent.
- Simplify the Pi footer: subscriptions in priority order with remaining
  percent, the active route marked with its measured burn, and one next step
  (run-out and fallback, provider switch, or the next reset). API dollars
  appear only when nonzero.
- Add /guard-order: pick the subscription priority from a list, name it, or
  use `auto` (usable allowances first, soonest reset in front).
  Short typed requests like "use agy then codex then claude" set the order
  locally without a model call.
- Add blockedProviders: /guard-block (or "dont touch claude") keeps Guard off a
  subscription; it pauses instead of routing there. The footer marks it.
- Fix word-boundary escapes in the plain-text priority parser.
- Add task routing rules: /guard-rule or a sentence like "all translations
  use argon" maps a phrase to a subscription and optional model alias. Rules
  match locally against your own message; the controller honors the
  preference only when that provider is eligible, and continuations keep
  their provider for cache reuse.
- Add tools/export-guard-snapshot.js: a sanitized controller snapshot
  (percentages, hashed task prefixes, counters, model IDs) for the public
  site's live example. Paths and prompts are refused at export time.
- Add /guard-start: continue from the newest saved checkpoint per task, with a
  start-of-session notice when a recent one exists. Deduplicate repeated pause
  handoffs (the 40-request pause wrote twenty files in 300 ms).
- Add a watchdog (tools/guard-watchdog.js, `pi-guard -Watch`) for unattended
  runs: records quota walls, restarts a dead controller, refreshes stale
  readings, relaunches a Pi that died mid-task, sends unclassified stalls to a
  cheap text-free triage, and alerts only for what remains. `pi-guard
  -Unattended` starts Pi with no permission or ask prompts.
- Treat a bridge reply that is only a quota or rate-limit notice as a refusal:
  settle it as failed, mark the window exhausted until the named reset, and
  re-send the instruction on the next eligible route (four tries, then stop).
  "switch to codex" alone and inline directives such as "fix that - use codex"
  now steer the task without a model call.
- Fall through to the next model on the same subscription, then the next
  subscription, when a route's allowance is exhausted (fallbackModels, on by
  default). The switch is bound, announced and recorded.
- Auto-fix by default: tripped request/time/token budgets renew themselves
  and continue (recorded as lessons), concurrency grows to the number of open
  windows, and the bridge context ceiling is advisory. Only exhausted or
  blocked allowances, an unrepaired loop, or a lost controller still stop a
  task. `autoFix: false` restores review-first pauses.
- Add a feedback loop (tools/guard-learning.js): record pauses, renewals,
  compactions, completions and loop blocks per route; raise the request budget
  one step after repeated renewed pauses; make the context ceiling advisory
  on a bridge whose compaction cannot land; show route scores. Every
  adjustment is explained and undoable (/guard-lessons).
- Scope auto-tune: native-session insights tighten Pi bounds only when guarded
  Pi tasks show the same pattern. The 80k clamp from native Claude Code usage
  had paused an Antigravity task that could not be compacted.
- Count open Pi windows per controller, show windows/slots in the footer, and
  add /guard-windows (or "3 windows") to set how many guarded requests run at
  once. Each window keeps its own task budget; readings and reserve are shared.
- Landing page: replace the synthetic Guard preview with the sanitized live
  snapshot, the Pi footer as rendered, a dated walkthrough of a real morning
  across three subscriptions, and the typed-command summary.

## 0.6.3 — 2026-11-09

- Default to Keep working: fresh positive allowance remains usable when a
  pace forecast or reserve target is exceeded. Actual exhaustion, stale
  readings and unconfirmed resets still block requests. Strict reserve/pace
  gates remain an explicit Advanced option.
- Add /guard continuous, /guard preserve and /guard max. Stretch mode lowers
  context, tool-output, response and effort ceilings as a reversible overlay.
  Use it now follows provider preference without enabling API spending,
  raising quality settings or renewing task budgets.
- Bridge toward a connected preferred subscription's scheduled return.
  Keep each quota independent; require a fresh reading after every reset.
- Read Codex banked reset inventory through account/rateLimits/read. Preserve
  unknown vs zero, status, expiry and count-only/capped detail responses.
  Strip opaque credit IDs and account fields. Manual reports cover missing
  inventory, while provider readings take precedence. Keep an earlier
  user-reported deadline visible. There is no credit-redemption endpoint.
- Restart burn-rate forecasts after a usage-counter decrease, including
  redemptions that retain the weekly reset timestamp. Never add a credit to
  the live allowance or infer a refill from the passage of time.
- Fix output ceilings discarded by Pi's router: pass them in the actual
  provider options. Document Codex subscription transport's unsupported
  maximum-output field. Reserve full catalog output for paid API estimates
  rather than assuming that a requested shorter response is enforced.
- Learn from native Codex cache reuse alongside context, effort and fan-out.
  Do not shorten hard time budgets based on wall-clock session spans that
  include idle time. Show why protections change; native hook coverage stays
  explicit and does not claim every-request protection in native Codex.
- Add policy/RPC/persistence/native mode regressions and four real-Pi offline
  mode cases. Update the public controls, setup and fixture walkthrough.

## 0.6.2 — 2026-11-09

- Make `/guard` activate protected Pi routing and automatic tuning/recovery.
  Subscription model picks update preferences while requests stay guarded;
  `/guard-unlock` explicitly permits direct model selection.
- Block a repeated tool before its third identical execution. Save a handoff
  and permit one different approach, subject to the same allowance, time,
  request, token and API caps. Persist repair counts; never renew budgets
  automatically. Fall through unavailable model bindings to a ready route.
- Add an evidence-based impact report and local JSON download. Measure net
  text removed, estimate avoided input once on a completed replay, show cached
  versus uncached API-price ranges, and separate subscription reference costs
  and repair/compaction overhead. Do not invent savings for blocked operations.
- Add project-local Claude/Codex/Antigravity hook adapters and a capability
  table. Native hooks enforce only documented boundaries; Codex model hooks
  are diagnostic, native dollar caps/routing are not claimed. Preserve other
  hooks and back up configuration. Native adapters have offline contract tests.
- Extend the real-Pi offline tests and walkthrough with activation, model
  selection protection, successful/exhausted repair, and savings evidence.

## 0.6.1 — 2026-11-09

- Make every public Guard model selector usable with labeled example choices.
  Selections stay in the tab and never connect accounts or authorize calls.
- Start new installations with a 10% reserve, 120k context ceiling, 40 requests
  and 60 minutes per task, one concurrent request, medium effort, and API off.
- Select available authenticated subscription models when no preference exists.
  Keep explicit selections and leave API fallback opt-in.
- Recompute explainable recommendations from local usage. With automatic tuning
  enabled, tighten context, task, concurrency and effort bounds when fresh,
  sufficient evidence warrants it. Never raise a spending cap automatically.
- Put settings under Advanced; show the active protection and its reasons first.
- Add Pi Guard 0.3.0 handoff commands: `/guard-handoff`, `/guard-new`, and
  `/guard-import path/to/handoff.md`. Saved sessions and source files are kept.
- Add a GIF replay of real Pi RPC output, recorded with offline fixture providers.
  The recording verifies switching, compaction, reserve pauses and handoff import.

## 0.6.0 — 2026-11-08

[Source and detailed commit](https://github.com/AnthonyDiPerna/aispend-live/commit/e2dc2949030d414b78df93a5cfdc3b8fe66e3f59) · tag `v0.6.0`

Introduce Pi Guard 0.2.0: local Claude, Codex and Antigravity allowance/reset
collectors; live work and estimated-cost accounting; and 24-hour protection
insights. Before guarded requests, check reserves, pacing, context, task budgets,
reasoning, known subagents and concurrency. Trim long tool output, pause loops,
compact context and wait for fresh readings. API fallback requires explicit caps.

Include a synthetic public planner and portable setup. Correct large-context
insights to include one-hour Claude cache writes. AGY monitoring is supported;
model routing requires a compatible authenticated Pi connector.

Validation: extracted dashboard/history/privacy/Guard tests, 10 offline Pi
scenarios, public export and HTTP startup, browser smoke and served-file hashes.

## 0.5.1 — 2026-11-08

[Preserved release snapshot](https://github.com/AnthonyDiPerna/aispend-live/commit/b24776fd275cf88b6a17c00f4f8f9e42b5a64b40) · tag `v0.5.1`

Explain measured allowance pressure through public insights and clearly labeled
five-hour/weekly examples. Recommend focused checks and compact handoffs near
limits. Reject stale forecasts and require a fresh reading after reset. Keep
corrected accounting and durable history export.

The snapshot was recorded later from the preserved original 0.5.1 archive. The
legacy website filename `ai-spend-live-0.5.1-source.zip` is a compatibility URL
for current source; use this Git tag for the historical 0.5.1 source.

## 0.5.0 — 2026-11-08

[Original commit](https://github.com/AnthonyDiPerna/aispend-live/commit/5afea383e234ea0e99121a54d881c9b8a8dbbbd8) · tag `v0.5.0`

Add a merging history export so usage aggregates survive transcript cleanup.
Correct Claude content-block double counting and Codex fork-replay duplication.
Keep missing prices unknown and expose source coverage rather than inventing
complete billing history.

## 0.4 series / 0.4.1 — 2026-11-07

[Original 0.4.1 commit](https://github.com/AnthonyDiPerna/aispend-live/commit/cd5941bb83d1e0ddb4b5497d2718c4f4a8ed2fc3) · tag `v0.4.1`

Add canonical per-model daily burn and reconciled fresh, cache, write and output
components. Distinguish unknown pricing from a known free rate. Expand model
coverage, aggregate public demos, usage insights and pacing guidance. The 0.4.1
tag identifies the completed 0.4-series source; no synthetic 0.4.0 commit is
presented as an original historical commit.
