param(
  [string]$ProjectPath = (Get-Location).Path,
  [string]$RuntimeDirectory,
  [string]$BridgeDirectory,
  [string]$AgentDirectory,
  [string]$StateDirectory,
  [switch]$Resume,
  [switch]$ListModels,
  [switch]$Unattended,
  [string]$Prompt
)
$ErrorActionPreference = 'Stop'
$guardRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if (!$RuntimeDirectory) { $RuntimeDirectory = Join-Path $guardRepo '.guard-runtime' }
if (!$BridgeDirectory) { $BridgeDirectory = Join-Path $RuntimeDirectory 'pi-claude-code' }
if (!$AgentDirectory) { $AgentDirectory = Join-Path $guardRepo '.guard-data/pi-agent' }
if (!$StateDirectory) { $StateDirectory = Join-Path $guardRepo '.guard-data/controller' }
$guardCli = Join-Path $RuntimeDirectory 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
$guardBridge = Join-Path $BridgeDirectory 'src/index.ts'
if (!(Test-Path -LiteralPath $guardCli) -or !(Test-Path -LiteralPath $guardBridge)) {
  throw 'Portable Pi runtime is not installed yet. Run "npm run pi:setup" in aispend-live first (or see integrations/pi/README.md).'
}
try {
  $metaDir = Join-Path $HOME '.aispend-live'
  $null = New-Item -ItemType Directory -Force -Path $metaDir
  [IO.File]::WriteAllText((Join-Path $metaDir 'repo-root.txt'), $guardRepo + "`n")
} catch { }
$null = New-Item -ItemType Directory -Force -Path $AgentDirectory,$StateDirectory
$guardSettings = Join-Path $AgentDirectory 'settings.json'
if (!(Test-Path -LiteralPath $guardSettings)) {
  [IO.File]::WriteAllText($guardSettings, '{"defaultProvider":"aispend","defaultModel":"guard","defaultThinkingLevel":"medium","cacheWarming":"off","retry":{"enabled":false},"compaction":{"enabled":false}}')
}
$env:PI_CODING_AGENT_DIR = $AgentDirectory
$env:AI_SPEND_GUARD_URL = 'http://127.0.0.1:9021'
$env:AI_SPEND_GUARD_ARTIFACTS = Join-Path $StateDirectory 'artifacts'
$guardHealth = $null
try { $guardHealth = Invoke-RestMethod -Uri "$env:AI_SPEND_GUARD_URL/health" -TimeoutSec 2 } catch { }
if ($guardHealth -and ($guardHealth.name -ne 'ai-spend-guard' -or $guardHealth.demo)) { throw 'Port 9021 is occupied by another service or a demo controller.' }
if (!$guardHealth) {
  $guardServer = Join-Path $guardRepo 'tools/usage-guard-server.js'
  $guardArguments = @('"' + $guardServer + '"', '--port', '9021', '--state-dir', '"' + $StateDirectory + '"')
  $null = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList $guardArguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $StateDirectory 'server.log') -RedirectStandardError (Join-Path $StateDirectory 'server-error.log')
  for ($guardAttempt = 0; $guardAttempt -lt 20; $guardAttempt++) {
    Start-Sleep -Milliseconds 200
    try { $guardHealth = Invoke-RestMethod -Uri "$env:AI_SPEND_GUARD_URL/health" -TimeoutSec 1; break } catch { }
  }
  if (!$guardHealth) { throw 'The controller did not start. Inspect server-error.log in the state directory.' }
}
try {
  $null = Invoke-RestMethod -Method Post -Uri "$env:AI_SPEND_GUARD_URL/api/policy" -ContentType 'application/json' -Body '{"autoTune":true,"autoRecover":true,"autopilot":true}' -TimeoutSec 2
} catch { }
$guardArgs = @($guardCli, '--no-extensions', '-e', $guardBridge)
# Optional Antigravity bridge: routes antigravity/* models through the official agy acp server on the login agy already holds.
$agyBridge = Join-Path $RuntimeDirectory 'node_modules/@estebanforge/pi-antigravity-bridge/extensions/index.ts'
if (Test-Path -LiteralPath $agyBridge) {
  if (!$env:AGY_ENGINE) { $env:AGY_ENGINE = 'acp' }
  if ($Unattended) { $env:AGY_SKIP_PERMISSIONS = '1'; $env:AGY_ASK_TOOL = '0' } # nothing may wait on a human overnight
  $guardArgs += @('-e', $agyBridge)
}
$guardArgs += @('-e', (Join-Path $PSScriptRoot 'index.ts'), '--model', 'aispend/guard')
if ($ListModels) { $guardArgs += '--list-models' }
elseif ($Resume) { $guardArgs += '--continue' }
if ($Prompt) { $guardArgs += @('--', $Prompt) }
Write-Host 'AI Spend Guard active (Autopilot ON) · http://127.0.0.1:9021 · just type your task (/guard check · /guard waste)'
Push-Location -LiteralPath $ProjectPath
try { & node.exe @guardArgs } finally { Pop-Location }
