import Foundation

/// Thin, read-only view over the CLI's versioned JSON output.
struct JSON: @unchecked Sendable {
    private let value: Any
    init(_ value: Any = NSNull()) { self.value = value }
    subscript(_ name: String) -> JSON { JSON((value as? [String: Any])?[name] ?? NSNull()) }
    subscript(_ index: Int) -> JSON {
        guard let items = value as? [Any], items.indices.contains(index) else { return JSON() }
        return JSON(items[index])
    }
    var keys: [String] { (value as? [String: Any])?.keys.sorted() ?? [] }
    var string: String? { value as? String }
    var text: String { string ?? (value as? NSNumber)?.stringValue ?? "" }
    var bool: Bool { value as? Bool ?? false }
    var array: [JSON] { (value as? [Any] ?? []).map(JSON.init) }
    var pretty: String {
        guard let bytes = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .prettyPrinted, .fragmentsAllowed, .withoutEscapingSlashes])
        else { return text }
        return String(decoding: bytes, as: UTF8.self)
    }
}

struct StudioFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

enum CLI {
    static let version = "0.7.1"
    static var configurationDirectory: String {
        let env = ProcessInfo.processInfo.environment
        if let root = env["MODELSELL_CONFIG_DIR"], !root.isEmpty { return URL(fileURLWithPath: root).standardized.path }
        let xdg = env["XDG_CONFIG_HOME"] ?? ""
        let parent = xdg.isEmpty ? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config")
                                 : URL(fileURLWithPath: xdg)
        return parent.appendingPathComponent("modelsell").standardized.path
    }
    static var executable: URL {
        if Bundle.main.bundleURL.pathExtension == "app" {
            return Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/modelsell")
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin/modelsell")
    }

    static func run(_ args: [String], profile: String? = nil, input: String? = nil, timeout: Double = 35) async throws -> JSON {
        let job = CLIJob()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            let result = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<JSON, Error>) in
                DispatchQueue.global(qos: .userInitiated).async {
                    continuation.resume(with: Result { try job.execute(args, profile: profile, input: input, timeout: timeout) })
                }
            }
            try Task.checkCancellation()
            return result
        } onCancel: { job.stop() }
    }
}

private final class CLIJob: @unchecked Sendable {
    private let process = Process()
    private let lock = NSLock()
    private var stopped = false

    func stop() {
        lock.lock()
        defer { lock.unlock() }
        stopped = true
        if process.isRunning { process.terminate() }
    }

    func execute(_ args: [String], profile: String?, input: String?, timeout: Double) throws -> JSON {
        let files = FileManager.default
        let home = files.homeDirectoryForCurrentUser
        let source = ProcessInfo.processInfo.environment
        let local = ["agent", "doctor", "configure", "undo"].contains(args.first ?? "")
        // Do not accidentally pick up aliases, API keys or a project from the launching terminal.
        let cwd = local ? home : files.temporaryDirectory.appendingPathComponent("modelsell-mac-" + UUID().uuidString)
        if !local { try files.createDirectory(at: cwd, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]) }
        defer { if !local { try? files.removeItem(at: cwd) } }
        let directories = ["XDG_CONFIG_HOME","MODELSELL_CONFIG_DIR","CODEX_HOME","CLAUDE_CONFIG_DIR","WORKBUDDY_CONFIG_DIR","CODEBUDDY_CONFIG_DIR"]
        for key in directories {
            if let path = source[key], !path.isEmpty, !path.hasPrefix("/") {
                throw StudioFailure("\(key) 需要使用绝对路径，请修改环境设置后重新启动。")
            }
        }
        let allow = directories + ["USER","LOGNAME","LANG","TMPDIR","HTTPS_PROXY","HTTP_PROXY","NO_PROXY","ALL_PROXY"]
        var env = source.filter { allow.contains($0.key) }
        env["MODELSELL_CONFIG_DIR"] = CLI.configurationDirectory
        env["HOME"] = home.path
        let paths = [".local/bin","Library/pnpm",".npm-global/bin",".bun/bin",".opencode/bin",".volta/bin",".cargo/bin","bin"].map { home.appendingPathComponent($0).path }
        env["PATH"] = (paths + ["/opt/homebrew/bin","/usr/local/bin","/usr/bin","/bin","/usr/sbin","/sbin"]).joined(separator: ":")
        process.environment = env
        process.executableURL = CLI.executable
        process.currentDirectoryURL = cwd
        process.arguments = args + (profile.map { ["--profile", $0] } ?? []) + ["--json"]
        let output = Pipe(), stdin = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.standardInput = input == nil ? FileHandle.nullDevice : stdin
        lock.lock()
        guard !stopped else { lock.unlock(); throw CancellationError() }
        do { try process.run() } catch {
            lock.unlock()
            throw StudioFailure("无法启动 ModelSell CLI，请检查安装包是否完整。")
        }
        lock.unlock()
        let timer = DispatchWorkItem { [weak self] in self?.stop() }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
        defer { timer.cancel() }
        if let input {
            DispatchQueue.global().async {
                try? stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
                try? stdin.fileHandleForWriting.close()
            }
        }
        var bytes = Data()
        let reader = output.fileHandleForReading
        defer { try? reader.close() }
        while let block = try reader.read(upToCount: 65536), !block.isEmpty {
            guard bytes.count + block.count <= 64 * 1024 * 1024 else {
                stop()
                throw StudioFailure("CLI 返回的数据超过了 64 MB。")
            }
            bytes.append(block)
        }
        process.waitUntilExit()
        lock.lock()
        let interrupted = stopped
        lock.unlock()
        guard !interrupted else { throw StudioFailure("操作已停止或超时，请刷新本机状态后重试。") }
        guard let object = try? JSONSerialization.jsonObject(with: bytes, options: [.fragmentsAllowed]) else {
            throw StudioFailure("CLI 没有返回可读取的 JSON。请检查命令、账户与连接状态。")
        }
        let reply = JSON(object)
        if let message = reply["error"]["message"].string {
            let trace = reply["error"]["request_id"].string.map { "\nRequest ID  " + $0 } ?? ""
            let safe = args.contains("--key-stdin") ? "登录验证失败，请检查密钥和服务地址。" : String(message.prefix(1000))
            throw StudioFailure(safe + trace)
        }
        if process.terminationStatus != 0 && !(args.first == "doctor" && reply.keys.contains("clients")) {
            throw StudioFailure("CLI 未完成操作，请检查状态再重试。")
        }
        return reply
    }
}
