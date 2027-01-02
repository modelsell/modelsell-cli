import SwiftUI

struct MCPWorkspace: View {
    @EnvironmentObject private var app: Studio
    @State private var selection: MCPChange?

    private var clients: [Client] { app.clients.filter(\.automatic) }
    private var installed: Int { clients.filter { $0.registration["status"].text == "registered" }.count }

    var body: some View {
        HStack(spacing: 18) {
            MCPIntroduction(report: app.scan.mcp).frame(width: 456)
            Group {
                if let selection {
                    MCPConfirmation(change: selection) { self.selection = nil }
                } else {
                    installations
                }
            }
            .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        }
    }

    private var installations: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("MCP 安装状态").font(.system(size: 20, weight: .semibold))
                Spacer()
                Text("已安装 \(installed) / \(clients.count)").monospacedDigit().foregroundStyle(Color.subInk)
            }
            Text("使用内置 CLI，无需另装命令行工具。")
                .foregroundStyle(Color.subInk).padding(.top, 9)
            if clients.isEmpty {
                Spacer()
                if app.scanning {
                    ProgressView("正在检查 Agent…").frame(maxWidth: .infinity)
                } else {
                    Text("暂时无法获取安装状态，请刷新重试。").foregroundStyle(.secondary)
                }
            }
            ForEach(clients) { client in
                Spacer(minLength: 12)
                row(client)
            }
            Spacer(minLength: 12)
            Divider()
            HStack(spacing: 6) {
                Text("安装或删除后，请重启对应的 Agent。").foregroundStyle(Color.subInk)
                Spacer()
                Button { app.show(.editor(.diagnostics)) } label: {
                    Label("离线诊断", systemImage: "stethoscope")
                }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
            }.padding(.top, 18)
        }
    }

    private func row(_ client: Client) -> some View {
        let entry = client.registration
        let status = entry["status"].text
        let registered = status == "registered"
        let removable = registered && entry["removable"].bool && !entry["registration_id"].text.isEmpty
        let normal = registered || status == "missing"
        return HStack(spacing: 14) {
            ClientIcon(client: client, size: 43)
            VStack(alignment: .leading, spacing: 7) {
                Text(client.name).font(.system(size: 15, weight: .semibold))
                HStack(spacing: 6) {
                    Circle().fill(registered ? Color.okInk : normal ? Color.secondary : Color.orange).frame(width: 7, height: 7)
                    Text(client.registrationLabel)
                        .foregroundStyle(registered ? Color.okInk : normal ? Color.subInk : Color.orange)
                }
                Text(detail(client)).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                    .truncationMode(.middle).help(detail(client))
            }
            Spacer(minLength: 0)
            if status == "missing" {
                Button("安装") { begin(.install(client, profile: app.profile)) }
                    .buttonStyle(StudioButton(primary: client.installed, accent: !client.installed))
                    .accessibilityLabel("为 \(client.name) 安装 ModelSell MCP")
            } else if removable {
                Button("删除", role: .destructive) { begin(.remove(client)) }
                    .buttonStyle(StudioButton()).accessibilityLabel("从 \(client.name) 删除 ModelSell MCP")
            } else {
                Button("查看指南") { app.show(.editor(.guide(client))) }.buttonStyle(StudioButton())
            }
        }
        .disabled(app.scanning || !app.canNavigate)
        .padding(.horizontal, 16).frame(height: 100)
        .background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 15))
    }

    private func begin(_ change: MCPChange) {
        app.clearNotice()
        selection = change
    }

    private func detail(_ client: Client) -> String {
        let entry = client.registration
        switch entry["status"].text {
        case "registered":
            if entry["scope"].text == "project" { return "项目共享配置，请在项目中管理" }
            if !entry["removable"].bool { return "请在客户端管理此配置" }
            let profile = entry["profile"].string
            let account = profile.map { id in
                app.accounts.contains { $0.id == id && $0.configured } ? "账户 \(id)" : "账户 \(id) 未登录"
            } ?? "跟随 CLI 账户"
            let source = entry["bundled"].bool ? "内置 CLI" : app.scan.cliOnPath ? "系统 PATH" : "未找到外部 CLI"
            return account + " · " + source + (entry["scope"].text == "local" ? " · 仅主目录" : "")
        case "missing":
            if !client.installed { return "未检测到 Agent，可提前配置" }
            return (entry["file"].text as NSString).abbreviatingWithTildeInPath
        case "conflict": return "存在同名服务，请在客户端核对"
        default: return "请先检查客户端的配置文件"
        }
    }
}

