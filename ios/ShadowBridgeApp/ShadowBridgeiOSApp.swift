import SwiftUI

@main
struct ShadowBridgeiOSApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
        }
    }
}

struct ContentView: View {
    @StateObject private var vpn = VPNManager()

    var body: some View {
        NavigationStack {
            List {
                Section("隧道状态") {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("ShadowBridge 独立隧道")
                                .font(.headline)
                            Text(vpn.statusText)
                                .font(.subheadline)
                                .foregroundStyle(vpn.isConnected ? .green : .secondary)
                        }
                        Spacer()
                        Toggle("", isOn: Binding(
                            get: { vpn.isConnected },
                            set: { _ in Task { await vpn.toggleVPN() } }
                        ))
                        .labelsHidden()
                    }

                    Picker("代理模式", selection: $vpn.mode) {
                        Text("规则分流").tag("rule")
                        Text("全局代理").tag("global")
                        Text("全局直连").tag("direct")
                    }
                    .pickerStyle(.segmented)
                }

                Section("订阅配置") {
                    TextField("输入 Clash / sing-box 订阅链接", text: $vpn.subscriptionUrl)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                if let err = vpn.lastError {
                    Section("错误提示") {
                        Text(err)
                            .foregroundStyle(.red)
                            .font(.footnote)
                    }
                }
            }
            .navigationTitle("ShadowBridge")
        }
    }
}
