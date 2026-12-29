import SwiftUI

/// The website always opens in the user's default browser. This page tracks
/// the handoff and never receives a website password or browser session.
struct BrowserSignIn: View {
    @EnvironmentObject private var app: Studio
    @ObservedObject var browser: BrowserAuthorization
    @Binding var name: String
    @Binding var base: String
    let replacing: Account?
    let manual: () -> Void
    let back: () -> Void
    @State private var problem: String?

    private var canStart: Bool { browser.step == .ready || browser.step == .cancelled }
    private var locked: Bool { browser.busy || browser.step == .done }

    var body: some View {
        HStack(spacing: 18) {
            LoginIntro(manual: false).frame(width: 390)
            VStack(spacing: 18) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        if canStart {
                            settings
                        } else {
                            status
                        }
                        if let error = problem ?? browser.message {
                            Text(error).foregroundStyle(.orange).lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(3)
                }
                if !locked { controls }
            }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        }
        .onChange(of: locked, initial: true) { _, value in
            if app.navigationLocked != value { app.navigationLocked = value }
        }
        .onChange(of: browser.connected, initial: true) { _, profile in
            guard let profile else { return }
            Task {
                await app.loadAccounts(select: profile)
                app.navigationLocked = false
                app.closePanel()
            }
        }
        .onDisappear { browser.reset() }
    }

    @ViewBuilder private var settings: some View {
        Text(replacing == nil ? "官网登录" : "更新登录").font(.system(size: 20, weight: .semibold))
        VStack(alignment: .leading, spacing: 7) {
            Text("本机账户名称").fontWeight(.medium)
            TextField("例如 work", text: $name).disabled(replacing != nil)
                .textFieldStyle(.roundedBorder).controlSize(.large)
        }
        ServicePicker(base: $base, locked: replacing != nil)
        if let replacing {
            Text("授权后将更新本机账户「\(replacing.id)」，原密钥仍在官网保留。").foregroundStyle(Color.subInk)
        } else {
            Text("授权后，应用会在所选节点验证密钥，并将账户保存至本机。")
                .foregroundStyle(Color.subInk).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var status: some View {
        let waiting = browser.step == .waiting
        let uncertain = browser.step == .uncertain
        let retry = browser.step == .retrySave
        return VStack(alignment: .leading, spacing: 22) {
            HStack(spacing: 10) {
                if locked { ProgressView().controlSize(.small) }
                Text(statusTitle).font(.system(size: 20, weight: .semibold))
            }
            VStack(alignment: .leading, spacing: 8) {
                Label(name, systemImage: "person.crop.circle").font(.headline).lineLimit(1).truncationMode(.middle)
                Label(base, systemImage: "network").foregroundStyle(Color.subInk).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 18) {
                step("safari", "在默认浏览器登录", "请确认打开的是 modelsell.com。", complete: !waiting)
                step("checkmark.shield", "确认授权", "按网页提示允许 ModelSell 连接此账户。", complete: !waiting)
                step("macwindow", "返回应用", "如浏览器询问，请选择“打开 ModelSell”。", complete: !waiting)
            }
            if retry || uncertain {
                Link("管理官网密钥 ↗", destination: URL(string: "https://modelsell.com/keys")!)
                    .buttonStyle(.plain).foregroundStyle(Color.brandInk)
            }
        }
    }

    private var statusTitle: String {
        switch browser.step {
        case .exchanging: "正在获取专用密钥…"
        case .saving, .done: "正在验证并保存…"
        case .retrySave: "密钥尚未保存"
        case .uncertain: "请检查官网密钥"
        default: "请在浏览器中确认授权"
        }
    }

    private func step(_ symbol: String, _ title: String, _ detail: String, complete: Bool) -> some View {
        HStack(spacing: 14) {
            Image(systemName: complete ? "checkmark.circle.fill" : symbol)
                .font(.system(size: 18)).foregroundStyle(complete ? Color.okInk : .brandInk).frame(width: 24)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).fontWeight(.medium)
                Text(detail).foregroundStyle(Color.subInk).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 16) {
            Button("取消") {
                browser.reset()
                back()
            }.buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
            if canStart || browser.step == .waiting {
                Button("配置 API Key") {
                    browser.reset()
                    manual()
                }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
            }
            Spacer()
            if canStart {
                Button(action: start) {
                    Label("前往官网登录", systemImage: "arrow.up.right")
                }.buttonStyle(StudioButton(primary: true))
            } else if browser.step == .waiting {
                Button("重新打开浏览器") { browser.reset(); start() }.buttonStyle(StudioButton(primary: true))
            } else if browser.step == .retrySave {
                Button("重试保存") { browser.retrySave() }.buttonStyle(StudioButton(primary: true))
            }
        }
    }

    private func start() {
        do {
            let target = try app.browserTarget(name: name, replacing: replacing, base: base)
            problem = nil
            browser.start(target)
        } catch { problem = error.localizedDescription }
    }
}

struct LoginIntro: View {
    let manual: Bool

    var body: some View {
        VStack(spacing: 18) {
            ZStack {
                Circle().fill(RadialGradient(colors: [Color.brandFill.opacity(0.38), .clear],
                                             center: .center, startRadius: 18, endRadius: 126))
                Circle().stroke(Color.brandInk.opacity(0.13), lineWidth: 1).frame(width: 208, height: 208)
                Circle().stroke(Color.brandInk.opacity(0.19), lineWidth: 1).frame(width: 150, height: 150)
                BrandMark(size: 88)
                badge(manual ? "key.fill" : "safari").offset(x: 73, y: -73)
                badge("lock.shield.fill").offset(x: -62, y: 43)
            }.frame(width: 248, height: 248).accessibilityHidden(true)
            Text("连接 ModelSell").font(.system(size: 25, weight: .semibold, design: .rounded))
            Text(manual ? "使用已有密钥连接账户。\n验证通过后，密钥会保存在本机。" : "在官网确认授权后，应用会自动\n获取专用密钥，无需手动复制。")
                .font(.system(size: 14)).lineSpacing(4).foregroundStyle(Color.subInk)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 260)
            if manual {
                Link("管理官网密钥 ↗", destination: URL(string: "https://modelsell.com/keys")!)
                    .buttonStyle(.plain).foregroundStyle(Color.brandInk)
            }
        }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
    }

    private func badge(_ glyph: String) -> some View {
        Image(systemName: glyph).font(.system(size: 18, weight: .medium))
            .foregroundStyle(Color.brandInk).frame(width: 40, height: 40).plate(20)
    }
}