private struct MCPIntroduction: View {
    let report: JSON

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 15) {
                BrandMark(size: 50)
                VStack(alignment: .leading, spacing: 6) {
                    Text("ModelSell MCP").font(.system(size: 24, weight: .bold, design: .rounded))
                    HStack(spacing: 9) {
                        Text("CLI \(report["version"].string ?? CLI.version)").foregroundStyle(Color.subInk)
                        if report.keys.contains("local_handshake") {
                            let ok = report["local_handshake"].bool
                            Label(ok ? "本机自检通过" : "本机自检失败",
                                  systemImage: ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                .foregroundStyle(ok ? Color.okInk : .orange)
                                .help("检查内置 CLI 的只读 MCP 握手，实际连接请在 Agent 内确认。")
                        }
                    }.font(.callout)
                }
            }
            Text("让 Agent 直接使用 ModelSell 工具，保留当前主模型。")
                .foregroundStyle(Color.subInk).padding(.top, 16)
            Spacer(minLength: 12)
            Divider()
            Spacer(minLength: 12)
            heading("只读模式", count: report["tool_count"].text)
            Spacer(minLength: 9)
            feature("person.crop.circle", "账户与额度", "检查登录状态和 API Key 的剩余额度。", "status、get_balance")
            Spacer(minLength: 9)
            feature("square.stack.3d.up", "模型目录", "查公开指南、授权模型和参数。", "discover、list_models、describe_model")
            Spacer(minLength: 9)
            feature("slider.horizontal.3", "模型推荐与估价", "按任务推荐模型，估算调用费用。", "recommend_model、estimate_cost")
            Spacer(minLength: 9)
            feature("doc.text.magnifyingglass", "请求预览", "预览模型调用和决策请求，不提交任务。", "run_model、decide（仅预览）")
            Spacer(minLength: 12)
            Divider()
            Spacer(minLength: 12)
            heading("完整模式", count: report["full_tool_count"].text)
            Text("还可生成文本、图片和视频，执行分类与评分，查询用量日志和任务，调用原生 API。实际调用可能计费。")
                .foregroundStyle(Color.subInk).lineSpacing(3).fixedSize(horizontal: false, vertical: true).padding(.top, 9)
                .help("新增 modelsell_logs、modelsell_list_tasks、modelsell_get_task 和 modelsell_api_request")
        }
        .padding(26).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).plate(20)
    }

    private func heading(_ title: String, count: String) -> some View {
        HStack(spacing: 10) {
            Text(title).font(.system(size: 16, weight: .semibold))
            if !count.isEmpty {
                Text("\(count) 项工具").font(.caption.weight(.medium)).foregroundStyle(Color.brandInk)
                    .padding(.horizontal, 9).padding(.vertical, 4)
                    .background(Color.brandFill.opacity(0.17), in: Capsule())
            }
        }
    }

    private func feature(_ icon: String, _ title: String, _ summary: String, _ tools: String) -> some View {
        HStack(spacing: 13) {
            Image(systemName: icon).font(.system(size: 17, weight: .medium)).foregroundStyle(Color.brandInk)
                .frame(width: 37, height: 37).background(Color.brandFill.opacity(0.15), in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline)
                Text(summary).foregroundStyle(Color.subInk)
            }
        }.help("modelsell_" + tools.replacingOccurrences(of: "、", with: "、modelsell_"))
    }
}
