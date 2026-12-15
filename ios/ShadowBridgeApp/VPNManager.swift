import Foundation
import NetworkExtension

struct SharedTunnelConfig: Codable {
    var subscriptionUrl: String
    var mode: String // "rule" | "global" | "direct"
    var rawProfileYaml: String
}

@MainActor
final class VPNManager: ObservableObject {
    static let appGroupId = "group.com.yourteam.shadowbridge"
    static let tunnelBundleId = "com.yourteam.shadowbridge.PacketTunnel"

    @Published var status: NEVPNStatus = .disconnected
    @Published var lastError: String?
    @Published var subscriptionUrl: String = ""
    @Published var mode: String = "rule"

    private var manager: NETunnelProviderManager?
    private var statusObserver: NSObjectProtocol?

    init() {
        loadSharedConfig()
        Task { await reloadManager() }
        statusObserver = NotificationCenter.default.addObserver(
            forName: .NEVPNStatusDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.status = self?.manager?.connection.status ?? .disconnected
            }
        }
    }

    deinit {
        if let observer = statusObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    var isConnected: Bool {
        status == .connected || status == .connecting || status == .reasserting
    }

    var statusText: String {
        switch status {
        case .connected: return "已连接"
        case .connecting: return "连接中…"
        case .disconnecting: return "断开中…"
        case .reasserting: return "重连中…"
        default: return "未连接"
        }
    }

    private func sharedConfigURL() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupId)?
            .appendingPathComponent("tunnel-config.json")
    }

    func loadSharedConfig() {
        guard let url = sharedConfigURL(),
              let data = try? Data(contentsOf: url),
              let cfg = try? JSONDecoder().decode(SharedTunnelConfig.self, from: data) else {
            return
        }
        subscriptionUrl = cfg.subscriptionUrl
        mode = cfg.mode
    }

    func saveSharedConfig(rawProfileYaml: String = "") throws {
        guard let url = sharedConfigURL() else {
            throw NSError(domain: "ShadowBridge", code: 1, userInfo: [NSLocalizedDescriptionKey: "未配置有效的 App Group"])
        }
        let cfg = SharedTunnelConfig(subscriptionUrl: subscriptionUrl, mode: mode, rawProfileYaml: rawProfileYaml)
        let data = try JSONEncoder().encode(cfg)
        try data.write(to: url, options: .atomic)
    }

    func reloadManager() async {
        do {
            let managers = try await NETunnelProviderManager.loadAllFromPreferences()
            if let existing = managers.first {
                manager = existing
            } else {
                let m = NETunnelProviderManager()
                let proto = NETunnelProviderProtocol()
                proto.providerBundleIdentifier = Self.tunnelBundleId
                proto.serverAddress = "ShadowBridge"
                m.protocolConfiguration = proto
                m.localizedDescription = "ShadowBridge"
                m.isEnabled = true
                try await m.saveToPreferences()
                try await m.loadFromPreferences()
                manager = m
            }
            status = manager?.connection.status ?? .disconnected
        } catch {
            lastError = "初始化 VPN 配置失败：\(error.localizedDescription)"
        }
    }

    func toggleVPN() async {
        lastError = nil
        if manager == nil {
            await reloadManager()
        }
        guard let manager else { return }

        if isConnected {
            manager.connection.stopVPNTunnel()
            return
        }

        do {
            try saveSharedConfig()
            manager.isEnabled = true
            try await manager.saveToPreferences()
            try manager.connection.startVPNTunnel()
        } catch {
            lastError = "启动隧道失败：\(error.localizedDescription)"
        }
    }
}
