import SwiftUI

struct HomeView: View {
    @EnvironmentObject private var app: Studio

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack(spacing: 18) {
                if app.configured {
                    UsageDashboard(profile: app.profile).id(app.dashboardID)
                } else {
                    WelcomeView()
                }
                LocalOverview().frame(width: 292)
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            ClientsView()
        }
    }
}

struct WelcomeView: View {
    @EnvironmentObject private var app: Studio
    var usage = false

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 16) {
                Label(usage ? "用量与日志" : "ModelSell", systemImage: usage ? "chart.bar.fill" : "sparkles")
                    .foregroundStyle(Color.brandInk).font(.system(size: 14, weight: .semibold, design: .rounded))
                Text(usage ? "登录后查看用量" : "连接你的 AI 工具")
                    .font(.system(size: usage ? 34 : 29, weight: .bold)).lineLimit(1).minimumScaleFactor(0.86)
                Text(usage ? "查看密钥剩余额度、各模型的消耗和请求日志。" : "在官网授权后，即可查看用量，\n安装 Agent 并配置常用模型。")
                    .font(.system(size: 14)).lineSpacing(5).foregroundStyle(Color.subInk)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 16) {
                    Button { app.show(.websiteLogin) } label: {
                        HStack(spacing: 7) {
                            Text("前往官网登录")
                            Image(systemName: "arrow.up.right")
                        }
                    }.buttonStyle(StudioButton(primary: true))
                    Button("使用 API Key") { app.show(.apiKey) }
                        .buttonStyle(.plain).foregroundStyle(Color.brandInk)
                }.padding(.top, 8)
            }.frame(maxWidth: .infinity, alignment: .leading)
            AgentOrbit()
                .frame(width: usage ? 412 : 310)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .padding(.leading, usage ? 58 : 34).padding(.trailing, usage ? 44 : 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .plate(20)
    }
}

/// A static illustration built from the same local Agent icons as the library.
private struct AgentOrbit: View {
    @Environment(\.colorScheme) private var scheme
    private let satellites: [(String, CGFloat, CGFloat, CGFloat)] = [
        ("codex-cli", 0.25, 0.24, 0.165), ("claude-code", 0.81, 0.36, 0.155),
        ("gemini-cli", 0.61, 0.84, 0.14), ("opencode", 0.15, 0.62, 0.125),
        ("workbuddy", 0.65, 0.15, 0.10)
    ]

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            ZStack {
                Circle().fill(RadialGradient(colors: [.brandFill.opacity(0.38), .brandFill.opacity(0.16), .clear],
                                             center: .center, startRadius: 0, endRadius: side * 0.48))
                ForEach(0..<3, id: \.self) { ring in
                    let diameter = side * (0.46 + CGFloat(ring) * 0.145)
                    Circle()
                        .strokeBorder(Color.brandInk.opacity(scheme == .dark ? 0.24 : 0.22),
                                      style: StrokeStyle(lineWidth: 1, dash: ring == 1 ? [3, 5] : []))
                        .frame(width: diameter, height: diameter)
                }
                ForEach(0..<8, id: \.self) { index in
                    let angle = 2 * Double.pi * Double(index) / 8 + 0.18
                    let radius = side * (index % 2 == 0 ? 0.374 : 0.23)
                    Circle().fill(index % 3 == 0 ? Color.brandInk : Color.brandFill)
                        .frame(width: index % 3 == 0 ? 4 : 7)
                        .offset(x: cos(angle) * radius, y: sin(angle) * radius)
                }
                ForEach(satellites, id: \.0) { entry in
                    ClientIcon(id: entry.0, size: side * entry.3)
                        .shadow(color: .black.opacity(0.14), radius: 8, y: 5)
                        .offset(x: side * (entry.1 - 0.5), y: side * (entry.2 - 0.5))
                }
                BrandMark(size: side * 0.265)
                    .shadow(color: Color.brandFill.opacity(0.5), radius: 18, y: 4)
            }
            .frame(width: side, height: side)
            .position(x: geo.size.width / 2, y: geo.size.height / 2)
        }
    }
}

private struct LocalOverview: View {
    @EnvironmentObject private var app: Studio

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("本机概览").font(.system(size: 17, weight: .semibold))
            Spacer(minLength: 8)
            item(.network, "接口节点", app.currentNode?.name ?? "自定义",
                 app.currentNode?.url ?? app.account?.base ?? "查看接口与本机测速")
            Divider()
            item(.agents, "Agent", "\(app.installed.count) 个已安装", "安装工具或切换模型")
            Divider()
            let registered = app.clients.filter { $0.item["registration"]["status"].text == "registered" }.count
            item(.mcp, "MCP", "\(registered) 个已安装", "查看工具能力与安装状态")
        }
        .padding(.horizontal, 22).padding(.top, 23).padding(.bottom, 9)
        .frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
    }

    private func item(_ tab: StudioTab, _ title: String, _ value: String, _ detail: String) -> some View {
        Button { app.select(tab) } label: {
            HStack(spacing: 12) {
                Image(systemName: tab.symbol).font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Color.brandInk).frame(width: 37, height: 37)
                    .background(Color.brandFill.opacity(0.18), in: RoundedRectangle(cornerRadius: 12))
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(title).fontWeight(.semibold)
                        Text(value).foregroundStyle(Color.subInk)
                    }.lineLimit(1).minimumScaleFactor(0.85)
                    Text(detail).font(.callout).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
            }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }.buttonStyle(.plain).help(detail)
    }
}
