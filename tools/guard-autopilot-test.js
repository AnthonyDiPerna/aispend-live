'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { initialState, cleanPolicy, buildPlan, decide } = require('./usage-guard');
const { createGuardServer } = require('./usage-guard-server');
const { buildOptimizationPlan } = require('./subscription-optimizer');
const {
  classifyModelTier,
  classifyTaskRole,
  pickDiscoveredModelForRole,
  recommendedEffortForRole,
  buildNativeRolePlan,
  recommendSurface,
  buildModeProfiles,
  detectNewTopicHint,
} = require('./guard-roles');
const { analyzeTokenWaste } = require('./guard-waste');
const { parseLaunchArgs, computeLaunchDecision, renderLaunchDecision } = require('./guard-launch');
const { parseGoArgs, buildPiInstallPlan, applyPiInstall, resolveRepoRoot } = require('./guard-go');
const { resolveCliCommand } = require('./usage-collectors');
const { sanitize: sanitizeSnapshot } = require('./export-guard-snapshot');
const { nativeEvent } = require('./guard-native');
const { output: hookOutput, install: installHook } = require('./guard-hooks');
const { recordLesson, routePenalties } = require('./guard-learning');

const NOW = Date.parse('2026-11-28T12:00:00Z');
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const BANNED_JARGON = new RegExp('\\b' + 'lan' + 'es?\\b|du' + 'al[- ]po' + 'ol|arbit' + 'rage', 'i');

function obs(provider, windowId, usedPercent, resetHours, { windowMinutes = 10080, ageMinutes = 1, modelFamily = undefined } = {}) {
  return {
    provider,
    windowId,
    windowMinutes,
    usedPercent,
    resetAt: iso(NOW + resetHours * HOUR),
    observedAt: iso(NOW - ageMinutes * 60000),
    source: 'provider',
    ...(modelFamily ? { modelFamily } : {}),
  };
}

