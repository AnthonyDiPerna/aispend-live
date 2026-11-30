#!/usr/bin/env node
'use strict';
// Smart Multi-Subscription Native + Pi Launcher.
// Picks the optimal harness, model, effort, and mode flags from live allowances & reset clocks.

const path = require('node:path');
const { spawn } = require('node:child_process');
const { fetchCheckin } = require('./checkin-cli');
const { resolveCliCommand } = require('./usage-collectors');
const { classifyTaskRole, WORK_PROFILES } = require('./guard-roles');

const ALLOWED_TOOLS = new Set(['auto', 'agy', 'codex', 'claude', 'pi']);
const ALLOWED_EXECUTABLES = new Set(['agy', 'codex', 'claude', 'node', process.execPath]);

function parseLaunchArgs(argv = process.argv.slice(2)) {
  const opts = {
    url: process.env.AI_SPEND_GUARD_URL || 'http://127.0.0.1:9021',
    mode: 'balanced',
    role: 'auto',
    tool: 'auto',
    taskText: '',
    customFile: null,
    live: false,
    json: false,
    run: false,
    color: !process.env.NO_COLOR && Boolean(process.stdout.isTTY),
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--live') opts.live = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--run') opts.run = true;
    else if (arg === '--no-color') opts.color = false;
    else if (arg === '--color') opts.color = true;
    else if (arg === '--mode' || arg.startsWith('--mode=')) {
      const val = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim().toLowerCase();
      if (!WORK_PROFILES.includes(val)) throw new Error(`Invalid --mode "${val}". Choose: ${WORK_PROFILES.join(', ')}`);
      opts.mode = val;
    } else if (arg === '--role' || arg.startsWith('--role=')) {
      const val = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim().toLowerCase();
      if (val !== 'auto' && classifyTaskRole({ explicitRole: val }).source !== 'explicit') {
        throw new Error('Invalid --role. Choose: auto, orchestrator (plan), implementor (implement), verifier (review), grunt (docs)');
      }
      opts.role = val;
    } else if (arg === '--tool' || arg.startsWith('--tool=')) {
      const val = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim().toLowerCase();
      const normalized = val === 'antigravity' ? 'agy' : val;
      if (!ALLOWED_TOOLS.has(normalized)) throw new Error('Invalid --tool. Choose: auto, agy, codex, claude, pi');
      opts.tool = normalized;
    } else if (arg === '--task' || arg.startsWith('--task=')) {
      opts.taskText = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim();
    } else if (arg === '--url' || arg.startsWith('--url=')) {
      opts.url = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim();
    } else if (arg === '--custom' || arg.startsWith('--custom=')) {
      opts.customFile = (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i] || '').trim();
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function launchUsageText() {
  return [
    'AI Spend Live — Smart Multi-Subscription Launcher',
    '',
    'Usage: npm run launch -- [options]',
    '',
    'Options:',
    '  --mode <profile>   balanced (default), fast, swarm, teamwork, goal',
    '  --role <role>      auto (default), orchestrator|plan, implementor|implement, verifier|review, grunt|docs',
    '  --tool <harness>   auto (default), agy, codex, claude, pi',
    '  --task "<brief>"   Classify task role locally from brief text (never uploaded)',
    '  --run              Spawn the recommended CLI directly in the current directory',
    '  --live             Poll live collectors directly instead of local Guard controller',
    '  --custom <file>    Include custom-providers.json',
    '  --json             Emit JSON plan without ANSI colors',
    '  -h, --help         Show help',
  ].join('\n');
}

function buildCommandSpec(tool, model, effort, mode) {
  if (tool === 'pi') {
    const goScript = path.resolve(__dirname, 'guard-go.js');
    const args = [goScript, '--project', process.cwd()];
    if (mode === 'goal') args.push('--unattended', '--watch');
    return {
      executable: process.execPath,
      args,
      displayCommand: mode === 'goal' ? 'npm run go -- --unattended --watch' : 'npm run go',
      inSessionSlash: mode !== 'balanced' ? `/guard ${mode}` : '/guard',
    };
  }
  if (tool === 'codex') {
    const m = model || 'gpt-6.1-terra';
    const eff = effort || 'medium';
    return {
      executable: 'codex',
      args: ['-m', m, '-c', `model_reasoning_effort="${eff}"`],
      displayCommand: `codex -m ${m} -c model_reasoning_effort="${eff}"`,
      inSessionSlash: mode === 'fast' ? '/fast' : null,
    };
  }
  if (tool === 'claude') {
    const m = model || 'sonnet';
    return {
      executable: 'claude',
      args: ['--model', m],
      displayCommand: `claude --model ${m}`,
      inSessionSlash: mode === 'fast' ? '/fast' : null,
    };
  }
  // Default native Antigravity (agy)
  const m = model || 'gemini-4-neon-medium';
  const slashParts = [`/model ${m}`];
  if (mode === 'swarm') slashParts.push('/swarm');
  else if (mode === 'teamwork') slashParts.push('/teamwork');
  else if (mode === 'goal') slashParts.push('/goal');
  return {
    executable: 'agy',
    args: [],
    displayCommand: 'agy',
    inSessionSlash: slashParts.join('  then  '),
  };
}

function computeLaunchDecision(checkinData, opts = {}) {
  const opt = checkinData?.optimizer || {};
  const roleInfo = classifyTaskRole({
    explicitRole: opts.role && opts.role !== 'auto' ? opts.role : undefined,
    text: opts.taskText || '',
    workProfile: opts.mode || 'balanced',
  });
  const role = roleInfo.role;
  const rp = opt.rolePlan || {};
  const assignment = rp[role] || rp.implementor || {};
  const surface = opt.surfaceAdvice || { recommended: 'native' };
  const modeInfo = opt.modeProfiles?.[opts.mode] || null;

  let chosenTool = opts.tool && opts.tool !== 'auto' ? opts.tool : null;
  let chosenModel = assignment.model || null;
  let chosenEffort = assignment.effort || 'medium';
  let quotaLabel = assignment.quotaLabel || 'Primary subscription';
  let reason = assignment.why || opt.headline || 'Selected from live subscription headroom.';

  if (!chosenTool) {
    if (surface.recommended === 'pi' && opts.mode === 'goal') {
      chosenTool = 'pi';
      quotaLabel = 'Pi Guard Multi-Subscription Router';
      reason = surface.why;
    } else if (opts.mode === 'swarm' && modeInfo?.provider) {
      chosenTool = modeInfo.provider;
      quotaLabel = modeInfo.quotaLabel || quotaLabel;
      reason = modeInfo.headline;
    } else if (opts.mode === 'fast' && modeInfo?.provider) {
      chosenTool = modeInfo.provider;
      if (chosenTool === 'codex') chosenModel = 'gpt-6.1-terra';
      reason = modeInfo.headline;
    } else if (assignment.provider) {
      chosenTool = assignment.provider;
    } else if (opt.primaryProvider && ['claude', 'codex', 'agy'].includes(opt.primaryProvider)) {
      chosenTool = opt.primaryProvider;
    } else {
      chosenTool = 'pi';
      reason = 'No fresh single-subscription surplus confirmed — use Pi Guard to manage tight or refilling allowances.';
    }
  } else if (chosenTool !== 'pi' && chosenTool !== assignment.provider) {
    // Explicit --tool override: pick appropriate tier model for that tool & role
    const toolModels = {
      agy: { orchestrator: 'gemini-4-carbon-high', implementor: 'gemini-4-neon-medium', verifier: 'gemini-3.8-flash-medium', grunt: 'gemini-3.8-flash-medium' },
      codex: { orchestrator: 'gpt-6.2-sol', implementor: 'gpt-6.1-terra', verifier: 'gpt-6-luna', grunt: 'gpt-6-luna' },
      claude: { orchestrator: 'opus', implementor: 'sonnet', verifier: 'haiku', grunt: 'haiku' },
    };
    chosenModel = toolModels[chosenTool]?.[role] || chosenModel;
    const pRow = (opt.providers || []).find((p) => p.provider === chosenTool);
    quotaLabel = pRow?.label || chosenTool.toUpperCase();
    if (pRow?.utilizationState === 'hot') chosenEffort = 'low';
    reason = `Explicit --tool ${chosenTool} with ${role} tier (${chosenModel}).`;
  }

  const commandSpec = buildCommandSpec(chosenTool, chosenModel, chosenEffort, opts.mode || 'balanced');
  const topLeaks = (checkinData?.waste?.leaks || []).slice(0, 2);

  return {
    generatedAt: checkinData?.generatedAt || new Date().toISOString(),
    mode: opts.mode || 'balanced',
    role,
    roleSource: roleInfo.source,
    tool: chosenTool,
    quotaLabel,
    model: chosenModel,
    effort: chosenEffort,
    command: commandSpec.displayCommand,
    executable: commandSpec.executable,
    args: commandSpec.args,
    inSessionSlash: commandSpec.inSessionSlash,
    reason,
    surfaceAdvice: surface,
    rolePlan: rp,
    modeProfile: modeInfo,
    topLeaks,
  };
}

function renderLaunchDecision(plan, color = false) {
  const wrap = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  const bold = wrap('1'), cyan = wrap('36'), green = wrap('32'), yellow = wrap('33'), dim = wrap('2'), magenta = wrap('35');
  const lines = [
    dim('------------------------------------------------------------------------------'),
    `${bold(cyan('AI SPEND LAUNCH'))} ${dim('|')} Mode: ${bold(plan.mode.toUpperCase())} ${dim('·')} Role: ${bold(plan.role.toUpperCase())}`,
    dim('------------------------------------------------------------------------------'),
    `${green('▸ Recommended:')} ${bold(plan.quotaLabel)}${plan.model ? ` · ${bold(plan.model)} (${plan.effort} effort)` : ''}`,
    `  ${plan.reason}`,
    '',
    `${bold('Run Command:')}   ${cyan(bold(plan.command))}`,
  ];
  if (plan.inSessionSlash) {
    lines.push(`${bold('Inside CLI:')}    ${magenta(plan.inSessionSlash)}`);
  }
  if (plan.mode === 'teamwork' && plan.rolePlan?.orchestrator?.model) {
    lines.push('');
    lines.push(bold('Teamwork Multi-Terminal Split:'));
    lines.push(`  1. Orchestrator (${plan.rolePlan.orchestrator.quotaLabel}): ${cyan(plan.rolePlan.orchestrator.cliCommand)}`);
    lines.push(`  2. Implementor  (${plan.rolePlan.implementor.quotaLabel}): ${green(plan.rolePlan.implementor.cliCommand)}`);
    lines.push(`  3. Verifier     (${plan.rolePlan.verifier.quotaLabel}): ${yellow(plan.rolePlan.verifier.cliCommand)}`);
  }
  if (plan.surfaceAdvice?.headline) {
    lines.push('');
    lines.push(`${dim('Surface Check:')} ${plan.surfaceAdvice.headline}`);
  }
  if (plan.topLeaks && plan.topLeaks.length) {
    lines.push('');
    lines.push(yellow('Active Token Leak Guardrails:'));
    for (const l of plan.topLeaks) {
      lines.push(`  - ${l.title}${l.fixCommand ? ` (fix: ${l.fixCommand})` : ''}`);
    }
  }
  lines.push(dim('Tip: pass --run to launch directly, or --mode fast|swarm|teamwork|goal --role plan|implement|review'));
  return lines.join('\n');
}

async function runLaunchCli(argv = process.argv.slice(2)) {
  const opts = parseLaunchArgs(argv);
  if (opts.help) {
    process.stdout.write(launchUsageText() + '\n');
    return null;
  }
  const checkin = await fetchCheckin({ url: opts.url, customFile: opts.customFile, live: opts.live });
  const decision = computeLaunchDecision(checkin, opts);

  if (opts.json) {
    process.stdout.write(JSON.stringify(decision, null, 2) + '\n');
    return decision;
  }

  process.stdout.write(renderLaunchDecision(decision, opts.color) + '\n');

  if (opts.run) {
    if (!ALLOWED_EXECUTABLES.has(decision.executable)) {
      throw new Error(`Refusing to execute non-allowlisted binary: ${decision.executable}`);
    }
    const resolvedSpec = ['agy', 'codex', 'claude'].includes(decision.executable)
      ? resolveCliCommand(decision.executable, {
          baseArgs: decision.args,
          ...(decision.executable === 'codex'
            ? { envVar: 'AI_SPEND_CODEX_COMMAND', winNodeScriptRel: ['node_modules', '@openai', 'codex', 'bin', 'codex.js'] }
            : decision.executable === 'agy'
              ? { envVar: 'AI_SPEND_AGY_COMMAND' }
              : {}),
        })
      : { command: decision.executable, args: decision.args };
    await new Promise((resolve, reject) => {
      const child = spawn(resolvedSpec.command, resolvedSpec.args, {
        cwd: process.cwd(),
        stdio: 'inherit',
        windowsVerbatimArguments: Boolean(resolvedSpec.windowsVerbatimArguments),
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        process.exitCode = code ?? 0;
        resolve();
      });
    });
  }
  return decision;
}

if (require.main === module) {
  runLaunchCli().catch((err) => {
    process.stderr.write(`Launch error: ${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseLaunchArgs,
  buildCommandSpec,
  computeLaunchDecision,
  renderLaunchDecision,
  launchUsageText,
};
