#!/usr/bin/env node
'use strict';
// Cross-platform Zero-Command Autopilot Launcher, Move-Proof Shim Target & Pi Setup.
// - `npm run go`: ensures Guard controller is running + synced + Autopilot ON, then opens guarded Pi in pure Node (or falls back to native CLI).
// - `npm run go:native`: ensures Guard controller is running + synced, optionally installs hooks, and spawns the winning native CLI.
// - `npm run pi:setup`: installs pinned local `.guard-runtime` (--ignore-scripts) and configures `pi-guard` + native Pi settings.
// - `npm run pi:install [-- --apply]`: previews (or applies with --apply) native Pi package registration & move-proof `pi-guard` PATH shims.
// - `npm run guard:restart` / `pi-guard -Restart`: restarts the local controller cleanly on Windows, macOS, and Linux.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fetchCheckin } = require('./checkin-cli');
const { resolveCliCommand } = require('./usage-collectors');
const { computeLaunchDecision, renderLaunchDecision } = require('./guard-launch');
const { install: installHook } = require('./guard-hooks');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_URL = process.env.AI_SPEND_GUARD_URL || 'http://127.0.0.1:9021';
const ALLOWED_NATIVE_BINS = new Set(['agy', 'codex', 'claude']);
const PINNED_PI_AGENT = '@earendil-works/pi-coding-agent@1.5.0';
const PINNED_AGY_BRIDGE = '@estebanforge/pi-antigravity-bridge@1.10.6';
const PINNED_CLAUDE_REPO = 'https://github.com/earendil-works/pi-claude-code.git';
const PINNED_CLAUDE_COMMIT = 'd5b5e04c314d3452d357174d16d10dda34daa2d2';

function recordRepoRoot(repoRoot = REPO_ROOT, homeDir = os.homedir(), { force = false } = {}) {
  if (!force && (process.env.AI_SPEND_GUARD_DIR || path.resolve(homeDir).startsWith(path.resolve(os.tmpdir())))) {
    return null;
  }
  try {
    const metaDir = path.join(homeDir, '.aispend-live');
    fs.mkdirSync(metaDir, { recursive: true });
    const file = path.join(metaDir, 'repo-root.txt');
    const resolved = path.resolve(repoRoot);
    const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (prev !== resolved) fs.writeFileSync(file, resolved + '\n', 'utf8');
    return file;
  } catch {
    return null;
  }
}

function resolveRepoRoot({ env = process.env, homeDir = os.homedir(), fallbackRepo = REPO_ROOT } = {}) {
  const candidates = [];
  if (env.AI_SPEND_HOME) candidates.push(env.AI_SPEND_HOME.trim());
  try {
    const breadcrumb = path.join(homeDir, '.aispend-live', 'repo-root.txt');
    if (fs.existsSync(breadcrumb)) {
      const saved = fs.readFileSync(breadcrumb, 'utf8').trim();
      if (saved) candidates.push(saved);
    }
  } catch {}
  if (fallbackRepo) candidates.push(fallbackRepo);
  if (process.platform === 'win32') {
    for (const ch of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      candidates.push(`${ch}:\\devland\\aispend-live`);
    }
  }
  for (const sub of ['aispend-live', path.join('dev', 'aispend-live'), path.join('code', 'aispend-live'), path.join('src', 'aispend-live'), path.join('devland', 'aispend-live')]) {
    candidates.push(path.join(homeDir, sub));
  }
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.statSync(path.join(c, 'tools', 'guard-go.js')).isFile()) return path.resolve(c);
    } catch {}
  }
  return null;
}

