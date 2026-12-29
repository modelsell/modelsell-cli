import SwiftUI

struct StudioWindow: View {
    static let size = CGSize(width: 1024, height: 688)
    @EnvironmentObject private var app: Studio
    @AppStorage("showMenuBar") private var showMenuBar = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            header
            VStack(spacing: 12) {
                if let failure = app.failure {
                    status(failure, error: true)
                } else if let notice = app.notice {
                    status(notice.text, undoID: notice.changeID)
                }
                Group {
                    if app.accounts.isEmpty && app.failure == nil {
                        ProgressView("正在读取本机配置…")
                    } else {
                        page
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .padding(.horizontal, 26).padding(.vertical, 20)
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .frostedWindow()
        .tint(.brandInk)
        .onChange(of: phase) { _, next in
            if next == .active && !app.inUtility && app.canNavigate && !app.clients.isEmpty {
                Task { await app.refresh(refreshUsage: false) }
            }
        }
    }

    private var header: some View {
        ZStack {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    BrandMark(size: 31)
                    Text("ModelSell").font(.system(size: 19, weight: .bold, design: .rounded))
                }.padding(.leading, 59)
                Spacer()
                Button { Task { await app.refresh() } } label: {
                    Group {
                        if app.scanning { ProgressView().controlSize(.small) }
                        else { Image(systemName: "arrow.clockwise").font(.system(size: 14, weight: .medium)) }
                    }.frame(width: 29, height: 34).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(app.scanning)
                    .help("刷新数据与本机状态 ⌘R").accessibilityLabel("刷新")
                Button { app.show(.accounts) } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "person.crop.circle.fill").font(.system(size: 17)).foregroundStyle(Color.brandInk)
                        Text(app.configured ? app.profile : "账户").lineLimit(1).truncationMode(.middle)
                            .frame(maxWidth: 98).fixedSize(horizontal: true, vertical: false)
                    }
                }.buttonStyle(StudioButton(accent: app.inUtility)).help("管理账户 ⌘,")
                Menu {
                    Button("管理账户") { app.show(.accounts) }
                    Button("接入指南") { app.show(.guides) }
                    Divider()
                    Button("撤销配置") { app.show(.editor(.undo)) }
                    Button("离线诊断") { app.show(.editor(.diagnostics)) }
                    Divider()
                    Toggle("在菜单栏显示", isOn: $showMenuBar)
                } label: { Image(systemName: "ellipsis.circle").font(.system(size: 17)).frame(width: 26, height: 34) }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("更多")
            }
            HStack(spacing: 2) {
                ForEach(StudioTab.allCases) { tab in
                    TabButton(tab: tab, active: app.tab == tab && !app.inUtility) { app.select(tab) }
                }
            }
            .padding(4)
            .background(.primary.opacity(0.055), in: Capsule())
            .overlay { Capsule().strokeBorder(Color.primary.opacity(0.06)) }
        }
        .padding(.horizontal, 26).frame(height: 74)
        .overlay(alignment: .bottom) { Divider().opacity(0.65) }
        .disabled(!app.canNavigate)
    }

    private func status(_ text: String, error: Bool = false, undoID: String? = nil) -> some View {
        HStack(spacing: 10) {
            Image(systemName: error ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(error ? Color.orange : Color.okInk)
            Text(text).lineLimit(1).help(text)
            Spacer()
            if error {
                Button("重试") { Task { await app.refresh() } }
            } else {
                if let undoID, undoID == app.lastChangeID {
                    Button("撤销上次配置") { app.show(.editor(.undo)) }.foregroundStyle(Color.brandInk)
                }
                Button { app.clearNotice() } label: {
                    Image(systemName: "xmark").foregroundStyle(.secondary).frame(width: 22, height: 22)
                }.accessibilityLabel("关闭提示")
            }
        }.font(.callout).buttonStyle(.plain).padding(.horizontal, 13).frame(height: 32).plate(12)
            .disabled(!app.canNavigate)
    }

    @ViewBuilder private var page: some View {
        switch app.panel {
        case .accounts: AccountsView(base: app.preferredNode.url)
        case .apiKey: AccountsView(manual: true, base: app.preferredNode.url)
        case .websiteLogin: AccountsView(adding: true, name: app.profile, base: app.preferredNode.url)
        case .editor(let action) where app.inUtility:
            MaintenanceView(action: action).id(action.id)
        default:
            switch app.tab {
            case .home: HomeView()
            case .usage:
                if app.configured {
                    UsageView(model: usageModel).id(app.profile + "|" + (usageModel ?? ""))
                } else {
                    WelcomeView(usage: true)
                }
            case .agents: AgentWorkspace()
            case .mcp: MCPWorkspace()
            case .network: NetworkPanel()
            }
        }
    }

    private var usageModel: String? {
        if case .usage(let model) = app.panel { return model }
        return nil
    }
}

private struct TabButton: View {
    let tab: StudioTab
    let active: Bool
    let selected: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: selected) {
            HStack(spacing: 6) {
                Image(systemName: tab.symbol).font(.system(size: 13, weight: .medium)).frame(width: 16)
                Text(tab.rawValue).font(.system(size: 13, weight: active ? .semibold : .medium))
            }.frame(width: 86, height: 34)
                .foregroundStyle(active ? Color.black : .primary)
                .background(active ? Color.brandFill : Color.primary.opacity(hover ? 0.065 : 0), in: Capsule())
                .contentShape(Capsule())
        }.buttonStyle(.plain).onHover { hover = $0 }
            .accessibilityAddTraits(active ? .isSelected : [])
    }
}

private struct MaintenanceView: View {
    @EnvironmentObject private var app: Studio
    let action: ClientAction
    private var undo: Bool { if case .undo = action { return true }; return false }

    var body: some View {
        HStack(spacing: 18) {
            VStack(alignment: .leading, spacing: 17) {
                Button { app.closePanel() } label: {
                    Label("返回", systemImage: "chevron.left")
                }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
                Text("本机工具").font(.title2.bold())
                tool(.undo, "撤销配置", "arrow.uturn.backward", undo)
                tool(.diagnostics, "离线诊断", "stethoscope", !undo)
                Spacer()
            }.padding(22).frame(width: 270).plate(20).disabled(!app.canNavigate)
            ClientEditor(operation: action, changeID: app.lastChangeID) { changed, id in
                await app.completeChange(changed, id: id, action: action)
            }.frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        }
    }

    private func tool(_ item: ClientAction, _ label: String, _ symbol: String, _ selected: Bool) -> some View {
        Button { app.show(.editor(item)) } label: {
            Label(label, systemImage: symbol).font(.headline).frame(maxWidth: .infinity, alignment: .leading)
                .padding(13).background(selected ? Color.brandFill.opacity(0.22) : .clear, in: RoundedRectangle(cornerRadius: 11))
                .contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
