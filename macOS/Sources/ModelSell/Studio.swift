import SwiftUI

struct Account: Identifiable, Equatable {
    let id: String
    let base: String
    let configured: Bool
}

enum StudioTab: String, Identifiable, CaseIterable {
    case home = "首页", usage = "用量", agents = "Agent", mcp = "MCP", network = "节点"
    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .home: "house.fill"
        case .usage: "chart.bar.fill"
        case .agents: "square.grid.2x2.fill"
        case .mcp: "link"
        case .network: "network"
        }
    }
}

enum Panel: Identifiable {
    case accounts, websiteLogin, apiKey, guides, library, usage(model: String? = nil), install(Client), editor(ClientAction)

    var id: String {
        switch self {
        case .accounts: "accounts"
        case .apiKey: "apiKey"
        case .websiteLogin: "websiteLogin"
        case .guides: "guides"
        case .usage: "usage"
        case .library: "library"
        case .install(let client): "install-" + client.id
        case .editor(let action): action.id
        }
    }
}

struct AgentScan {
    let clients: [Client]
    let mcp: JSON
    let cliOnPath: Bool

    init(clients: [Client], report: JSON) {
        self.clients = clients
        mcp = report["mcp"]
        cliOnPath = !report["path_entries"].array.isEmpty
    }
}

@MainActor final class Studio: ObservableObject {
    let browserLogin: BrowserAuthorization
    @Published private(set) var accounts = [Account]()
    @Published private(set) var nodes = [ServiceNode]()
    @Published private var newAccountURL = UserDefaults.standard.string(forKey: "newAccountURL")
    @Published private(set) var profile = "default"
    @Published private(set) var active = "default"
    @Published private(set) var scan = AgentScan(clients: [], report: JSON())
    var clients: [Client] { scan.clients }
    @Published private(set) var scanning = false
    @Published private(set) var failure: String?
    @Published private(set) var tab = StudioTab.home
    @Published private(set) var panel: Panel?
    @Published var navigationLocked = false
    @Published private(set) var notice: (text: String, changeID: String?)?
    private(set) var lastChangeID = UserDefaults.standard.string(forKey: "clients.lastChangeID") ?? "" {
        didSet { UserDefaults.standard.set(lastChangeID, forKey: "clients.lastChangeID") }
    }
    @Published private(set) var dashboardID = UUID()
    private var lastDashboardRefresh = Date.distantPast
    private let discover: (String) async throws -> AgentScan

    init(browserLogin: BrowserAuthorization? = nil, discover: @escaping (String) async throws -> AgentScan = Studio.readClients) {
        self.browserLogin = browserLogin ?? BrowserAuthorization()
        self.discover = discover
    }

    // Account management and maintenance temporarily occupy the current tab.
    // A single return location is sufficient even when a login is interrupted.
    private var returnPage: (tab: StudioTab, panel: Panel?, account: Account?)?
    var inUtility: Bool { returnPage != nil }
    var canNavigate: Bool { !navigationLocked && !browserLogin.busy }
    private var afterLogin: Panel?
    var configured: Bool { account?.configured == true }
    var account: Account? { accounts.first { $0.id == profile } }
    var preferredNode: ServiceNode {
        nodes.first { $0.url == newAccountURL } ?? nodes.first(where: \.isDefault) ?? .standard
    }
    var currentNode: ServiceNode? {
        configured ? nodes.first { $0.url == account?.base } : preferredNode
    }

    func browserTarget(name: String, replacing: Account?, base: String) throws -> LoginTarget {
        guard let node = nodes.first(where: { $0.url == base }) else {
            throw StudioFailure("请先选择 ModelSell 官方接口地址。")
        }
        let target = try LoginTarget(name: name, replacing: replacing, accounts: accounts, node: node)
        try target.validateEndpoint(base)
        return target
    }

    func useNode(_ node: ServiceNode, for original: Account) async throws {
        guard original == account, nodes.contains(node), currentNode != nil else {
            throw StudioFailure("请刷新账户后重新选择接口地址。")
        }
        notice = nil
        guard node != currentNode else { return }
        guard original.configured else {
            newAccountURL = node.url
            UserDefaults.standard.set(node.url, forKey: "newAccountURL")
            return
        }
        let result = try await CLI.run(["network", "use", "--base-url", node.url, "--from-url", original.base, "--yes"],
                                       profile: original.id)
        try await finishNodeChange(result, from: original, to: node)
    }

    func finishNodeChange(_ result: JSON, from original: Account, to node: ServiceNode) async throws {
        guard result["authenticated"].bool, result["profile"].text == original.id,
              result["previous_base_url"].text == original.base, result["base_url"].text == node.url,
              result["changed"].bool, original.base != node.url else {
            throw StudioFailure("未能确认切换结果，请刷新账户。")
        }
        let count = result["updated_agents"].array.count
        let summary = count == 0 ? "" : "，已同步 \(count) 个 Agent"
        announce("已切换到\(node.name)" + summary, changeID: count == 0 ? nil : result["change_id"].string)
        await loadAccounts()
        await detect()
        guard account == Account(id: original.id, base: node.url, configured: true) else {
            notice = nil
            throw StudioFailure("请刷新账户，检查当前接口地址。")
        }
    }

