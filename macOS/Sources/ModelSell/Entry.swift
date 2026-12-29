import SwiftUI
import AppKit
import Darwin

// Start with a fresh placement instead of restoring the compact window's origin.
private let studioWindowID = "studio"

@main struct ModelSellMac: App {
    @StateObject private var app = Studio()
    @AppStorage("showMenuBar") private var showMenuBar = false

    init() { signal(SIGPIPE, SIG_IGN) }

    var body: some Scene {
        Window("ModelSell", id: studioWindowID) {
            StudioWindow().environmentObject(app)
                // The header already reserves room for the native window buttons.
                // SwiftUI still adds the title bar to a hidden-title window's height.
                .padding(.top, -NSWindow.frameRect(forContentRect: .zero, styleMask: .titled).height)
                .task { await app.refresh(refreshUsage: false) }
                .onOpenURL { app.browserLogin.receive($0) }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: StudioWindow.size.width, height: StudioWindow.size.height)
        .windowResizability(.contentSize)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("添加 Agent…") { app.show(.library) }.keyboardShortcut("n")
                    .disabled(!app.canNavigate || app.clients.isEmpty)
            }
            CommandGroup(replacing: .appSettings) {
                Button("管理账户…") { app.show(.accounts) }.keyboardShortcut(",")
                    .disabled(!app.canNavigate)
                Button("接口地址与本机测速…") { app.select(.network) }
                    .disabled(!app.canNavigate || app.nodes.isEmpty)
            }
            CommandMenu("导航") {
                ForEach(Array(StudioTab.allCases.enumerated()), id: \.element) { index, tab in
                    Button(tab.rawValue) { app.select(tab) }
                        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))))
                        .disabled(!app.canNavigate)
                }
            }
            CommandMenu("Agent") {
                Button("刷新用量和 Agent") { Task { await app.refresh() } }.keyboardShortcut("r")
                    .disabled(app.scanning || !app.canNavigate)
                Button("撤销配置…") { app.show(.editor(.undo)) }.disabled(!app.canNavigate)
                Divider()
                ForEach(app.installed) { client in
                    Button {
                        app.show(client.needsKimiGuide ? .install(client) : .editor(.model(client)))
                    } label: { AgentMenuLabel(client: client) }
                    .disabled(!app.canNavigate)
                }
            }
        }
        MenuBarExtra(isInserted: $showMenuBar) {
            QuickMenu().environmentObject(app)
        } label: {
            Label {
                Text("ModelSell")
            } icon: {
                Image(nsImage: BrandImages.statusIcon)
            }
        }
    }
}

private struct QuickMenu: View {
    @EnvironmentObject private var app: Studio
    @Environment(\.openWindow) private var openWindow
    private func reveal() {
        openWindow(id: studioWindowID)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    var body: some View {
        Button("打开 ModelSell") { reveal() }
        if !app.installed.isEmpty {
            Divider()
            ForEach(app.installed) { client in
                Button {
                    reveal()
                    app.show(client.needsKimiGuide ? .install(client) : .editor(.model(client)))
                } label: { AgentMenuLabel(client: client) }
                .disabled(!app.canNavigate)
            }
        }
        Divider()
        Button("退出 ModelSell") { NSApplication.shared.terminate(nil) }
    }
}

private struct AgentMenuLabel: View {
    let client: Client

    var body: some View {
        Label {
            Text("配置 " + client.name + "…")
        } icon: {
            if let image = BrandImages.menuIcon(client.id) {
                Image(nsImage: image).renderingMode(.original)
            }
        }
    }
}
