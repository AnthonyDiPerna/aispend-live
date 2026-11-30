// Role-aware Orchestrator / Implementor / Verifier / Grunt routing, Work Profiles,
// and Native-vs-Pi Surface Efficiency Advisor.
// Zero Node-only imports so export-guard-demo.js can bundle this cleanly into public/guard.html.

const WORK_PROFILES = ['balanced', 'fast', 'swarm', 'teamwork', 'goal'];
const TASK_ROLES = ['orchestrator', 'implementor', 'verifier', 'grunt'];

const ROLE_LABELS = {
  orchestrator: 'Orchestrator (Plan & Design)',
  implementor: 'Implementor (Fast Build)',
  verifier: 'Verifier (Test & Review)',
  grunt: 'Grunt (Docs & Mechanical)',
};

function classifyModelTier(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (!id) return 'balanced';
  if (/carbon|argon|opus|fable|astra|(?:^|[-_.:/])sol(?:$|[-_.:/])/.test(id)) return 'frontier';
  if (/flash|hydrogen|haiku|luna|spark|(?:^|[-_.:/])(?:mini|nano)(?:$|[-_.:/])/.test(id)) return 'fast';
  if (/neon|sonnet|terra/.test(id)) return 'balanced';
  return 'balanced';
}

function modelMatchesAgyScope(modelId, scope) {
  const id = String(modelId || '').toLowerCase();
  const isGemini = /gemini|neon|carbon|argon|hydrogen|flash/.test(id);
  if (scope === 'gemini') return isGemini;
  if (scope === 'claude-gpt') return Boolean(id) && !isGemini;
  return true;
}

function classifyTaskRole(input = {}) {
  const explicit = String(input.explicitRole || input.role || '').trim().toLowerCase();
  const roleAlias = {
    plan: 'orchestrator',
    planner: 'orchestrator',
    architect: 'orchestrator',
    orchestrator: 'orchestrator',
    implement: 'implementor',
    implementer: 'implementor',
    implementor: 'implementor',
    code: 'implementor',
    build: 'implementor',
    verify: 'verifier',
    verifier: 'verifier',
    review: 'verifier',
    reviewer: 'verifier',
    test: 'verifier',
    grunt: 'grunt',
    docs: 'grunt',
    quick: 'grunt',
  }[explicit];
  if (roleAlias) {
    return { role: roleAlias, source: 'explicit' };
  }

  const profile = WORK_PROFILES.includes(input.workProfile) ? input.workProfile : 'balanced';
  const sample = String(input.text || '').slice(0, 600).toLowerCase();

  if (sample) {
    if (/\b(plan|architect|architecture|design|strategy|tradeoff|trade-off|roadmap|root cause|diagnose|decompose|spec out)\b/.test(sample)) {
      return { role: 'orchestrator', source: 'prompt-signal' };
    }
    if (/\b(review|audit|verify|check diff|critique|regression|validate|security check|run tests and report)\b/.test(sample)) {
      return { role: 'verifier', source: 'prompt-signal' };
    }
    if (/\b(typo|rename|format|lint|changelog|readme|comment|boilerplate|translate|bump version|gitignore|cleanup)\b/.test(sample)) {
      return { role: 'grunt', source: 'prompt-signal' };
    }
    if (/\b(implement|build|write|add|edit|fix|refactor|wire|update|create)\b/.test(sample)) {
      return { role: 'implementor', source: 'prompt-signal' };
    }
  }

  if (profile === 'fast') return { role: 'implementor', source: 'profile-default' };
  if (input.continuation && (input.requests || 0) >= 2) {
    return { role: 'implementor', source: 'continuation' };
  }
  return { role: 'implementor', source: 'default' };
}

function desiredTiersForRole(role, utilizationState = 'on-pace') {
  if (role === 'orchestrator') {
    return utilizationState === 'hot' ? ['balanced', 'frontier', 'fast'] : ['frontier', 'balanced', 'fast'];
  }
  if (role === 'implementor') {
    // Prefer balanced workhorses (Neon, Terra, Sonnet) so implementation goes fast and sips tokens.
    return utilizationState === 'hot' ? ['fast', 'balanced', 'frontier'] : ['balanced', 'fast', 'frontier'];
  }
  if (role === 'verifier') {
    return utilizationState === 'surplus' ? ['balanced', 'fast', 'frontier'] : ['fast', 'balanced', 'frontier'];
  }
  return ['fast', 'balanced', 'frontier'];
}

