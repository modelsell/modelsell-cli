import SwiftUI

struct AgentWorkspace: View {
    @EnvironmentObject private var app: Studio
    @State private var query = ""
    @State private var selectedID: String?
    @State private var guides = [Client]()
    @State private var guideFailure: String?
    @State private var retry = 0

    private var browsingGuides: Bool {
        switch app.panel {
        case .guides, .editor(.guide): return true
        default: return false
        }
    }

    private var activeClient: Client? {
        switch app.panel {
        case .install(let client), .editor(.model(let client)), .editor(.guide(let client)): return client
        default: return nil
        }
    }

    private var adding: Bool { if case .library = app.panel { return true }; return false }

    private var results: [Client] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let all = browsingGuides ? guides : app.installed + app.clients.filter { !$0.installed }
        guard !term.isEmpty else { return all }
        return all.filter { client in
            [client.name, client.target, client.id, client.item["mode"].text,
             client.package?.description ?? "", client.model ?? ""]
                .contains { $0.localizedCaseInsensitiveContains(term) }
        }
    }

    var body: some View {
        let rows = results
        let preferred = adding ? rows.first { !$0.installed } : rows.first { $0.id == selectedID }
        let selected = activeClient ?? preferred ?? rows.first
        HStack(spacing: 18) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text(browsingGuides ? "接入指南" : "Agent")
                        .font(.system(size: 19, weight: .bold, design: .rounded))
                    Spacer()
                    if !browsingGuides {
                        Text("已安装 \(app.installed.count) / \(app.clients.count)")
                            .font(.callout).monospacedDigit().foregroundStyle(Color.subInk)
                    }
                }.frame(height: 28)
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField(browsingGuides ? "搜索工具或接入方式" : "搜索 Agent", text: $query)
                        .textFieldStyle(.plain)
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                        }.buttonStyle(.plain).accessibilityLabel("清除搜索")
                    }
                }.padding(.horizontal, 11).frame(height: 34)
                    .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 10))
                list(rows, selected: selected?.id)
                Divider()
                if browsingGuides {
                    Button { app.select(.agents) } label: {
                        Label("返回 Agent 列表", systemImage: "chevron.left")
                    }.buttonStyle(.plain).foregroundStyle(Color.brandInk).keyboardShortcut(.cancelAction)
                } else {
                    Button { app.show(.guides) } label: {
                        Label("其他工具接入指南", systemImage: "book")
                    }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
                }
            }
            .padding(18).frame(width: 300).frame(maxHeight: .infinity).plate(20)
            .disabled(app.navigationLocked)

            detail(selected)
                .frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        }
        .onChange(of: browsingGuides) { _, _ in
            query = ""
            selectedID = activeClient?.id
        }
        .onChange(of: adding) { _, isAdding in
            if isAdding { query = "" }
        }
        .onChange(of: activeClient?.id, initial: true) { _, id in
            if let id {
                selectedID = id
                if !rows.contains(where: { $0.id == id }) { query = "" }
            }
        }
        .task(id: browsingGuides ? retry : nil) {
            guard browsingGuides, guides.isEmpty else { return }
            do {
                guideFailure = nil
                let rows = try await CLI.run(["agent"])["clients"].array
                try Task.checkCancellation()
                guard !rows.isEmpty else { throw StudioFailure("未能读取接入指南。") }
                guides = rows.map { Client(item: $0) }
            } catch is CancellationError { }
            catch { guideFailure = error.localizedDescription }
        }
    }

    private func list(_ rows: [Client], selected: String?) -> some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 3) {
                    if browsingGuides {
                        section(query.isEmpty ? "全部工具" : "搜索结果", rows: rows, selected: selected)
                    } else {
                        section("已安装", rows: rows.filter(\.installed), selected: selected)
                        section("可添加", rows: rows.filter { !$0.installed }, selected: selected)
                    }
                }
            }
            .overlay {
                if rows.isEmpty {
                    if browsingGuides, let guideFailure {
                        VStack(spacing: 12) {
                            Text(guideFailure).foregroundStyle(.orange).multilineTextAlignment(.center)
                            Button("重试") { retry += 1 }.buttonStyle(StudioButton())
                        }
                    } else if browsingGuides ? guides.isEmpty : app.scanning {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("未找到匹配的工具").foregroundStyle(.secondary)
                    }
                }
            }
            .onChange(of: query) { _, term in
                if !term.isEmpty, let id = activeClient?.id, !rows.contains(where: { $0.id == id }) {
                    selectedID = nil
                    app.closePanel()
                }
                if let id = selected, rows.contains(where: { $0.id == id }) {
                    reader.scrollTo(id)
                } else if let first = rows.first {
                    reader.scrollTo(first.id, anchor: .top)
                }
            }
            .onChange(of: rows.map(\.id), initial: true) { _, ids in
                if let id = selected, (adding || activeClient != nil), ids.contains(id) { reader.scrollTo(id) }
            }
            .onChange(of: app.panel?.id) { _, _ in
                if let id = selected { reader.scrollTo(id) }
            }
        }
    }

    @ViewBuilder private func section(_ name: String, rows: [Client], selected: String?) -> some View {
        if !rows.isEmpty {
            Text("\(name)  \(rows.count)").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                .padding(.horizontal, 7).padding(.vertical, 5)
            ForEach(rows) { client in
                let current = selected == client.id
                Button { choose(client) } label: {
                    HStack(spacing: 11) {
                        ClientIcon(client: client, size: browsingGuides ? 30 : 34)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(client.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                            if !browsingGuides {
                                Text(client.subtitle)
                                    .font(.caption).foregroundStyle(Color.subInk).lineLimit(1).truncationMode(.middle)
                            }
                        }
                        Spacer(minLength: 2)
                        if browsingGuides {
                            Text(client.item["mode"].text.uppercased()).font(.caption2).foregroundStyle(.secondary)
                        } else if !client.installed {
                            Image(systemName: "plus").foregroundStyle(.secondary)
                        }
                    }
                    .padding(.horizontal, 10).frame(height: browsingGuides ? 44 : 54)
                    .background(current ? Color.brandFill.opacity(0.24) : .clear, in: RoundedRectangle(cornerRadius: 12))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(current ? .isSelected : []).id(client.id)
            }
        }
    }

    private func choose(_ client: Client) {
        guard !app.navigationLocked else { return }
        selectedID = client.id
        if browsingGuides { app.show(.editor(.guide(client))) }
        else if !client.installed || client.needsKimiGuide { app.show(.install(client)) }
        else if app.configured { app.show(.editor(.model(client))) }
        else { app.closePanel() }
    }

    @ViewBuilder private func detail(_ selected: Client?) -> some View {
        switch app.panel {
        case .install(let client):
            AgentInstallView(client: client).id(client.id)
        case .editor(let action):
            editor(action)
        default:
            if let selected {
                if browsingGuides { editor(.guide(selected)) }
                else { AgentOverview(client: selected) }
            } else {
                ContentUnavailableView("选择工具", systemImage: browsingGuides ? "book" : "macwindow")
            }
        }
    }

    private func editor(_ action: ClientAction) -> some View {
        ClientEditor(operation: action, changeID: app.lastChangeID) { changed, id in
            await app.completeChange(changed, id: id, action: action)
        }
        .id(action.id + "-" + app.profile)
    }
}

