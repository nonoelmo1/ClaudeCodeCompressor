# Windows: installs the helper to %LOCALAPPDATA% and starts it at every logon (hidden). Needs Python 3 and ffmpeg in PATH.
$ErrorActionPreference = "Stop"
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { throw "ffmpeg not found in PATH (winget install Gyan.FFmpeg)" }
$py = (Get-Command pythonw -ErrorAction SilentlyContinue).Source
if (-not $py) { throw "Python 3 not found (winget install Python.Python.3.12)" }
$app = Join-Path $env:LOCALAPPDATA "claude-compress"
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item (Join-Path $PSScriptRoot "server\compressor.py") (Join-Path $app "compressor.py") -Force
$action  = New-ScheduledTaskAction -Execute $py -Argument "`"$app\compressor.py`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "ClaudeAutoCompress" -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName "ClaudeAutoCompress"
Write-Host "Helper installed. Load the 'extension' folder in your browser (Developer mode -> Load unpacked)."
