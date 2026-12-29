import SwiftUI
import AppKit

// CLI "agent --install" only registers MCP. Software installation is a separate,
// explicit operation. Neither package names nor commands come from CLI output.
struct AgentPackage {
    let description: String
    let url: URL
    let manager: String?
    let arguments: [String]
    var isManual: Bool { manager == nil }

    private init(_ description: String, _ link: String, _ package: String? = nil, cask: Bool = false) {
        self.description = description
        url = URL(string: link)!
        if let package {
            if package.hasPrefix("@") {
                manager = "npm"
                let local = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local").path
                arguments = ["install", "--global", "--prefix", local, package]
            } else {
                manager = "brew"
                arguments = ["install", cask ? "--cask" : "--formula", package]
            }
        } else {
            manager = nil
            arguments = []
        }
    }

    static let catalog: [String: AgentPackage] = [
        "codex": .init("OpenAI · 终端编程助手", "https://github.com/openai/codex#installation", "codex", cask: true),
        "claude": .init("Anthropic · 终端编程助手", "https://code.claude.com/docs/en/setup", "claude-code", cask: true),
        "workbuddy": .init("腾讯 · Mac 桌面应用", "https://www.workbuddy.cn/"),
        "gemini": .init("Google · 旧版命令行工具", "https://geminicli.com/docs/get-started/installation/", "@google/gemini-cli"),
        "openclaw": .init("个人 AI 助手 · 命令行版", "https://docs.openclaw.ai/install", "openclaw-cli"),
        "opencode": .init("开源编程助手 · 命令行版", "https://opencode.ai/docs/", "opencode"),
        "qwen": .init("通义千问 · 终端编程助手", "https://github.com/QwenLM/qwen-code", "qwen-code"),
        "kimi": .init("Moonshot AI · 仅支持旧版配置", "https://moonshotai.github.io/kimi-code/en/configuration/config-files"),
        "crush": .init("Charm · 终端编程助手", "https://crush.charm.land/installation/", "charmbracelet/tap/crush"),
        "droid": .init("Factory · 终端编程助手", "https://docs.factory.com/droid-cli/quickstart", "droid", cask: true),
        "codebuddy": .init("腾讯 · CodeBuddy Code 命令行版", "https://www.codebuddy.cn/docs/cli/installation", "Tencent-CodeBuddy/tap/codebuddy-code")
    ]

    var command: String {
        guard let manager else { return "" }
        if manager == "npm" { return "npm install --global --prefix \"$HOME/.local\" @google/gemini-cli" }
        return ([manager] + arguments).joined(separator: " ")
    }
    var executable: URL? {
        guard let manager else { return nil }
        return ["/opt/homebrew/bin/", "/usr/local/bin/"].map { URL(fileURLWithPath: $0 + manager) }
            .first { FileManager.default.isExecutableFile(atPath: $0.path) }
    }

    func install() async throws {
        guard let executable else { throw StudioFailure("未检测到安装工具。请使用官方安装说明。") }
        try await run(using: executable)
    }

    func run(using executable: URL) async throws {
        guard !isManual else { throw StudioFailure("请按官方说明安装。") }
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        let home = FileManager.default.homeDirectoryForCurrentUser
        process.currentDirectoryURL = home
        let allowed = ["USER", "LOGNAME", "LANG", "TMPDIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY"]
        var env = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) }
        env["HOME"] = home.path
        env["PATH"] = executable.deletingLastPathComponent().path + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        env["HOMEBREW_NO_AUTO_UPDATE"] = "1"
        env["HOMEBREW_NO_INSTALL_CLEANUP"] = "1"
        env["HOMEBREW_NO_ANALYTICS"] = "1"
        env["GIT_TERMINAL_PROMPT"] = "0"
        env["NPM_CONFIG_USERCONFIG"] = "/dev/null"
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
            process.terminationHandler = { child in
                timeout.cancel()
                if child.terminationStatus == 0 {
                    continuation.resume()
                } else {
                    continuation.resume(throwing: StudioFailure("安装未完成（退出码 \(child.terminationStatus)）。可复制命令到终端查看详情，或按官方说明安装。"))
                }
            }
            do {
                try process.run()
                DispatchQueue.global().asyncAfter(deadline: .now() + 900, execute: timeout)
            } catch {
                process.terminationHandler = nil
                continuation.resume(throwing: error)
            }
        }
    }
}

struct AgentInstallView: View {
    @EnvironmentObject private var app: Studio
    @Environment(\.scenePhase) private var phase
    let client: Client
    @State private var busy = false
    @State private var opened = false
    @State private var copied = false
    @State private var failure = ""
    private var found: Client? { app.installed.first { $0.id == client.id } }

