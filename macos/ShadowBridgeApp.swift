import Cocoa
import Foundation
import WebKit

struct MacSystemProxyInfo: Decodable {
    let enabled: Bool
    let ownedByShadowBridge: Bool
    let ownerLabel: String
}

struct BridgeStatus: Decodable {
    let ok: Bool?
    let engineMode: String
    let sharingEnabled: Bool
    let macSystemProxyEnabled: Bool?
    let macSystemProxy: MacSystemProxyInfo?
    let coreReady: Bool
    let mihomoMode: String
    let currentNode: String?
    let nodeCount: Int
    let proxyPort: Int
    let uiPort: Int
    let lanIp: String
    let bonjourHost: String?
    let pacUrl: String
    let bonjourPacUrl: String?
    let panelUrl: String
    let preventSleep: Bool
    let launchAtLogin: Bool?
    let autoFailover: Bool?
    let activeGatewayConnections: Int
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate {
    private var statusItem: NSStatusItem!
    private var mainWindow: NSWindow?
    private var webView: WKWebView?
    private var serverProcess: Process?
    private var ownedServer = false
    private var refreshTimer: Timer?
    private var latestStatus: BridgeStatus?
    private let uiPort: Int = 17899
    private var didAutoOpenWindow = false
    private var isAutoSelecting = false
    private let silentLaunch = CommandLine.arguments.contains("--silent")

    private var projectRoot: String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "ShadowBridgeProjectRoot") as? String,
           FileManager.default.fileExists(atPath: configured + "/server/server.mjs") {
            return configured
        }
        let bundledServer = Bundle.main.resourcePath.map { "\($0)/app/server/server.mjs" } ?? ""
        if FileManager.default.fileExists(atPath: bundledServer), let res = Bundle.main.resourcePath {
            return "\(res)/app"
        }
        return URL(fileURLWithPath: Bundle.main.bundlePath).deletingLastPathComponent().path
    }

    private var apiBase: String {
        "http://127.0.0.1:\(uiPort)"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        updateStatusIcon(online: false)
        rebuildMenu()

        ensureBackendRunning()

        refreshTimer = Timer.scheduledTimer(withTimeInterval: 4.0, repeats: true) { [weak self] _ in
            self?.fetchStatus()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
            self?.fetchStatus(openOnReady: !(self?.silentLaunch ?? false))
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        refreshTimer?.invalidate()
        stopOwnedServer()
    }

    // MARK: - Native Main Menu (确保 Cmd+C / Cmd+V / Cmd+R / Cmd+W 在 WKWebView 中正常生效)

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "显示 ShadowBridge 主窗口", action: #selector(showMainWindow), keyEquivalent: "o")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 ShadowBridge", action: #selector(quitApp), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(withTitle: "刷新界面", action: #selector(reloadWebView), keyEquivalent: "r")
        viewMenu.addItem(withTitle: "关闭窗口（隐藏到菜单栏）", action: #selector(hideMainWindow), keyEquivalent: "w")
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        NSApplication.shared.mainMenu = mainMenu
    }

    // MARK: - Native WKWebView Desktop Window (轻量级独立客户端窗口，不打包 Chromium)

    private func ensureMainWindow() {
        if mainWindow != nil { return }

        let rect = NSRect(x: 0, y: 0, width: 1060, height: 760)
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let win = NSWindow(contentRect: rect, styleMask: style, backing: .buffered, defer: false)
        win.title = "ShadowBridge"
        win.minSize = NSSize(width: 720, height: 520)
        win.center()
        win.isReleasedWhenClosed = false
        win.appearance = NSAppearance(named: .darkAqua)
        win.backgroundColor = NSColor(calibratedRed: 0.04, green: 0.07, blue: 0.13, alpha: 1.0)
        win.titlebarAppearsTransparent = true
        win.delegate = self

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        let wv = WKWebView(frame: win.contentView!.bounds, configuration: config)
        wv.autoresizingMask = [.width, .height]
        wv.uiDelegate = self
        wv.navigationDelegate = self
        wv.setValue(false, forKey: "drawsBackground")

        win.contentView?.addSubview(wv)
        self.mainWindow = win
        self.webView = wv

        if let url = URL(string: apiBase) {
            wv.load(URLRequest(url: url))
        }
    }

    @objc private func showMainWindow() {
        ensureMainWindow()
        NSApplication.shared.setActivationPolicy(.regular)
        if let wv = webView, wv.url == nil, let url = URL(string: apiBase) {
            wv.load(URLRequest(url: url))
        }
        mainWindow?.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    @objc private func hideMainWindow() {
        mainWindow?.orderOut(nil)
        NSApplication.shared.setActivationPolicy(.accessory)
    }

    @objc private func reloadWebView() {
        if let url = URL(string: apiBase) {
            webView?.load(URLRequest(url: url))
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        hideMainWindow()
        return false
    }

    // MARK: - WKUIDelegate (原生支持网页内 alert / confirm / prompt，例如设备备注输入)

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "ShadowBridge"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "ShadowBridge"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = "ShadowBridge"
        alert.informativeText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if alert.runModal() == .alertFirstButtonReturn {
            completionHandler(input.stringValue)
        } else {
            completionHandler(nil)
        }
    }

    // MARK: - Menu Bar & Backend Process Management

    private func updateStatusIcon(online: Bool) {
        guard let button = statusItem.button else { return }
        if let img = NSImage(systemSymbolName: online ? "paperplane.fill" : "paperplane", accessibilityDescription: "ShadowBridge") {
            img.isTemplate = true
            button.image = img
        } else {
            button.title = online ? "SB●" : "SB"
        }
        button.toolTip = online ? "ShadowBridge：代理运行中" : "ShadowBridge：代理未开启"
    }

    private func findNodeExecutable() -> String {
        let candidates = [
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/bin/node"
        ]
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            return path
        }
        return "/usr/bin/env"
    }

    private func ensureBackendRunning() {
        guard let url = URL(string: "\(apiBase)/api/status") else { return }
        var req = URLRequest(url: url, timeoutInterval: 1.0)
        req.httpMethod = "GET"

        URLSession.shared.dataTask(with: req) { [weak self] _, response, _ in
            guard let self = self else { return }
            if let http = response as? HTTPURLResponse, http.statusCode == 200 {
                DispatchQueue.main.async { self.fetchStatus(openOnReady: !self.silentLaunch) }
                return
            }
            DispatchQueue.main.async {
                self.launchServerProcess()
            }
        }.resume()
    }

    private func launchServerProcess() {
        let serverScript = "\(projectRoot)/server/server.mjs"
        guard FileManager.default.fileExists(atPath: serverScript) else {
            return
        }

        let runtimeDir = "\(projectRoot)/runtime"
        try? FileManager.default.createDirectory(atPath: runtimeDir, withIntermediateDirectories: true)
        let logPath = "\(runtimeDir)/server.log"
        if !FileManager.default.fileExists(atPath: logPath) {
            FileManager.default.createFile(atPath: logPath, contents: nil)
        }

        let nodeExec = findNodeExecutable()
        let proc = Process()
        proc.currentDirectoryPath = projectRoot
        proc.executableURL = URL(fileURLWithPath: nodeExec)
        if nodeExec == "/usr/bin/env" {
            proc.arguments = ["node", serverScript]
        } else {
            proc.arguments = [serverScript]
        }

        var env = ProcessInfo.processInfo.environment
        let extraPath = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        env["PATH"] = extraPath + ":" + (env["PATH"] ?? "")
        if let resPath = Bundle.main.resourcePath {
            let bundledCore = "\(resPath)/cores/mihomo"
            if FileManager.default.isExecutableFile(atPath: bundledCore) {
                env["SHADOWBRIDGE_MIHOMO_BIN"] = bundledCore
            }
        }
        proc.environment = env

        if let logHandle = FileHandle(forWritingAtPath: logPath) {
            logHandle.seekToEndOfFile()
            proc.standardOutput = logHandle
            proc.standardError = logHandle
        }

        proc.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.serverProcess = nil
                self?.ownedServer = false
                self?.latestStatus = nil
                self?.updateStatusIcon(online: false)
                self?.rebuildMenu()
            }
        }

        do {
            try proc.run()
            self.serverProcess = proc
            self.ownedServer = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                self?.fetchStatus(openOnReady: !(self?.silentLaunch ?? false))
            }
        } catch {
            NSLog("Failed to launch ShadowBridge server: \(error)")
        }
    }

    private func stopOwnedServer() {
        guard ownedServer, let proc = serverProcess, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(2.5)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.1)
        }
        if proc.isRunning {
            kill(proc.processIdentifier, SIGKILL)
        }
    }

    private func fetchStatus(openOnReady: Bool = false) {
        guard let url = URL(string: "\(apiBase)/api/status") else { return }
        let req = URLRequest(url: url, timeoutInterval: 2.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
            guard let self = self else { return }
            let decoded: BridgeStatus? = data.flatMap { try? JSONDecoder().decode(BridgeStatus.self, from: $0) }
            DispatchQueue.main.async {
                self.latestStatus = decoded
                let macOn = decoded?.macSystemProxy?.ownedByShadowBridge == true
                let online = ((decoded?.sharingEnabled == true) || macOn) && (decoded?.coreReady == true)
                self.updateStatusIcon(online: online)
                self.rebuildMenu()
                if openOnReady && decoded != nil && !self.didAutoOpenWindow {
                    self.didAutoOpenWindow = true
                    self.showMainWindow()
                }
            }
        }.resume()
    }

    private func postJSON(path: String, payload: [String: Any], timeout: TimeInterval = 8.0, completion: (() -> Void)? = nil) {
        guard let url = URL(string: "\(apiBase)\(path)") else { return }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                self?.fetchStatus()
                completion?()
            }
        }.resume()
    }

    private func rebuildMenu() {
        let menu = NSMenu()

        let showWin = NSMenuItem(title: "显示 ShadowBridge 主窗口", action: #selector(showMainWindow), keyEquivalent: "o")
        showWin.target = self
        menu.addItem(showWin)
        menu.addItem(.separator())

        if let s = latestStatus {
            let stateText = s.coreReady
                ? "● 内核运行中（\(s.nodeCount) 节点）"
                : "◐ 代理内核启动中…"
            let header = NSMenuItem(title: stateText, action: nil, keyEquivalent: "")
            header.isEnabled = false
            menu.addItem(header)

            let nodeTitle = "当前节点：\(s.currentNode ?? "未选择") [\(s.mihomoMode.uppercased())]"
            let nodeItem = NSMenuItem(title: nodeTitle, action: nil, keyEquivalent: "")
            nodeItem.isEnabled = false
            menu.addItem(nodeItem)

            let engineLabel = s.engineMode == "standalone" ? "独立订阅引擎" : "桥接 Clash Verge"
            let engineInfo = NSMenuItem(title: "当前引擎：\(engineLabel)", action: nil, keyEquivalent: "")
            engineInfo.isEnabled = false
            menu.addItem(engineInfo)

            menu.addItem(.separator())

            let autoBest = NSMenuItem(
                title: isAutoSelecting ? "⏳ 正在测速优选最快节点…" : "⚡ 一键优选最快节点",
                action: isAutoSelecting ? nil : #selector(autoSelectFastest),
                keyEquivalent: "f"
            )
            autoBest.target = self
            autoBest.isEnabled = !isAutoSelecting && s.coreReady
            menu.addItem(autoBest)

            let modeRoot = NSMenuItem(title: "代理模式（\(modeDisplayName(s.mihomoMode))）", action: nil, keyEquivalent: "")
            let modeSub = NSMenu()
            for (code, label) in [("rule", "规则分流（推荐）"), ("global", "全局代理"), ("direct", "全局直连")] {
                let item = NSMenuItem(title: label, action: #selector(selectMode(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = code
                item.state = (s.mihomoMode == code) ? .on : .off
                modeSub.addItem(item)
            }
            modeRoot.submenu = modeSub
            menu.addItem(modeRoot)

            menu.addItem(.separator())

            let macOwned = s.macSystemProxy?.ownedByShadowBridge == true
            let macProxyItem = NSMenuItem(
                title: "Mac 本机系统代理（\(s.macSystemProxy?.ownerLabel ?? "未开启")）",
                action: #selector(toggleMacSystemProxy),
                keyEquivalent: ""
            )
            macProxyItem.target = self
            macProxyItem.state = macOwned ? .on : .off
            menu.addItem(macProxyItem)

            let toggleShare = NSMenuItem(
                title: s.sharingEnabled ? "暂停 iPhone 代理共享" : "开启 iPhone 代理共享",
                action: #selector(toggleSharing),
                keyEquivalent: ""
            )
            toggleShare.target = self
            menu.addItem(toggleShare)

            menu.addItem(.separator())

            if let bonjourPac = s.bonjourPacUrl, !bonjourPac.isEmpty {
                let copyBonjourPac = NSMenuItem(title: "复制固定 PAC（.local 防换 IP）", action: #selector(copyBonjourPacAddr), keyEquivalent: "")
                copyBonjourPac.target = self
                menu.addItem(copyBonjourPac)
            }

            let copyProxy = NSMenuItem(title: "复制代理地址：\(s.lanIp):\(s.proxyPort)", action: #selector(copyProxyAddr), keyEquivalent: "")
            copyProxy.target = self
            menu.addItem(copyProxy)

            menu.addItem(.separator())

            let switchEngineTitle = s.engineMode == "standalone" ? "切换为：桥接 Clash Verge 模式" : "切换为：独立订阅引擎模式"
            let switchEngine = NSMenuItem(title: switchEngineTitle, action: #selector(toggleEngineMode), keyEquivalent: "")
            switchEngine.target = self
            menu.addItem(switchEngine)

            let failoverItem = NSMenuItem(title: "自动健康巡检与故障切换", action: #selector(toggleAutoFailover), keyEquivalent: "")
            failoverItem.target = self
            failoverItem.state = (s.autoFailover ?? true) ? .on : .off
            menu.addItem(failoverItem)

            let sleepItem = NSMenuItem(title: "防止 Mac 休眠（防 iPhone 断网）", action: #selector(togglePreventSleep), keyEquivalent: "")
            sleepItem.target = self
            sleepItem.state = s.preventSleep ? .on : .off
            menu.addItem(sleepItem)

            let loginItem = NSMenuItem(title: "开机登录自动静默启动", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
            loginItem.target = self
            loginItem.state = (s.launchAtLogin ?? false) ? .on : .off
            menu.addItem(loginItem)
        } else {
            let starting = NSMenuItem(title: "正在启动 ShadowBridge 服务…", action: nil, keyEquivalent: "")
            starting.isEnabled = false
            menu.addItem(starting)
        }

        menu.addItem(.separator())

        let openBrowser = NSMenuItem(title: "在外部浏览器打开…", action: #selector(openInBrowser), keyEquivalent: "")
        openBrowser.target = self
        menu.addItem(openBrowser)

        let quitItem = NSMenuItem(title: "退出 ShadowBridge", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    private func modeDisplayName(_ mode: String) -> String {
        switch mode.lowercased() {
        case "global": return "全局"
        case "direct": return "直连"
        default: return "规则"
        }
    }

    @objc private func autoSelectFastest() {
        guard !isAutoSelecting else { return }
        isAutoSelecting = true
        rebuildMenu()
        postJSON(path: "/api/auto-select", payload: [:], timeout: 15.0) { [weak self] in
            self?.isAutoSelecting = false
            self?.rebuildMenu()
        }
    }

    @objc private func selectMode(_ sender: NSMenuItem) {
        guard let mode = sender.representedObject as? String else { return }
        postJSON(path: "/api/mode", payload: ["mode": mode])
    }

    @objc private func copyProxyAddr() {
        guard let s = latestStatus else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("\(s.lanIp):\(s.proxyPort)", forType: .string)
    }

    @objc private func copyBonjourPacAddr() {
        guard let s = latestStatus, let url = s.bonjourPacUrl, !url.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
    }

    @objc private func toggleMacSystemProxy() {
        guard let s = latestStatus else { return }
        let currentlyOwned = s.macSystemProxy?.ownedByShadowBridge == true
        postJSON(path: "/api/system-proxy", payload: ["enabled": !currentlyOwned])
    }

    @objc private func toggleSharing() {
        guard let s = latestStatus else { return }
        postJSON(path: "/api/sharing", payload: ["enabled": !s.sharingEnabled])
    }

    @objc private func toggleEngineMode() {
        guard let s = latestStatus else { return }
        let next = s.engineMode == "standalone" ? "bridge" : "standalone"
        postJSON(path: "/api/engine", payload: ["engineMode": next])
    }

    @objc private func toggleAutoFailover() {
        guard let s = latestStatus else { return }
        postJSON(path: "/api/auto-failover", payload: ["enabled": !(s.autoFailover ?? true)])
    }

    @objc private func togglePreventSleep() {
        guard let s = latestStatus else { return }
        postJSON(path: "/api/sleep", payload: ["preventSleep": !s.preventSleep])
    }

    @objc private func toggleLaunchAtLogin() {
        guard let s = latestStatus else { return }
        postJSON(path: "/api/launch-at-login", payload: ["enabled": !(s.launchAtLogin ?? false)])
    }

    @objc private func openInBrowser() {
        if let url = URL(string: apiBase) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func quitApp() {
        NSApplication.shared.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