function preferredModelRank(modelId, role) {
  const id = String(modelId || '').toLowerCase();
  if (role === 'implementor') {
    if (id.includes('neon')) return 0;
    if (id.includes('terra')) return 1;
    if (id.includes('sonnet')) return 2;
    if (id.includes('hydrogen')) return 3;
  }
  if (role === 'orchestrator') {
    if (id.includes('carbon')) return 0;
    if (/(?:^|[-_.:/])sol(?:$|[-_.:/])/.test(id)) return 1;
    if (id.includes('opus') || id.includes('fable')) return 2;
    if (id.includes('astra') || id.includes('argon')) return 3;
  }
  if (role === 'verifier' || role === 'grunt') {
    if (id.includes('flash')) return 0;
    if (id.includes('luna')) return 1;
    if (id.includes('hydrogen')) return 2;
    if (id.includes('haiku')) return 3;
    if (id.includes('neon') || id.includes('terra') || id.includes('sonnet')) return 4;
  }
  return 10;
}

function pickDiscoveredModelForRole(models, group, role = 'implementor', options = {}) {
  const utilizationState = options.utilizationState || 'on-pace';
  const agyScope = options.agyScope || null;
  const availableSet = Array.isArray(options.availableModels) ? new Set(options.availableModels) : null;
  const routePenalties = options.routePenalties || {};

  const candidates = (Array.isArray(models) ? models : []).filter((m) => {
    if (!m || m.group !== group || m.auth !== 'subscription') return false;
    const idStr = m.id || m.model;
    if (!idStr || !m.provider) return false;
    if (availableSet && !availableSet.has(`${m.provider}/${idStr}`)) return false;
    if (group === 'agy' && agyScope && !modelMatchesAgyScope(idStr, agyScope)) return false;
    return true;
  });

  if (!candidates.length) return null;

  const tiers = desiredTiersForRole(role, utilizationState);
  const scored = candidates.map((m) => {
    const idStr = m.id || m.model;
    const tier = classifyModelTier(idStr);
    const tierIdx = tiers.indexOf(tier);
    const penalty = Number(routePenalties[`${group}/${idStr}`] || 0);
    return {
      provider: m.provider,
      model: idStr,
      tier,
      score: (tierIdx === -1 ? 99 : tierIdx * 20) + preferredModelRank(idStr, role) + penalty,
    };
  });
  scored.sort((a, b) => a.score - b.score || a.model.localeCompare(b.model));
  return scored[0];
}

function recommendedEffortForRole(role, utilizationState = 'on-pace', workProfile = 'balanced') {
  if (utilizationState === 'hot') {
    return role === 'orchestrator' ? 'medium' : 'low';
  }
  if (workProfile === 'fast') {
    return role === 'grunt' ? 'low' : 'medium';
  }
  if (role === 'orchestrator') {
    if (utilizationState === 'surplus' && ['goal', 'teamwork'].includes(workProfile)) return 'xhigh';
    return 'high';
  }
  if (role === 'implementor') {
    // Medium effort on Neon / Terra / Sonnet keeps velocity high and avoids runaway thinking token burn.
    return 'medium';
  }
  if (role === 'verifier') {
    return utilizationState === 'surplus' ? 'medium' : 'low';
  }
  return 'low';
}

function urgencyScore(remainingPercent, hoursLeft, reservePercent = 10) {
  if (!Number.isFinite(remainingPercent) || remainingPercent <= 0) return -1;
  const usable = Math.max(0, remainingPercent - reservePercent);
  if (usable <= 0) return 0.05;
  const safeHours = Number.isFinite(hoursLeft) && hoursLeft > 0 ? Math.max(2, hoursLeft) : 168;
  const expiryBoost = safeHours <= 24 && usable >= 25 ? 2.2 : safeHours <= 48 && usable >= 40 ? 1.4 : 1.0;
  return Math.round((usable / safeHours) * expiryBoost * 1000) / 1000;
}

