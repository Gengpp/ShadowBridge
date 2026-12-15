#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_BUNDLE="$PROJECT_ROOT/ShadowBridge.app"
MACOS_DIR="$APP_BUNDLE/Contents/MacOS"
RES_DIR="$APP_BUNDLE/Contents/Resources"
CORES_DIR="$RES_DIR/cores"

BUNDLE_STANDALONE=false
BUILD_DMG=false
for arg in "$@"; do
  case "$arg" in
    --standalone) BUNDLE_STANDALONE=true ;;
    --dmg) BUILD_DMG=true; BUNDLE_STANDALONE=true ;;
  esac
done

echo "[ShadowBridge] 正在编译原生 macOS WKWebView 轻量桌面应用..."
rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_DIR" "$CORES_DIR"

swiftc \
  -O \
  -framework Cocoa \
  -framework WebKit \
  -o "$MACOS_DIR/ShadowBridge" \
  "$SCRIPT_DIR/ShadowBridgeApp.swift"

# 内置独立 mihomo 内核（优先 cores/mihomo，其次从本机 Clash Verge 复制独立副本，避免运行期依赖 Clash Verge）
if [ -x "$PROJECT_ROOT/cores/mihomo" ]; then
  cp "$PROJECT_ROOT/cores/mihomo" "$CORES_DIR/mihomo"
  chmod +x "$CORES_DIR/mihomo"
  echo "[ShadowBridge] 已内置独立内核: cores/mihomo"
elif [ -x "/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo" ]; then
  cp "/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo" "$CORES_DIR/mihomo"
  chmod +x "$CORES_DIR/mihomo"
  echo "[ShadowBridge] 已从本机提取独立 mihomo 内核并内嵌至 App"
fi

# --standalone / --dmg 模式下同时将 server/ 与 web/ 打包进 App 内部，实现拖到 /Applications 即可独立运行
PLIST_ROOT_KEY=""
if [ "$BUNDLE_STANDALONE" = true ]; then
  mkdir -p "$RES_DIR/app"
  cp -R "$PROJECT_ROOT/server" "$RES_DIR/app/server"
  cp -R "$PROJECT_ROOT/web" "$RES_DIR/app/web"
  echo "[ShadowBridge] 已将 server/ 与 web/ 内嵌进独立 App 包"
else
  PLIST_ROOT_KEY="  <key>ShadowBridgeProjectRoot</key>
  <string>${PROJECT_ROOT}</string>"
fi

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
  <string>local.shadowbridge.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ShadowBridge</string>
  <key>CFBundleDisplayName</key>
  <string>ShadowBridge</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>3.0.0</string>
  <key>CFBundleVersion</key>
  <string>4</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
${PLIST_ROOT_KEY}
</dict>
</plist>
EOF

codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

SHELL_SIZE="$(du -sh "$MACOS_DIR/ShadowBridge" | awk '{print $1}')"
APP_SIZE="$(du -sh "$APP_BUNDLE" | awk '{print $1}')"
echo "[ShadowBridge] 编译完成: $APP_BUNDLE (壳体二进制仅 ${SHELL_SIZE}，整包 ${APP_SIZE})"

if [ "$BUILD_DMG" = true ]; then
  mkdir -p "$PROJECT_ROOT/dist"
  DMG_PATH="$PROJECT_ROOT/dist/ShadowBridge-macOS-$(uname -m).dmg"
  rm -f "$DMG_PATH"
  hdiutil create -volname "ShadowBridge" -srcfolder "$APP_BUNDLE" -ov -format UDZO "$DMG_PATH" >/dev/null
  echo "[ShadowBridge] DMG 镜像已生成: $DMG_PATH ($(du -sh "$DMG_PATH" | awk '{print $1}'))"
fi