private struct AgentOverview: View {
    @EnvironmentObject private var app: Studio
    let client: Client

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 16) {
                ClientIcon(client: client, size: 54)
                VStack(alignment: .leading, spacing: 5) {
                    Text(client.name).font(.system(size: 22, weight: .bold, design: .rounded))
                    Text(client.package?.description ?? "").foregroundStyle(Color.subInk)
                }
                Spacer()
                Label(client.installed ? "已安装" : "未检测到程序",
                      systemImage: client.installed ? "checkmark.circle.fill" : "circle.dashed")
                    .font(.callout).foregroundStyle(client.installed ? Color.okInk : Color.subInk)
            }
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 15) {
                    Text("本机配置").font(.headline)
                    VStack(spacing: 0) {
                        field("主模型", client.model ?? (client.hasFiles ? "未识别到模型" : "尚未配置"), "cube")
                        if let base = client.item["provider"]["base_url"].string {
                            field("接口地址", base, "network")
                        }
                        if let file = client.item["config_files"][0].string {
                            field("配置文件", (file as NSString).abbreviatingWithTildeInPath, "doc.text")
                        }
                        if let executable = client.item["executable"].string {
                            field("程序位置", (executable as NSString).abbreviatingWithTildeInPath, "terminal")
                        }
                        if let package = client.package, !client.installed {
                            field("安装来源", package.manager == "brew" ? "Homebrew" : package.manager ?? "官方网站", "arrow.down.circle")
                        }
                        if client.automatic { field("MCP", client.registrationLabel, "point.3.connected.trianglepath.dotted") }
                    }.padding(.horizontal, 16).background(.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 14))
                    Text(client.installed ? "选择模型后，先核对将要修改的文件，再确认应用。" : "安装前可查看来源和安装方式。也可以提前配置模型。")
                        .foregroundStyle(Color.subInk).fixedSize(horizontal: false, vertical: true)
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            Divider()
            HStack(spacing: 10) {
                Button("接入指南") { app.show(.editor(.guide(client))) }.buttonStyle(StudioButton())
                if client.automatic {
                    Button("管理 MCP") { app.select(.mcp) }.buttonStyle(StudioButton())
                }
                Spacer()
                if !client.installed || client.needsKimiGuide {
                    Button(client.needsKimiGuide ? "配置说明" : "查看安装方式") { app.show(.install(client)) }
                        .buttonStyle(StudioButton(primary: true))
                }
                if !client.needsKimiGuide {
                    Button(client.modelAction) { app.show(.editor(.model(client))) }
                        .buttonStyle(StudioButton(primary: client.installed))
                }
            }.disabled(app.navigationLocked)
        }.padding(26)
    }

    private func field(_ title: String, _ value: String, _ icon: String) -> some View {
        HStack(spacing: 14) {
            Label(title, systemImage: icon).foregroundStyle(Color.subInk).frame(width: 102, alignment: .leading)
            Text(value).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(value)
            Spacer(minLength: 0)
        }.frame(height: 44)
    }
}
