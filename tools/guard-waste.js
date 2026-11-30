// Deterministic Token Waste Detector & Empirical Efficiency Scorecard.
// Pure analysis (zero Node-only imports at top level) so both Node tools and browser bundles can run it.
// Follows AI Spend Live non-negotiables: zero prompt text, zero file paths, nulls over invented zeros.

const PROVIDER_NAMES = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity (AGY)',
};

function round1(val) {
  return Number.isFinite(val) ? Math.round(val * 10) / 10 : null;
}

function isFrontierModel(model) {
  const id = String(model || '').toLowerCase();
  return /carbon|argon|opus|fable|astra|(?:^|[-_.:/])sol(?:$|[-_.:/])/.test(id);
}

function isWorkhorseOrFastModel(model) {
  const id = String(model || '').toLowerCase();
  return /neon|terra|sonnet|flash|hydrogen|luna|haiku|spark/.test(id);
}

function getEventInputTokens(e) {
  const t = e.tokens || {};
  if (e.provider === 'codex') return Math.max(0, t.inputTokens || 0);
  return Math.max(
    0,
    (t.inputTokens || 0) +
      (t.cacheReadInputTokens || 0) +
      (t.cacheCreationInputTokens || 0) +
      (t.cacheCreation1hInputTokens || 0)
  );
}

function getEventCachedTokens(e, inputTokens) {
  const t = e.tokens || {};
  const raw = e.provider === 'codex' ? (t.cachedInputTokens || 0) : (t.cacheReadInputTokens || 0);
  return Math.min(inputTokens, Math.max(0, raw));
}

function getEventOutputTokens(e) {
  const t = e.tokens || {};
  return Math.max(0, (t.outputTokens || 0) + (t.reasoningOutputTokens || 0));
}

