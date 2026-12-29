import Foundation

struct LoginTarget {
    let profile: String
    private let originalBase: String?
    let node: ServiceNode

    init(name: String, replacing: Account?, accounts: [Account], node: ServiceNode = .standard) throws {
        self.node = node
        profile = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        originalBase = replacing?.base
        guard profile.range(of: "^[a-z0-9][a-z0-9_-]{0,47}$", options: .regularExpression) != nil else {
            throw StudioFailure("名称限 1 至 48 个英文字母、数字、下划线或连字符，以字母或数字开头。")
        }
        // Match the CLI before the website issues a key for an unusable name.
        if profile.range(of: "^(con|prn|aux|nul|com[0-9]|lpt[0-9])$", options: .regularExpression) != nil {
            throw StudioFailure("这是 CLI 保留的账户名称，请更换名称。")
        }
        if let replacing {
            guard replacing.id == profile, replacing.configured, accounts.contains(replacing) else {
                throw StudioFailure("请重新选择要更新的账户。")
            }
        } else if accounts.contains(where: { $0.id == profile && $0.configured }) {
            throw StudioFailure("同名账户已存在，请更换名称或在该账户菜单中更新登录。")
        }
    }

    func validateEndpoint(_ base: String) throws {
        if let originalBase, originalBase != base {
            throw StudioFailure("更新登录时不能更换接口地址。请在「节点」页切换并同步 Agent。")
        }
    }

    func save(_ key: String, base: String) async throws {
        try validateEndpoint(base)
        let args = originalBase.map { ["login", "--profile", profile, "--from-url", $0] }
            ?? ["profile", "add", profile]
        let result = try await CLI.run(args + ["--base-url", base, "--key-stdin"], input: key)
        guard result["authenticated"].bool, result["profile"].text == profile else {
            throw StudioFailure("登录验证失败，请检查账户。")
        }
    }
}
