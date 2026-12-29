import SwiftUI

struct AccountsView: View {
    @EnvironmentObject private var app: Studio
    @State var adding = false
    @State var name = "default"
    @State var manual = false
    @State var base = ServiceNode.standard.url
    @FocusState private var focusKey: Bool
    @State private var key = ""
    @State private var busy = false
    @State private var errorText: String?
    @State private var selectedID: String?
    @State private var removing: Account?
    @State private var replacing: Account?

    private var accounts: [Account] { app.accounts.filter(\.configured) }
    private var selected: Account? {
        accounts.first { $0.id == selectedID } ?? accounts.first { $0.id == app.profile } ?? accounts.first
    }
    private var canSave: Bool {
        !busy && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !key.isEmpty && !base.isEmpty
    }

    var body: some View {
        Group {
            if manual {
                manualLogin
            } else if adding || accounts.isEmpty {
                BrowserSignIn(browser: app.browserLogin, name: $name, base: $base, replacing: replacing,
                              manual: showManual, back: cancel)
                    .onAppear { adding = true }
            } else if let selected {
                HStack(spacing: 18) {
                    accountList.frame(width: 390)
                    details(selected)
                }
            }
        }
        .disabled(busy)
        .onChange(of: accounts.isEmpty) { _, empty in
            if empty {
                name = "default"
                base = app.preferredNode.url
                replacing = nil
                selectedID = nil
                manual = false
            }
        }
    }