function summarizeWindowEvents(events) {
  const clean = (Array.isArray(events) ? events : []).filter((e) => e && !e.syntheticThreadTotal);
  if (!clean.length) {
    return {
      turns: 0,
      totalTokens: 0,
      tokensPerTurn: null,
      medianTokensPerTurn: null,
      cacheReusePct: null,
      frontierSharePct: null,
      workhorseSharePct: null,
      preventableWasteTokens: 0,
      preventableWastePct: null,
      bySession: new Map(),
    };
  }

  let totalTokens = 0;
  let totalInput = 0;
  let totalCached = 0;
  let frontierTokens = 0;
  let workhorseTokens = 0;
  let preventableWasteTokens = 0;
  const turnSizes = [];
  const bySession = new Map();

  for (const e of clean) {
    const n = Math.max(0, e.totalTokens || 0);
    const input = getEventInputTokens(e);
    const cached = getEventCachedTokens(e, input);
    const out = getEventOutputTokens(e);
    totalTokens += n;
    totalInput += input;
    totalCached += cached;
    turnSizes.push(n);

    if (isFrontierModel(e.model)) frontierTokens += n;
    else if (isWorkhorseOrFastModel(e.model)) workhorseTokens += n;

    // Conservative per-turn preventable waste estimate:
    // 1) Excess context replay above 150k tokens (or 2x penalty above 272k on Codex)
    // 2) Max/xhigh effort or /fast speed tier on tiny (<400 output token) routine turns
    let turnWaste = 0;
    if (e.provider === 'codex' && input > 272000) {
      // Above 272k on OpenAI models, input carries 2x weight; excess above 150k + cliff surcharge is avoidable via /new.
      turnWaste += (input - 150000) + Math.round(input * 0.5);
    } else if (input > 150000) {
      turnWaste += input - 150000;
    }

    const effort = String(e.reasoningEffort || '').toLowerCase();
    const speed = String(e.serviceTier || e.speed || '').toLowerCase();
    if (['xhigh', 'max', 'ultra'].includes(effort) && out > 0 && out < 400 && n > 25000) {
      turnWaste += Math.round(n * 0.25);
    }
    if (['fast', 'ultrafast', 'priority'].includes(speed) && out > 0 && out < 300 && n > 20000) {
      turnWaste += Math.round(n * 0.3);
    }
    preventableWasteTokens += Math.min(n, turnWaste);

    const sKey = `${e.provider || 'unknown'}:${e.sessionId || 'anon'}`;
    let sess = bySession.get(sKey);
    if (!sess) {
      sess = {
        provider: e.provider || 'unknown',
        turns: 0,
        totalTokens: 0,
        inputTokens: 0,
        cachedTokens: 0,
        highContextStreak: 0,
        maxHighContextStreak: 0,
        cliff272kTurns: 0,
        cliff272kTokens: 0,
        zeroOutputTurns: 0,
        isSubagent: Boolean(e.isSubagent),
        firstTurnCacheWrite: null,
      };
      bySession.set(sKey, sess);
    }
    sess.turns++;
    sess.totalTokens += n;
    sess.inputTokens += input;
    sess.cachedTokens += cached;
    if (sess.turns === 1) {
      const cw = (e.tokens?.cacheCreationInputTokens || 0) + (e.tokens?.cacheCreation1hInputTokens || 0);
      sess.firstTurnCacheWrite = cw > 0 ? cw : null;
    }
    if (input > 150000) {
      sess.highContextStreak++;
      if (sess.highContextStreak > sess.maxHighContextStreak) sess.maxHighContextStreak = sess.highContextStreak;
    } else {
      sess.highContextStreak = 0;
    }
    if (e.provider === 'codex' && input > 272000) {
      sess.cliff272kTurns++;
      sess.cliff272kTokens += n;
    }
    if (out === 0 && n > 5000) {
      sess.zeroOutputTurns++;
    }
  }

  turnSizes.sort((a, b) => a - b);
  const mid = Math.floor(turnSizes.length / 2);
  const median = turnSizes.length % 2 === 1 ? turnSizes[mid] : Math.round((turnSizes[mid - 1] + turnSizes[mid]) / 2);

  return {
    turns: clean.length,
    totalTokens,
    tokensPerTurn: clean.length ? Math.round(totalTokens / clean.length) : null,
    medianTokensPerTurn: median,
    cacheReusePct: totalInput > 0 ? round1((totalCached / totalInput) * 100) : null,
    frontierSharePct: totalTokens > 0 ? round1((frontierTokens / totalTokens) * 100) : null,
    workhorseSharePct: totalTokens > 0 ? round1((workhorseTokens / totalTokens) * 100) : null,
    preventableWasteTokens,
    preventableWastePct: totalTokens > 0 ? round1((preventableWasteTokens / totalTokens) * 100) : null,
    bySession,
  };
}

