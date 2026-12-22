#!/usr/bin/env bash
set -u
if [ "$(uname)" = "Darwin" ]; then
  launchctl unload "$HOME/Library/LaunchAgents/com.claude-compress.plist" 2>/dev/null
  rm -rf "$HOME/Library/LaunchAgents/com.claude-compress.plist" "$HOME/Library/Application Support/claude-compress" "$HOME/Library/Caches/claude-compress"
else
  systemctl --user disable --now claude-compress.service 2>/dev/null
  rm -rf "$HOME/.config/systemd/user/claude-compress.service" "$HOME/.local/share/claude-compress" "$HOME/.cache/claude-compress" "$HOME/.config/claude-compress"
  systemctl --user daemon-reload
fi
echo "Helper removed. Remove the extension in your browser's extension page."