    var body: some View {
        if let package = client.package {
            VStack(alignment: .leading, spacing: 20) {
                HStack(spacing: 16) {
                    ClientIcon(client: client, size: 54)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(client.name).font(.system(size: 22, weight: .bold, design: .rounded))
                        Text(package.description).foregroundStyle(Color.subInk)
                    }
                    Spacer()
                    Button("接入指南") { app.show(.editor(.guide(client))) }
                        .buttonStyle(StudioButton()).disabled(app.navigationLocked)
                }
                Divider()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if found != nil && !client.needsKimiGuide {
                            Label("已检测到 \(client.name)", systemImage: "checkmark.circle.fill")
                                .font(.headline).foregroundStyle(Color.okInk)
                            Text("选择模型并预览配置后即可使用。").foregroundStyle(Color.subInk)
                        } else if package.isManual {
                            Label(client.needsKimiGuide ? "选择 Kimi 版本" : "从官网安装", systemImage: "safari")
                                .font(.headline)
                            Text(client.target == "kimi"
                                 ? "本工具支持旧版 ~/.kimi/config.toml。新版 Kimi Code 使用不同格式，请按官方文档配置。"
                                 : "从官网下载 Mac 版，将 WorkBuddy 拖到“应用程序”，然后回到这里继续配置。")
                                .fixedSize(horizontal: false, vertical: true)
                            Link(package.url.absoluteString, destination: package.url).foregroundStyle(Color.brandInk)
                        } else {
                            Label(package.manager == "npm" ? "通过 npm 安装" : "通过 Homebrew 安装",
                                  systemImage: "arrow.down.circle").font(.headline)
                            Text(package.manager == "npm"
                                 ? "安装到 ~/.local，需要 Node.js 20 或更高版本。"
                                 : "将下载并安装 \(client.name) 和所需依赖。")
                            HStack(spacing: 12) {
                                Text(package.command).font(.body.monospaced()).textSelection(.enabled)
                                Spacer()
                                Button(copied ? "已复制" : "复制命令") {
                                    NSPasteboard.general.clearContents()
                                    copied = NSPasteboard.general.setString(package.command, forType: .string)
                                }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
                            }.padding(16).background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 12))
                            if package.executable == nil {
                                Text("未检测到 \(package.manager == "brew" ? "Homebrew" : "npm")，请按官方说明安装，完成后回到这里。")
                                    .foregroundStyle(.orange)
                            } else {
                                Text("可在安装完成后选择模型。撤销配置不会卸载软件。").foregroundStyle(Color.subInk)
                            }
                        }
                        if !failure.isEmpty { Text(failure).foregroundStyle(.orange).textSelection(.enabled) }
                        if busy {
                            HStack { ProgressView().controlSize(.small); Text("正在安装，请保持应用打开…") }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                }
                Divider()
                HStack(spacing: 10) {
                    Button("返回") { app.closePanel() }.buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                    Spacer()
                    if client.needsKimiGuide {
                        Button("配置旧版") { app.show(.editor(.model(client))) }.buttonStyle(StudioButton())
                        Link("新版配置说明 ↗", destination: package.url).buttonStyle(StudioButton(primary: true))
                    } else if let found {
                        Button(found.modelAction) { app.show(.editor(.model(found))) }
                            .buttonStyle(StudioButton(primary: true)).keyboardShortcut(.defaultAction)
                    } else {
                        if opened || !failure.isEmpty {
                            Button("重新检测") { Task { await check() } }.buttonStyle(StudioButton())
                        } else {
                            Button("先配置模型") { app.show(.editor(.model(client))) }.buttonStyle(StudioButton())
                        }
                        let available = package.executable != nil
                        Button("官方安装页 ↗") {
                            opened = NSWorkspace.shared.open(package.url)
                            if !opened { failure = "无法打开官网，请检查默认浏览器。" }
                        }.buttonStyle(StudioButton(primary: !available))
                        if available {
                            Button("确认安装") { Task { await install(package) } }
                                .buttonStyle(StudioButton(primary: true))
                        }
                    }
                }.disabled(busy || app.navigationLocked)
            }.padding(26)
            .onChange(of: phase) { _, next in
                if next == .active && opened && !busy { Task { await check() } }
            }
        }
    }

    @MainActor private func check() async {
        await app.detect()
        if let found { app.recentAgent = found.id }
        failure = found == nil ? "尚未检测到程序。请确认已安装，再点“重新检测”。" : ""
    }

    @MainActor private func install(_ package: AgentPackage) async {
        guard !busy, !app.navigationLocked, found == nil else { return }
        app.navigationLocked = true
        busy = true
        failure = ""
        do {
            try await package.install()
            await check()
        } catch {
            failure = error.localizedDescription
            await app.detect()
        }
        busy = false
        app.navigationLocked = false
        if failure.isEmpty, let found {
            if app.configured { app.show(.editor(.model(found))) }
            app.announce("已安装 " + found.name)
        }
    }
}