function parseGoArgs(argv = process.argv.slice(2)) {
  const opts = {
    native: false,
    installPi: false,
    setup: false,
    restart: false,
    watch: false,
    watchArgs: [],
    apply: false,
    hooks: false,
    dryRun: false,
    unattended: false,
    resume: false,
    listModels: false,
    prompt: null,
    stateDir: null,
    fromShim: false,
    project: process.cwd(),
    role: 'auto',
    url: DEFAULT_URL,
    color: !process.env.NO_COLOR && Boolean(process.stdout.isTTY),
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const lower = a.toLowerCase();
    if (a === '--help' || a === '-h' || lower === '-help') opts.help = true;
    else if (a === '--from-shim') opts.fromShim = true;
    else if (a === '--native') opts.native = true;
    else if (a === '--install-pi') opts.installPi = true;
    else if (a === '--setup') opts.setup = true;
    else if (lower === '--restart' || lower === '-restart') opts.restart = true;
    else if (lower === '--watch' || lower === '-watch') {
      opts.watch = true;
      // When invoked as `pi-guard -Watch ...`, forward remaining flags if not standard launcher flags
      if (a === '-Watch' || a === '-watch') {
        opts.watchOnly = true;
        opts.watchArgs = argv.slice(i + 1);
        break;
      }
    } else if (a === '--apply') opts.apply = true;
    else if (a === '--hooks') opts.hooks = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (lower === '--unattended' || lower === '-unattended') opts.unattended = true;
    else if (lower === '--resume' || lower === '-resume') opts.resume = true;
    else if (lower === '--list-models' || lower === '-listmodels') opts.listModels = true;
    else if (a === '--no-color') opts.color = false;
    else if (lower === '--prompt' || lower === '-prompt' || lower.startsWith('--prompt=')) {
      const val = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (val === undefined) throw new Error('--prompt requires text');
      opts.prompt = String(val);
    } else if (lower === '--project' || lower === '-projectpath' || lower.startsWith('--project=')) {
      const val = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (!val) throw new Error('--project requires a directory path');
      opts.project = path.resolve(val);
    } else if (lower === '--state-dir' || lower === '-statedirectory' || lower.startsWith('--state-dir=')) {
      const val = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (!val) throw new Error('--state-dir requires a directory path');
      opts.stateDir = path.resolve(val);
    } else if (a === '--role' || a.startsWith('--role=')) {
      opts.role = (a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i] || 'auto').trim().toLowerCase();
    } else if (a === '--url' || a.startsWith('--url=')) {
      opts.url = (a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i] || DEFAULT_URL).trim();
    } else if (!a.startsWith('-') && (opts.fromShim || i === 0)) {
      opts.project = path.resolve(a);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

function goUsageText() {
  return [
    'AI Spend Live — Cross-Platform Autopilot Launcher & Pi Installer',
    '',
    'Usage:',
    '  npm run go                     Start/sync controller (Autopilot ON) & open guarded Pi in cwd',
    '  npm run go:native              Start/sync controller & launch the best native CLI (AGY/Codex/Claude)',
    '  npm run pi:setup               Install pinned local .guard-runtime & configure pi-guard PATH shim',
    '  npm run pi:install             Show native Pi package setup & pi-guard PATH shim (pass --apply to write)',
    '  npm run guard:restart          Restart local Guard controller cleanly (Windows, macOS, Linux)',
    '  pi-guard [dir] [-Resume]       Launch Turn-1 Autopilot Pi from any folder',
    '',
    'Options:',
    '  --project <dir>   Target working directory (default: current directory)',
    '  --hooks           Install idempotent move-proof Guard hooks (Claude, Codex, AGY) in --project',
    '  --role <role>     Optional role hint: auto, orchestrator, implementor, verifier, grunt',
    '  --resume          Resume last Pi session (-Resume supported for shim compatibility)',
    '  --list-models     List discovered Pi Guard models without starting an interactive prompt (-ListModels)',
    '  --unattended      Start unattended overnight session (-Unattended)',
    '  --watch           Start background watchdog alongside unattended Pi (-Watch)',
    '  --prompt <text>   Initial task prompt for Pi (-Prompt)',
    '  --restart         Restart local controller on port 9021 (-Restart)',
    '  --setup           One-command cross-platform .guard-runtime + pi-guard setup',
    '  --dry-run         Print what would run without spawning an interactive CLI',
    '  --apply           Write ~/.pi/agent/settings.json & pi-guard shim (with --install-pi)',
  ].join('\n');
}

function spawnControllerDetached(stateDir, port = '9021') {
  fs.mkdirSync(stateDir, { recursive: true });
  const serverScript = path.join(REPO_ROOT, 'tools', 'usage-guard-server.js');
  const outFd = fs.openSync(path.join(stateDir, 'server.log'), 'a');
  const errFd = fs.openSync(path.join(stateDir, 'server-error.log'), 'a');
  const child = spawn(process.execPath, [serverScript, '--port', String(port), '--state-dir', stateDir], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
  });
  child.unref();
  fs.closeSync(outFd);
  fs.closeSync(errFd);
}