function buildNativeTracks(byId, reservePercent = 10) {
  const tracks = [];
  const agy = byId?.agy;
  const agyQuotas = agy?._meta?.agyQuotas || null;

  if (agy && agy.utilizationState !== 'blocked') {
    const gemWin = agyQuotas?.geminiPrimary || null;
    const cgWin = agyQuotas?.cgPrimary || null;

    if (agyQuotas?.geminiFresh && gemWin && gemWin.remainingPercent > 0) {
      const rem = gemWin.remainingPercent;
      const hrs = gemWin.hoursLeft;
      const state = rem < 20 ? 'hot' : rem >= 50 || (rem >= 30 && Number.isFinite(hrs) && hrs <= 48) ? 'surplus' : 'on-pace';
      const session5h = agyQuotas.geminiSession || null;
      tracks.push({
        trackId: 'agy-gemini',
        provider: 'agy',
        quotaLabel: 'AGY Gemini',
        remainingPercent: rem,
        hoursLeft: hrs,
        sessionRemainingPercent: session5h ? session5h.remainingPercent : null,
        utilizationState: state,
        urgency: urgencyScore(rem, hrs, reservePercent),
        argonDepleted: Boolean(agyQuotas.argonDepleted),
        models: {
          frontier: { model: 'gemini-4-carbon-high', effort: state === 'hot' ? 'medium' : 'high', cli: 'agy', slash: '/model gemini-4-carbon-high' },
          balanced: { model: 'gemini-4-neon-medium', effort: 'medium', cli: 'agy', slash: '/model gemini-4-neon-medium' },
          fast: { model: 'gemini-3.8-flash-medium', effort: 'low', cli: 'agy', slash: '/model gemini-3.8-flash-medium' },
        },
      });
    } else if (!agyQuotas && ['surplus', 'on-pace', 'hot'].includes(agy.utilizationState)) {
      tracks.push({
        trackId: 'agy-gemini',
        provider: 'agy',
        quotaLabel: 'AGY Gemini',
        remainingPercent: agy.remainingPercent,
        hoursLeft: agy.hoursLeft,
        sessionRemainingPercent: null,
        utilizationState: agy.utilizationState,
        urgency: urgencyScore(agy.remainingPercent, agy.hoursLeft, reservePercent),
        argonDepleted: false,
        models: {
          frontier: { model: 'gemini-4-carbon-high', effort: 'high', cli: 'agy', slash: '/model gemini-4-carbon-high' },
          balanced: { model: 'gemini-4-neon-medium', effort: 'medium', cli: 'agy', slash: '/model gemini-4-neon-medium' },
          fast: { model: 'gemini-3.8-flash-medium', effort: 'low', cli: 'agy', slash: '/model gemini-3.8-flash-medium' },
        },
      });
    }

    if (agyQuotas?.cgFresh && cgWin && cgWin.remainingPercent > 0) {
      const rem = cgWin.remainingPercent;
      const hrs = cgWin.hoursLeft;
      const state = rem < 20 ? 'hot' : rem >= 50 || (rem >= 30 && Number.isFinite(hrs) && hrs <= 48) ? 'surplus' : 'on-pace';
      const session5h = agyQuotas.cgSession || null;
      tracks.push({
        trackId: 'agy-claude-gpt',
        provider: 'agy',
        quotaLabel: 'AGY Claude/GPT',
        remainingPercent: rem,
        hoursLeft: hrs,
        sessionRemainingPercent: session5h ? session5h.remainingPercent : null,
        utilizationState: state,
        urgency: urgencyScore(rem, hrs, reservePercent),
        argonDepleted: false,
        models: {
          frontier: { model: 'claude-opus-5-5-high', effort: state === 'hot' ? 'medium' : 'high', cli: 'agy', slash: '/model claude-opus-5-5-high' },
          balanced: { model: 'claude-sonnet-5-medium', effort: 'medium', cli: 'agy', slash: '/model claude-sonnet-5-medium' },
          fast: { model: 'claude-haiku-4-5', effort: 'low', cli: 'agy', slash: '/model claude-haiku-4-5' },
        },
      });
    }
  }

  const codex = byId?.codex;
  if (codex && ['surplus', 'on-pace', 'hot'].includes(codex.utilizationState)) {
    const sessionWin = (codex.windows || []).find((w) => w.windowMinutes < 1440) || null;
    const state = codex.utilizationState;
    tracks.push({
      trackId: 'codex',
      provider: 'codex',
      quotaLabel: 'Codex',
      remainingPercent: codex.remainingPercent,
      hoursLeft: codex.hoursLeft,
      sessionRemainingPercent: sessionWin ? sessionWin.remainingPercent : null,
      utilizationState: state,
      urgency: urgencyScore(codex.remainingPercent, codex.hoursLeft, reservePercent),
      models: {
        frontier: { model: 'gpt-6.2-sol', effort: state === 'hot' ? 'medium' : 'high', cli: `codex -m gpt-6.2-sol -c model_reasoning_effort="${state === 'hot' ? 'medium' : 'high'}"`, slash: '/model gpt-6.2-sol' },
        balanced: { model: 'gpt-6.1-terra', effort: 'medium', cli: 'codex -m gpt-6.1-terra -c model_reasoning_effort="medium"', slash: '/model gpt-6.1-terra' },
        fast: { model: 'gpt-6-luna', effort: 'low', cli: 'codex -m gpt-6-luna -c model_reasoning_effort="low"', slash: '/model gpt-6-luna' },
      },
    });
  }

  const claude = byId?.claude;
  if (claude && ['surplus', 'on-pace', 'hot'].includes(claude.utilizationState)) {
    const sessionWin = (claude.windows || []).find((w) => w.windowMinutes < 1440) || null;
    const state = claude.utilizationState;
    tracks.push({
      trackId: 'claude',
      provider: 'claude',
      quotaLabel: 'Claude',
      remainingPercent: claude.remainingPercent,
      hoursLeft: claude.hoursLeft,
      sessionRemainingPercent: sessionWin ? sessionWin.remainingPercent : null,
      utilizationState: state,
      urgency: urgencyScore(claude.remainingPercent, claude.hoursLeft, reservePercent),
      models: {
        frontier: { model: 'opus', effort: state === 'hot' ? 'medium' : 'high', cli: 'claude --model opus', slash: '/model opus' },
        balanced: { model: 'sonnet', effort: 'medium', cli: 'claude --model sonnet', slash: '/model sonnet' },
        fast: { model: 'haiku', effort: 'low', cli: 'claude --model haiku', slash: '/model haiku' },
      },
    });
  }

  const stateRank = { surplus: 0, 'on-pace': 1, hot: 2 };
  tracks.sort((a, b) => {
    if (stateRank[a.utilizationState] !== stateRank[b.utilizationState]) {
      return stateRank[a.utilizationState] - stateRank[b.utilizationState];
    }
    return b.urgency - a.urgency;
  });
  return tracks;
}

