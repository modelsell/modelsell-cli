import SwiftUI

/// Pin the account for additions and the exact registration for removals.
/// A local entry can still be removed after its profile or client is gone.
enum MCPChange {
    case install(Client, profile: String)
    case remove(Client)

    var client: Client {
        switch self {
        case .install(let client, _), .remove(let client): client
        }
    }

    var removing: Bool { if case .remove = self { return true }; return false }

    private func arguments(full: Bool) -> [String] {
        switch self {
        case .install(let client, let profile):
            return ["agent", client.id, "--install", "--bundled"] + (full ? [] : ["--read-only"]) + ["--profile", profile]
        case .remove(let client):
            return ["agent", client.id, "--remove", "--registration-id", client.registration["registration_id"].text]
        }
    }

    struct Preview {
        let file: String
        let full: Bool
        fileprivate let arguments: [String]
    }

    func preview(full: Bool) async throws -> Preview {
        let args = arguments(full: full)
        if removing && (!client.registration["removable"].bool || client.registration["registration_id"].text.isEmpty) {
            throw StudioFailure("无法安全删除此注册，请在客户端中检查。")
        }
        let plan = try await CLI.run(args + ["--dry-run"])
        guard plan["dry_run"].bool, !plan["changed"].bool, !plan["conflict"].bool,
              plan["would_change"].bool, !plan["writes_credentials"].bool, let file = plan["file"].string else {
            throw StudioFailure("安装状态已变化或存在同名配置，请返回并刷新。")
        }
        switch self {
        case .install(let client, let profile):
            let command = plan["registration"]
            guard plan["profile"].text == profile, plan["slug"].text == client.id,
                  plan["scope"].text == "user", plan["status"].text == "missing",
                  command["command"].text == CLI.executable.path,
                  command["args"].array.map(\.text) == ["mcp"] + (full ? [] : ["--read-only"])
                      + ["--profile", profile, "--config-dir", CLI.configurationDirectory]
            else { throw StudioFailure("无法核对内置 CLI 和安装参数。") }
        case .remove(let client):
            guard plan["registration_id"].text == client.registration["registration_id"].text,
                  plan["removable"].bool, file == client.registration["file"].text
            else { throw StudioFailure("注册内容已发生变化，请返回并刷新。") }
        }
        return Preview(file: file, full: full, arguments: args)
    }

    @MainActor func canApply(in app: Studio) -> Bool {
        guard !app.scanning, app.canNavigate, app.failure == nil,
              let current = app.clients.first(where: { $0.id == client.id && $0.automatic }) else { return false }
        switch self {
        case .install(_, let profile):
            return app.scan.mcp["local_handshake"].bool && profile == app.profile &&
                current.registration["status"].text == "missing"
        case .remove(let client):
            return current.registration["removable"].bool &&
                current.registration["registration_id"].text == client.registration["registration_id"].text
        }
    }

    @MainActor func apply(_ plan: Preview, in app: Studio) async throws {
        guard canApply(in: app), plan.arguments == arguments(full: plan.full) else {
            throw StudioFailure("目标或账户已变化，请返回并刷新。")
        }
        app.navigationLocked = true
        defer { app.navigationLocked = false }
        let result: JSON
        do {
            result = try await CLI.run(plan.arguments)
        } catch {
            await app.detect()
            throw error
        }
        await app.detect()
        guard result["changed"].bool, let id = result["change_id"].string, UUID(uuidString: id) != nil else {
            throw StudioFailure("配置未发生变化，请返回查看最新状态。")
        }
        let registration = app.clients.first { $0.id == client.id }?.registration
        let summary: String
        switch self {
        case .remove:
            summary = registration?["status"].text == "registered"
                ? "已删除选中的注册，另一个作用域仍有 ModelSell MCP"
                : "已从 \(client.name) 删除 ModelSell MCP"
        case .install(let client, let profile):
            let matches = registration?["status"].text == "registered" && registration?["bundled"].bool == true
                && registration?["profile"].text == profile && registration?["read_only"].bool == !plan.full
            summary = matches ? "已为 \(client.name) 安装 ModelSell MCP" : "配置已写入，请刷新并核对安装状态"
        }
        app.announce(summary, changeID: id)
    }
}

