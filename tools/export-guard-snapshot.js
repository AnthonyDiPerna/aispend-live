#!/usr/bin/env node
// Export a sanitized snapshot of the local Guard controller for the public site.
// Output holds percentages, hashed task IDs, counters, model IDs, optimizer guidance, and policy values only:
// no prompts, paths, account identity, or file names. Usage:
//   node tools/export-guard-snapshot.js [--url http://127.0.0.1:9021] [--state-dir <dir>] [--out public/guard-snapshot.json]
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { buildPlan } = require('./usage-guard');

function loadOptimizer() {
  try {
    return require('./subscription-optimizer');
  } catch {
    return null;
  }
}

function flag(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const span = (h) => !Number.isFinite(h) || h < 0 ? null : h < 1 ? Math.max(1, Math.round(h * 60)) + 'm' : h < 48 ? Math.round(h) + 'h' : Math.round(h / 24) + 'd';
const PATH_TEXT_RE = /[A-Za-z]:\\[^\s"'`,)]+|\/(?:Users|home|var|tmp|etc|opt|mnt|Volumes)\/[^\s"'`,)]+|~\/[^\s"'`,)]+/g;
const stripPath = (value, maxLen = 220) => String(value == null ? '' : value).replace(PATH_TEXT_RE, '<path>').slice(0, maxLen);
const numOrNull = (value) => (value != null && Number.isFinite(Number(value)) ? Math.round(Number(value) * 10) / 10 : null);
const ALLOWED_PROVIDERS = new Set(['claude', 'codex', 'agy']);

async function buildLiveSnapshotState() {
  const { collectLive } = require('./checkin-cli');
  const { initialState, mergeObservations } = require('./usage-guard');
  const { fetchClaudeUsage, fetchCodexUsage, fetchAgyUsage } = require('./usage-collectors');
  const { parseAllUsage } = require('./ai-spend-dashboard-server');
  const { buildUsageInsights } = require('./usage-insights');
  const { analyzeTokenWaste } = require('./guard-waste');

  const now = Date.now();
  const st = initialState();
  st.policy.autopilot = true;
  for (const [prov, fn] of [['claude', () => fetchClaudeUsage({ now })], ['codex', () => fetchCodexUsage({ now })], ['agy', () => fetchAgyUsage({ now })]]) {
    try {
      const res = await fn();
      if (Array.isArray(res?.observations) && res.observations.length) {
        st.observations = mergeObservations(st.observations, res.observations, now);
      }
      if (res?.resetCredits) {
        st.resetCredits = st.resetCredits || {};
        st.resetCredits[prov] = res.resetCredits;
      }
    } catch {}
  }
  let insights = null;
  let events = [];
  try {
    const sources = await parseAllUsage({ days: 7 });
    const seen = new Set();
    for (const s of sources) {
      for (const e of s.events || []) {
        const key = e.dedupeKey || `${e.provider}:${e.sessionId}:${e.turnIndex}:${e.timestampMs}:${e.totalTokens}`;
        if (!seen.has(key)) {
          seen.add(key);
          events.push(e);
        }
      }
    }
    insights = buildUsageInsights(events, sources.flatMap((s) => s.sessions || []), now);
  } catch {}

  const plan = buildPlan(st, now);
  const optMod = loadOptimizer();
  const optimizer = optMod ? optMod.buildOptimizationPlan(plan, insights, now) : null;
  const waste = analyzeTokenWaste({ events, insights, optimizer, now });
  void collectLive;
  return {
    public: {
      ...plan,
      optimizer,
      waste,
      tasks: [],
      events: [],
      impact: {},
      insights,
      accounting: {},
    },
    source: 'live-collectors',
  };
}

async function loadState(url, stateDir, forceLive = false) {
  if (forceLive) return buildLiveSnapshotState();
  if (url) {
    try {
      const r = await fetch(new URL('/api/state', url), { signal: AbortSignal.timeout(5000) });
      if (r.ok) return { public: await r.json(), source: 'controller' };
    } catch {}
  }
  const file = path.join(stateDir, 'state.json');
  if (!fs.existsSync(file)) return buildLiveSnapshotState();
  const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const now = Date.now();
  const plan = buildPlan(raw, now);
  const optMod = loadOptimizer();
  const optimizer = optMod && typeof optMod.buildOptimizationPlan === 'function'
    ? optMod.buildOptimizationPlan(plan, raw.insights || null, now)
    : null;
  let waste = raw.waste || null;
  if (!waste) {
    try {
      const { analyzeTokenWaste } = require('./guard-waste');
      waste = analyzeTokenWaste({ events: [], insights: raw.insights || null, optimizer, impact: raw.impact || null, now });
    } catch {}
  }
  return {
    public: {
      ...plan,
      optimizer,
      waste,
      tasks: Object.values(raw.tasks || {}),
      events: raw.events || [],
      impact: raw.impact || {},
      insights: raw.insights || null,
      accounting: raw.accounting || {},
    },
    source: 'state-file',
  };
}

// Footer text exactly as the Pi extension renders it, for the site example.
function footer(state, currentGroup) {
  const labels = { claude: 'Claude', codex: 'Codex', agy: 'AGY' };
  const order = state.policy?.providerOrder || ['claude', 'codex', 'agy'];
  const lowest = (p) => p.windows.filter((w) => w.applies).sort((a, b) => a.remainingPercent - b.remainingPercent)[0];
  const rows = order.map((id) => state.providers.find((p) => p.provider === id)).filter(Boolean).map((p) => ({ p, w: lowest(p) }));
  const cells = rows.map(({ p, w }) => {
    const active = p.provider === currentGroup;
    let cell = (active ? '▸' : '') + labels[p.provider] + ' ' + (w ? Math.max(0, w.remainingPercent).toFixed(0) + '%' : '?');
    if (p.status === 'depleted') cell += '∅';
    if (p.status === 'blocked') cell += '⛔';
    if (active && w && Number.isFinite(w.slopePercentPerHour) && w.slopePercentPerHour >= 0.1) cell += ' −' + (w.slopePercentPerHour < 1 ? w.slopePercentPerHour.toFixed(1) : Math.round(w.slopePercentPerHour)) + '%/h';
    return cell;
  });
  const current = rows.find((r) => r.p.provider === currentGroup);
  const fallback = rows.find((r) => r.p.provider !== currentGroup && r.p.status === 'ready' && r.w && r.w.remainingPercent > (state.policy?.reservePercent ?? 10));
  const bridge = rows.find((r) => r.p.provider === state.policy?.bridgeProvider && r.p.provider !== currentGroup);
  let next = '';
  if (current && ['depleted', 'stale', 'verify-reset', 'blocked'].includes(current.p.status)) next = fallback ? 'switch to ' + labels[fallback.p.provider] : 'wait for a fresh reading';
  else if (current?.w && Number.isFinite(current.w.depletionHours) && current.w.depletionHours < current.w.hoursLeft) next = labels[current.p.provider] + ' runs out in ' + span(current.w.depletionHours) + (fallback ? ', then ' + labels[fallback.p.provider] : '');
  else if (bridge?.w) next = labels[bridge.p.provider] + ' resets in ' + span(bridge.w.hoursLeft);
  else if (current?.w) next = labels[current.p.provider] + ' resets in ' + span(current.w.hoursLeft);
  return 'Guard · ' + cells.join(' · ') + (next ? ' · next: ' + next : '');
}

function sanitizeOptimizer(opt) {
  if (!opt || typeof opt !== 'object') return null;
  const providers = Array.isArray(opt.providers)
    ? opt.providers
      .filter((p) => p && ALLOWED_PROVIDERS.has(p.provider))
      .map((p) => ({
        provider: p.provider,
        label: stripPath(p.label || p.provider, 40),
        status: stripPath(p.status || 'unknown', 32),
        utilizationState: stripPath(p.utilizationState || 'unknown', 32),
        remainingPercent: p.remainingPercent != null && Number.isFinite(Number(p.remainingPercent)) ? Math.round(Math.max(0, Number(p.remainingPercent))) : null,
        usablePercent: p.usablePercent != null && Number.isFinite(Number(p.usablePercent)) ? Math.round(Math.max(0, Number(p.usablePercent))) : null,
        resetIn: p.resetIn ? stripPath(p.resetIn, 24) : (Number.isFinite(Number(p.hoursLeft)) ? span(Number(p.hoursLeft)) : null),
        resetAt: p.resetAt || null,
        hoursLeft: numOrNull(p.hoursLeft),
        targetPercentPerDay: numOrNull(p.targetPercentPerDay),
        projectedUnusedAtReset: numOrNull(p.projectedUnusedAtReset),
        bankedResets: p.bankedResets != null && Number.isFinite(Number(p.bankedResets))
          ? Number(p.bankedResets)
          : (p.bankedResets && Number.isFinite(Number(p.bankedResets.availableCount)) ? Number(p.bankedResets.availableCount) : 0),
        windows: Array.isArray(p.windows) ? p.windows.map((w) => ({
          windowId: stripPath(w.windowId || w.id || '', 48),
          modelFamily: w.modelFamily ? stripPath(w.modelFamily, 32) : null,
          label: stripPath(w.label || w.windowId || w.id || '', 64),
          remainingPercent: w.remainingPercent != null && Number.isFinite(Number(w.remainingPercent)) ? Math.round(Math.max(0, Number(w.remainingPercent))) : null,
          resetIn: w.resetIn ? stripPath(w.resetIn, 24) : (Number.isFinite(Number(w.hoursLeft)) ? span(Number(w.hoursLeft)) : null),
          status: stripPath(w.status || 'unknown', 32),
          applies: Boolean(w.applies),
        })) : [],
        playbook: p.playbook && typeof p.playbook === 'object' ? {
          mode: stripPath(p.playbook.mode || 'steady', 24),
          headline: stripPath(p.playbook.headline || '', 160),
          badges: Array.isArray(p.playbook.badges) ? p.playbook.badges.slice(0, 8).map((b) => stripPath(b, 48)) : [],
          knobs: Array.isArray(p.playbook.knobs) ? p.playbook.knobs.slice(0, 8).map((k) => {
            const st = String(k && k.state || 'steady').toLowerCase();
            return {
              id: stripPath(k && k.id || '', 40),
              label: stripPath(k && k.label || '', 64),
              state: ['boost', 'steady', 'tighten', 'off'].includes(st) ? st : 'steady',
              value: stripPath(k && k.value || '', 80),
              reason: stripPath(k && k.reason || '', 180),
              ...(k && k.command ? { command: stripPath(k.command, 80) } : {}),
            };
          }) : [],
          guidance: Array.isArray(p.playbook.guidance) ? p.playbook.guidance.slice(0, 6).map((g) => stripPath(g, 200)) : [],
          commands: Array.isArray(p.playbook.commands) ? p.playbook.commands.slice(0, 6).map((c) => stripPath(c, 80)) : [],
        } : null,
      }))
    : [];
  const alerts = Array.isArray(opt.alerts)
    ? opt.alerts.slice(0, 10).map((a) => ({
      kind: stripPath(a.kind || 'info', 32),
      severity: stripPath(a.severity || 'info', 16),
      provider: a.provider && ALLOWED_PROVIDERS.has(a.provider) ? a.provider : null,
      title: stripPath(a.title || '', 120),
      detail: stripPath(a.detail || '', 220),
      command: a.command ? stripPath(a.command, 80) : null,
    }))
    : [];
  const nextUnlock = opt.nextUnlock && typeof opt.nextUnlock === 'object'
    ? {
      provider: ALLOWED_PROVIDERS.has(opt.nextUnlock.provider) ? opt.nextUnlock.provider : null,
      windowId: opt.nextUnlock.windowId ? stripPath(opt.nextUnlock.windowId, 48) : null,
      resetAt: opt.nextUnlock.resetAt || null,
      hoursLeft: numOrNull(opt.nextUnlock.hoursLeft),
      resetIn: Number.isFinite(Number(opt.nextUnlock.hoursLeft)) ? span(Number(opt.nextUnlock.hoursLeft)) : null,
      label: stripPath(opt.nextUnlock.label || '', 80),
    }
    : null;
  const quickCommands = Array.isArray(opt.quickCommands)
    ? opt.quickCommands.slice(0, 8).map((q) => ({
      tool: stripPath(q.tool || '', 24),
      label: stripPath(q.label || '', 60),
      command: stripPath(q.command || '', 80),
      why: stripPath(q.why || '', 140),
    }))
    : [];
  const sanitizeRoleSlot = (slot) => {
    if (!slot || typeof slot !== 'object') return null;
    return {
      role: stripPath(slot.role || '', 24),
      provider: ALLOWED_PROVIDERS.has(slot.provider) ? slot.provider : null,
      quotaLabel: stripPath(slot.quotaLabel || '', 48),
      model: slot.model ? stripPath(slot.model, 64) : null,
      effort: slot.effort ? stripPath(slot.effort, 16) : null,
      cliCommand: slot.cliCommand ? stripPath(slot.cliCommand, 96) : null,
      slashCommand: slot.slashCommand ? stripPath(slot.slashCommand, 64) : null,
      why: stripPath(slot.why || '', 200),
    };
  };
  const rolePlan = opt.rolePlan && typeof opt.rolePlan === 'object'
    ? {
      summary: stripPath(opt.rolePlan.summary || '', 200),
      orchestrator: sanitizeRoleSlot(opt.rolePlan.orchestrator),
      implementor: sanitizeRoleSlot(opt.rolePlan.implementor),
      verifier: sanitizeRoleSlot(opt.rolePlan.verifier),
      grunt: sanitizeRoleSlot(opt.rolePlan.grunt),
    }
    : null;
  const surfaceAdvice = opt.surfaceAdvice && typeof opt.surfaceAdvice === 'object'
    ? {
      recommended: opt.surfaceAdvice.recommended === 'pi' ? 'pi' : 'native',
      headline: stripPath(opt.surfaceAdvice.headline || '', 160),
      why: stripPath(opt.surfaceAdvice.why || '', 220),
      command: opt.surfaceAdvice.command ? stripPath(opt.surfaceAdvice.command, 100) : null,
    }
    : null;
  const resetSchedule = Array.isArray(opt.resetSchedule)
    ? opt.resetSchedule
      .filter((r) => r && ALLOWED_PROVIDERS.has(r.provider))
      .slice(0, 6)
      .map((r) => ({
        provider: r.provider,
        quotaLabel: stripPath(r.quotaLabel || '', 40),
        remainingPercent: numOrNull(r.remainingPercent),
        hoursLeft: numOrNull(r.hoursLeft),
        targetPercentPerDay: numOrNull(r.targetPercentPerDay),
        phase: stripPath(r.phase || 'pace-steadily', 32),
        guidance: stripPath(r.guidance || '', 200),
      }))
    : [];
  return {
    headline: stripPath(opt.headline || '', 180),
    strategy: stripPath(opt.strategy || 'balanced', 24),
    primaryProvider: ALLOWED_PROVIDERS.has(opt.primaryProvider) ? opt.primaryProvider : null,
    secondaryProvider: ALLOWED_PROVIDERS.has(opt.secondaryProvider) ? opt.secondaryProvider : null,
    nextUnlock,
    recommendedOrder: Array.isArray(opt.recommendedOrder) ? opt.recommendedOrder.filter((id) => ALLOWED_PROVIDERS.has(id)) : [],
    providers,
    alerts,
    quickCommands,
    ...(rolePlan ? { rolePlan } : {}),
    ...(surfaceAdvice ? { surfaceAdvice } : {}),
    ...(resetSchedule.length ? { resetSchedule } : {}),
  };
}

function sanitizeWaste(rawWaste) {
  if (!rawWaste || typeof rawWaste !== 'object') return null;
  const sc = rawWaste.scorecard || {};
  const cleanBucket = (b) => b && typeof b === 'object' ? {
    turns: Number.isFinite(Number(b.turns)) ? Math.round(Number(b.turns)) : 0,
    tokensPerTurn: Number.isFinite(Number(b.tokensPerTurn)) ? Math.round(Number(b.tokensPerTurn)) : null,
    medianTokensPerTurn: Number.isFinite(Number(b.medianTokensPerTurn)) ? Math.round(Number(b.medianTokensPerTurn)) : null,
    cacheReusePct: numOrNull(b.cacheReusePct),
    frontierSharePct: numOrNull(b.frontierSharePct),
    workhorseSharePct: numOrNull(b.workhorseSharePct),
    preventableWastePct: numOrNull(b.preventableWastePct),
  } : null;
  return {
    efficiencyScore: Number.isFinite(Number(rawWaste.efficiencyScore)) ? Math.round(Number(rawWaste.efficiencyScore)) : null,
    proofHeadline: stripPath(rawWaste.proofHeadline || '', 220),
    scorecard: {
      baselineReady: Boolean(sc.baselineReady),
      current24h: cleanBucket(sc.current24h),
      baseline7d: cleanBucket(sc.baseline7d),
      deltas: {
        tokensPerTurnDeltaPct: numOrNull(sc.deltas?.tokensPerTurnDeltaPct),
        wasteDeltaPts: numOrNull(sc.deltas?.wasteDeltaPts),
      },
      subscriptionCapturePct: numOrNull(sc.subscriptionCapturePct),
    },
    leaks: Array.isArray(rawWaste.leaks) ? rawWaste.leaks.slice(0, 5).map((l) => ({
      id: stripPath(l.id || '', 48),
      severity: ['high', 'medium', 'low'].includes(l.severity) ? l.severity : 'medium',
      provider: ALLOWED_PROVIDERS.has(l.provider) ? l.provider : null,
      title: stripPath(l.title || '', 120),
      impactSummary: stripPath(l.impactSummary || '', 180),
      fixCommand: l.fixCommand ? stripPath(l.fixCommand, 64) : null,
    })) : [],
  };
}

function sanitize(state, source) {
  const now = Date.now();
  const providers = (state.providers || []).filter((p) => p.provider !== 'api').map((p) => {
    const rows = (p.windows || []).filter((w) => w.applies).sort((a, b) => a.remainingPercent - b.remainingPercent);
    const w = rows[0];
    return {
      provider: p.provider,
      status: p.status,
      blocked: p.status === 'blocked',
      configured: Boolean(p.configured),
      model: p.binding?.model || null,
      remainingPercent: w ? Math.round(Math.max(0, w.remainingPercent)) : null,
      resetIn: w ? span(w.hoursLeft) : null,
      resetAt: w?.resetAt || null,
      burnPercentPerHour: w && Number.isFinite(w.slopePercentPerHour) ? Math.round(w.slopePercentPerHour * 10) / 10 : null,
      runOutIn: w && Number.isFinite(w.depletionHours) && w.depletionHours < w.hoursLeft ? span(w.depletionHours) : null,
      windows: (p.windows || []).map((x) => ({
        id: x.windowId,
        modelFamily: x.modelFamily || null,
        remainingPercent: Math.round(Math.max(0, x.remainingPercent)),
        resetIn: span(x.hoursLeft),
        applies: Boolean(x.applies),
      })),
    };
  });
  const policy = state.policy || {};
  // Collapse bursts: the same intervention kind on the same task within two seconds counts once.
  const seen = new Map();
  const interventions = {};
  const impactEvents = Array.isArray(state.impact?.events) ? state.impact.events : [];
  if (!impactEvents.length && state.impact) {
    for (const k of ['loopBlocks', 'subagentBlocks', 'repairs', 'switches']) {
      if (state.impact[k]) interventions[k] = state.impact[k];
    }
  }
  for (const e of impactEvents) {
    const key = e.taskId + '|' + e.kind;
    const t = Date.parse(e.at);
    if (seen.has(key) && Math.abs(seen.get(key) - t) < 2000) {
      seen.set(key, t);
      continue;
    }
    seen.set(key, t);
    interventions[e.kind] = (interventions[e.kind] || 0) + 1;
  }
  const tasks = (state.tasks || []).map((t) => ({
    id: String(t.id).slice(0, 8),
    requests: t.requests || 0,
    tokens: t.totalTokens || 0,
    status: t.status,
    provider: t.provider || null,
    startedAt: t.startedAt || null,
    minutes: t.startedAt && t.updatedAt ? Math.round((Date.parse(t.updatedAt) - Date.parse(t.startedAt)) / 60000) : null,
    contextTokens: t.contextTokens || null,
    trimmedChars: t.removedChars || 0,
  }));
  const events = (state.events || []).slice(-40).map((e) => ({
    at: e.at,
    kind: e.kind,
    detail: String(e.detail).replace(/[A-Za-z]:\\[^\s]+|\/[^\s]*\//g, '<path>').slice(0, 220),
  }));
  const insights = state.insights ? {
    since: state.insights.since,
    providers: (state.insights.providers || []).map((p) => ({
      provider: p.provider,
      requests: p.requests,
      totalTokens: p.totalTokens,
      cachePercent: p.inputTokens ? Math.round(100 * p.cachedInputTokens / p.inputTokens) : null,
      metrics: (p.metrics || []).map((m) => ({ id: m.id, label: m.label, percent: m.percent })),
    })),
  } : null;

  let rawOptimizer = state.optimizer || null;
  if (!rawOptimizer && Array.isArray(state.providers)) {
    const optMod = loadOptimizer();
    if (optMod && typeof optMod.buildOptimizationPlan === 'function') {
      try {
        rawOptimizer = optMod.buildOptimizationPlan(state, state.insights || null, now);
      } catch {}
    }
  }
  const optimizer = sanitizeOptimizer(rawOptimizer);
  const waste = sanitizeWaste(state.waste);

  return {
    generatedAt: new Date(now).toISOString(),
    source,
    version: require('../package.json').version,
    policy: {
      usageMode: policy.usageMode,
      autopilot: Boolean(policy.autopilot),
      providerOrder: policy.providerOrder,
      blockedProviders: policy.blockedProviders || [],
      reservePercent: policy.reservePercent,
      maxRequestsPerTask: policy.maxRequestsPerTask,
      maxTaskMinutes: policy.maxTaskMinutes,
      maxContextTokens: policy.maxContextTokens,
      maxThinkingLevel: policy.maxThinkingLevel,
      maxSubagentCalls: policy.maxSubagentCalls,
      allowApiSpend: policy.allowApiSpend,
    },
    recommendedProvider: state.recommendedProvider || null,
    footer: footer(state, state.recommendedProvider || undefined),
    providers,
    ...(optimizer ? { optimizer } : {}),
    ...(waste ? { waste } : {}),
    tasks,
    interventions,
    impact: {
      removedChars: state.impact?.removedChars || 0,
      estimatedInputTokensAvoided: state.impact?.estimatedInputTokensAvoided || 0,
      loopBlocks: state.impact?.loopBlocks || 0,
    },
    insights,
    events,
    note: 'Sanitized local snapshot: percentages, hashed task prefixes, optimizer guidance, counters and model IDs. No prompts, files or account identity.',
  };
}

async function main() {
  const url = flag('--url', process.env.AI_SPEND_GUARD_URL || 'http://127.0.0.1:9021');
  const stateDir = flag('--state-dir', process.env.AI_SPEND_GUARD_DIR || path.join(os.homedir(), '.aispend-live', 'guard'));
  const out = flag('--out', path.resolve(__dirname, '../public/guard-snapshot.json'));
  const forceLive = process.argv.includes('--live');
  const { public: state, source } = await loadState(url, stateDir, forceLive);
  const snapshot = sanitize(state, source);
  const text = JSON.stringify(snapshot, null, 1);
  if (/[A-Za-z]:\\|\/Users\/|\/home\//.test(text)) throw Error('Snapshot still contains a filesystem path');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  console.log(`Wrote ${out} (${source}): ${snapshot.footer}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { sanitize, sanitizeOptimizer, footer };