function formatHrs(hours) {
  if (!Number.isFinite(hours) || hours < 0) return '?';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  const h = Math.round(hours);
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  const rem = h % 24;
  return rem > 0 ? `${d}d ${rem}h` : `${d}d`;
}

function makeAssignment(role, track, tierKey, reason) {
  if (!track) {
    return {
      role,
      label: ROLE_LABELS[role] || role,
      provider: null,
      quotaLabel: 'Wait for reset',
      model: null,
      effort: null,
      cliCommand: 'npm run check -- --live',
      slashCommand: null,
      why: 'No open subscription quota is currently fresh and above 0%.',
    };
  }
  const spec = track.models[tierKey] || track.models.balanced;
  return {
    role,
    label: ROLE_LABELS[role] || role,
    provider: track.provider,
    trackId: track.trackId,
    quotaLabel: track.quotaLabel,
    remainingPercent: track.remainingPercent,
    hoursLeft: track.hoursLeft,
    model: spec.model,
    effort: spec.effort,
    cliCommand: spec.cli,
    slashCommand: spec.slash,
    why: reason,
  };
}

function buildNativeRolePlan(byId, reservePercent = 10) {
  const tracks = buildNativeTracks(byId, reservePercent);
  if (!tracks.length) {
    return {
      summary: 'All monitored quotas are unavailable — refresh readings or wait for the next scheduled reset.',
      orchestrator: makeAssignment('orchestrator', null, 'frontier', ''),
      implementor: makeAssignment('implementor', null, 'balanced', ''),
      verifier: makeAssignment('verifier', null, 'fast', ''),
      grunt: makeAssignment('grunt', null, 'fast', ''),
    };
  }

  // Implementor gets the highest-urgency quota using its fast-balanced workhorse (Neon-med / Terra / Sonnet)
  // because implementation drives most token volume: burning expiring surplus while sipping tokens per edit.
  const implTrack = tracks[0];
  const implTier = implTrack.utilizationState === 'hot' ? 'fast' : 'balanced';

  // Orchestrator gets the healthiest frontier-capable track (prefer non-hot track; can match or split from implementor).
  const orchTrack = tracks.find((t) => t.utilizationState !== 'hot') || tracks[0];
  const orchTier = orchTrack.utilizationState === 'hot' ? 'balanced' : 'frontier';

  // Verifier prefers a DIFFERENT open quota from implementor so reviews cross-check and spread load.
  const verTrack = tracks.find((t) => t.trackId !== implTrack.trackId && t.utilizationState !== 'hot')
    || tracks.find((t) => t.trackId !== implTrack.trackId)
    || implTrack;
  const verTier = verTrack.utilizationState === 'surplus' ? 'balanced' : 'fast';

  // Grunt uses the fastest/cheapest model on the highest-surplus open track.
  const gruntTrack = implTrack;

  const orchestrator = makeAssignment(
    'orchestrator',
    orchTrack,
    orchTier,
    `${orchTrack.quotaLabel} (${Math.round(orchTrack.remainingPercent)}% left, resets in ${formatHrs(orchTrack.hoursLeft)}) — plan & make architecture calls on ${orchTrack.models[orchTier].model}, then hand bounded specs to the implementor.`
  );

  const implementor = makeAssignment(
    'implementor',
    implTrack,
    implTier,
    `${implTrack.quotaLabel} (${Math.round(implTrack.remainingPercent)}% left, resets in ${formatHrs(implTrack.hoursLeft)}) — run ${implTrack.models[implTier].model} (${implTrack.models[implTier].effort} effort) to build fast and sip tokens while burning your most urgent quota.`
  );

  const verifier = makeAssignment(
    'verifier',
    verTrack,
    verTier,
    verTrack.trackId !== implTrack.trackId
      ? `Cross-check on ${verTrack.quotaLabel} (${Math.round(verTrack.remainingPercent)}% left) with ${verTrack.models[verTier].model} so verification does not drain the implementor quota.`
      : `Verify diffs and test runs on ${verTrack.models[verTier].model} (${verTrack.models[verTier].effort} effort) to keep review overhead light.`
  );

  const grunt = makeAssignment(
    'grunt',
    gruntTrack,
    'fast',
    `Route docs, search, formatting, and mechanical edits to ${gruntTrack.models.fast.model} (low effort) on ${gruntTrack.quotaLabel}.`
  );

  const summary = orchestrator.trackId === implementor.trackId
    ? `Plan on ${orchestrator.model} → implement on ${implementor.model} (${implementor.quotaLabel})${verifier.trackId !== implementor.trackId ? ` → verify on ${verifier.quotaLabel} (${verifier.model})` : ''}`
    : `Plan on ${orchestrator.quotaLabel} (${orchestrator.model}) → implement on ${implementor.quotaLabel} (${implementor.model}) → verify on ${verifier.quotaLabel} (${verifier.model})`;

  return { summary, orchestrator, implementor, verifier, grunt };
}