async function run() {
  // 1. Model tiering & role classification (Frontier plan -> Neon-med / Terra / Sonnet build -> Flash / Luna verify)
  assert.equal(classifyModelTier('gemini-4-carbon-high'), 'frontier');
  assert.equal(classifyModelTier('claude-opus-5-5'), 'frontier');
  assert.equal(classifyModelTier('gpt-6.2-sol'), 'frontier');
  assert.equal(classifyModelTier('gemini-4-neon-medium'), 'balanced');
  assert.equal(classifyModelTier('gpt-6.1-terra'), 'balanced');
  assert.equal(classifyModelTier('claude-sonnet-5'), 'balanced');
  assert.equal(classifyModelTier('gemini-3.8-flash'), 'fast');
  assert.equal(classifyModelTier('gpt-6-luna'), 'fast');
  assert.equal(classifyModelTier('claude-haiku-4-5'), 'fast');

  assert.equal(classifyTaskRole({ text: 'Architect and plan the multi-provider state machine' }).role, 'orchestrator');
  assert.equal(classifyTaskRole({ text: 'Implement the token waste detector and wire CLI flags' }).role, 'implementor');
  assert.equal(classifyTaskRole({ text: 'Review diff and verify regression test suite' }).role, 'verifier');
  assert.equal(classifyTaskRole({ text: 'Fix typo in README and update changelog' }).role, 'grunt');
  assert.equal(classifyTaskRole({ explicitRole: 'plan', text: 'Fix typo' }).role, 'orchestrator');
  assert.equal(recommendedEffortForRole('implementor', 'surplus', 'balanced'), 'medium', 'implementor defaults to medium effort to go fast and sip tokens');
  assert.equal(recommendedEffortForRole('orchestrator', 'surplus', 'teamwork'), 'xhigh');

  const catalog = [
    { group: 'agy', provider: 'antigravity', id: 'gemini-4-carbon', auth: 'subscription' },
    { group: 'agy', provider: 'antigravity', id: 'gemini-4-neon', auth: 'subscription' },
    { group: 'agy', provider: 'antigravity', id: 'gemini-3.8-flash', auth: 'subscription' },
    { group: 'agy', provider: 'antigravity', id: 'claude-sonnet-5', auth: 'subscription' },
  ];
  assert.equal(pickDiscoveredModelForRole(catalog, 'agy', 'orchestrator', { agyScope: 'gemini' }).model, 'gemini-4-carbon');
  assert.equal(pickDiscoveredModelForRole(catalog, 'agy', 'implementor', { agyScope: 'gemini' }).model, 'gemini-4-neon');
  assert.equal(pickDiscoveredModelForRole(catalog, 'agy', 'grunt', { agyScope: 'gemini' }).model, 'gemini-3.8-flash');
  assert.equal(pickDiscoveredModelForRole(catalog, 'agy', 'implementor', { agyScope: 'claude-gpt' }).model, 'claude-sonnet-5');

  // 2. Optimizer Role Split, Reset Burn-Down Schedule, Mode Profiles & Native-vs-Pi Surface Verdict
  {
    const s = initialState();
    s.observations = [
      obs('agy', 'gemini:weekly', 20, 18, { modelFamily: 'gemini' }), // 80% left, resets in 18h -> urgent surplus!
      obs('agy', 'claude-gpt:weekly', 10, 96, { modelFamily: 'claude-gpt' }), // 90% left
      obs('codex', 'codex:primary', 45, 72), // 55% left
      obs('claude', 'weekly', 88, 48), // 12% left -> hot
    ];
    const plan = buildPlan(s, NOW);
    const opt = buildOptimizationPlan(plan, null, NOW);
    assert.equal(BANNED_JARGON.test(JSON.stringify(opt)), false, 'zero banned jargon in extended optimizer output');
    assert.equal(opt.rolePlan.implementor.quotaLabel, 'AGY Gemini');
    assert.equal(opt.rolePlan.implementor.model, 'gemini-4-neon-medium', 'implementor picks Neon-medium on expiring AGY Gemini surplus');
    assert.notEqual(opt.rolePlan.verifier.quotaLabel, 'AGY Gemini', 'verifier cross-checks on a separate open quota');
    assert.equal(opt.surfaceAdvice.recommended, 'native', 'healthy surplus recommends direct native CLI');
    assert.equal(opt.modeProfiles.swarm.workers, 4, '80% AGY surplus enables 4-worker swarm');
    assert.equal(opt.resetSchedule[0].quotaLabel, 'AGY Gemini', 'resetSchedule orders soonest 18h reset first');
    assert.equal(opt.resetSchedule[0].phase, 'burn-surplus');

    // Fragmented tight quotas -> Surface Advisor flips to Pi Guard!
    const tightState = initialState();
    tightState.observations = [
      obs('agy', 'gemini:weekly', 78, 72, { modelFamily: 'gemini' }), // 22% left
      obs('codex', 'codex:primary', 81, 60), // 19% left
      obs('claude', 'weekly', 85, 48), // 15% left
    ];
    const tightOpt = buildOptimizationPlan(buildPlan(tightState, NOW), null, NOW);
    assert.equal(tightOpt.surfaceAdvice.recommended, 'pi', 'fragmented <35% quotas recommend Pi Guard auto-failover');
  }

  // 3. Token Waste Detector (all 7 detectors + 24h vs 7d empirical scorecard + zero PII)
  {
    const events = [];
    // 7-day baseline: 12 bloated turns averaging ~220k tokens
    for (let i = 0; i < 12; i++) {
      events.push({
        provider: 'codex',
        model: 'gpt-6.2-sol',
        sessionId: 'base-sess',
        timestampMs: NOW - 3 * 86400000 + i * 60000,
        totalTokens: 220000,
        tokens: { inputTokens: 215000, cachedInputTokens: 160000, outputTokens: 5000 },
      });
    }
    // Recent 24h: Codex >272k cliff turn + 5-turn >150k context gravity + tiny xhigh/fast turns + subagent fork bloat + zero-output churn + cold cache
    events.push({
      provider: 'codex',
      model: 'gpt-6.2-sol',
      sessionId: 'cliff-sess',
      timestampMs: NOW - 3600000,
      totalTokens: 310000,
      tokens: { inputTokens: 300000, cachedInputTokens: 200000, outputTokens: 10000 },
    });
    for (let i = 0; i < 5; i++) {
      events.push({
        provider: 'claude',
        model: 'claude-sonnet-5',
        sessionId: 'grav-sess',
        timestampMs: NOW - 3000000 + i * 10000,
        totalTokens: 185000,
        tokens: { inputTokens: 20000, cacheReadInputTokens: 160000, outputTokens: 5000 },
      });
    }
    for (let i = 0; i < 3; i++) {
      events.push({
        provider: 'codex',
        model: 'gpt-6.1-terra',
        sessionId: 'fast-tiny',
        timestampMs: NOW - 2000000 + i * 10000,
        totalTokens: 45000,
        reasoningEffort: 'xhigh',
        serviceTier: 'priority',
        tokens: { inputTokens: 44800, cachedInputTokens: 40000, outputTokens: 200 },
      });
    }
    events.push({
      provider: 'claude',
      model: 'claude-opus-5-5',
      sessionId: 'fork-sub',
      isSubagent: true,
      timestampMs: NOW - 1500000,
      totalTokens: 220000,
      tokens: { inputTokens: 5000, cacheCreationInputTokens: 210000, outputTokens: 5000 },
    });
    for (let i = 0; i < 3; i++) {
      events.push({
        provider: 'agy',
        model: 'gemini-4-neon',
        sessionId: 'zero-out',
        timestampMs: NOW - 1000000 + i * 5000,
        totalTokens: 30000,
        tokens: { inputTokens: 10000, cacheReadInputTokens: 20000, outputTokens: 0 },
      });
    }
    for (let i = 0; i < 10; i++) {
      events.push({
        provider: 'claude',
        model: 'claude-sonnet-5',
        sessionId: 'cold-cache',
        timestampMs: NOW - 800000 + i * 5000,
        totalTokens: 35000,
        tokens: { inputTokens: 30000, cacheReadInputTokens: 2000, outputTokens: 3000 },
      });
    }

    const s = initialState();
    s.observations = [
      obs('agy', 'gemini:weekly', 15, 16, { modelFamily: 'gemini' }), // 85% left expiring in 16h
      obs('claude', 'weekly', 92, 60), // 8% left (hot)
    ];
    const opt = buildOptimizationPlan(buildPlan(s, NOW), null, NOW);
    const waste = analyzeTokenWaste({
      events,
      optimizer: opt,
      impact: { totalInterventions: 4, estimatedInputTokensAvoided: 18500 },
      now: NOW,
    });

    const leakIds = new Set(waste.leaks.map((l) => l.id));
    assert.ok(leakIds.has('codex-272k-cliff'), 'detects Codex 272k 2x cliff');
    assert.ok(leakIds.has('context-gravity'), 'detects 5+ turn >150k context gravity');
    assert.ok(leakIds.has('effort-speed-mismatch'), 'detects overpowered tiny turns');
    assert.ok(leakIds.has('subagent-fork-bloat'), 'detects >180k subagent fork cache write');
    assert.ok(leakIds.has('retry-loop-churn'), 'detects zero-output retry churn');
    assert.ok(leakIds.has('low-cache-reuse'), 'detects <50% cold cache reuse');
    assert.ok(leakIds.has('expiring-surplus-agy'), 'detects expiring paid AGY surplus');

    assert.equal(waste.scorecard.baselineReady, true, '7d vs 24h empirical scorecard is active');
    assert.ok(waste.scorecard.deltas.tokensPerTurnDeltaPct < 0, 'proves leaner 24h tok/turn vs 220k baseline');
    assert.equal(waste.scorecard.guardMeasured.estimatedInputTokensAvoided, 18500);
    assert.equal(typeof waste.efficiencyScore, 'number');
    assert.equal(BANNED_JARGON.test(JSON.stringify(waste)), false);
  }

  // 4. Autopilot urgency ordering, Separate AGY Quotas & Cross-Window Load Spreader on Guard Server
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-autopilot-'));
    const server = createGuardServer({ stateDir: dir, sync: false, now: () => NOW });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const post = async (route, body) => {
      const res = await fetch(url + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return res.json();
    };
    try {
      await post('/api/observations', {
        observations: [
          obs('claude', 'weekly', 40, 120), // 60% left in 120h (low urgency: 0.42/h)
          obs('codex', 'codex:primary', 35, 24), // 65% left in 24h (high urgency!)
          obs('agy', 'gemini:weekly', 88, 96, { modelFamily: 'gemini' }), // 12% Gemini (hot)
          obs('agy', 'claude-gpt:weekly', 10, 20, { modelFamily: 'claude-gpt' }), // 90% Claude/GPT in 20h (highest urgency!)
        ],
      });
      await post('/api/models', {
        models: [
          { group: 'claude', provider: 'claude-code', id: 'claude-sonnet-5', auth: 'subscription' },
          { group: 'codex', provider: 'openai-codex', id: 'gpt-6.1-terra', auth: 'subscription' },
          { group: 'codex', provider: 'openai-codex', id: 'gpt-6.2-sol', auth: 'subscription' },
          { group: 'agy', provider: 'antigravity', id: 'gemini-4-neon', auth: 'subscription' },
          { group: 'agy', provider: 'antigravity', id: 'claude-sonnet-5-agy', auth: 'subscription' },
        ],
      });
      // Enable autopilot + swarm profile (static providerOrder still has claude first, but autopilot re-ranks!)
      await post('/api/policy', { autopilot: true, workProfile: 'swarm', providerOrder: ['claude', 'codex', 'agy'] });

      const avail = {
        availableProviders: ['claude', 'codex', 'agy'],
        availableModels: [
          'claude-code/claude-sonnet-5',
          'openai-codex/gpt-6.1-terra',
          'openai-codex/gpt-6.2-sol',
          'antigravity/gemini-4-neon',
          'antigravity/claude-sonnet-5-agy',
        ],
        contextTokens: 12000,
      };

      // Window 1: should route to expiring urgent route AND pick AGY's open Claude/GPT model (90% vs 12% Gemini!)
      const w1 = await post('/api/preflight', { ...avail, taskId: 'window-task-0001', role: 'implementor' });
      assert.equal(w1.action, 'continue');
      assert.equal(w1.provider, 'agy', 'autopilot overrides static claude-first order to burn expiring 20h AGY quota');
      assert.equal(w1.binding.model, 'claude-sonnet-5-agy', 'selects AGY separate Claude/GPT model because Gemini is at 12%');
      assert.equal(w1.recommendedThinkingLevel, 'medium');

      // Window 2 (while Window 1 lease is active!): Cross-Window Load Spreader shifts to Codex (65% in 24h)
      // and Role Router picks Frontier gpt-6.2-sol for orchestrator!
      const w2 = await post('/api/preflight', { ...avail, taskId: 'window-task-0002', role: 'orchestrator' });
      assert.equal(w2.action, 'continue');
      assert.equal(w2.provider, 'codex', 'load spreader assigns concurrent Window 2 to Codex instead of piling onto AGY');
      assert.equal(w2.binding.model, 'gpt-6.2-sol', 'orchestrator role selects Frontier gpt-6.2-sol');

      await post('/api/complete', { taskId: 'window-task-0001', leaseId: w1.leaseId, totalTokens: 8000 });
      await post('/api/complete', { taskId: 'window-task-0002', leaseId: w2.leaseId, totalTokens: 12000 });
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 5. Smart Launcher (guard-launch.js), Native Hook Coaching & Per-Role Learning Penalties
  {
    const s = initialState();
    s.observations = [
      obs('claude', 'weekly', 90, 48), // 10% hot
      obs('agy', 'gemini:weekly', 20, 22, { modelFamily: 'gemini' }), // 80% surplus
      obs('codex', 'codex:primary', 40, 80), // 60% surplus
    ];
    const plan = buildPlan(s, NOW);
    const checkin = { generatedAt: iso(NOW), optimizer: buildOptimizationPlan(plan, null, NOW), waste: { leaks: [] } };

    const implPlan = computeLaunchDecision(checkin, parseLaunchArgs(['--mode', 'teamwork', '--task', 'Implement the new parser module']));
    assert.equal(implPlan.role, 'implementor');
    assert.equal(implPlan.tool, 'agy');
    assert.equal(implPlan.model, 'gemini-4-neon-medium');
    const rendered = renderLaunchDecision(implPlan, false);
    assert.match(rendered, /Teamwork Multi-Terminal Split/);
    assert.equal(BANNED_JARGON.test(rendered), false);

    const codexOverride = computeLaunchDecision(checkin, parseLaunchArgs(['--tool', 'codex', '--role', 'plan']));
    assert.equal(codexOverride.tool, 'codex');
    assert.equal(codexOverride.model, 'gpt-6.2-sol');
    assert.match(codexOverride.command, /codex -m gpt-6\.2-sol/);

    // Native Hook Coaching: Claude is hot (10%) while AGY has 80% surplus -> emits rate-limited 1-line coaching note
    s.bindings = { claude: { provider: 'claude', model: 'sonnet' } };
    const ev1 = nativeEvent(s, { harness: 'claude', event: 'prompt', taskId: 'native-coach-1', eventId: 'ev-coach-001' }, NOW);
    assert.equal(ev1.action, 'continue');
    assert.ok(ev1.coachingNote && ev1.coachingNote.includes('Antigravity'), 'emits surplus coaching hint when current CLI is hot');
    const wireOut = hookOutput('claude', 'UserPromptSubmit', ev1);
    assert.equal(wireOut.hookSpecificOutput.additionalContext, ev1.coachingNote);

    const ev2 = nativeEvent(s, { harness: 'claude', event: 'prompt', taskId: 'native-coach-1', eventId: 'ev-coach-002' }, NOW + 60000);
    assert.equal(ev2.coachingNote, undefined, 'rate-limits coaching notes within 10 minutes so prompts are never spammed');

    // Per-role route penalties in guard-learning.js
    recordLesson(s, { kind: 'loop-block', provider: 'codex', model: 'gpt-6.1-terra', role: 'implementor' }, NOW);
    recordLesson(s, { kind: 'loop-block', provider: 'codex', model: 'gpt-6.1-terra', role: 'implementor' }, NOW);
    const pens = routePenalties(s, 'implementor', NOW);
    assert.ok(pens['codex/gpt-6.1-terra'] >= 8, 'repeated loop blocks penalize that model for implementor tie-breaks');

    // Zero-command guard-go.js, cross-OS shim generation, repo-move healing & CLI resolution
    assert.equal(parseGoArgs(['--native', '--dry-run']).native, true);
    assert.equal(parseGoArgs(['--install-pi', '--apply']).apply, true);
    assert.equal(parseGoArgs(['--from-shim', 'C:\\tmp\\my-proj', '-Resume', '-ListModels']).resume, true);
    assert.equal(parseGoArgs(['--from-shim', 'C:\\tmp\\my-proj', '-ListModels']).listModels, true);
    assert.equal(parseGoArgs(['-Restart']).restart, true);
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-pi-home-'));
    try {
      // Seed a stale C:\ drive package path to verify applyPiInstall prunes moved/dead paths
      const staleSettingsDir = path.join(tmpHome, '.pi', 'agent');
      fs.mkdirSync(staleSettingsDir, { recursive: true });
      fs.writeFileSync(
        path.join(staleSettingsDir, 'settings.json'),
        JSON.stringify({ packages: ['Z:\\nonexistent-old-drive\\aispend-live\\integrations\\pi', 'custom-user-pkg'] })
      );
      const repoRoot = path.resolve(__dirname, '..');
      const piPlan = buildPiInstallPlan(repoRoot, tmpHome);
      assert.match(piPlan.winShim, /repo-root\.txt/, 'Windows shim checks repo-root.txt breadcrumb');
      assert.match(piPlan.winShim, /guard-go\.js" --from-shim %\*/, 'Windows shim delegates to pure-Node guard-go.js');
      assert.match(piPlan.posixShim, /^#!\/usr\/bin\/env sh/, 'POSIX shim has portable sh shebang');
      assert.match(piPlan.posixShim, /exec node "\$AIS_REPO\/tools\/guard-go\.js" --from-shim "\$@"/, 'POSIX shim execs guard-go.js');

      const applied = applyPiInstall(piPlan);
      const written = JSON.parse(fs.readFileSync(applied.piSettingsPath, 'utf8'));
      assert.equal(written.defaultProvider, 'aispend');
      assert.equal(written.defaultModel, 'guard');
      assert.ok(written.packages.includes('custom-user-pkg'), 'preserves unrelated user packages');
      assert.ok(!written.packages.some((p) => String(p).includes('nonexistent-old-drive')), 'prunes dead old-drive aispend-live paths');
      assert.ok(written.packages.some((p) => String(p).endsWith(path.join('integrations', 'pi'))));
      assert.equal(fs.readFileSync(applied.repoRootFile, 'utf8').trim(), repoRoot);

      // Repo-move resolution: even if fallbackRepo points to a stale path, repo-root.txt resolves the moved repo!
      const resolvedMoved = resolveRepoRoot({
        env: {},
        homeDir: tmpHome,
        fallbackRepo: 'Z:\\moved-away\\aispend-live',
      });
      assert.equal(resolvedMoved, repoRoot, 'resolveRepoRoot heals moved repo via ~/.aispend-live/repo-root.txt');

      // Move-proof hook runner writes ~/.aispend-live/guard-hooks.js
      const projDir = path.join(tmpHome, 'sample-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const hookFile = installHook('claude', projDir, { homeDir: tmpHome, repoRoot });
      const hookCfg = JSON.parse(fs.readFileSync(hookFile, 'utf8'));
      const cmdStr = hookCfg.hooks.PreToolUse[0].hooks[0].command;
      assert.ok(cmdStr.includes('.aispend-live/guard-hooks.js'), 'project hook points to move-proof home forwarder');
      assert.ok(fs.existsSync(path.join(tmpHome, '.aispend-live', 'guard-hooks.js')));

      // Cross-OS CLI resolution: fnm/nvm npm shim extraction on win32 + homebrew bin discovery on darwin
      const fakeBin = path.join(tmpHome, 'fnm-bin');
      const fakeMod = path.join(fakeBin, 'node_modules', '@openai', 'codex', 'bin');
      fs.mkdirSync(fakeMod, { recursive: true });
      const fakeCodexJs = path.join(fakeMod, 'codex.js');
      fs.writeFileSync(fakeCodexJs, '// stub\n');
      fs.writeFileSync(path.join(fakeBin, 'codex.cmd'), '@ECHO off\r\n"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
      const winResolved = resolveCliCommand('codex', {
        baseArgs: ['app-server', '--stdio'],
        platform: 'win32',
        env: { PATH: fakeBin },
        homeDir: tmpHome,
        execPath: '/custom/node',
      });
      assert.equal(winResolved.command, '/custom/node');
      assert.equal(winResolved.args[0], fakeCodexJs, 'extracts underlying .js entrypoint from non-default PATH .cmd shim');

      const macBin = path.join(tmpHome, 'homebrew-bin');
      fs.mkdirSync(macBin, { recursive: true });
      const macAgy = path.join(macBin, 'agy');
      fs.writeFileSync(macAgy, '#!/bin/sh\n');
      const macResolved = resolveCliCommand('agy', {
        baseArgs: ['--print', '/usage'],
        platform: 'darwin',
        env: { PATH: '/usr/bin:/bin' },
        extraDirs: [macBin],
        homeDir: tmpHome,
      });
      assert.equal(macResolved.command, macAgy, 'discovers POSIX binary across fallback directories');
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }

    // Snapshot sanitization preserves rolePlan, surfaceAdvice, resetSchedule & waste while stripping paths
    const dirtyState = {
      ...plan,
      optimizer: checkin.optimizer,
      waste: {
        efficiencyScore: 78,
        proofHeadline: '24h vs 7d baseline: 120k tok/turn in C:\\Users\\dev\\secret',
        scorecard: { baselineReady: true, current24h: { turns: 10, tokensPerTurn: 120000 }, baseline7d: { turns: 40, tokensPerTurn: 150000 }, deltas: { tokensPerTurnDeltaPct: -20, wasteDeltaPts: -8 }, subscriptionCapturePct: 82 },
        leaks: [{ id: 'context-gravity', severity: 'high', provider: 'claude', title: 'Leak in C:\\Users\\dev\\repo', impactSummary: '160k streak', fixCommand: '/clear' }],
      },
    };
    const cleanSnap = sanitizeSnapshot(dirtyState, 'test');
    assert.ok(cleanSnap.optimizer.rolePlan.implementor.model);
    assert.ok(cleanSnap.optimizer.surfaceAdvice.recommended);
    assert.equal(cleanSnap.waste.efficiencyScore, 78);
    assert.ok(!/[A-Za-z]:\\/.test(JSON.stringify(cleanSnap)), 'sanitizeSnapshot strips any Windows paths');

    // Topic-shift & heavy-context detector (detectNewTopicHint)
    const priorAudioTurns = [
      'fix the webgl audio spatializer buffer underrun in mixer.ts',
      'adjust the lowpass filter cutoff resonance for footsteps',
      'verify audio gain staging across menu transitions',
    ];
    const shifted = detectNewTopicHint({
      promptText: 'design the postgres leaderboard migration schema and indexes',
      priorUserTexts: priorAudioTurns,
      contextTokens: 168000,
      maxContextTokens: 80000,
    });
    assert.equal(shifted?.kind, 'new-topic');
    assert.equal(shifted?.savedK, 164);
    assert.match(shifted?.message || '', /Looks like a new convo.*\/guard-new.*~164k tokens\/turn/);

    const continuationFollowUp = detectNewTopicHint({
      promptText: 'if i do it for just the title screen does that change anything',
      priorUserTexts: priorAudioTurns,
      contextTokens: 52000,
      maxContextTokens: 80000,
    });
    assert.equal(continuationFollowUp, null, 'anaphoric continuation below 80% ceiling does not falsely claim a new topic');

    const heavyContinuation = detectNewTopicHint({
      promptText: 'if i do it for just the title screen does that change anything',
      priorUserTexts: priorAudioTurns,
      contextTokens: 168000,
      maxContextTokens: 80000,
    });
    assert.equal(heavyContinuation?.kind, 'heavy-context');
    assert.match(heavyContinuation?.message || '', /~164k tokens\/turn/);
  }

  console.log('Autopilot, separate AGY quotas, role router, work profiles, load spreader, waste scorecard, smart launcher, and native coaching tests passed');
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
