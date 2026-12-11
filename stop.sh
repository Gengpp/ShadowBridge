#!/bin/bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"

pkill -f "ShadowBridge.app/Contents/MacOS/ShadowBridge" 2>/dev/null || true
pkill -f "$PROJECT_ROOT/server/server.mjs" 2>/dev/null || true
pkill -f "$PROJECT_ROOT/runtime/shadowbridge-mihomo.sock" 2>/dev/null || true

echo "[ShadowBridge] 已停止所有 ShadowBridge 进程"