function recommendSurface(byId, insights = null, workProfile = 'balanced', impact = null) {
  const core = ['claude', 'codex', 'agy'].map((id) => byId?.[id]).filter(Boolean);
  const usable = core.filter((p) => ['surplus', 'on-pace', 'hot'].includes(p.utilizationState));
  const surplus = usable.filter((p) => p.utilizationState === 'surplus');
  const maxRemaining = usable.reduce((max, p) => Math.max(max, p.remainingPercent || 0), 0);

  let highContextProviders = 0;
  for (const row of insights?.providers || []) {
    const ctxMetric = (row.metrics || []).find((m) => m.id === 'context');
    if (ctxMetric && Number.isFinite(ctxMetric.percent) && ctxMetric.percent >= 55) highContextProviders++;
  }

  const trimmedTokens = Number(impact?.estimatedInputTokensAvoided || 0);
  const fragmented = usable.length >= 2 && surplus.length === 0 && maxRemaining < 35;
  const overnightTight = workProfile === 'goal' && usable.length >= 2 && maxRemaining < 45;
  const severeBloat = highContextProviders >= 2;

  if (fragmented || overnightTight || severeBloat) {
    const reasons = [];
    if (fragmented) reasons.push(`quotas are fragmented across ${usable.length} subscriptions (<35% each), so Pi Guard can auto-switch mid-task without losing progress`);
    if (overnightTight) reasons.push('long-running goal work may exhaust a single window and benefit from Pi Guard automatic failover + watchdog resume');
    if (severeBloat) reasons.push('24h native logs show heavy >150k context replay across multiple tools, where Pi Guard 16k tool trimming and 120k compaction cut input burn');
    if (trimmedTokens > 0) reasons.push(`Pi Guard has already avoided ~${trimmedTokens.toLocaleString()} estimated input tokens via tool trimming`);
    return {
      recommended: 'pi',
      headline: `Use Pi Guard (${workProfile} profile) — higher token efficiency right now`,
      why: `Pi wins right now because ${reasons.join('; ')}.`,
      nativeCommand: 'npm run launch -- --mode ' + workProfile,
      piCommand: 'npm run go',
      piSlash: `/guard ${workProfile}`,
    };
  }

  const best = surplus[0] || usable[0] || null;
  const bestName = best ? (best.provider === 'agy' ? 'Antigravity (AGY)' : best.label) : 'Native CLI';
  return {
    recommended: 'native',
    headline: `Stay in Native CLI (${bestName}) — direct cache & native tools win right now`,
    why: best
      ? `${bestName} has ${Math.round(best.remainingPercent ?? 0)}% headroom (resets in ${formatHrs(best.hoursLeft)}), so native prompt caching, IDE/swarm integration, and zero bridge overhead beat routing through a wrapper. Switch to Pi Guard if quotas drop below 35% across tools or for unattended cross-subscription failover.`
      : 'Refresh native quota readings first; switch to Pi Guard when stitching tight quotas across tools.',
    nativeCommand: 'npm run launch -- --mode ' + workProfile,
    piCommand: `/guard ${workProfile}`,
    piSlash: `/guard ${workProfile}`,
  };
}