    // The menu remembers the most recent undoable change. A notice can only
    // offer undo for its own change, even if a prior ID is still on disk.
    func announce(_ text: String, changeID: String? = nil) {
        let id = changeID.flatMap { UUID(uuidString: $0)?.uuidString.lowercased() }
        if let id { lastChangeID = id }
        notice = (text, id)
    }

    func didUndo(_ id: String) async {
        if lastChangeID == id { lastChangeID = "" }
        notice = nil
        await loadAccounts()
        await detect()
        announce("已撤销配置")
    }

    @Published var recentAgent: String?
    var installed: [Client] {
        var rows = clients.filter(\.installed)
        if let index = rows.firstIndex(where: { $0.id == recentAgent }), index > 0 {
            let recent = rows.remove(at: index)
            rows.insert(recent, at: 0)
        }
        return rows
    }

    func select(_ next: StudioTab) {
        guard canNavigate else { return }
        leaveUtility()
        notice = nil
        tab = next
        panel = nil
    }

    func show(_ next: Panel) {
        guard canNavigate else { return }
        switch next {
        case .accounts, .apiKey, .websiteLogin, .editor(.undo), .editor(.diagnostics):
            if panel?.id == next.id { return }
            if case .websiteLogin = next {
                do {
                    let target = try browserTarget(name: profile, replacing: nil, base: preferredNode.url)
                    browserLogin.start(target)
                } catch {
                    failure = error.localizedDescription
                    return
                }
            }
            if returnPage == nil { returnPage = (tab, panel, account) }
            afterLogin = nil
            notice = nil
            panel = next
            return
        case .editor(.model):
            if !configured {
                show(.accounts)
                afterLogin = next
                return
            }
        default: break
        }
        leaveUtility()
        notice = nil
        switch next {
        case .library, .install, .editor(.model), .guides, .editor(.guide): tab = .agents
        case .usage: tab = .usage
        default: break
        }
        panel = next
    }

    private func leaveUtility() {
        if inUtility { browserLogin.reset() }
        returnPage = nil
        afterLogin = nil
    }

    func closePanel() {
        guard canNavigate else { return }
        let resume = configured ? afterLogin : nil
        let saved = returnPage
        leaveUtility()
        if let resume {
            show(resume)
        } else if let saved {
            tab = saved.tab
            // Never reuse a preview from a different account.
            panel = saved.account == account ? saved.panel : nil
        } else if case .editor(.guide) = panel {
            panel = .guides
        } else {
            panel = nil
        }
    }

    func clearNotice() { notice = nil }

    func completeChange(_ changed: Bool, id: String, action: ClientAction) async {
        if !changed {
            await didUndo(id)
        } else {
            if case .model(let client) = action { recentAgent = client.id }
            await detect()
        }
    }

    func reloadDashboard() {
        dashboardID = UUID()
        lastDashboardRefresh = Date()
    }

    func loadAccounts(select: String? = nil, refreshUsage: Bool = true) async {
        do {
            if nodes.isEmpty { nodes = try await ServiceNode.load() }
            let list = try await CLI.run(["profile", "list"])
            let rows = list["profiles"].array.map {
                Account(id: $0["profile"].text, base: $0["base_url"].text, configured: $0["configured"].bool)
            }
            guard !rows.isEmpty else { throw StudioFailure("没有可用的本机配置。") }
            let previous = account
            let saved = UserDefaults.standard.string(forKey: "selectedAccount")
            let remembered = rows.first { $0.id == saved && $0.configured }?.id
            let desired = select ?? (accounts.isEmpty ? remembered ?? list["effective"].text : profile)
            active = list["active"].text
            accounts = rows
            let fallback = rows.contains(where: { $0.id == active }) ? active : "default"
            profile = rows.contains(where: { $0.id == desired }) ? desired : fallback
            if previous?.id != profile { notice = nil }
            if select != nil { UserDefaults.standard.set(profile, forKey: "selectedAccount") }
            if refreshUsage || previous != account || Date().timeIntervalSince(lastDashboardRefresh) >= 60 {
                reloadDashboard()
            }
            failure = nil
        } catch is CancellationError { }
        catch { failure = error.localizedDescription }
    }

    func switchTo(_ name: String) {
        guard accounts.contains(where: { $0.id == name && $0.configured }) else { return }
        if profile != name { notice = nil }
        profile = name
        reloadDashboard()
        UserDefaults.standard.set(name, forKey: "selectedAccount")
    }

    func refresh(refreshUsage: Bool = true) async {
        guard !scanning, canNavigate else { return }
        scanning = true
        notice = nil
        defer { scanning = false }
        await loadAccounts(refreshUsage: refreshUsage)
        await detect()
    }

    nonisolated static func readClients(_ profile: String) async throws -> AgentScan {
        let report = try await CLI.run(["doctor", "--offline", "--target", "all"], profile: profile)
        let found = report["clients"].array.filter { AgentPackage.catalog[$0["target"].text] != nil }
        guard !found.isEmpty else { throw StudioFailure("未能读取 Agent 列表。") }
        return AgentScan(clients: found.map { Client(item: $0) }, report: report)
    }

    func detect() async {
        do { scan = try await discover(profile) }
        catch is CancellationError { }
        catch { failure = error.localizedDescription }
    }
}