async function checkControllerHealth(endpoint) {
  try {
    const r = await fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(900) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function restartController({ url = DEFAULT_URL, stateDir = null } = {}) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname)) {
    throw new Error('Controller URL must be loopback http://127.0.0.1 or http://localhost');
  }
  const dir = stateDir || path.join(REPO_ROOT, '.guard-data', 'controller');
  await fetch(new URL('/api/shutdown', endpoint), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(1500),
  }).catch(() => {});

  for (let i = 0; i < 10; i++) {
    const h = await checkControllerHealth(endpoint);
    if (!h) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  // Fallback: check PID file if an older server instance without /api/shutdown is still holding the port
  const pidFile = path.join(dir, 'server.pid');
  if (await checkControllerHealth(endpoint)) {
    try {
      if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          try { process.kill(pid, 'SIGTERM'); } catch {}
          await new Promise((r) => setTimeout(r, 350));
        }
      }
    } catch {}
  }

  const port = endpoint.port || '9021';
  if (!(await checkControllerHealth(endpoint))) {
    spawnControllerDetached(dir, port);
  }
  let health = null;
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 200));
    health = await checkControllerHealth(endpoint);
    if (health && health.name === 'ai-spend-guard' && !health.demo) break;
  }
  if (!health || health.name !== 'ai-spend-guard' || health.demo) {
    throw new Error('The controller did not come back on port ' + port + '. Inspect server-error.log in ' + dir);
  }
  return { restarted: true, url: endpoint.origin, stateDir: dir };
}