function buildModeProfiles(byId, rolePlan, insights = null, reservePercent = 10) {
  const tracks = buildNativeTracks(byId, reservePercent);
  const top = tracks[0] || null;
  const codex = byId?.codex;
  const agy = byId?.agy;

  // 1. FAST mode
  let fastRoute;
  if (codex && codex.utilizationState === 'surplus') {
    fastRoute = {
      mode: 'fast',
      provider: 'codex',
      quotaLabel: 'Codex',
      headline: `Codex /fast sprint on gpt-6.1-terra (${Math.round(codex.remainingPercent)}% left)`,
      cliCommand: 'codex -m gpt-6.1-terra -c model_reasoning_effort="medium"',
      setupCommand: '/fast',
      piCommand: '/guard fast',
      why: `Codex has ${Math.round(codex.remainingPercent)}% surplus (resets in ${formatHrs(codex.hoursLeft)}) — priority /fast (2x) on Terra gives rapid edit-test loops without Opus/Astra burn.`,
    };
  } else if (top) {
    const fastSpec = top.provider === 'agy' ? top.models.balanced : top.models.balanced;
    fastRoute = {
      mode: 'fast',
      provider: top.provider,
      quotaLabel: top.quotaLabel,
      headline: `${top.quotaLabel} fast loop on ${fastSpec.model}`,
      cliCommand: fastSpec.cli,
      setupCommand: codex?.utilizationState === 'hot' ? '/fast off' : fastSpec.slash,
      piCommand: '/guard fast',
      why: `Keep Codex /fast OFF unless Codex has surplus; run ${fastSpec.model} at medium effort on ${top.quotaLabel} (${Math.round(top.remainingPercent)}% left) for responsive, low-burn turns.`,
    };
  } else {
    fastRoute = {
      mode: 'fast',
      provider: null,
      quotaLabel: 'Wait for reset',
      headline: 'No open quota for fast mode',
      cliCommand: 'npm run check -- --live',
      setupCommand: null,
      piCommand: '/guard status',
      why: 'Wait for the next subscription reset or redeem a banked reset credit.',
    };
  }

  // 2. SWARM mode
  const agyGem = tracks.find((t) => t.trackId === 'agy-gemini');
  const agyCg = tracks.find((t) => t.trackId === 'agy-claude-gpt');
  const swarmTarget = [agyGem, agyCg, ...tracks].find((t) => t && t.utilizationState === 'surplus' && (t.sessionRemainingPercent === null || t.sessionRemainingPercent >= 35))
    || tracks[0]
    || null;
  let swarmWorkers = 0;
  if (swarmTarget) {
    const burstTight = swarmTarget.sessionRemainingPercent !== null && swarmTarget.sessionRemainingPercent < 30;
    if (burstTight || swarmTarget.utilizationState === 'hot') swarmWorkers = 1;
    else if (swarmTarget.utilizationState === 'surplus' && swarmTarget.remainingPercent >= 60) swarmWorkers = 4;
    else if (swarmTarget.utilizationState === 'surplus') swarmWorkers = 3;
    else swarmWorkers = 2;
  }
  const swarmRoute = swarmTarget
    ? {
        mode: 'swarm',
        provider: swarmTarget.provider,
        quotaLabel: swarmTarget.quotaLabel,
        workers: swarmWorkers,
        headline: swarmWorkers >= 3
          ? `Run ${swarmWorkers}-worker parallel fan-out on ${swarmTarget.quotaLabel} (${Math.round(swarmTarget.remainingPercent)}% left)`
          : swarmWorkers === 2
            ? `Capped 2-worker parallel split on ${swarmTarget.quotaLabel}`
            : `Hold parallel fan-out — stay single-threaded on ${swarmTarget.quotaLabel}`,
        cliCommand: swarmTarget.provider === 'agy' ? 'agy' : swarmTarget.models.fast.cli,
        setupCommand: swarmTarget.provider === 'agy' && swarmWorkers >= 2 ? '/swarm' : swarmTarget.models.balanced.slash,
        piCommand: '/guard swarm',
        why: swarmWorkers >= 2
          ? `${swarmTarget.quotaLabel} has ${Math.round(swarmTarget.remainingPercent)}% weekly headroom${swarmTarget.sessionRemainingPercent !== null ? ` and ${Math.round(swarmTarget.sessionRemainingPercent)}% 5h burst room` : ''} — lead with ${swarmTarget.models.balanced.model} and put workers on ${swarmTarget.models.fast.model}.`
          : `5-hour burst or weekly allowance is too tight for multi-agent fan-out; run 1 focused worker on ${swarmTarget.models.balanced.model}.`,
      }
    : {
        mode: 'swarm',
        provider: null,
        quotaLabel: 'Wait for reset',
        workers: 0,
        headline: 'Pause swarm fan-out until reset',
        cliCommand: 'npm run check -- --live',
        setupCommand: null,
        piCommand: '/guard status',
        why: 'All monitored quotas are exhausted or stale.',
      };

  // 3. TEAMWORK mode (cross-subscription role split)
  const teamworkRoute = {
    mode: 'teamwork',
    provider: rolePlan.implementor.provider,
    quotaLabel: `${rolePlan.orchestrator.quotaLabel} + ${rolePlan.implementor.quotaLabel}`,
    headline: rolePlan.summary,
    cliCommand: rolePlan.implementor.cliCommand,
    setupCommand: agy && ['surplus', 'on-pace'].includes(agy.utilizationState) ? '/teamwork' : rolePlan.implementor.slashCommand,
    piCommand: '/guard teamwork',
    steps: [
      `1. Plan & spec (${rolePlan.orchestrator.quotaLabel}): ${rolePlan.orchestrator.cliCommand}`,
      `2. Implement fast (${rolePlan.implementor.quotaLabel}): ${rolePlan.implementor.cliCommand}`,
      `3. Verify & test (${rolePlan.verifier.quotaLabel}): ${rolePlan.verifier.cliCommand}`,
    ],
    why: 'Splits planning, token-heavy implementation, and verification across your open subscriptions so no single quota bottlenecks the others.',
  };

  // 4. GOAL mode (long-running / overnight autonomous)
  const goalTarget = [...tracks].sort((a, b) => {
    const aBurstOk = a.sessionRemainingPercent === null || a.sessionRemainingPercent >= 40 ? 1 : 0;
    const bBurstOk = b.sessionRemainingPercent === null || b.sessionRemainingPercent >= 40 ? 1 : 0;
    if (aBurstOk !== bBurstOk) return bBurstOk - aBurstOk;
    return b.urgency - a.urgency;
  })[0] || null;

  const goalNeedsPiFailover = tracks.length >= 2 && (!goalTarget || goalTarget.remainingPercent < 45 || (goalTarget.sessionRemainingPercent !== null && goalTarget.sessionRemainingPercent < 45));
  const goalRoute = goalTarget
    ? {
        mode: 'goal',
        provider: goalTarget.provider,
        quotaLabel: goalTarget.quotaLabel,
        headline: goalNeedsPiFailover
          ? `Run unattended via Pi Guard (/guard goal) to auto-rotate across ${tracks.length} open quotas`
          : `Run /goal on ${goalTarget.quotaLabel} (${Math.round(goalTarget.remainingPercent)}% left, resets in ${formatHrs(goalTarget.hoursLeft)})`,
        cliCommand: goalNeedsPiFailover
          ? 'npm run go -- --unattended --watch'
          : goalTarget.models.balanced.cli,
        setupCommand: goalTarget.provider === 'agy' && !goalNeedsPiFailover ? '/goal' : '/guard goal',
        piCommand: '/guard goal',
        why: goalNeedsPiFailover
          ? `Single-subscription headroom (${Math.round(goalTarget.remainingPercent)}%) may hit a 5h or weekly gate mid-run; Pi Guard in goal profile automatically checkpoints and rotates across ${tracks.map((t) => t.quotaLabel).join(' → ')}.`
          : `${goalTarget.quotaLabel} has ${Math.round(goalTarget.remainingPercent)}% headroom expiring in ${formatHrs(goalTarget.hoursLeft)} — ideal for burning surplus on ${goalTarget.models.balanced.model} before reset.`,
      }
    : {
        mode: 'goal',
        provider: null,
        quotaLabel: 'Wait for reset',
        headline: 'Hold unattended goal runs until next reset',
        cliCommand: 'npm run check -- --live',
        setupCommand: null,
        piCommand: '/guard status',
        why: 'No fresh subscription quota is available for unattended execution.',
      };

  return { fast: fastRoute, swarm: swarmRoute, teamwork: teamworkRoute, goal: goalRoute };
}

