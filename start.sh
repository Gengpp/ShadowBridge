#!/bin/bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_BUNDLE="$PROJECT_ROOT/ShadowBridge.app"

if [ "${1:-}" = "--cli" ]; then
  bash "$PROJECT_ROOT/stop.sh" >/dev/null 2>&1 || true
  sleep 0.5
  exec node "$PROJECT_ROOT/server/server.mjs"
fi

if [ ! -d "$APP_BUNDLE" ]; then
  bash "$PROJECT_ROOT/macos/build-app.sh"
fi

open "$APP_BUNDLE"
echo "[ShadowBridge] 已启动顶部菜单栏应用 ShadowBridge.app"
echo "[ShadowBridge] 控制台地址: http://127.0.0.1:17899"