async function ensureRunningController(rawUrl, { dryRun = false, stateDir = null, syncOnStart = true } = {}) {
  const endpoint = new URL(rawUrl);
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname)) {
    throw new Error('Controller URL must be loopback http://127.0.0.1 or http://localhost');
  }
  let health = await checkControllerHealth(endpoint);
  if (health && (health.name !== 'ai-spend-guard' || health.demo)) {
    throw new Error(`Port ${endpoint.port || '9021'} is occupied by another service or a demo controller.`);
  }
  let started = false;

  if (!health && !dryRun && (endpoint.port || '80') === '9021') {
    const dir = stateDir || path.join(REPO_ROOT, '.guard-data', 'controller');
    spawnControllerDetached(dir, '9021');
    for (let i = 0; i < 22; i++) {
      await new Promise((r) => setTimeout(r, 200));
      health = await checkControllerHealth(endpoint);
      if (health) {
        started = true;
        break;
      }
    }
  }

  if (health && !health.demo && !dryRun) {
    await fetch(new URL('/api/policy', endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autopilot: true, autoTune: true, autoRecover: true }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {});
    if (syncOnStart) {
      await fetch(new URL('/api/sync', endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }
  }

  return { online: Boolean(health && !health.demo), started };
}

function buildPiInstallPlan(repoRoot = REPO_ROOT, homeDir = os.homedir()) {
  const resolvedRepo = path.resolve(repoRoot);
  if (/["`\r\n]/.test(resolvedRepo)) {
    throw new Error('Repository path must not contain quotes or newlines');
  }
  const pkgDir = path.join(resolvedRepo, 'integrations', 'pi');
  const bridgeClaude = path.join(resolvedRepo, '.guard-runtime', 'pi-claude-code');
  const bridgeAgy = path.join(resolvedRepo, '.guard-runtime', 'node_modules', '@estebanforge', 'pi-antigravity-bridge');
  const piSettingsPath = path.join(homeDir, '.pi', 'agent', 'settings.json');
  const winShimPath = path.join(homeDir, '.local', 'bin', 'pi-guard.cmd');
  const posixShimPath = path.join(homeDir, '.local', 'bin', 'pi-guard');
  const shimPath = process.platform === 'win32' ? winShimPath : posixShimPath;
  const repoRootFile = path.join(homeDir, '.aispend-live', 'repo-root.txt');

  const packages = [pkgDir];
  if (fs.existsSync(bridgeClaude)) packages.push(bridgeClaude);
  if (fs.existsSync(bridgeAgy)) packages.push(bridgeAgy);

  const recommendedSettings = {
    $schema: 'https://pi.dev/schemas/settings.schema.json',
    defaultProvider: 'aispend',
    defaultModel: 'guard',
    defaultThinkingLevel: 'medium',
    cacheWarming: 'off',
    retry: { enabled: false },
    compaction: { enabled: false },
    packages,
  };

  const winRepo = resolvedRepo.replace(/\//g, '\\');
  const posixRepo = resolvedRepo.replace(/\\/g, '/');

  // Label-based batch shim avoids cmd.exe parentheses parsing bugs on paths with spaces or '(x86)'
  // and automatically heals across drive moves via repo-root.txt + drive scan.
  const winShim = [
    '@echo off',
    'setlocal',
    'set "AIS_REPO="',
    'if defined AI_SPEND_HOME if exist "%AI_SPEND_HOME%\\tools\\guard-go.js" set "AIS_REPO=%AI_SPEND_HOME%" & goto :run',
    'if exist "%USERPROFILE%\\.aispend-live\\repo-root.txt" set /p AIS_REPO=<"%USERPROFILE%\\.aispend-live\\repo-root.txt"',
    'if defined AIS_REPO if exist "%AIS_REPO%\\tools\\guard-go.js" goto :run',
    `set "AIS_REPO=${winRepo}"`,
    'if exist "%AIS_REPO%\\tools\\guard-go.js" goto :run',
    'for %%D in (C D E F G H I J K L M N O P Q R S T U V W X Y Z) do if exist "%%D:\\devland\\aispend-live\\tools\\guard-go.js" set "AIS_REPO=%%D:\\devland\\aispend-live" & goto :run',
    'if exist "%USERPROFILE%\\aispend-live\\tools\\guard-go.js" set "AIS_REPO=%USERPROFILE%\\aispend-live" & goto :run',
    'if exist "%USERPROFILE%\\dev\\aispend-live\\tools\\guard-go.js" set "AIS_REPO=%USERPROFILE%\\dev\\aispend-live" & goto :run',
    'echo AI Spend Live folder was not found (last known: "%AIS_REPO%"). 1>&2',
    'echo If you moved the repository, cd into it and run: npm run pi:install -- --apply 1>&2',
    'exit /b 1',
    ':run',
    'node "%AIS_REPO%\\tools\\guard-go.js" --from-shim %*',
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');

  const posixShim = [
    '#!/usr/bin/env sh',
    'AIS_REPO=""',
    'if [ -n "$AI_SPEND_HOME" ] && [ -f "$AI_SPEND_HOME/tools/guard-go.js" ]; then',
    '  AIS_REPO="$AI_SPEND_HOME"',
    'elif [ -f "$HOME/.aispend-live/repo-root.txt" ]; then',
    '  CANDIDATE=$(tr -d \'\\r\\n\' < "$HOME/.aispend-live/repo-root.txt")',
    '  if [ -n "$CANDIDATE" ] && [ -f "$CANDIDATE/tools/guard-go.js" ]; then',
    '    AIS_REPO="$CANDIDATE"',
    '  fi',
    'fi',
    `if [ -z "$AIS_REPO" ] && [ -f "${posixRepo}/tools/guard-go.js" ]; then`,
    `  AIS_REPO="${posixRepo}"`,
    'fi',
    'if [ -z "$AIS_REPO" ]; then',
    '  for d in "$HOME/aispend-live" "$HOME/dev/aispend-live" "$HOME/code/aispend-live" "$HOME/src/aispend-live" "$HOME/devland/aispend-live"; do',
    '    if [ -f "$d/tools/guard-go.js" ]; then',
    '      AIS_REPO="$d"',
    '      break',
    '    fi',
    '  done',
    'fi',
    'if [ -z "$AIS_REPO" ]; then',
    '  echo "AI Spend Live folder was not found." >&2',
    '  echo "If you moved the repository, cd into it and run: npm run pi:install -- --apply" >&2',
    '  exit 1',
    'fi',
    'exec node "$AIS_REPO/tools/guard-go.js" --from-shim "$@"',
    '',
  ].join('\n');

  return {
    repoRoot: resolvedRepo,
    homeDir,
    pkgDir,
    piSettingsPath,
    shimPath,
    winShimPath,
    posixShimPath,
    repoRootFile,
    recommendedSettings,
    winShim,
    posixShim,
  };
}

function applyPiInstall(plan) {
  recordRepoRoot(plan.repoRoot || REPO_ROOT, plan.homeDir || os.homedir(), { force: true });
  fs.mkdirSync(path.dirname(plan.piSettingsPath), { recursive: true });
  let existing = {};
  if (fs.existsSync(plan.piSettingsPath)) {
    existing = JSON.parse(fs.readFileSync(plan.piSettingsPath, 'utf8').replace(/^\uFEFF/, ''));
    fs.copyFileSync(plan.piSettingsPath, `${plan.piSettingsPath}.bak-${Date.now()}`);
  }
  const prevPackages = Array.isArray(existing.packages) ? existing.packages : [];
  // Prune stale aispend-live package paths from old drive letters so moving the repo never breaks `pi`
  const mergedPackages = prevPackages.filter((entry) => {
    const p = typeof entry === 'string' ? entry : entry?.source;
    if (typeof p !== 'string') return true;
    if (/[\\/]aispend-live[\\/](?:integrations[\\/]pi|\.guard-runtime)/i.test(p) && !fs.existsSync(p)) {
      return false;
    }
    return true;
  });
  for (const pkg of plan.recommendedSettings.packages) {
    const exists = mergedPackages.some((entry) => (typeof entry === 'string' ? entry : entry?.source) === pkg);
    if (!exists) mergedPackages.push(pkg);
  }
  const merged = {
    ...existing,
    defaultProvider: 'aispend',
    defaultModel: 'guard',
    defaultThinkingLevel: existing.defaultThinkingLevel || 'medium',
    cacheWarming: 'off',
    retry: { ...(existing.retry || {}), enabled: false },
    compaction: { ...(existing.compaction || {}), enabled: false },
    packages: mergedPackages,
  };
  fs.writeFileSync(plan.piSettingsPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');

  fs.mkdirSync(path.dirname(plan.shimPath), { recursive: true });
  if (fs.existsSync(plan.shimPath)) {
    fs.copyFileSync(plan.shimPath, `${plan.shimPath}.bak-${Date.now()}`);
  }
  if (process.platform === 'win32') {
    fs.writeFileSync(plan.shimPath, plan.winShim, 'utf8');
  } else {
    fs.writeFileSync(plan.shimPath, plan.posixShim, { encoding: 'utf8', mode: 0o755 });
    try { fs.chmodSync(plan.shimPath, 0o755); } catch {}
  }
  return { piSettingsPath: plan.piSettingsPath, shimPath: plan.shimPath, repoRootFile: plan.repoRootFile };
}

function getPortablePiPaths(repoRoot = REPO_ROOT) {
  const runtimeDir = path.join(repoRoot, '.guard-runtime');
  const cli = path.join(runtimeDir, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
  const claudeBridge = path.join(runtimeDir, 'pi-claude-code', 'src', 'index.ts');
  const agyBridge = path.join(runtimeDir, 'node_modules', '@estebanforge', 'pi-antigravity-bridge', 'extensions', 'index.ts');
  const guardExt = path.join(repoRoot, 'integrations', 'pi', 'index.ts');
  return { runtimeDir, cli, claudeBridge, agyBridge, guardExt };
}

function hasPortablePiRuntime(repoRoot = REPO_ROOT) {
  const p = getPortablePiPaths(repoRoot);
  return fs.existsSync(p.cli) && fs.existsSync(p.claudeBridge);
}

function runSubprocessInherit(spec, cwd, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd,
      stdio: 'inherit',
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
      env: { ...process.env, ...extraEnv },
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code && code !== 0) reject(new Error(`${path.basename(spec.command)} exited with status ${code}`));
      else resolve(0);
    });
  });
}

async function setupPortablePiRuntime({ repoRoot = REPO_ROOT, homeDir = os.homedir(), dryRun = false } = {}) {
  const paths = getPortablePiPaths(repoRoot);
  const steps = [];
  if (!fs.existsSync(paths.cli) || !fs.existsSync(paths.agyBridge)) {
    steps.push({
      label: 'Install pinned Pi coding agent & Antigravity bridge (--ignore-scripts)',
      spec: resolveCliCommand('npm', {
        baseArgs: ['install', '--prefix', paths.runtimeDir, '--ignore-scripts', PINNED_PI_AGENT, PINNED_AGY_BRIDGE],
      }),
    });
  }
  const claudeRepoDir = path.join(paths.runtimeDir, 'pi-claude-code');
  if (!fs.existsSync(paths.claudeBridge)) {
    steps.push({
      label: 'Clone official pi-claude-code bridge',
      spec: resolveCliCommand('git', { baseArgs: ['clone', PINNED_CLAUDE_REPO, claudeRepoDir] }),
    });
    steps.push({
      label: `Pin pi-claude-code to audited commit ${PINNED_CLAUDE_COMMIT.slice(0, 10)}`,
      spec: resolveCliCommand('git', { baseArgs: ['-C', claudeRepoDir, 'checkout', PINNED_CLAUDE_COMMIT] }),
    });
  }
  if (dryRun) return { dryRun: true, steps: steps.map((s) => s.label) };

  fs.mkdirSync(paths.runtimeDir, { recursive: true });
  for (const step of steps) {
    process.stdout.write(`▸ ${step.label}...\n`);
    await runSubprocessInherit(step.spec, repoRoot);
  }
  const plan = buildPiInstallPlan(repoRoot, homeDir);
  const applied = applyPiInstall(plan);
  process.stdout.write(`Portable Pi runtime & pi-guard shim ready (${applied.shimPath}).\n`);
  return { installedSteps: steps.length, ...applied };
}

function buildPortablePiInvocation(opts, repoRoot = REPO_ROOT) {
  const paths = getPortablePiPaths(repoRoot);
  const agentDir = path.join(repoRoot, '.guard-data', 'pi-agent');
  const stateDir = opts.stateDir || path.join(repoRoot, '.guard-data', 'controller');
  const args = [paths.cli, '--no-extensions', '-e', paths.claudeBridge];
  const env = {
    PI_CODING_AGENT_DIR: agentDir,
    AI_SPEND_GUARD_URL: opts.url,
    AI_SPEND_GUARD_ARTIFACTS: path.join(stateDir, 'artifacts'),
  };
  if (fs.existsSync(paths.agyBridge)) {
    env.AGY_ENGINE = process.env.AGY_ENGINE || 'acp';
    if (opts.unattended) {
      env.AGY_SKIP_PERMISSIONS = '1';
      env.AGY_ASK_TOOL = '0';
    }
    args.push('-e', paths.agyBridge);
  }
  args.push('-e', paths.guardExt, '--model', 'aispend/guard');
  if (opts.listModels) args.push('--list-models');
  else if (opts.resume) args.push('--continue');
  if (opts.prompt) args.push('--', opts.prompt);
  return { command: process.execPath, args, env, agentDir, stateDir };
}

async function launchPortablePi(opts, repoRoot = REPO_ROOT) {
  const inv = buildPortablePiInvocation(opts, repoRoot);
  if (opts.dryRun) {
    process.stdout.write(`Dry-run command: ${inv.command} ${inv.args.join(' ')}\n`);
    return inv;
  }
  fs.mkdirSync(inv.agentDir, { recursive: true });
  fs.mkdirSync(inv.stateDir, { recursive: true });
  const settingsFile = path.join(inv.agentDir, 'settings.json');
  if (!fs.existsSync(settingsFile)) {
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        defaultProvider: 'aispend',
        defaultModel: 'guard',
        defaultThinkingLevel: 'medium',
        cacheWarming: 'off',
        retry: { enabled: false },
        compaction: { enabled: false },
      }) + '\n',
      'utf8'
    );
  }
  if (opts.watch && !opts.listModels) {
    const watchdogScript = path.join(repoRoot, 'tools', 'guard-watchdog.js');
    const logFd = fs.openSync(path.join(inv.stateDir, 'watchdog.log'), 'a');
    const wd = spawn(process.execPath, [watchdogScript, '--project', opts.project], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
    wd.unref();
    fs.closeSync(logFd);
  }
  await new Promise((resolve, reject) => {
    const child = spawn(inv.command, inv.args, {
      cwd: opts.project,
      stdio: 'inherit',
      env: { ...process.env, ...inv.env },
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      process.exitCode = code ?? 0;
      resolve();
    });
  });
  return inv;
}

