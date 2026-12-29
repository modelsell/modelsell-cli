import AppKit
import CryptoKit

/// Keep this attempt in memory. Every retry has a new state and PKCE verifier.
struct BrowserAttempt {
    static let client = "com.modelsell.cli.mac"
    static let callback = "com.modelsell.cli.mac://auth/callback"
    static let issuer = "https://modelsell.com"
    private static let base = "/api/integrations/desktop"
    private let state: String
    private let verifier: String
    private let site: String
    let target: LoginTarget

    init(target: LoginTarget, site: String) throws {
        self.target = target
        self.site = site
        state = try Self.random()
        verifier = try Self.random()
    }

    private static func random() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw StudioFailure("无法启动登录，请重试。")
        }
        return encode(Data(bytes))
    }

    private static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func params(_ fields: [(String, String)]) -> String {
        let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        return fields.map { $0.0 + "=" + $0.1.addingPercentEncoding(withAllowedCharacters: safe)! }.joined(separator: "&")
    }

    var url: URL {
        let challenge = Self.encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        let query = Self.params([("response_type", "code"), ("client_id", Self.client),
                                 ("redirect_uri", Self.callback), ("state", state),
                                 ("code_challenge_method", "S256"), ("code_challenge", challenge)])
        // Pass the full relative authorization URL as one sign-in parameter.
        // After authentication the website opens it with the browser session.
        let resume = Self.base + "/authorize?" + query
        return URL(string: site + "/sign-in?" + Self.params([("redirect", resume)]))!
    }

    enum Result { case denied, exchange(URLRequest) }

    func response(_ url: URL) -> Result? {
        guard url.absoluteString.utf8.count <= 1024, url.absoluteString.hasPrefix(Self.callback + "?"),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.fragment == nil,
              let fields = parts.queryItems, fields.count == 3, Set(fields.map(\.name)).count == 3 else { return nil }
        let values = Dictionary(uniqueKeysWithValues: fields.map { ($0.name, $0.value ?? "") })
        guard values["iss"] == site, values["state"] == state else { return nil }
        if values["error"] == "access_denied" { return .denied }
        guard let code = values["code"], code.utf8.count == 43,
              code.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil else { return nil }
        var request = URLRequest(url: URL(string: site + Self.base + "/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(Self.params([("grant_type", "authorization_code"), ("client_id", Self.client),
                                             ("redirect_uri", Self.callback), ("code", code),
                                             ("code_verifier", verifier)]).utf8)
        return .exchange(request)
    }
}

private final class NoLoginRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor final class BrowserAuthorization: ObservableObject {
    enum Step { case ready, waiting, cancelled, exchanging, saving, retrySave, uncertain, done }
    @Published private(set) var step = Step.ready
    @Published private(set) var message: String?
    @Published private(set) var connected: String?
    private var site = BrowserAttempt.issuer
    #if DEBUG
    private var testAPI: String?
    #endif
    private var open: (URL) -> Bool = { NSWorkspace.shared.open($0) }
    private var attempt: BrowserAttempt?
    private var issued: (LoginTarget, String)?
    private var job: Task<Void, Never>?
    private var expiration: Task<Void, Never>?
    var busy: Bool { step == .exchanging || step == .saving }

    init() {}

    #if DEBUG
    init(loopback: String, opener: @escaping (URL) -> Bool) {
        precondition(loopback.range(of: #"^http://127\.0\.0\.1:[0-9]+$"#, options: .regularExpression) != nil)
        site = loopback
        testAPI = loopback
        open = opener
    }
    #endif

    // No browser cookie, API key, redirects or persistent cache in this channel.
    private func send(_ request: URLRequest) async throws -> JSON {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 30
        let session = URLSession(configuration: configuration, delegate: NoLoginRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = request
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              http.mimeType == "application/json", data.count <= 8192 else { throw URLError(.badServerResponse) }
        if http.statusCode == 400 { return JSON(["error": "invalid_grant"]) }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        return JSON(try JSONSerialization.jsonObject(with: data))
    }

    func start(_ target: LoginTarget) {
        guard step == .ready || step == .cancelled else { return }
        message = nil
        do {
            let next = try BrowserAttempt(target: target, site: site)
            attempt = next
            step = .waiting
            guard open(next.url) else {
                cancel("无法打开默认浏览器，请检查系统设置后重试。")
                return
            }
            expiration = Task { [weak self] in
                try? await Task.sleep(for: .seconds(600))
                guard !Task.isCancelled, self?.step == .waiting else { return }
                self?.cancel("登录已超时，请重新发起。")
            }
        } catch {
            cancel("无法启动登录，请重试。")
        }
    }

    func receive(_ url: URL) {
        guard step == .waiting, let current = attempt, let result = current.response(url) else { return }
        attempt = nil
        expiration?.cancel()
        NSApp.activate(ignoringOtherApps: true)
        switch result {
        case .denied:
            cancel("已取消授权，未创建密钥。")
        case .exchange(let request):
            step = .exchanging
            job = Task {
                do {
                    let response = try await send(request)
                    if !response["error"].text.isEmpty || response["success"].text == "0" {
                        cancel("授权已失效或创建密钥失败，请检查账户权限和额度后重试。")
                        return
                    }
                    guard let key = response["api_key"].string, key.utf8.count == 51,
                          key.range(of: #"^sk-[a-zA-Z0-9]{48}$"#, options: .regularExpression) != nil else {
                        throw URLError(.cannotParseResponse)
                    }
                    issued = (current.target, key)
                    await save()
                } catch {
                    guard !Task.isCancelled else { return }
                    step = .uncertain
                    message = "无法确认创建结果。请先在官网检查新增的 ModelSell Mac 密钥，避免重复创建。"
                }
            }
        }
    }

    func retrySave() {
        guard step == .retrySave else { return }
        job = Task { await save() }
    }

    private func save() async {
        guard !Task.isCancelled, let (target, key) = issued, step == .exchanging || step == .retrySave else { return }
        step = .saving
        message = nil
        do {
            // Keep the exact official node selected before opening the browser,
            // including retries. A callback cannot supply a credential destination.
            #if DEBUG
            try await target.save(key, base: testAPI ?? target.node.url)
            #else
            try await target.save(key, base: target.node.url)
            #endif
            guard !Task.isCancelled else { return }
            issued = nil
            step = .done
            connected = target.profile
        } catch {
            guard !Task.isCancelled else { return }
            step = .retrySave
            message = "已创建密钥，但未能在本机验证或保存。可重试保存，或退出后到官网撤销这把密钥。"
        }
    }

    private func cancel(_ reason: String) {
        attempt = nil
        message = reason
        step = .cancelled
    }

    func reset() {
        job?.cancel()
        expiration?.cancel()
        attempt = nil
        issued = nil
        message = nil
        connected = nil
        step = .ready
    }
}
