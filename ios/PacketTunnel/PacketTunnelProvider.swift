import Foundation
import NetworkExtension

/// iOS 系统级虚拟网卡隧道扩展（需付费 Apple Developer Program 账号启用 Network Extensions + App Groups 权限）
/// 集成代理内核时，建议引入官方编译的 Libbox.xcframework (sing-box) 并在 startTunnel 中启动内核接管 TUN fd。
final class PacketTunnelProvider: NEPacketTunnelProvider {
    private static let appGroupId = "group.com.yourteam.shadowbridge"

    override func startTunnel(options: [String: NSObject]?, completionHandler: @escaping (Error?) -> Void) {
        let settings = NEPacketTunnelNetworkSettings(tunnelRemoteAddress: "127.0.0.1")
        settings.mtu = 9000

        let ipv4 = NEIPv4Settings(addresses: ["172.19.0.1"], subnetMasks: ["255.255.255.252"])
        ipv4.includedRoutes = [NEIPv4Route.default()]
        ipv4.excludedRoutes = [
            NEIPv4Route(destinationAddress: "10.0.0.0", subnetMask: "255.0.0.0"),
            NEIPv4Route(destinationAddress: "172.16.0.0", subnetMask: "255.240.0.0"),
            NEIPv4Route(destinationAddress: "192.168.0.0", subnetMask: "255.255.0.0"),
        ]
        settings.ipv4Settings = ipv4

        let dns = NEDNSSettings(servers: ["172.19.0.2"])
        dns.matchDomains = [""]
        settings.dnsSettings = dns

        setTunnelNetworkSettings(settings) { error in
            if let error {
                completionHandler(error)
                return
            }

            // TODO(集成内核): 在此处从 App Group 读取 tunnel-config.json，
            // 并调用 LibboxNewService(configJson, platformInterface) 启动 sing-box / mihomo 隧道核心。
            completionHandler(nil)
        }
    }

    override func stopTunnel(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        // TODO(集成内核): 优雅关闭 LibboxService 实例并释放资源
        completionHandler()
    }
}