const TOPIC_STOPWORDS = new Set([
  'this', 'that', 'these', 'those', 'what', 'when', 'where', 'which', 'while', 'with', 'from', 'into',
  'have', 'has', 'had', 'will', 'would', 'could', 'should', 'can', 'cant', 'cannot', 'does', 'dont',
  'make', 'made', 'just', 'like', 'also', 'only', 'some', 'more', 'most', 'very', 'much', 'many',
  'good', 'great', 'nice', 'okay', 'sure', 'yeah', 'please', 'thanks', 'thank', 'help', 'want', 'need',
  'look', 'looks', 'check', 'update', 'change', 'changes', 'changed', 'work', 'working', 'works',
  'file', 'files', 'code', 'repo', 'project', 'test', 'tests', 'run', 'running', 'build', 'using',
  'about', 'there', 'their', 'they', 'them', 'then', 'than', 'here', 'your', 'ours', 'were', 'been',
  'anything', 'something', 'everything', 'nothing', 'still', 'again', 'right', 'keep', 'same',
]);

function extractTopicTerms(text) {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !TOPIC_STOPWORDS.has(w) && !/^\d+$/.test(w))
  )];
}

/**
 * Pure local (<1ms, zero model tokens) detector for bloated threads & topic shifts.
 * Suggests `/guard-new` with estimated per-turn token savings when a user appears to
 * start a new conversation on a heavy thread.
 */