    private var accountList: some View {
        VStack(spacing: 17) {
            HStack {
                Text("本机账户").font(.system(size: 20, weight: .semibold))
                Spacer()
                Button {
                    removing = nil
                    perform { await app.loadAccounts() }
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 28, height: 28).contentShape(Rectangle())
                }.buttonStyle(.plain).help("刷新账户").accessibilityLabel("刷新账户")
            }.padding(.horizontal, 6)
            ScrollView {
                LazyVStack(spacing: 7) {
                    ForEach(accounts) { account in accountRow(account) }
                }
            }
            Button { start(nil) } label: {
                Label("添加账户", systemImage: "plus").frame(maxWidth: .infinity)
            }.buttonStyle(StudioButton(accent: true))
        }.padding(.vertical, 24).padding(.horizontal, 18).plate(20)
    }

    private func accountRow(_ account: Account) -> some View {
        let chosen = selected == account
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return Button {
            selectedID = account.id
            removing = nil
            errorText = nil
        } label: {
            HStack(spacing: 12) {
                avatar(account, size: 38)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Text(account.id).font(.system(size: 14, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                        if account.id == app.profile {
                            Text("使用中").foregroundStyle(Color.okInk).font(.caption.weight(.medium))
                        }
                    }
                    Text(nodeName(account) + (app.active == account.id ? "  ·  CLI 默认" : ""))
                        .font(.callout).foregroundStyle(Color.subInk)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.secondary)
            }.padding(14).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
        .background(chosen ? Color.brandFill.opacity(0.17) : Color.primary.opacity(0.032), in: shape)
        .overlay { shape.strokeBorder(chosen ? Color.brandInk.opacity(0.24) : .clear).allowsHitTesting(false) }
    }

    private func avatar(_ account: Account, size: CGFloat) -> some View {
        Text(String(account.id.prefix(1)).uppercased())
            .font(.system(size: size * 0.45, weight: .semibold, design: .rounded))
            .foregroundStyle(Color.brandInk).frame(width: size, height: size)
            .background(Color.brandFill.opacity(0.32).gradient, in: Circle()).accessibilityHidden(true)
    }

    private func nodeName(_ account: Account) -> String {
        app.nodes.first { $0.url == account.base }?.name ?? "自定义接口"
    }

    private func details(_ account: Account) -> some View {
        let inUse = app.profile == account.id
        let isDefault = app.active == account.id
        let protected = isDefault && account.id != "default"
        let restoreDefault = protected && !accounts.contains { $0.id == "default" }
        return VStack(spacing: 18) {
            ScrollView {
                VStack(alignment: .leading, spacing: 19) {
                    HStack(spacing: 16) {
                        avatar(account, size: 60)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(account.id).font(.system(size: 23, weight: .semibold, design: .rounded))
                                .lineLimit(1).truncationMode(.middle).help(account.id)
                            Text(inUse ? "此应用正在使用" : "已保存到本机").foregroundStyle(Color.subInk)
                        }
                        Spacer()
                        if busy { ProgressView().controlSize(.small) }
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        Label(nodeName(account), systemImage: "network").font(.headline)
                        Text(account.base).font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(Color.subInk).textSelection(.enabled)
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(15)
                        .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 12))
                    if removing == account {
                        removal(account)
                    } else {
                        accountAction("terminal", restoreDefault ? "将 CLI 默认账户恢复为 default" :
                                      (isDefault ? "已设为 CLI 默认账户" : "设为 CLI 默认账户"),
                                      restoreDefault ? "default 未登录，终端将不再自动使用此账户。" : "终端未指定其他账户时使用此登录。",
                                      enabled: !isDefault || restoreDefault) {
                            perform {
                                _ = try await CLI.run(["profile", "use", restoreDefault ? "default" : account.id])
                                await app.loadAccounts()
                            }
                        }
                        Divider()
                        accountAction("arrow.triangle.2.circlepath", "更新登录", "重新授权，或使用新的 API Key。") {
                            start(account)
                        }
                        Divider()
                        accountAction("trash", "移除本机登录", protected ? "请先更改 CLI 默认账户。" : "保留官网账户与本机任务历史。",
                                      enabled: !protected, destructive: true) {
                            errorText = nil
                            removing = account
                        }
                    }
                    message
                }.padding(2)
            }
            if removing == nil {
                HStack {
                    Button("返回") { app.closePanel() }.buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                    Spacer()
                    Button(inUse ? "正在使用" : "使用此账户") {
                        app.switchTo(account.id)
                        app.closePanel()
                    }.buttonStyle(StudioButton(primary: !inUse)).disabled(inUse)
                }
            }
        }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
    }

    private func accountAction(_ symbol: String, _ title: String, _ description: String, enabled: Bool = true,
                               destructive: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 13) {
                Image(systemName: symbol).font(.title3).frame(width: 25)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).fontWeight(.medium)
                    Text(description).font(.callout).foregroundStyle(Color.subInk)
                }
                Spacer()
                if enabled { Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(.secondary) }
            }.foregroundStyle(destructive && enabled ? Color.red : .primary).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!enabled)
    }

    private func removal(_ account: Account) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("移除此账户的本机登录？", systemImage: "exclamationmark.triangle")
                .font(.headline).foregroundStyle(.red)
            Text("使用此账户的 Agent 可能需要重新配置。官网账户和密钥将保留。")
                .foregroundStyle(Color.subInk).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button("取消") { removing = nil }.buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                Spacer()
                Button(role: .destructive) {
                    perform {
                        if account.id == "default" { _ = try await CLI.run(["logout"], profile: "default") }
                        else { _ = try await CLI.run(["profile", "remove", account.id]) }
                        removing = nil
                        selectedID = nil
                        await app.loadAccounts(select: account.id == app.profile ? app.active : app.profile)
                    }
                } label: { Text("确认移除").foregroundStyle(.red) }.buttonStyle(StudioButton())
            }
        }
    }

    private var manualLogin: some View {
        HStack(spacing: 18) {
            LoginIntro(manual: true).frame(width: 390)
            VStack(spacing: 18) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(replacing == nil ? "配置 API Key" : "更新 API Key")
                            .font(.system(size: 20, weight: .semibold))
                        VStack(alignment: .leading, spacing: 7) {
                            Text("本机账户名称").fontWeight(.medium)
                            TextField("例如 work", text: $name).disabled(replacing != nil)
                        }
                        ServicePicker(base: $base, custom: true, locked: replacing != nil)
                            .onChange(of: base) { key = "" }
                        VStack(alignment: .leading, spacing: 7) {
                            Text("API Key").fontWeight(.medium)
                            SecureField("粘贴密钥", text: $key).focused($focusKey)
                                .onSubmit { if canSave { save() } }
                            Text("请确认接口地址，密钥将发送至该地址进行验证。")
                                .font(.callout).foregroundStyle(Color.subInk)
                        }
                        message
                    }.textFieldStyle(.roundedBorder).controlSize(.large).padding(3)
                }
                HStack(spacing: 16) {
                    Button("取消", action: cancel).buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                    if app.nodes.contains(where: { $0.url == base }) {
                        Button("前往官网登录", action: website).buttonStyle(.plain).foregroundStyle(Color.brandInk)
                    }
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                    Button(replacing == nil ? "验证并连接" : "验证并替换登录", action: save)
                        .buttonStyle(StudioButton(primary: true)).disabled(!canSave)
                }
            }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        }.onAppear { focusKey = true }
    }

    @ViewBuilder private var message: some View {
        if let errorText {
            Text(errorText).foregroundStyle(.orange).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func cancel() {
        guard !busy else { return }
        key = ""
        errorText = nil
        if accounts.isEmpty || !adding {
            app.closePanel()
        } else {
            adding = false
            manual = false
            replacing = nil
        }
    }

    private func showManual() {
        key = ""
        errorText = nil
        manual = true
    }

    private func website() {
        do {
            let target = try app.browserTarget(name: name, replacing: replacing, base: base)
            key = ""
            errorText = nil
            adding = true
            manual = false
            app.browserLogin.start(target)
        } catch { errorText = error.localizedDescription }
    }

    private func start(_ account: Account?) {
        replacing = account
        var index = 2
        while accounts.contains(where: { $0.id == "account-\(index)" }) { index += 1 }
        name = account?.id ?? "account-\(index)"
        manual = account.map { existing in !app.nodes.contains(where: { $0.url == existing.base }) } ?? false
        key = ""
        base = account?.base ?? app.preferredNode.url
        errorText = nil
        adding = true
    }

    private func save() {
        guard canSave else { return }
        guard base.hasPrefix("https://"), URL(string: base)?.host != nil else {
            errorText = "请填写 HTTPS 服务地址。"; return
        }
        let target: LoginTarget
        do { target = try LoginTarget(name: name, replacing: replacing, accounts: accounts) }
        catch { errorText = error.localizedDescription; return }
        let secret = key
        key = ""
        perform(closeAfterSuccess: true) {
            try await target.save(secret, base: base)
            await app.loadAccounts(select: target.profile)
        }
    }

    private func perform(closeAfterSuccess: Bool = false, _ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        errorText = nil
        busy = true
        app.navigationLocked = true
        Task {
            do {
                try await action()
                errorText = app.failure
            } catch { errorText = error.localizedDescription }
            busy = false
            app.navigationLocked = false
            if closeAfterSuccess && errorText == nil { app.closePanel() }
        }
    }
}

struct ServicePicker: View {
    @EnvironmentObject private var app: Studio
    @Binding var base: String
    var custom = false
    var locked = false

    var body: some View {
        let matched = app.nodes.contains { $0.url == base }
        VStack(alignment: .leading, spacing: 8) {
            Text("接口地址").fontWeight(.medium)
            if !locked {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                    ForEach(app.nodes) { node in
                        option(node.name, selected: base == node.url) { base = node.url }.help(node.detail)
                    }
                    if custom { option("自定义", selected: !matched) { if matched { base = "" } } }
                }
            }
            if custom && !matched && !locked {
                TextField("https://", text: $base).accessibilityLabel("自定义 HTTPS 地址")
            } else {
                Text(base).font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Color.subInk).textSelection(.enabled)
            }
            if locked {
                Text(matched ? "如需更换接口，请在「节点」页切换并同步 Agent。" : "如需使用其他自定义接口，请添加账户。")
                    .font(.callout).foregroundStyle(Color.subInk).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func option(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if selected { Image(systemName: "checkmark").font(.caption.bold()) }
                Text(title)
            }.frame(maxWidth: .infinity)
        }.buttonStyle(StudioButton(accent: selected)).accessibilityAddTraits(selected ? .isSelected : [])
    }
}
