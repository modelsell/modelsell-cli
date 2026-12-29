import SwiftUI
import AppKit

struct Client: Identifiable {
    let item: JSON
    let installed: Bool

    init(item: JSON, installed: Bool) {
        self.item = item
        self.installed = installed
    }

    init(item: JSON) {
        self.item = item
        let target = item["target"].text
        let desktop = ["workbuddy": "WorkBuddy.app", "codebuddy": "CodeBuddy.app"][target]
        let folders = FileManager.default.urls(for: .applicationDirectory, in: [.userDomainMask, .localDomainMask])
        installed = !item["executable"].text.isEmpty || desktop.map { app in
            folders.contains { Bundle(url: $0.appendingPathComponent(app)) != nil }
        } == true
    }

    var id: String { item["slug"].text }
    var name: String { item["name"].text }
    var target: String { item["target"].text }
    var automatic: Bool { item["install_supported"].bool }
    var model: String? { item["provider"]["model"].string }
    var hasFiles: Bool { !item["config_files"].array.isEmpty }
    var needsKimiGuide: Bool { target == "kimi" && !hasFiles }
    var package: AgentPackage? { AgentPackage.catalog[target] }

    var subtitle: String {
        if let model, !model.isEmpty {
            return installed ? model : "已有配置 · " + model
        }
        if hasFiles { return installed ? "已找到本机配置" : "已有配置 · 未检测到程序" }
        if installed { return "尚未配置模型" }
        return package?.description ?? ""
    }
}

extension Client {
    var registration: JSON { item["registration"] }
    var registrationLabel: String {
        switch registration["status"].text {
        case "registered": return registration["read_only"].bool ? "已安装 · 只读" : "已安装 · 完整"
        case "conflict": return "已有其他注册"
        case "invalid": return "配置无法读取"
        case "missing": return "未安装"
        default: return "手动接入"
        }
    }

    var modelAction: String { model == nil ? "配置模型" : "切换模型" }

    func revealConfiguration() {
        guard let path = item["config_files"][0].string else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }
}

struct ClientsView: View {
    @EnvironmentObject private var app: Studio

    var body: some View {
        let installed = app.installed
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Text("我的 Agent").font(.system(size: 17, weight: .semibold))
                if installed.count > 2 {
                    Button { app.select(.agents) } label: {
                        HStack(spacing: 4) {
                            Text("全部 \(installed.count) 个")
                            Image(systemName: "chevron.right").font(.caption2)
                        }.foregroundStyle(Color.subInk)
                    }.buttonStyle(.plain)
                }
                Spacer()
                if !installed.isEmpty && installed.count < app.clients.count { addButton }
            }.frame(height: 28).padding(.horizontal, 3)

            if app.clients.isEmpty {
                if app.scanning { ProgressView("正在检测 Agent…").frame(maxWidth: .infinity, minHeight: 96) }
            } else if installed.isEmpty {
                HStack(spacing: 20) {
                    HStack(spacing: -9) {
                        ForEach(app.clients.prefix(3)) { client in ClientIcon(client: client, size: 42) }
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        Text("还没有检测到 Agent").font(.headline)
                        Text("选择常用工具，安装后即可配置模型。").foregroundStyle(Color.subInk)
                    }
                    Spacer()
                    addButton
                }.padding(.horizontal, 23).frame(height: 112).plate(18)
            } else {
                HStack(spacing: 18) {
                    ForEach(installed.prefix(2)) { client in
                        HStack(spacing: 12) {
                            ClientIcon(client: client, size: 44)
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 7) {
                                    Text(client.name).font(.headline).lineLimit(1)
                                    if client.registration["status"].text == "registered" {
                                        Text("MCP").font(.caption.bold()).foregroundStyle(Color.okInk)
                                    }
                                }
                                Text(client.subtitle).font(.callout).foregroundStyle(Color.subInk)
                                    .lineLimit(1).truncationMode(.middle).help(client.subtitle)
                            }
                            Spacer(minLength: 4)
                            Button(client.needsKimiGuide ? "查看说明" : client.modelAction) {
                                app.show(client.needsKimiGuide ? .install(client) : .editor(.model(client)))
                            }.buttonStyle(StudioButton(accent: client.model == nil))
                                .accessibilityLabel("\(client.name) \(client.modelAction)")
                            ClientOptions(client: client)
                        }
                        .padding(.horizontal, 20).frame(maxWidth: .infinity).frame(height: 108).plate(18)
                    }
                }
            }
        }
    }

    private var addButton: some View {
        Button { app.show(.library) } label: {
            Label("添加 Agent", systemImage: "plus")
        }.buttonStyle(StudioButton(accent: true)).help("添加 Agent ⌘N")
    }
}

struct ClientOptions: View {
    @EnvironmentObject private var app: Studio
    let client: Client
    var body: some View {
        Menu {
            if client.needsKimiGuide {
                Button("配置旧版 Kimi CLI…") { app.show(.editor(.model(client))) }
            }
            if client.automatic { Button("管理 MCP") { app.select(.mcp) } }
            Button("接入指南") { app.show(.editor(.guide(client))) }
            if client.hasFiles { Button("在访达中显示配置", action: client.revealConfiguration) }
            if let url = client.package?.url { Link("官方说明 ↗", destination: url) }
        } label: { Image(systemName: "ellipsis").frame(width: 22, height: 28) }
        .menuIndicator(.hidden).menuStyle(.borderlessButton).fixedSize().help("更多操作")
        .disabled(app.navigationLocked)
    }
}
