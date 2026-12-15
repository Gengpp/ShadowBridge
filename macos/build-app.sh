#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_BUNDLE="$PROJECT_ROOT/ShadowBridge.app"
MACOS_DIR="$APP_BUNDLE/Contents/MacOS"
RES_DIR="$APP_BUNDLE/Contents/Resources"

echo "[ShadowBridge] 正在编译原生 macOS 菜单栏应用..."
rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_DIR" "$RES_DIR"

swiftc \
  -O \
  -framework Cocoa \
  -o "$MACOS_DIR/ShadowBridge" \
  "$SCRIPT_DIR/ShadowBridgeApp.swift"

cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>ShadowBridge</string>
  <key>CFBundleIdentifier</key>
  <string>local.shadowbridge.menubar</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ShadowBridge</string>
  <key>CFBundleDisplayName</key>
  <string>ShadowBridge</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>2.1.0</string>
  <key>CFBundleVersion</key>
  <string>3</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>ShadowBridgeProjectRoot</key>
  <string>${PROJECT_ROOT}</string>
</dict>
</plist>
EOF

# 使用本机 ad-hoc 签名，便于 macOS 正常识别运行
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

echo "[ShadowBridge] 编译完成: $APP_BUNDLE"
