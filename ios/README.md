# ShadowBridge iOS 独立客户端工程骨架

本目录是面向 **付费 Apple Developer Program（\$99/年）** 的原生 SwiftUI + `NEPacketTunnelProvider` 独立 iOS 工程骨架。

## 使用前提

1. 在 Mac 上安装完整版 **Xcode 15+**；
2. 拥有已开通 **Apple Developer Program（\$99/年）** 的开发者账号（免费 Personal Team 无法签发 `Network Extensions` 与 `App Groups` 权限）；
3. 安装 [XcodeGen](https://github.com/yonaskolb/XcodeGen)（`brew install xcodegen`）。

## 编译与真机部署步骤

1. 修改 `project.yml`、两个 `.entitlements` 文件以及 `VPNManager.swift` / `PacketTunnelProvider.swift` 中的：
   - `DEVELOPMENT_TEAM`（填入你的 Apple Team ID）
   - `com.yourteam.shadowbridge`（改为你唯一的 Bundle ID）
   - `group.com.yourteam.shadowbridge`（改为你在 Apple Developer Portal 注册的 App Group ID）
2. 从 [SagerNet/sing-box](https://github.com/SagerNet/sing-box/releases) 下载对应版本的 `Libbox.xcframework`（或自行用 `gomobile` 编译），链接到 `PacketTunnel` Target，并在 `PacketTunnelProvider.swift` 的 `startTunnel` 中接入 `LibboxNewService`。
3. 在 `ios/` 目录下生成 Xcode 工程并打开：
   ```bash
   cd ios
   xcodegen generate
   open ShadowBridgeiOS.xcodeproj
   ```
4. 在 Xcode 中选择你的付费开发团队，连接 iPhone 真机，点击 Run 即可安装。
