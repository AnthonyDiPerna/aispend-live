param([string]$StateDirectory)
# Cross-platform controller restart wrapper (delegates to pure-Node guard-go.js --restart).
$ErrorActionPreference = 'Stop'
$guardRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$goScript = Join-Path $guardRepo 'tools/guard-go.js'
$goArgs = @($goScript, '--restart')
if ($StateDirectory) { $goArgs += @('--state-dir', $StateDirectory) }
& node @goArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
