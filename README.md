# ShadowBridge · MacBook Pro → iPhone 局域网代理桥接工具

无需 Apple 付费开发者账号、无需在 iPhone 安装任何代理客户端，直接利用你的 MacBook Pro 为同一 Wi-Fi 下的 iPhone 提供完整的分流代理与「仿 Shadowrocket」手机端控制面板。

## 核心特性

- **双引擎一键切换**：
  - **独立订阅引擎（Standalone）**：独立运行本机 `verge-mihomo` 内核并加载你的订阅，**即使关闭 Clash Verge 也能工作**，且 iPhone 切换节点不影响 Mac 本机节点。
  - **桥接 Clash Verge（Bridge）**：直接通过局域网网关复用运行中的 Clash Verge，零额外内存开销。
- **Mac 原生菜单栏应用（`ShadowBridge.app`）**：位于 macOS 顶部状态栏，一键开关共享、切换引擎、复制 IP/PAC、开启防休眠（`caffeinate`）。
- **iPhone 端仿小火箭控制台（PWA）**：扫码在 Safari 打开后点击「分享 → 添加到主屏幕」，即可在手机上搜索/筛选节点、一键批量测速、切换节点和模式。
- **支持手动代理 + 自动 PAC**：提供 `/proxy.pac` 自动代理脚本，局域网设备与控制台自动直连，其余流量交给 Mac 端 Mihomo 智能分流。
- **局域网安全隔离**：代理端口与控制台均限制仅允许本机与局域网私网 IP 访问；订阅链接仅保存在本机 `data/config.json`（权限 `600`），已加入 `.gitignore`。

## 快速开始

> 完整图文步骤与故障排查请查看：[详细使用手册（Mac 端 + iPhone 端）](./使用手册.md)

### 1. 启动 Mac 端工具

```bash
# 方式一：双击 Finder 中的 ShadowBridge.app，或运行：
./start.sh

# 方式二：前台命令行启动（方便查看实时输出）
./start.sh --cli
```

停止所有进程：

```bash
./stop.sh
```

### 2. 配置 iPhone（与 Mac 连接同一 Wi-Fi）

1. 打开 iPhone **设置 → 无线局域网（Wi-Fi）→ 点击当前 Wi-Fi 右侧 `ⓘ`**。
2. 滑动到底部点击 **配置代理**：
   - **推荐（自动 PAC）**：选择 **自动**，填入控制台展示的 PAC 地址（如 `http://<Mac局域网IP>:17899/proxy.pac`），点击 **存储**。
   - **手动**：选择 **手动**，服务器填 Mac 局域网 IP，端口填 `17890`，认证保持关闭，点击 **存储**。
3. 用 iPhone 相机扫描控制台上的「手机控制台」二维码，即可在手机 Safari 里切换节点与测速（建议点击 **分享 → 添加到主屏幕**）。

## 常见问题

- **Mac 休眠后 iPhone 断网**：在菜单栏或控制台「设置」里开启 **防止 Mac 休眠**。
- **更换 Wi-Fi 后 IP 变化**：打开菜单栏即可看到最新局域网 IP 并一键复制，更新到 iPhone 代理设置即可。
- **macOS 防火墙拦截**：若本机开启了 macOS 防火墙，请在「系统设置 → 网络 → 防火墙」中允许 `node` / `ShadowBridge` 接收传入连接。