struct MCPConfirmation: View {
    @EnvironmentObject private var app: Studio
    let change: MCPChange
    let close: () -> Void
    @State private var full = false
    @State private var preview: MCPChange.Preview?
    @State private var working = false
    @State private var problem: String?
    private var client: Client { change.client }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                ClientIcon(client: client, size: 46)
                VStack(alignment: .leading, spacing: 4) {
                    Text(change.removing ? "删除 ModelSell MCP" : "安装 ModelSell MCP")
                        .font(.system(size: 19, weight: .semibold))
                    Text(client.name).foregroundStyle(Color.subInk)
                }
            }
            Divider()
            switch change {
            case .install(_, let profile):
                details(profile)
                Text("工具权限").font(.headline)
                Picker("工具权限", selection: $full) {
                    Text("只读（推荐）").tag(false)
                    Text("完整").tag(true)
                }.labelsHidden().pickerStyle(.segmented).controlSize(.large)
                if full {
                    note("允许 Agent 执行模型和决策请求、访问用量与任务、读写文件并调用原生 API。实际请求可能产生费用。", warning: true)
                } else {
                    note("仅允许查询和预览，不提交模型请求。保留现有主模型，不向 Agent 写入 API Key。")
                }
                if !app.configured || !client.installed {
                    VStack(alignment: .leading, spacing: 6) {
                        if !client.installed { Text("未检测到 \(client.name)，将提前写入 MCP 配置。") }
                        if !app.configured { Text("登录该账户后即可使用授权模型和额度查询。") }
                    }.foregroundStyle(Color.subInk)
                }
            case .remove:
                details(client.registration["profile"].string ?? "跟随 CLI 账户")
                note("只删除 \(client.name) 的这条 ModelSell MCP 配置。保留主模型、其他 MCP 服务、Agent 程序和账户。", warning: true)
            }
            if let problem {
                Text(problem).foregroundStyle(.orange).lineLimit(3).help(problem).textSelection(.enabled)
            } else if !working && !app.scanning && !change.canApply(in: app) {
                Text("本机状态已变化或自检未通过，请返回并刷新。").foregroundStyle(.orange)
            }
            Spacer(minLength: 0)
            Divider()
            HStack {
                Button("取消", action: close).buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                Spacer()
                if working || (preview == nil && problem == nil) { ProgressView().controlSize(.small) }
                Button {
                    guard !working, let preview, preview.full == full else { return }
                    working = true
                    Task {
                        do {
                            try await change.apply(preview, in: app)
                            close()
                        } catch {
                            problem = error.localizedDescription
                            working = false
                        }
                    }
                } label: {
                    Text(change.removing ? "确认删除" : full ? "安装完整模式" : "确认安装")
                        .foregroundStyle(change.removing ? Color.red : Color.black)
                }
                .buttonStyle(StudioButton(primary: !change.removing))
                .disabled(preview?.full != full || problem != nil || !change.canApply(in: app))
            }
        }
        .disabled(working)
        .task(id: full) {
            preview = nil
            problem = nil
            do {
                let plan = try await change.preview(full: full)
                try Task.checkCancellation()
                preview = plan
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
        }
    }

    private func details(_ profile: String) -> some View {
        VStack(alignment: .leading, spacing: 15) {
            field("绑定账户", profile)
            if change.removing {
                field("工具权限", client.registration["read_only"].bool ? "只读" : "完整")
                field("注册范围", client.registration["scope"].text == "local" ? "主目录项目" : "当前用户")
            } else {
                field("启动方式", "应用内置 CLI · stdio")
            }
            field("配置文件", preview.map { ($0.file as NSString).abbreviatingWithTildeInPath } ?? "—")
        }.padding(16).background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14))
    }

    private func field(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).foregroundStyle(Color.subInk).frame(width: 78, alignment: .leading)
            Text(value).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(value)
            Spacer(minLength: 0)
        }
    }

    private func note(_ text: String, warning: Bool = false) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: warning ? "exclamationmark.triangle.fill" : "checkmark.shield")
                .foregroundStyle(warning ? Color.orange : .okInk)
            Text(text).lineSpacing(4).fixedSize(horizontal: false, vertical: true)
        }
    }
}
