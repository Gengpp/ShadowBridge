# ShadowBridge · 轻量跨平台代理客户端（Mac / Windows / iPhone / Android）

类似 Clash Verge 的极致轻量跨平台代理客户端：所有桌面壳均复用系统原生 WebView（**不打包 Electron / Chromium**，壳体 `< 1 MB`），内置独立 `mihomo` 内核，支持本机系统代理与局域网共享。

## v3.0 多平台支持现状

| 平台 | 形态与体积 | 核心能力 |
| :--- | :--- | :--- |
| **macOS** | 原生 Swift AppKit + 系统 `WKWebView` 独立窗口（壳体 `~160 KB`）+ 内置 `mihomo` | 独立窗口、顶部菜单栏、系统代理接管、局域网共享、防休眠、开机自启 |
| **Windows** | 原生 C# WinForms + 系统 WebView2 独立窗口（壳体 `< 1 MB`）+ 内置 `mihomo.exe` | 独立窗口、系统托盘、注册表系统代理接管、局域网共享、开机自启（GitHub Actions 自动产出 `.zip`） |
| **iPhone (iOS)** | ① 零付费账号：局域网代理 + 主屏幕仿小火箭 PWA<br>② 付费开发者账号：`ios/` 原生 SwiftUI + `NEPacketTunnelProvider` 独立工程骨架 | 同一 Wi-Fi 下零安装即用；开通 Apple Developer Program 后可直接编译独立真机隧道 App |
| **Android** | 原生 Kotlin `VpnService` + WebView 轻量独立 `.apk`（单 `arm64-v8a` 架构，GitHub Actions 自动出包） | 无需付费账号、无需电脑，直接拉取 Clash 订阅并通过整机 VPN 独立翻墙 |

## 核心特性

- **Mac 本机系统代理 + iPhone 局域网共享双开关**：
  - 支持一键接管 **macOS 系统代理（HTTP / HTTPS / SOCKS5）**，**关闭 Clash Verge 也能同时让 Mac 本机浏览器（Chrome / Safari 等）与 iPhone 一起访问外网**；退出 ShadowBridge 时自动还原系统代理，避免断网，且不误伤 Clash Verge 接管的端口。
- **双引擎一键热切换（iPhone 无需改端口）**：
  - **独立订阅引擎（Standalone）**：独立运行本机 `verge-mihomo` 内核并绑定物理网卡避开 TUN 冲突，**即使关闭 Clash Verge 也能独立工作**，且 iPhone 与 Mac 节点互不干扰。
  - **桥接 Clash Verge（Bridge）**：直接复用运行中的 Clash Verge（无需修改其 `allow-lan: false` 配置）。
- **Bonjour `.local` 固定 PAC 地址（防 IP 变动）**：
  - 提供 `http://<Mac主机名>.local:17899/proxy.pac` 自动代理地址，即使路由器重新分配了 Mac 局域网 IP，iPhone 也无需重新修改设置；支持自定义直连域名规则。
- **⚡ 一键优选最快节点 & 自动故障切换（Auto-Failover）**：
  - 全链路采用真实 **HTTPS** 延迟探测过滤假通节点；后台每 60 秒自动巡检当前出口节点，连续 2 次超时自动测速并无缝切换至最快可用节点。
- **实时连接监控 & 速率波形图**：
  - 顶部 60 秒上下行实时速率 SVG 波形图；独立「实时连接」面板可查看每条请求的域名、命中规则、代理链路与流量，并支持单条/一键断开连接。
- **局域网安全与设备管控**：
  - 强制仅放行本机与私网网段访问；支持为已接入设备设置备注昵称、**一键封禁/解封陌生局域网 IP** 并实时切断活跃连接；支持开启 **控制台 PIN 码保护**（带防爆破锁定，本机 `127.0.0.1` 免密）。
- **Mac 原生菜单栏应用（`ShadowBridge.app`）**：
  - 驻留 macOS 顶部状态栏，支持一键开关共享、⚡ 一键优选最快节点、切换代理模式（规则/全局/直连）、切换引擎、复制 `.local` 固定 PAC、开启防休眠（`caffeinate`）与 **开机登录自动静默启动（LaunchAgent）**。
- **零第三方依赖**：纯 Node.js（v22+）标准库 + 原生 Swift AppKit + 原生前端与离线 SVG 二维码生成器。

## 快速开始

> 完整图文步骤与故障排查请查看：[详细使用手册（Mac 端 + iPhone 端）](./使用手册.md)

### 1. 启动 Mac 端工具

```bash
# 方式一：首次自动编译并启动顶部菜单栏应用 ShadowBridge.app（推荐）
./start.sh

# 方式二：前台命令行启动（自动清理旧进程，方便查看实时输出）
./start.sh --cli
```

停止所有进程与运行测试：

```bash
./stop.sh
node --test tests/run-tests.mjs
```

### 2. 配置 iPhone（与 Mac 连接同一 Wi-Fi）

1. 打开 iPhone **设置 → 无线局域网（Wi-Fi）→ 点击当前 Wi-Fi 右侧 `ⓘ`**。
2. 滑动到底部点击 **配置代理**：
   - **强烈推荐（Bonjour 固定 PAC，换 IP 免重配）**：选择 **自动**，填入控制台展示的 `.local` 固定 PAC 地址（如 `http://<Mac主机名>.local:17899/proxy.pac`），点击 **存储**。
   - **备用（手动代理）**：选择 **手动**，服务器填 Mac 局域网 IP，端口填 `17890`，认证保持关闭，点击 **存储**。
3. 用 iPhone 相机扫描控制台上的「手机控制台」二维码，点击 Safari 底部 **分享 → 添加到主屏幕**，即可在手机桌面像小火箭一样随时优选节点、查看实时连接和测速。

## 目录结构

```text
ShadowBridge/
├── server/
│   ├── server.mjs         # HTTP 控制台 API、SSE 实时流量、PAC 路由与鉴权中间件
│   ├── engine.mjs         # 双引擎管理、LAN TCP 转发网关、健康巡检与自动故障切换
│   ├── mihomo-client.mjs  # Mihomo Unix Socket REST 客户端
│   ├── network.mjs        # macOS 网络/Bonjour 检测、防休眠与 LaunchAgent 开机自启
│   ├── pac.mjs            # PAC 自动代理脚本生成器与域名规则校验
│   └── security.mjs       # 加盐 scrypt PIN 码鉴权与防爆破锁定
├── web/                   # 响应式控制台 + iPhone 仿小火箭 PWA（含离线 QR SVG）
├── macos/                 # macOS 原生 Swift WKWebView 桌面端源码与独立 .app/.dmg 打包脚本
├── windows/               # Windows 原生 C# WebView2 轻量桌面壳与批处理脚本
├── ios/                   # iOS 原生 SwiftUI + NEPacketTunnelProvider 独立客户端工程骨架
├── android/               # Android 原生 VpnService + mihomo + hev-socks5-tunnel 独立 .apk 工程
├── .github/workflows/     # GitHub Actions 跨平台自动测试与 macOS/Windows/Android 自动出包
├── tests/                 # 零依赖 Node 单元测试套件
├── start.sh / stop.sh     # 一键启停脚本
└── 使用手册.md            # Mac 端 & iPhone 端完整使用手册
```