function detectNewTopicHint({
  promptText = '',
  priorUserTexts = [],
  contextTokens = 0,
  maxContextTokens = 120000,
} = {}) {
  const raw = String(promptText || '').trim();
  if (!raw || raw.startsWith('/') || contextTokens < 40000) return null;

  const savedTokens = Math.max(1000, Math.round(contextTokens - 4000));
  const savedK = Math.max(1, Math.round(savedTokens / 1000));
  const ctxK = Math.round(contextTokens / 1000);

  const explicitShift = /\b(unrelated|different (?:question|task|bug|feature|topic|issue)|new (?:task|feature|topic|question)|switching gears|on another note|by the way|btw|next task|moving on|separate (?:question|task|issue))\b/i.test(raw);
  const continuationCue = /^(?:ok(?:ay)?|yes|yeah|yep|no|nope|go|wait|and|but|so|also|still|now|then|if\s+i\s+do\s+it)\b|\b(?:do it|fix it|fix that|try again|same thing|what about that|change that|that error|this error|above|previous|instead)\b/i.test(raw);

  const promptTerms = extractTopicTerms(raw);
  const priorTerms = new Set((priorUserTexts || []).flatMap(extractTopicTerms));
  const overlapCount = promptTerms.filter((t) => priorTerms.has(t)).length;

  const looksNewTopic = explicitShift || (
    !continuationCue &&
    priorUserTexts.length >= 2 &&
    priorTerms.size >= 4 &&
    promptTerms.length >= 3 &&
    overlapCount === 0
  );

  if (looksNewTopic) {
    return {
      kind: 'new-topic',
      savedTokens,
      savedK,
      contextK: ctxK,
      message: `Looks like a new convo on a ${ctxK}k-token thread — run /guard-new to start clean with a handoff and save ~${savedK}k tokens/turn (or /new for a blank chat).`,
    };
  }

  if (contextTokens >= Math.max(65000, Math.round(maxContextTokens * 0.8))) {
    return {
      kind: 'heavy-context',
      savedTokens,
      savedK,
      contextK: ctxK,
      message: `Carrying ~${ctxK}k tokens/turn. At your next milestone, run /guard-new to keep a compact handoff and save ~${savedK}k tokens/turn.`,
    };
  }

  return null;
}

module.exports = {
  WORK_PROFILES,
  TASK_ROLES,
  ROLE_LABELS,
  classifyModelTier,
  modelMatchesAgyScope,
  classifyTaskRole,
  desiredTiersForRole,
  pickDiscoveredModelForRole,
  recommendedEffortForRole,
  urgencyScore,
  buildNativeTracks,
  buildNativeRolePlan,
  recommendSurface,
  buildModeProfiles,
  extractTopicTerms,
  detectNewTopicHint,
};
