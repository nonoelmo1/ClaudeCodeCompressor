#!/usr/bin/env bash
# Installs the local helper as an autostart service (Linux: systemd user unit, macOS: launchd agent).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
command -v ffmpeg >/dev/null || { echo "ffmpeg not found. Install it first (e.g. 'sudo pacman -S ffmpeg', 'sudo apt install ffmpeg', 'brew install ffmpeg')."; exit 1; }
command -v python3 >/dev/null || { echo "python3 not found."; exit 1; }

if [ "$(uname)" = "Darwin" ]; then
  APP="$HOME/Library/Application Support/claude-compress"
  PLIST="$HOME/Library/LaunchAgents/com.claude-compress.plist"
  mkdir -p "$APP" "$(dirname "$PLIST")"
  install -m 755 "$DIR/server/compressor.py" "$APP/compressor.py"
  cat > "$PLIST" <<EOP
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.claude-compress</string>
  <key>ProgramArguments</key><array><string>$(command -v python3)</string><string>$APP/compressor.py</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
EOP
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl load "$PLIST"
else
  APP="$HOME/.local/share/claude-compress"
  UNIT="$HOME/.config/systemd/user/claude-compress.service"
  mkdir -p "$APP" "$(dirname "$UNIT")"
  install -m 755 "$DIR/server/compressor.py" "$APP/compressor.py"
  cat > "$UNIT" <<EOU
[Unit]
Description=Claude Auto-Compress helper (ffmpeg)

[Service]
ExecStart=$(command -v python3) $APP/compressor.py
Restart=on-failure
Nice=5

[Install]
WantedBy=default.target
EOU
  systemctl --user daemon-reload
  systemctl --user enable claude-compress.service
  systemctl --user restart claude-compress.service
fi
sleep 2
curl -s -H 'X-CCC: 1' http://127.0.0.1:47615/ping && echo
echo "Helper installed. Now load the 'extension' folder in your browser (chrome://extensions or brave://extensions → Developer mode → Load unpacked)."
