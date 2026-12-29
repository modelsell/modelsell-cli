import SwiftUI
import AppKit

enum ClientAction: Identifiable {
    case model(Client), guide(Client), undo, diagnostics

    var id: String {
        switch self {
        case .model(let client): "model-" + client.id
        case .guide(let client): "guide-" + client.id
        case .undo: "undo"
        case .diagnostics: "diagnostics"
        }
    }
    var title: String {
        switch self {
        case .model(let client): return "\(client.name) · 主模型"
        case .guide(let client): return "\(client.name) · 接入指南"
        case .undo: return "撤销本机变更"
        case .diagnostics: return "离线诊断"
        }
    }
}

struct ClientEditor: View {
    @EnvironmentObject private var app: Studio
    @State var operation: ClientAction
    @State var changeID: String
    let completed: @MainActor (Bool, String) async -> Void
    @State private var model = ""
    @State private var data: JSON?
    @State private var busy = false
    @State private var applied = false
    @State private var failure = ""
    @State private var copied: String?

    private var undo: Bool { if case .undo = operation { return true }; return false }
    private var editing: Bool {
        switch operation {
        case .model, .undo: return true
        default: return false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 17) {
            HStack(spacing: 12) {
                switch operation {
                case .model(let client), .guide(let client): ClientIcon(client: client, size: 44)
                case .undo: Image(systemName: "arrow.uturn.backward").font(.title2).foregroundStyle(Color.brandInk)
                case .diagnostics: Image(systemName: "stethoscope").font(.title2).foregroundStyle(Color.brandInk)
                }
                Text(operation.title).font(.system(size: 20, weight: .semibold)).lineLimit(2)
                Spacer()
                if case .model(let client) = operation {
                    Label(app.profile, systemImage: "person.crop.circle").foregroundStyle(Color.subInk)
                        .lineLimit(1).truncationMode(.middle)
                    ClientOptions(client: client)
                }
            }
            Divider()
            if case .model = operation, data == nil {
                editor
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let data {
                            switch operation {
                            case .diagnostics: diagnostics(data)
                            case .guide: manual(data)
                            default: changes(data)
                            }
                        } else if editing {
                            editor
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                }.id(applied)
            }
            if busy {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("正在处理…").foregroundStyle(.secondary)
                }
            }
            if !failure.isEmpty {
                Text(failure).foregroundStyle(.orange).textSelection(.enabled).lineLimit(3).help(failure)
            }
            Divider()
            HStack {
                if case .guide = operation {
                    Button("管理 MCP") { app.select(.mcp) }.buttonStyle(StudioButton())
                } else {
                    Button(applied ? "完成" : "返回") { app.closePanel() }
                        .buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                }
                Spacer()
                controls
            }.disabled(busy || app.navigationLocked)
        }
        .padding(26).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task { if !editing { await inspect() } }
    }

    @ViewBuilder private var editor: some View {
        if undo {
            Text("输入 CLI 或本应用返回的变更 ID。撤销按本机记录恢复，可能涉及其他账号。")
            TextField("变更 ID", text: $changeID).textFieldStyle(.roundedBorder).disabled(busy)
            Text("预览会检查备份与当前文件。受管字段发生冲突时，CLI 会停止恢复。").foregroundStyle(.secondary)
        } else if case .model(let client) = operation {
            AgentModelPicker(target: client.target, profile: app.profile, selection: $model, current: client.model)
                .disabled(busy)
            if client.target == "kimi" {
                Text("仅写入旧版 ~/.kimi/config.toml。新版 Kimi Code 请使用官方配置说明。")
                    .foregroundStyle(.orange)
            } else if !client.installed {
                Text("未检测到程序，仍可提前准备配置文件。").foregroundStyle(.secondary)
            } else {
                Text("只列出当前账户适用的模型。预览不会写入配置。").foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private var controls: some View {
        if applied {
            if !undo, let id = data?["change_id"].string {
                Button("预览撤销") {
                    operation = .undo
                    changeID = id
                    data = nil
                    applied = false
                    Task { await inspect() }
                }.buttonStyle(StudioButton())
            }
        } else if let data {
            if case .guide(let client) = operation,
               let local = app.clients.first(where: { $0.id == client.id }) {
                Button(local.modelAction) { app.show(.editor(.model(local))) }.buttonStyle(StudioButton())
            }
            if editing {
                Button("上一步") { self.data = nil; failure = "" }.buttonStyle(StudioButton())
            }
            if data["dry_run"].bool && !data["changed"].bool
                && (undo || data["would_change"].bool) {
                Button(undo ? "确认撤销" : "确认应用") { Task { await apply(data) } }
                    .buttonStyle(StudioButton(primary: true))
            }
        } else {
            Button(undo ? "预览撤销" : editing ? "预览配置" : "重新检查") { Task { await inspect() } }
                .buttonStyle(StudioButton(primary: true)).keyboardShortcut(.defaultAction)
        }
    }

    private func friendlyPath(_ path: String) -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path + "/"
        return path.hasPrefix(home) ? "~/" + path.dropFirst(home.count) : path
    }

    @ViewBuilder private func changes(_ result: JSON) -> some View {
        let changed = result["changed"].bool
        let title = applied ? (changed ? (undo ? "已撤销" : "已应用") : "未写入变更") : "变更预览 · 尚未写入"
        Label(title, systemImage: applied ? "checkmark.circle.fill" : "doc.text.magnifyingglass")
            .font(.headline).foregroundStyle(Color.brandInk)
        if applied && changed { Text("请重启 Agent 并确认配置生效。").foregroundStyle(.secondary) }
        switch operation {
        case .model(let client):
            let check = result["checks"][client.target]
            Text(result["base_url"].text).foregroundStyle(.secondary).textSelection(.enabled)
            HStack(spacing: 10) {
                if let current = client.model, current != result["models"][client.target].text {
                    Text(current).foregroundStyle(.secondary)
                    Image(systemName: "arrow.right").foregroundStyle(.secondary)
                }
                Text(result["models"][client.target].text).bold().foregroundStyle(Color.brandInk)
                Spacer()
                Text(check["endpoint"].text).font(.caption).foregroundStyle(.secondary)
            }.textSelection(.enabled).padding(12).plate(10)
            if !check["verified"].bool { Text("协议或工具调用信息不完整。").foregroundStyle(.orange) }
            if ["workbuddy", "codebuddy", "droid"].contains(client.target) {
                Text("将所选模型排在自定义模型列表前列，重启后请在客户端选择。").foregroundStyle(.secondary)
            }
            if ["codex", "crush", "droid"].contains(client.target) {
                Text("凭据助手会使用当前 CLI 的绝对路径，移动应用后请重新配置。").foregroundStyle(.secondary)
            }
            if !applied && !result["would_change"].bool { Text("配置已一致，无需修改。") }
            ForEach(result["files"].array.indices, id: \.self) { index in
                let file = result["files"][index]
                let verb = ["create": "新建", "update": "更新", "unchanged": "不变"][file["action"].text] ?? "文件"
                VStack(alignment: .leading, spacing: 5) {
                    Text("\(verb)  \(friendlyPath(file["path"].text))").textSelection(.enabled).help(file["path"].text)
                    if file["writes_credentials"].bool {
                        Label("此文件包含写入的凭据", systemImage: "key").foregroundStyle(.orange)
                    }
                    Text(file["fields"].array.map(\.text).joined(separator: ", "))
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }
        case .undo:
            Text(applied ? "已恢复下列文件的受管设置。" : "将恢复下列文件的受管设置，可能删除本次变更新建的文件。")
            ForEach(result["files"].array.indices, id: \.self) { index in
                Text(friendlyPath(result["files"][index].text)).font(.body.monospaced()).textSelection(.enabled)
            }
        default: EmptyView()
        }
        if let id = result["change_id"].string { code(id, label: "变更 ID") }
        DisclosureGroup("查看脱敏 JSON") {
            Text(result.pretty).font(.caption.monospaced()).textSelection(.enabled)
        }
    }

    @ViewBuilder private func diagnostics(_ result: JSON) -> some View {
        let mcp = result["mcp"]
        Label(mcp["local_handshake"].bool ? "本机握手通过 · \(mcp["tool_count"].text) 个只读工具" : "本机握手失败",
              systemImage: "waveform.path.ecg").font(.headline)
            .foregroundStyle(mcp["local_handshake"].bool ? Color.brandInk : .orange)
        Text("仅检查本机文件和 CLI。请在客户端中确认连接与账号授权。").foregroundStyle(.secondary)
        Text("CLI \(result["version"].text)  ·  \(result["executable"].text)").textSelection(.enabled)
        let paths = result["path_entries"].array.map { $0["path"].text }
        Text("PATH  " + (paths.isEmpty ? "未找到 modelsell" : paths.joined(separator: "\n"))).textSelection(.enabled)
        let issues = result["errors"].array + result["warnings"].array
        ForEach(issues.indices, id: \.self) { index in
            Label(issues[index].text, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
        }
        DisclosureGroup("查看本机检查详情") {
            Text(result.pretty).font(.caption.monospaced()).textSelection(.enabled)
        }
    }

    @ViewBuilder private func manual(_ result: JSON) -> some View {
        switch result["mode"].text {
        case "mcp":
            Text(result["profile"].string == nil ? "以下只读示例使用 CLI 的当前账号。" : "以下只读示例绑定账号 \(app.profile)。")
            if result["install_supported"].bool {
                Text("点击「管理 MCP」可直接安装。下方命令或配置仅供手动接入时使用。")
                    .foregroundStyle(Color.subInk)
            }
            Text("手动接入需确保客户端能在 PATH 中找到 modelsell。保存后重启客户端，调用 modelsell_list_models 验证。")
                .foregroundStyle(.secondary)
            code(result["registration"].string ?? result["registration"].pretty, label: "注册命令或配置")
        case "api":
            Text("请在客户端凭据管理中填入受限密钥。按接入指南核对地址、协议和已授权的模型 ID。")
        case "remote":
            Text("在浏览器中授权只读访问。请核对服务地址与 OAuth 回调，无需填写本机 API Key。")
            code(result["expected_resource"].text, label: "服务地址")
        default:
            Text(result["verify"].text)
            code(result["registration"].pretty, label: "托管配置")
        }
        HStack(spacing: 20) {
            if let url = URL(string: result["guide"].text) { Link("接入指南 ↗", destination: url) }
            if let url = URL(string: result["documentation"].text) { Link("完整文档 ↗", destination: url) }
        }.tint(.brandInk)
    }

    private func code(_ text: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(label).foregroundStyle(.secondary)
                Spacer()
                Button(copied == label ? "已复制" : "复制") {
                    NSPasteboard.general.clearContents()
                    copied = NSPasteboard.general.setString(text, forType: .string) ? label : nil
                }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
            }
            Text(text).font(.body.monospaced()).textSelection(.enabled)
        }.padding(12).plate()
    }

    private func arguments(modelID: String) -> [String] {
        switch operation {
        case .model(let client):
            var args = ["configure", "--target", client.target, "--use-login"]
            if let base = app.account?.base, !base.isEmpty { args += ["--base-url", base] }
            return modelID.isEmpty ? args : args + ["--model", modelID]
        case .undo: return ["undo", changeID]
        default: return []
        }
    }

    @MainActor private func inspect() async {
        guard !busy else { return }
        busy = true
        copied = nil
        failure = ""
        defer { busy = false }
        do {
            switch operation {
            case .diagnostics:
                data = try await CLI.run(["doctor", "--offline"], profile: app.profile)
                return
            case .guide(let client):
                data = try await CLI.run(["agent", client.id, "--read-only"], profile: client.automatic ? app.profile : nil)
                return
            case .undo:
                changeID = changeID.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard UUID(uuidString: changeID) != nil else { throw StudioFailure("请填写有效的变更 ID。") }
            case .model:
                guard app.configured else { return }
            }
            let selection = model.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !selection.hasPrefix("-") else { throw StudioFailure("请输入有效的模型 ID。") }
            let plan = try await CLI.run(arguments(modelID: selection) + ["--dry-run"], profile: undo ? nil : app.profile)
            guard plan["dry_run"].bool, !plan["changed"].bool else { throw StudioFailure("CLI 未返回有效预览。") }
            if case .model(let client) = operation {
                guard plan["checks"][client.target]["compatible"].bool,
                      !plan["models"][client.target].text.isEmpty, !plan["models"][client.target].text.hasPrefix("-") else {
                    throw StudioFailure("没有找到兼容的授权模型。")
                }
            }
            data = plan
        } catch { failure = error.localizedDescription }
    }

    @MainActor private func apply(_ plan: JSON) async {
        guard !busy, !app.navigationLocked, !applied, plan["dry_run"].bool, !plan["changed"].bool,
              undo || plan["would_change"].bool else { return }
        // Pin the exact model from the preview, including automatic recommendations.
        let selection: String
        switch operation {
        case .model(let client):
            selection = plan["models"][client.target].text
            guard app.configured, plan["profile"].text == app.profile,
                  plan["base_url"].text == app.account?.base, !selection.isEmpty else {
                failure = "账户或服务地址已变化，请返回并重新预览。"
                return
            }
        case .undo:
            guard plan["change_id"].text == changeID else { return }
            selection = ""
        default: return
        }
        app.navigationLocked = true
        busy = true
        copied = nil
        failure = ""
        defer { busy = false; app.navigationLocked = false }
        do {
            var args = arguments(modelID: selection)
            if !undo {
                guard let previewID = plan["preview_id"].string, !previewID.isEmpty else {
                    throw StudioFailure("未找到配置预览，请重新预览。")
                }
                args += ["--preview-id", previewID]
            }
            let result = try await CLI.run(args, profile: undo ? nil : app.profile)
            data = result
            applied = true
            if result["changed"].bool {
                if case .model(let client) = operation {
                    app.announce("\(client.name) 已配置 \(selection)", changeID: result["change_id"].string)
                }
                await completed(!undo, undo ? changeID : result["change_id"].text)
            }
        } catch {
            data = nil
            failure = error.localizedDescription
        }
    }
}