async function runGoCli(argv = process.argv.slice(2)) {
  recordRepoRoot(REPO_ROOT);
  const opts = parseGoArgs(argv);
  if (opts.help) {
    process.stdout.write(goUsageText() + '\n');
    return null;
  }

  if (opts.restart) {
    if (opts.dryRun) {
      process.stdout.write('Dry-run: would restart Guard controller on ' + opts.url + '\n');
      return { dryRun: true, restart: true };
    }
    const res = await restartController({ url: opts.url, stateDir: opts.stateDir });
    process.stdout.write(`AI Spend Guard restarted on ${res.url}\n`);
    return res;
  }

  if (opts.watchOnly) {
    const watchdogScript = path.join(REPO_ROOT, 'tools', 'guard-watchdog.js');
    const wdArgs = [watchdogScript, '--project', opts.project, ...opts.watchArgs];
    if (opts.dryRun) {
      process.stdout.write(`Dry-run: ${process.execPath} ${wdArgs.join(' ')}\n`);
      return { dryRun: true, watch: true };
    }
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, wdArgs, { cwd: opts.project, stdio: 'inherit' });
      child.on('error', reject);
      child.on('exit', (code) => {
        process.exitCode = code ?? 0;
        resolve();
      });
    });
    return { watch: true };
  }

  if (opts.setup) {
    return await setupPortablePiRuntime({ repoRoot: REPO_ROOT, dryRun: opts.dryRun });
  }

  if (opts.installPi) {
    const plan = buildPiInstallPlan();
    if (!opts.apply) {
      const binDir = path.dirname(plan.shimPath);
      const onPath = String(process.env.PATH || process.env.Path || '')
        .split(path.delimiter)
        .some((p) => p && path.resolve(p).toLowerCase() === path.resolve(binDir).toLowerCase());
      process.stdout.write([
        'AI Spend Live — Native Pi Package Setup (Dry-Run Preview)',
        '',
        '1. One-command full runtime + shim installer (recommended on a new machine):',
        '   npm run pi:setup',
        '',
        '2. Standard Pi CLI package install command (if using global pi):',
        `   pi install "${plan.pkgDir}"`,
        '',
        `3. Native Pi settings (${plan.piSettingsPath}):`,
        JSON.stringify(plan.recommendedSettings, null, 2),
        '',
        `4. Move-proof PATH command (${plan.shimPath}):`,
        '   pi-guard   (opens Turn-1 Autopilot Pi in any folder; auto-heals if repo moves)',
        ...(onPath ? [] : [`   Note: add "${binDir}" to your PATH if \`pi-guard\` is not found.`]),
        '',
        'Run `npm run pi:install -- --apply` to write settings.json (with .bak backup) and update pi-guard.',
      ].join('\n') + '\n');
      return plan;
    }
    const applied = applyPiInstall(plan);
    const binDir = path.dirname(applied.shimPath);
    const onPath = String(process.env.PATH || process.env.Path || '')
      .split(path.delimiter)
      .some((p) => p && path.resolve(p).toLowerCase() === path.resolve(binDir).toLowerCase());
    process.stdout.write(`Configured native Pi package in ${applied.piSettingsPath} and updated ${applied.shimPath}.\n`);
    if (!onPath) {
      process.stdout.write(`Note: "${binDir}" is not currently in PATH — add it once to run \`pi-guard\` from any directory.\n`);
    }
    process.stdout.write('Run `pi-guard` (or `npm run go`) — Autopilot is active from Turn 1.\n');
    return applied;
  }

  if (!fs.existsSync(opts.project)) {
    throw new Error(`Project directory does not exist: ${opts.project}`);
  }

  const ctrl = await ensureRunningController(opts.url, {
    dryRun: opts.dryRun,
    stateDir: opts.stateDir,
    syncOnStart: !opts.listModels,
  });
  if (opts.hooks && !opts.dryRun) {
    for (const h of ['agy', 'codex', 'claude']) {
      installHook(h, opts.project);
    }
    process.stdout.write(`Installed Guard hooks (agy, codex, claude) in ${opts.project}\n`);
  }

  const piAvailable = hasPortablePiRuntime();
  if (opts.listModels) {
    if (!piAvailable) {
      throw new Error('Portable Pi runtime (.guard-runtime) is not installed yet. Run `npm run pi:setup` first.');
    }
    await launchPortablePi(opts);
    return { surface: 'pi', listModels: true };
  }

  const checkin = await fetchCheckin({ url: opts.url, live: !ctrl.online });
  const usePi = !opts.native && piAvailable;

  if (usePi) {
    const opt = checkin.optimizer || {};
    const rp = opt.rolePlan || {};
    const lines = [
      '------------------------------------------------------------------------------',
      `AI SPEND AUTOPILOT | Controller: ${ctrl.online ? (ctrl.started ? 'Started & Synced' : 'Online & Synced') : 'Live Fallback'} · Autopilot: ON`,
      '------------------------------------------------------------------------------',
      `▸ Headline: ${opt.headline || 'Ready'}`,
    ];
    if (rp.summary) lines.push(`▸ Auto-Role Matrix: ${rp.summary}`);
    lines.push('▸ Pi Guard: Turn-1 Autopilot active (no /guard command needed — just type your task)');
    process.stdout.write(lines.join('\n') + '\n');

    const inv = await launchPortablePi(opts);
    return { surface: 'pi', args: inv.args, checkin };
  }

  // Native CLI launch path (--native, or automatic fallback when .guard-runtime is not installed)
  if (!opts.native && !piAvailable) {
    process.stdout.write('Note: Portable Pi runtime (.guard-runtime) not installed — launching winning native CLI directly (run `npm run pi:setup` anytime to enable Pi Guard).\n');
  }
  const decision = computeLaunchDecision(checkin, {
    mode: 'balanced',
    role: opts.role,
    tool: 'auto',
  });
  if (decision.tool === 'pi') {
    const fallbackNative = checkin.optimizer?.primaryProvider || 'agy';
    Object.assign(decision, computeLaunchDecision(checkin, { mode: 'balanced', role: opts.role, tool: fallbackNative }));
  }

  process.stdout.write(renderLaunchDecision(decision, opts.color) + '\n');
  if (opts.dryRun) {
    return { surface: 'native', decision, checkin };
  }
  if (!ALLOWED_NATIVE_BINS.has(decision.executable)) {
    throw new Error(`Refusing non-allowlisted executable: ${decision.executable}`);
  }
  const resolvedSpec = resolveCliCommand(decision.executable, {
    baseArgs: decision.args,
    ...(decision.executable === 'codex'
      ? { envVar: 'AI_SPEND_CODEX_COMMAND', winNodeScriptRel: ['node_modules', '@openai', 'codex', 'bin', 'codex.js'] }
      : decision.executable === 'agy'
        ? { envVar: 'AI_SPEND_AGY_COMMAND' }
        : {}),
  });
  await new Promise((resolve, reject) => {
    const child = spawn(resolvedSpec.command, resolvedSpec.args, {
      cwd: opts.project,
      stdio: 'inherit',
      windowsVerbatimArguments: Boolean(resolvedSpec.windowsVerbatimArguments),
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      process.exitCode = code ?? 0;
      resolve();
    });
  });
  return { surface: 'native', decision, checkin };
}

if (require.main === module) {
  runGoCli().catch((err) => {
    process.stderr.write(`Autopilot launch error: ${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseGoArgs,
  recordRepoRoot,
  resolveRepoRoot,
  buildPiInstallPlan,
  applyPiInstall,
  hasPortablePiRuntime,
  buildPortablePiInvocation,
  ensureRunningController,
  restartController,
  setupPortablePiRuntime,
  goUsageText,
};