function analyzeTokenWaste({ events = [], insights = null, optimizer = null, impact = null, now = Date.now() } = {}) {
  const dayStart = now - 86400000;
  const weekStart = now - 7 * 86400000;

  const events24h = (Array.isArray(events) ? events : []).filter(
    (e) => e && !e.syntheticThreadTotal && e.timestampMs >= dayStart && e.timestampMs <= now
  );
  const baselineEvents = (Array.isArray(events) ? events : []).filter(
    (e) => e && !e.syntheticThreadTotal && e.timestampMs >= weekStart && e.timestampMs < dayStart
  );

  const cur = summarizeWindowEvents(events24h);
  const base = summarizeWindowEvents(baselineEvents);

  const byId = {};
  for (const p of optimizer?.providers || []) byId[p.provider] = p;

  const leaks = [];
  const pushLeak = (leak) => leaks.push(leak);

  // Detector 1: Codex 272k 2x input-weight cliff crossings
  let totalCliffTurns = 0;
  let totalCliffTokens = 0;
  for (const sess of cur.bySession.values()) {
    if (sess.provider === 'codex' && sess.cliff272kTurns > 0) {
      totalCliffTurns += sess.cliff272kTurns;
      totalCliffTokens += sess.cliff272kTokens;
    }
  }
  if (totalCliffTurns > 0) {
    pushLeak({
      id: 'codex-272k-cliff',
      severity: 'high',
      provider: 'codex',
      title: `Codex crossed the 272k 2x input cliff (${totalCliffTurns} turn${totalCliffTurns === 1 ? '' : 's'})`,
      wastedTokens: Math.round(totalCliffTokens * 0.5),
      impactSummary: `${totalCliffTurns} turn${totalCliffTurns === 1 ? '' : 's'} carried >272k input tokens (${totalCliffTokens.toLocaleString()} tok at 2x quota weight).`,
      why: 'OpenAI Codex threads above 272k input tokens burn roughly double allowance per turn.',
      fixCommand: '/new',
      fixLabel: 'Checkpoint & start a fresh Codex thread before 250k tokens',
    });
  }

  // Detector 2: Context Gravity (streaks of >150k turns or high insight share)
  const gravitySessions = [...cur.bySession.values()].filter((s) => s.maxHighContextStreak >= 5);
  if (gravitySessions.length > 0) {
    const gravTokens = gravitySessions.reduce((sum, s) => sum + s.totalTokens, 0);
    const worstProvider = gravitySessions.sort((a, b) => b.totalTokens - a.totalTokens)[0].provider;
    const cmd = worstProvider === 'claude' ? '/clear' : worstProvider === 'codex' ? '/new' : '/compact';
    pushLeak({
      id: 'context-gravity',
      severity: gravTokens > 5000000 ? 'high' : 'medium',
      provider: worstProvider,
      title: `Context gravity in ${gravitySessions.length} long session${gravitySessions.length === 1 ? '' : 's'}`,
      wastedTokens: Math.round(gravTokens * 0.35),
      impactSummary: `${gravitySessions.length} session${gravitySessions.length === 1 ? '' : 's'} replayed >150k tokens for 5+ consecutive turns (${gravTokens.toLocaleString()} tok).`,
      why: 'Even cached input still counts against rolling subscription limits when giant threads replay every turn.',
      fixCommand: cmd,
      fixLabel: `Run ${cmd} at task milestones or move to Pi Guard for automatic 120k compaction`,
    });
  } else if (!events24h.length && insights?.providers) {
    for (const row of insights.providers) {
      const ctx = (row.metrics || []).find((m) => m.id === 'context');
      if (ctx && Number.isFinite(ctx.percent) && ctx.percent >= 45) {
        const cmd = row.provider === 'claude' ? '/clear' : row.provider === 'codex' ? '/new' : '/compact';
        pushLeak({
          id: `context-gravity-${row.provider}`,
          severity: ctx.percent >= 65 ? 'high' : 'medium',
          provider: row.provider,
          title: `${PROVIDER_NAMES[row.provider] || row.provider}: ${Math.round(ctx.percent)}% of 24h tokens in >150k contexts`,
          wastedTokens: row.totalTokens ? Math.round((row.totalTokens * (ctx.percent / 100)) * 0.35) : null,
          impactSummary: `${Math.round(ctx.percent)}% of recent ${PROVIDER_NAMES[row.provider] || row.provider} tokens came from >150k-token turns.`,
          why: 'Large rolling contexts drain weekly allowances even with high cache hit rates.',
          fixCommand: cmd,
          fixLabel: `Reset context with ${cmd} between subtasks`,
        });
      }
    }
  }

  // Detector 3: /fast speed or xhigh effort mismatch on non-surplus windows or tiny routine turns
  const tinyOverpowered = events24h.filter((e) => {
    const out = getEventOutputTokens(e);
    const effort = String(e.reasoningEffort || '').toLowerCase();
    const speed = String(e.serviceTier || e.speed || '').toLowerCase();
    return (
      (['xhigh', 'max', 'ultra'].includes(effort) || ['fast', 'ultrafast', 'priority'].includes(speed)) &&
      out > 0 &&
      out < 400 &&
      (e.totalTokens || 0) > 20000
    );
  });
  if (tinyOverpowered.length >= 3) {
    const tok = tinyOverpowered.reduce((s, e) => s + (e.totalTokens || 0), 0);
    const prov = tinyOverpowered[0].provider || 'codex';
    pushLeak({
      id: 'effort-speed-mismatch',
      severity: byId[prov]?.utilizationState === 'hot' ? 'high' : 'medium',
      provider: prov,
      title: `Overpowered speed/effort on ${tinyOverpowered.length} small routine turns`,
      wastedTokens: Math.round(tok * 0.3),
      impactSummary: `${tinyOverpowered.length} short turns (<400 output tok) ran with /fast or xhigh/max effort (${tok.toLocaleString()} tok).`,
      why: '/fast (2x–8x weight) and xhigh thinking burn heavy quota on mechanical edits where medium effort + workhorse models match quality.',
      fixCommand: prov === 'codex' ? '/fast off' : '/effort medium',
      fixLabel: 'Drop routine coding to medium effort on Neon / Terra / Sonnet and turn /fast OFF',
    });
  } else if (insights?.providers) {
    for (const row of insights.providers) {
      const pState = byId[row.provider]?.utilizationState;
      const fastM = (row.metrics || []).find((m) => m.id === 'fast');
      const effM = (row.metrics || []).find((m) => m.id === 'effort');
      if (pState && pState !== 'surplus' && fastM && Number.isFinite(fastM.percent) && fastM.percent >= 25) {
        pushLeak({
          id: `fast-burn-${row.provider}`,
          severity: pState === 'hot' ? 'high' : 'medium',
          provider: row.provider,
          title: `${PROVIDER_NAMES[row.provider] || row.provider} /fast active (${Math.round(fastM.percent)}%) without surplus`,
          wastedTokens: row.totalTokens ? Math.round(row.totalTokens * (fastM.percent / 100) * 0.5) : null,
          impactSummary: `${Math.round(fastM.percent)}% of 24h tokens used /fast while ${PROVIDER_NAMES[row.provider] || row.provider} is ${pState}.`,
          why: 'Priority /fast (2x) and ultrafast (8x) accelerate weekly depletion when you are not in surplus.',
          fixCommand: '/fast off',
          fixLabel: 'Turn /fast OFF immediately outside surplus windows',
        });
      } else if (pState === 'hot' && effM && Number.isFinite(effM.percent) && effM.percent >= 35) {
        pushLeak({
          id: `effort-burn-${row.provider}`,
          severity: 'high',
          provider: row.provider,
          title: `${PROVIDER_NAMES[row.provider] || row.provider} running max/xhigh effort (${Math.round(effM.percent)}%) while tight`,
          wastedTokens: row.totalTokens ? Math.round(row.totalTokens * (effM.percent / 100) * 0.25) : null,
          impactSummary: `${Math.round(effM.percent)}% of recorded turns used max/xhigh effort while allowance is hot.`,
          why: 'Drop routine steps to medium/low effort to make the remaining window last until reset.',
          fixCommand: '/effort medium',
          fixLabel: 'Step effort down to medium/low until reset',
        });
      }
    }
  }

  // Detector 4: Runaway Subagent / Fork Bloat on non-surplus windows
  const bloatedForks = [...cur.bySession.values()].filter(
    (s) => s.isSubagent && s.firstTurnCacheWrite !== null && s.firstTurnCacheWrite > 180000
  );
  if (bloatedForks.length > 0) {
    const forkTok = bloatedForks.reduce((s, x) => s + (x.firstTurnCacheWrite || 0), 0);
    pushLeak({
      id: 'subagent-fork-bloat',
      severity: 'medium',
      provider: bloatedForks[0].provider,
      title: `${bloatedForks.length} subagent spawn${bloatedForks.length === 1 ? '' : 's'} inherited >180k parent context`,
      wastedTokens: Math.round(forkTok * 0.6),
      impactSummary: `Subagents wrote ${forkTok.toLocaleString()} cache tokens on turn 1 by inheriting giant parent threads.`,
      why: 'Spawning subagents late in a huge thread copies the parent context into every worker.',
      fixCommand: '/clear',
      fixLabel: 'Pass explicit file paths & compact briefs to subagents instead of full parent history',
    });
  } else if (insights?.providers) {
    for (const row of insights.providers) {
      const pState = byId[row.provider]?.utilizationState;
      const subM = (row.metrics || []).find((m) => m.id === 'subagents');
      if (pState === 'hot' && subM && Number.isFinite(subM.percent) && subM.percent >= 45) {
        pushLeak({
          id: `subagent-hot-${row.provider}`,
          severity: 'high',
          provider: row.provider,
          title: `Heavy subagent fan-out (${Math.round(subM.percent)}%) on tight ${PROVIDER_NAMES[row.provider] || row.provider} quota`,
          wastedTokens: row.totalTokens ? Math.round(row.totalTokens * (subM.percent / 100) * 0.4) : null,
          impactSummary: `Subagents accounted for ${Math.round(subM.percent)}% of 24h tokens while ${PROVIDER_NAMES[row.provider] || row.provider} is hot.`,
          why: 'Parallel subagents multiply context reads across workers when allowance is scarce.',
          fixCommand: 'npm run launch -- --mode fast',
          fixLabel: 'Keep tight quotas single-threaded and shift parallel work to a surplus subscription',
        });
      }
    }
  }

  // Detector 5: Zero-output / error / retry churn
  const churnSessions = [...cur.bySession.values()].filter((s) => s.zeroOutputTurns >= 3);
  if (churnSessions.length > 0) {
    const churnTurns = churnSessions.reduce((s, x) => s + x.zeroOutputTurns, 0);
    pushLeak({
      id: 'retry-loop-churn',
      severity: 'medium',
      provider: churnSessions[0].provider,
      title: `Retry or stalled-turn churn (${churnTurns} zero-output turns)`,
      wastedTokens: churnSessions.reduce((s, x) => s + Math.round((x.totalTokens / Math.max(1, x.turns)) * x.zeroOutputTurns), 0),
      impactSummary: `${churnSessions.length} session${churnSessions.length === 1 ? '' : 's'} had 3+ turns with input burn and zero output tokens.`,
      why: 'Repeated retries, aborted calls, or tool loops burn input allowance without advancing the task.',
      fixCommand: '/guard',
      fixLabel: 'Enable Guard native hooks or Pi Guard to block repeated tool loops automatically',
    });
  }

  // Detector 6: Cold prefix cache on multi-turn threads
  const coldSessions = [...cur.bySession.values()].filter(
    (s) => s.turns >= 10 && s.inputTokens > 250000 && s.cachedTokens / s.inputTokens < 0.5
  );
  if (coldSessions.length > 0) {
    const uncachedTok = coldSessions.reduce((s, x) => s + (x.inputTokens - x.cachedTokens), 0);
    pushLeak({
      id: 'low-cache-reuse',
      severity: 'medium',
      provider: coldSessions[0].provider,
      title: `Low prompt-cache reuse (<50%) across ${coldSessions.length} multi-turn session${coldSessions.length === 1 ? '' : 's'}`,
      wastedTokens: Math.round(uncachedTok * 0.4),
      impactSummary: `${coldSessions.length} long session${coldSessions.length === 1 ? '' : 's'} re-sent ${uncachedTok.toLocaleString()} uncached input tokens.`,
      why: 'Idle gaps past cache TTL (5m on Claude) or changing system/tool prefixes force full fresh-input billing.',
      fixCommand: 'npm run check',
      fixLabel: 'Batch related edits inside active cache windows and keep tool/system prefixes stable',
    });
  }

  // Detector 7: Expiring paid quota left unspent while another subscription runs tight
  if (optimizer?.providers) {
    const anyTight = optimizer.providers.some((p) => ['hot', 'exhausted'].includes(p.utilizationState));
    for (const p of optimizer.providers) {
      if (
        p.utilizationState === 'surplus' &&
        Number.isFinite(p.projectedUnusedAtReset) &&
        p.projectedUnusedAtReset >= 25 &&
        (anyTight || (Number.isFinite(p.hoursLeft) && p.hoursLeft <= 48))
      ) {
        pushLeak({
          id: `expiring-surplus-${p.provider}`,
          severity: Number.isFinite(p.hoursLeft) && p.hoursLeft <= 24 ? 'high' : 'medium',
          provider: p.provider,
          title: `${p.label} on track to leave ~${Math.round(p.projectedUnusedAtReset)}% unspent at reset`,
          wastedTokens: null,
          impactSummary: `${Math.round(p.remainingPercent ?? 0)}% remains with reset in ${p.hoursLeft !== null ? Math.round(p.hoursLeft) + 'h' : 'soon'}${anyTight ? ' while another subscription is running hot/empty' : ''}.`,
          why: 'Unused subscription allowance vanishes at reset and never rolls over.',
          fixCommand: `npm run launch -- --tool ${p.provider === 'agy' ? 'agy' : p.provider}`,
          fixLabel: `Shift heavy implementation, /swarm, or /goal tasks to ${p.label} before reset`,
        });
      }
    }
  }

  // Frontier-heavy routine coding check (when >75% of all tokens are Frontier models instead of Neon/Terra/Sonnet)
  if (cur.turns >= 10 && cur.frontierSharePct !== null && cur.frontierSharePct >= 75) {
    pushLeak({
      id: 'frontier-overuse',
      severity: 'low',
      provider: events24h[0]?.provider || null,
      title: `${Math.round(cur.frontierSharePct)}% of 24h tokens ran on Frontier models instead of workhorses`,
      wastedTokens: Math.round(cur.totalTokens * 0.2),
      impactSummary: `Frontier models (Opus/Fable/Sol/Carbon) carried ${Math.round(cur.frontierSharePct)}% of volume; workhorses carried ${Math.round(cur.workhorseSharePct || 0)}%.`,
      why: 'Planning on Frontier and implementing on Neon-medium / Terra / Sonnet goes faster and stretches weekly quotas 2x–3x further.',
      fixCommand: 'npm run launch -- --role implementor',
      fixLabel: 'Use Frontier for plans/reviews and switch implementation to Neon-medium, Terra, or Sonnet',
    });
  }

  const sevRank = { high: 0, medium: 1, low: 2 };
  leaks.sort((a, b) => {
    if (sevRank[a.severity] !== sevRank[b.severity]) return sevRank[a.severity] - sevRank[b.severity];
    return (b.wastedTokens || 0) - (a.wastedTokens || 0);
  });

  // Empirical Before/After Efficiency Scorecard ("data to prove it")
  const hasBaseline = base.turns >= 10 && cur.turns >= 5;
  const tokensPerTurnDeltaPct =
    hasBaseline && base.tokensPerTurn > 0 && cur.tokensPerTurn !== null
      ? round1(((cur.tokensPerTurn - base.tokensPerTurn) / base.tokensPerTurn) * 100)
      : null;
  const wasteDeltaPts =
    hasBaseline && base.preventableWastePct !== null && cur.preventableWastePct !== null
      ? round1(cur.preventableWastePct - base.preventableWastePct)
      : null;

  // Subscription capture score: average projected utilization at reset across active fresh subscriptions
  const captureRows = (optimizer?.providers || []).filter(
    (p) => !p.custom && Number.isFinite(p.projectedUnusedAtReset) && ['surplus', 'on-pace', 'hot', 'exhausted'].includes(p.utilizationState)
  );
  const subscriptionCapturePct = captureRows.length
    ? round1(captureRows.reduce((s, p) => s + (100 - p.projectedUnusedAtReset), 0) / captureRows.length)
    : null;

  // Composite 0–100 Efficiency Score (grounded in measured waste %, workhorse balance, and quota capture)
  let efficiencyScore = null;
  if (cur.turns > 0 || captureRows.length > 0) {
    let score = 85;
    if (cur.preventableWastePct !== null) score -= Math.min(40, cur.preventableWastePct * 0.8);
    if (cur.workhorseSharePct !== null && cur.workhorseSharePct >= 40) score += 8;
    if (cur.cacheReusePct !== null && cur.cacheReusePct >= 75) score += 5;
    if (subscriptionCapturePct !== null && subscriptionCapturePct < 60) score -= Math.round((60 - subscriptionCapturePct) * 0.25);
    score -= leaks.filter((l) => l.severity === 'high').length * 6;
    efficiencyScore = Math.max(0, Math.min(100, Math.round(score)));
  }

  const guardSavedTokens = Number(impact?.estimatedInputTokensAvoided || 0);
  const guardInterventions = Number(impact?.totalInterventions || 0);

  let proofHeadline;
  if (hasBaseline && tokensPerTurnDeltaPct !== null) {
    const dir = tokensPerTurnDeltaPct <= 0 ? `${Math.abs(tokensPerTurnDeltaPct)}% leaner` : `${tokensPerTurnDeltaPct}% heavier`;
    proofHeadline = `24h vs 7d baseline: ${cur.tokensPerTurn.toLocaleString()} tok/turn (${dir} than 7d avg ${base.tokensPerTurn.toLocaleString()})${wasteDeltaPts !== null ? ` · preventable waste ${cur.preventableWastePct}% (${wasteDeltaPts <= 0 ? wasteDeltaPts : '+' + wasteDeltaPts} pts)` : ''}`;
  } else if (cur.turns > 0) {
    proofHeadline = `24h baseline forming: ${cur.tokensPerTurn.toLocaleString()} avg tok/turn across ${cur.turns} turns · ${cur.preventableWastePct ?? 0}% preventable waste · ${cur.workhorseSharePct ?? 0}% workhorse model share`;
  } else {
    proofHeadline = 'Efficiency scorecard ready — run local Claude, Codex, or AGY turns to benchmark 24h vs 7-day token efficiency.';
  }

  return {
    generatedAt: new Date(now).toISOString(),
    efficiencyScore,
    proofHeadline,
    leaks: leaks.slice(0, 8),
    scorecard: {
      baselineReady: hasBaseline,
      current24h: {
        turns: cur.turns,
        totalTokens: cur.totalTokens,
        tokensPerTurn: cur.tokensPerTurn,
        medianTokensPerTurn: cur.medianTokensPerTurn,
        cacheReusePct: cur.cacheReusePct,
        frontierSharePct: cur.frontierSharePct,
        workhorseSharePct: cur.workhorseSharePct,
        preventableWasteTokens: cur.preventableWasteTokens,
        preventableWastePct: cur.preventableWastePct,
      },
      baseline7d: {
        turns: base.turns,
        totalTokens: base.totalTokens,
        tokensPerTurn: base.tokensPerTurn,
        medianTokensPerTurn: base.medianTokensPerTurn,
        cacheReusePct: base.cacheReusePct,
        frontierSharePct: base.frontierSharePct,
        workhorseSharePct: base.workhorseSharePct,
        preventableWastePct: base.preventableWastePct,
      },
      deltas: {
        tokensPerTurnDeltaPct,
        wasteDeltaPts,
      },
      subscriptionCapturePct,
      guardMeasured: {
        interventions: guardInterventions,
        estimatedInputTokensAvoided: guardSavedTokens,
      },
    },
    basis: 'Computed locally from deduplicated turn logs and live quota windows. Preventable waste estimates excess >150k context replay, >272k 2x cliff surcharges, and overpowered tiny turns; null when unmeasured.',
  };
}

module.exports = {
  analyzeTokenWaste,
  summarizeWindowEvents,
};
