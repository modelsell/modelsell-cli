import SwiftUI
import AppKit
@testable import ModelSell

@main @MainActor struct Smoke {
    static func main() async throws {
        signal(SIGPIPE, SIG_IGN)
        setbuf(stdout, nil)
        let _ = NSApplication.shared
        let files = FileManager.default
        guard let home = ProcessInfo.processInfo.environment["SMOKE_ROOT"],
              URL(fileURLWithPath: home).lastPathComponent.hasPrefix("studio-test."),
              files.homeDirectoryForCurrentUser.standardizedFileURL.path == home,
              ProcessInfo.processInfo.environment["MODELSELL_CONFIG_DIR"] == home + "/.config/modelsell",
              let base = ProcessInfo.processInfo.environment["STUDIO_FIXTURE"],
              base.hasPrefix("http://127.0.0.1:")
        else { fatalError("Smoke test requires its private home directory and loopback server") }
        let studio = Studio()
        let out = URL(fileURLWithPath: CommandLine.arguments[1])
        let window = NSWindow(contentRect: NSRect(x:0,y:0,width:1024,height:688),styleMask:[.borderless],backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named:.darkAqua)
        window.setFrameOrigin(NSPoint(x:-18000,y:-18000))
        window.orderFrontRegardless()
        func capture<V:View>(_ view: V,_ name: String,_ width: CGFloat = 1024,_ height: CGFloat = 688, seconds: Double = 0.65, scheme: ColorScheme = .dark, subject: Studio? = nil) async throws {
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            let host = NSHostingView(rootView: view.environmentObject(subject ?? studio)
                .frame(width:width,height:height).background(Color.baseInk)
                .environment(\.colorScheme, scheme).preferredColorScheme(scheme))
            window.setContentSize(NSSize(width:width,height:height))
            window.contentView = host
            try await Task.sleep(for:.seconds(seconds))
            host.layoutSubtreeIfNeeded()
            let rect = host.bounds
            precondition(window.attachedSheet == nil && rect.size == CGSize(width: width, height: height))
            guard let bitmap = host.bitmapImageRepForCachingDisplay(in:rect) else { fatalError("No native backing store") }
            host.cacheDisplay(in:rect,to:bitmap)
            let png = bitmap.representation(using:.png, properties:[:])!
            try png.write(to: out.appendingPathComponent(name + ".png"))
        }

        func snap(_ name:String) throws {
            let host = window.contentView!
            let bitmap = host.bitmapImageRepForCachingDisplay(in:host.bounds)!
            host.cacheDisplay(in:host.bounds,to:bitmap)
            try bitmap.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent(name+".png"))
        }

        // Send mouse events only to this test's own offscreen SwiftUI window.
        func localClick(_ x: CGFloat, _ y: CGFloat) async throws {
            precondition(window.attachedSheet == nil)
            let receiver = window
            let point = NSPoint(x:x, y:receiver.contentView!.bounds.height - y)
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                let event = NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:receiver.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1)!
                receiver.sendEvent(event)
                try await Task.sleep(for:.milliseconds(60))
            }
        }

        // Exercise the actual Process bridge with a fake installer under the private home.
        // No real package manager or client is ever started by the test.
        let stub = URL(fileURLWithPath: home + "/brew-fixture")
        let script = """
        #!/bin/sh
        set -eu
        test "$PWD" = "$HOME"
        test -z "${MODELSELL_CONFIG_DIR:-}"
        test "$HOMEBREW_NO_AUTO_UPDATE" = "1"
        case "$*" in
          "install --cask codex") name=codex ;;
          "install --cask claude-code") name=claude ;;
          "install --formula opencode") name=opencode ;;
          *) exit 27 ;;
        esac
        cp /usr/bin/false "$HOME/.local/bin/$name"
        """
        try script.write(to: stub, atomically: true, encoding: .utf8)
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stub.path)
        precondition(AgentPackage.catalog.count == 11)
        for pkg in AgentPackage.catalog.values { precondition(pkg.url.scheme == "https") }
        for id in ["codex", "claude", "opencode"] { try await AgentPackage.catalog[id]!.run(using: stub) }
        for id in ["workbuddy", "droid"] {
            do {
                try await AgentPackage.catalog[id]!.run(using: stub)
                fatalError("Manual or failed install reported success")
            } catch is StudioFailure { }
        }
        await studio.refresh()
        precondition(studio.failure == nil && !studio.configured && studio.clients.count == 11)
        let guideIDs = try await CLI.run(["agent"])["clients"].array.map { $0["slug"].text }
        precondition(guideIDs.count == 72 && Set(guideIDs).isSuperset(of: studio.clients.map(\.id)))
        for id in ["modelsell"] + guideIDs {
            guard let icon = BrandImages.image(id), icon.isValid, BrandImages.menuIcon(id)?.size.width == 17,
                  let pixels = icon.cgImage(forProposedRect: nil, context: nil, hints: nil),
                  min(pixels.width, pixels.height) >= 64 else { fatalError("Missing or invalid artwork for \(id)") }
        }
        precondition(BrandImages.image("../modelsell") == nil && BrandImages.statusIcon.isTemplate)
        print("PASS all \(guideIDs.count) CLI guide marks, ModelSell logo and menu bar template")
        let codex = studio.installed.first { $0.target == "codex" }!
        let doctor = try await CLI.run(["doctor","--offline"], profile: "default")
        let mcpReport = doctor["mcp"]
        precondition(mcpReport["local_handshake"].bool && mcpReport["tool_count"].text == "8" && mcpReport["full_tool_count"].text == "12")
        // The MCP page must work before login and without starting any external Agent.
        if CommandLine.arguments.contains("--click-through") {
            studio.select(.mcp)
            let path = home + "/.codex/config.toml"
            let original = "# preserve me\nmodel = \"local\"\n[mcp_servers.other]\ncommand = \"other\"\n"
            try files.createDirectory(atPath: home + "/.codex", withIntermediateDirectories: true)
            try original.write(toFile: path, atomically: true, encoding: .utf8)
            await studio.detect()
            try await capture(StudioWindow(), "mcp-light", scheme: .light)
            try await capture(StudioWindow(), "mcp")
            try await localClick(929, 253)
            try await Task.sleep(for: .milliseconds(500))
            try snap("mcp-preview")
            let before = try String(contentsOfFile: path, encoding: .utf8)
            precondition(before == original && window.attachedSheet == nil)
            try await localClick(932, 627)
            try await Task.sleep(for: .milliseconds(850))
            try snap("mcp-installed")
            let added = try String(contentsOfFile: path, encoding: .utf8)
            guard let reg = studio.clients.first(where: { $0.target == "codex" })?.registration,
                  reg["status"].text == "registered", reg["read_only"].bool, reg["bundled"].bool,
                  reg["profile"].text == "default", reg["removable"].bool, added.contains(CLI.executable.path),
                  added.contains(original), !studio.lastChangeID.isEmpty, studio.canNavigate else {
                throw StudioFailure("MCP installation or registration refresh failed")
            }
            let installID = studio.lastChangeID
            try await localClick(930, 285)
            try await Task.sleep(for: .milliseconds(450))
            try snap("mcp-remove")
            let priorToRemoval = try String(contentsOfFile: path, encoding: .utf8)
            precondition(priorToRemoval == added && window.attachedSheet == nil)
            try await localClick(932, 627)
            try await Task.sleep(for: .milliseconds(850))
            try snap("mcp-removed")
            let removed = try String(contentsOfFile: path, encoding: .utf8)
            guard studio.clients.first(where: { $0.target == "codex" })?.registration["status"].text == "missing",
                  removed.contains(original), !removed.contains(CLI.executable.path), studio.lastChangeID != installID,
                  !studio.lastChangeID.isEmpty, studio.canNavigate else { throw StudioFailure("MCP removal failed") }
            _ = try await CLI.run(["undo", studio.lastChangeID])
            let restored = try String(contentsOfFile: path, encoding: .utf8)
            precondition(restored == added)
            _ = try await CLI.run(["undo", installID])
            let reverted = try String(contentsOfFile: path, encoding: .utf8)
            precondition(reverted == original)
            try files.removeItem(atPath: path)
            window.contentView = nil
            await studio.didUndo(studio.lastChangeID)
            studio.select(.home)
            print("PASS native MCP install, status refresh, targeted delete and exact undo with no login")
        }
        func sample(_ account: String, installed: Set<String>) async -> Studio {
            let clients = studio.clients.map { Client(item: $0.item, installed: installed.contains($0.target)) }
            let instance = Studio(discover: { _ in AgentScan(clients: clients, report: doctor) })
            await instance.loadAccounts(select: account)
            await instance.detect()
            precondition(instance.installed.count == installed.count)
            return instance
        }
        var directURLs = [URL]()
        let direct = BrowserAuthorization(loopback: base) { directURLs.append($0); return true }
        UserDefaults.standard.set("https://example.org", forKey: "newAccountURL")
        defer { UserDefaults.standard.removeObject(forKey: "newAccountURL") }
        let available = studio.clients.map { Client(item: $0.item, installed: false) }
        let fresh = Studio(browserLogin: direct, discover: { _ in AgentScan(clients: available, report: doctor) })
        await fresh.detect()
        await fresh.loadAccounts(select: "default")
        let routes = fresh.nodes
        precondition(routes.map(\.url) == ["https://api.modelsell.cc", "https://api-cn2.modelsell.cc",
            "https://api-hk.modelsell.cc", "https://api.modelsp.com", "https://api.lovtokens.com"])
        let metrics: [Int?] = [205, 64, 35, nil, 180]
        let samples: [[String: Any]] = routes.enumerated().map { index, node in
            let latency = metrics[index]
            return ["url": node.url, "reachable": latency != nil, "latency_ms": latency as Any,
                    "attempts": 3, "succeeded": latency == nil ? 0 : index == 2 ? 2 : 3,
                    "error": [2, 3].contains(index) ? "超时" : ""]
        }
        let measured = JSON(["nodes": samples])
        let report = try NetworkReport(measured, nodes: routes)
        precondition(report.fastest == routes[1].url && report.samples[routes[3].url]?.label == "超时")
        // The standard smoke suite stays offline. Opt in to exercising the
        // packaged helper and real gateways without any login or API key.
        if CommandLine.arguments.contains("--live-network") {
            let reply = try await CLI.run(["network", "test"], timeout: 22)
            let live = try NetworkReport(reply, nodes: routes)
            let passed = live.samples.values.reduce(0) { $0 + $1.succeeded }
            let attempts = live.samples.values.reduce(0) { $0 + $1.attempts }
            print("LIVE anonymous HTTPS probes: \(passed)/\(attempts)")
            if CommandLine.arguments.contains("--click-through") {
                try await capture(NetworkPanel(probe: { reply }), "network-light", 972, 574, scheme: .light, subject: fresh)
                try await localClick(676, 533)
                try await Task.sleep(for: .milliseconds(250))
                try snap("network-live")
            }
        }
        var probes = 0
        try await capture(NetworkPanel(probe: { probes += 1; return measured }), "network", 972, 574, subject: fresh)
        precondition(probes == 0 && fresh.currentNode?.url == routes[0].url)
        if CommandLine.arguments.contains("--click-through") {
            try await localClick(676, 533)
            try await Task.sleep(for: .milliseconds(250))
            try snap("network-results")
            precondition(probes == 1 && fresh.currentNode?.url == routes[0].url)
            try await localClick(140, 210)
            try await localClick(863, 533)
        } else {
            try await fresh.useNode(routes[1], for: fresh.account!)
        }
        precondition(!fresh.configured && fresh.currentNode == routes[1])
        let newSession = Studio()
        await newSession.loadAccounts()
        precondition(newSession.currentNode == routes[1])
        let chosenTarget = try newSession.browserTarget(name: "default", replacing: nil, base: newSession.preferredNode.url)
        precondition(chosenTarget.node == routes[1])
        do {
            _ = try fresh.browserTarget(name: "default", replacing: nil, base: "https://example.org")
            fatalError("Web credentials must remain on official routes")
        } catch is StudioFailure { }
        print("PASS offline node list, local test, no automatic switch, explicit choice retained and website key pinned")
        // Simulate the CLI's committed result in this test's private home.
        // Only the offline node picker sees this profile. Never open the dashboard
        // or confirm an actual switch with the synthetic credentials.
        do {
            let folder = URL(fileURLWithPath: home + "/.config/modelsell/profiles/route-test")
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            defer { try? files.removeItem(at: folder) }
            func saveRoute(_ node: ServiceNode) throws {
                let data = try JSONSerialization.data(withJSONObject: ["apiKey": "fake-route-only", "baseUrl": node.url])
                try data.write(to: folder.appendingPathComponent("credentials.json"), options: .atomic)
            }
            var scans = 0
            let sync = Studio(discover: { profile in
                precondition(profile == "route-test")
                scans += 1
                return AgentScan(clients: [], report: doctor)
            })
            try saveRoute(routes[0])
            await sync.loadAccounts(select: "route-test")
            let renewing = sync.account!
            _ = try sync.browserTarget(name: renewing.id, replacing: renewing, base: renewing.base)
            do {
                _ = try sync.browserTarget(name: renewing.id, replacing: renewing, base: routes[1].url)
                fatalError("Updating a browser login bypassed Agent synchronization")
            } catch is StudioFailure {}
            if CommandLine.arguments.contains("--click-through") {
                sync.select(.network)
                try await capture(NetworkPanel(probe: { measured }), "network-account", 972, 574, subject: sync)
                try await localClick(140, 210)
                try await localClick(863, 533)
                try snap("network-confirm")
                precondition(sync.currentNode == routes[0] && sync.canNavigate && window.attachedSheet == nil)
                try await localClick(863, 533) // Cancel in place.
                precondition(sync.currentNode == routes[0] && sync.canNavigate && window.attachedSheet == nil)
                window.contentView = nil
                print("PASS inline node confirmation and cancellation without switching")
            }
            let oldID = UUID().uuidString.lowercased()
            sync.announce("上次配置", changeID: oldID)
            try await sync.useNode(routes[0], for: sync.account!)
            precondition(sync.notice == nil && sync.lastChangeID == oldID && scans == 0)
            func simulateSwitch(to node: ServiceNode, agents: [String], changeID: String? = nil) async throws {
                let original = sync.account!
                let dashboard = sync.dashboardID
                var result: [String: Any] = ["profile": original.id, "previous_base_url": original.base,
                    "base_url": node.url, "changed": true, "authenticated": true, "updated_agents": agents]
                result["change_id"] = changeID
                try saveRoute(node)
                try await sync.finishNodeChange(JSON(result), from: original, to: node)
                precondition(sync.currentNode == node && sync.dashboardID != dashboard)
            }
            try await simulateSwitch(to: routes[1], agents: [])
            precondition(sync.notice?.text == "已切换到\(routes[1].name)" && sync.notice?.changeID == nil)
            precondition(sync.lastChangeID == oldID && scans == 1)
            let undoID = UUID().uuidString.lowercased()
            try await simulateSwitch(to: routes[2], agents: ["codex", "claude"], changeID: undoID)
            precondition(sync.notice?.text.contains("已同步 2 个 Agent") == true && scans == 2)
            precondition(sync.notice?.changeID == undoID && Studio().lastChangeID == undoID)
            let dashboard = sync.dashboardID
            try saveRoute(routes[1])
            await sync.didUndo(undoID)
            precondition(sync.currentNode == routes[1] && sync.dashboardID != dashboard && scans == 3)
            precondition(sync.notice?.changeID == nil && Studio().lastChangeID.isEmpty)
            await sync.loadAccounts(select: "default")
            precondition(sync.notice == nil)
            print("PASS simulated route sync, scoped undo, profile, agent and dashboard refresh")
        }
        try await capture(StudioWindow(), "first-run-light", scheme: .light, subject: fresh)
        try await capture(StudioWindow(), "first-run", subject: fresh)
        precondition(directURLs.isEmpty)
        if CommandLine.arguments.contains("--click-through") {
            for (index, tab) in StudioTab.allCases.enumerated() {
                try await localClick(336 + CGFloat(index) * 88, 37)
                try await Task.sleep(for: .milliseconds(260))
                guard fresh.tab == tab && !fresh.inUtility && window.attachedSheet == nil
                        && window.contentView?.bounds.size == StudioWindow.size else {
                    throw StudioFailure("Navigation did not open a fixed inline page for " + tab.rawValue)
                }
                try snap(["welcome", "usage-welcome", "available", "mcp-setup", "nodes"][index])
            }
            fresh.navigationLocked = true
            try await localClick(336, 37)
            precondition(fresh.tab == .network)
            fresh.navigationLocked = false
            try await Task.sleep(for: .milliseconds(150))
            try await localClick(336, 37)
            try await Task.sleep(for: .milliseconds(260))
            precondition(fresh.tab == .home && fresh.canNavigate)
            print("PASS all five navigation tabs, fixed content size, no secondary windows and navigation lock")
            try await localClick(115, 367)
        } else {
            fresh.show(.websiteLogin)
        }
        guard directURLs.count == 1 && directURLs[0].path == "/sign-in" && direct.step == .waiting else {
            throw StudioFailure("Homepage login did not open, \(directURLs.count) launches, step \(direct.step), \(fresh.failure ?? "")")
        }
        try await Task.sleep(for: .milliseconds(250))
        try snap("website-login")
        fresh.closePanel()
        try await Task.sleep(for: .milliseconds(550))
        precondition(fresh.tab == .home && direct.step == .ready && !fresh.inUtility)
        try await fresh.useNode(routes[0], for: fresh.account!)
        print("PASS first-run website login opens immediately on click")
        fresh.show(.apiKey)
        try await capture(StudioWindow(), "login", subject: fresh)
        fresh.closePanel()
        print("PASS installer argument boundaries, failed install, offline scan and MCP handshake")

        studio.show(.editor(.model(codex)))
        guard case .accounts = studio.panel else { fatalError("Must authenticate before choosing a model") }
        studio.closePanel()
        precondition(studio.panel == nil)
        // Exercise the system-browser handoff without opening a live browser or
        // touching a real account. The server verifies the independent S256 proof.
        var opened = [URL]()
        let browser = BrowserAuthorization(loopback: base) { opened.append($0); return true }
        let browserTarget = try LoginTarget(name: "browser", replacing: nil, accounts: studio.accounts)
        func awaitBrowser(_ step: BrowserAuthorization.Step) async throws {
            for _ in 0..<120 {
                if browser.step == step { return }
                try await Task.sleep(for: .milliseconds(70))
            }
            throw StudioFailure("Web login stalled: \(browser.step), expected \(step)")
        }
        func browserReturn(_ n: Int, _ result: String, issuer: String? = nil) -> URL {
            let login = URLComponents(url: opened[n], resolvingAgainstBaseURL: false)!
            precondition(login.path == "/sign-in" && login.queryItems?.count == 1)
            let next = login.queryItems!.first { $0.name == "redirect" }!.value!
            precondition(next.hasPrefix("/api/integrations/desktop/authorize?"))
            let state = URLComponents(string: next)!.queryItems!.first { $0.name == "state" }!.value!
            return URL(string: "com.modelsell.cli.mac://auth/callback?iss=\(issuer ?? base)&state=\(state)&\(result)")!
        }
        browser.start(browserTarget)
        precondition(browser.step == .waiting)
        precondition(opened.count == 1 && !opened[0].absoluteString.contains("verifier"))
        browser.receive(browserReturn(0, "error=access_denied"))
        precondition(browser.step == .cancelled)
        browser.start(browserTarget)
        precondition(browser.step == .waiting)
        browser.reset()
        let success = "code=" + String(repeating: "C", count: 43)
        browser.receive(browserReturn(1, success))
        precondition(browser.step == .ready)
        browser.start(browserTarget)
        precondition(browser.step == .waiting)
        precondition(opened.count == 3 && Set(opened).count == 3)
        try await capture(BrowserSignIn(browser: browser, name: .constant("browser"), base: .constant(ServiceNode.standard.url), replacing: nil,
                                        manual: {}, back: {}), "browser-waiting", 972, 574)
        // Simulate the browser visiting the exact sign-in URL supplied by the app.
        // The fixture rejects all app-side authorization probes and key creation.
        let (_, page) = try await URLSession.shared.data(from: opened[2])
        precondition((page as? HTTPURLResponse)?.statusCode == 200)
        let valid = browserReturn(2, success)
        for invalid in [browserReturn(0, success), browserReturn(2, success, issuer: "https://example.org"),
                        browserReturn(2, success + "&state=other"), browserReturn(2, "code=bad"),
                        URL(string: valid.absoluteString.replacingOccurrences(of: "auth/callback", with: "auth/wrong"))!,
                        URL(string: valid.absoluteString + "#fragment")!] {
            browser.receive(invalid)
            precondition(browser.step == .waiting)
        }
        // If another process filled the requested profile, do not overwrite it.
        let key = "fake-key-local-only"
        try await browserTarget.save(key, base: base)
        browser.receive(valid)
        browser.receive(valid)
        try await awaitBrowser(.retrySave)
        let browserFile = home + "/.config/modelsell/profiles/browser/credentials.json"
        let preserved = try String(contentsOfFile: browserFile, encoding: .utf8)
        precondition(preserved.contains(key))
        _ = try await CLI.run(["profile", "remove", "browser"])
        browser.retrySave()
        try await awaitBrowser(.done)
        try await Task.sleep(for: .milliseconds(350))
        precondition(browser.connected == "browser" && studio.account?.id == "browser" && studio.configured)
        let credentials = try String(contentsOfFile: browserFile, encoding:.utf8)
        let attributes = try files.attributesOfItem(atPath: browserFile)
        precondition(credentials.contains("sk-" + String(repeating: "B", count: 48)))
        precondition(attributes[.posixPermissions] as? Int == 0o600)
        browser.receive(valid)
        precondition(browser.step == .done)
        _ = try await CLI.run(["profile", "remove", "browser"])
        await studio.loadAccounts(select:"default")
        print("PASS browser issuer/state/PKCE, cancel, denial, replay, save retry and selected profile")
        let target = try LoginTarget(name: " Work ", replacing: nil, accounts: studio.accounts)
        precondition(target.profile == "work")
        for reserved in ["CON", "prn", "NUL", "Aux", "COM0", "LPT9"] {
            do {
                _ = try LoginTarget(name: reserved, replacing: nil, accounts: [])
                fatalError("A reserved CLI profile was accepted for browser login")
            } catch is StudioFailure {}
        }
        let existing = Account(id: "work", base: base, configured: true)
        do {
            _ = try LoginTarget(name: "WORK", replacing: nil, accounts: [existing])
            fatalError("Existing login accepted as new")
        } catch is StudioFailure {}
        studio.show(.editor(.model(codex)))
        try await target.save(key, base: base)
        let renewal = try LoginTarget(name: "work", replacing: existing, accounts: [existing])
        do {
            try await renewal.save(key, base: base + "/wrong-route")
            fatalError("Updating an API key bypassed Agent synchronization")
        } catch let failure as StudioFailure {
            precondition(failure.localizedDescription.contains("节点"))
        }
        try await renewal.save(key, base: base)
        await studio.loadAccounts(select:"work")
        studio.closePanel()
        guard case .editor(.model(let resumed)) = studio.panel, resumed.id == codex.id else { fatalError("Login lost selected Agent") }
        studio.closePanel()
        let current = try await CLI.run(["profile","current"])
        let previous = studio.account!
        precondition(studio.configured && studio.currentNode == nil)
        do {
            try await studio.useNode(routes[0], for: previous)
            fatalError("A custom login must never be sent to an official node")
        } catch is StudioFailure { }
        precondition(studio.account == previous)
        precondition(current["effective"].text == "default" && studio.configured && studio.account?.base == base)
        if CommandLine.arguments.contains("--click-through") {
            await fresh.loadAccounts(select: "default")
            precondition(!fresh.configured && fresh.accounts.contains(existing))
            fresh.show(.apiKey)
            try await capture(StudioWindow(), "manual-with-other-account", subject: fresh)
            try await localClick(555, 627)
            precondition(direct.step == .waiting && directURLs.count == 2)
            try snap("browser-with-other-account")
            // Returning to API key entry requires the browser flow to be mounted.
            try await localClick(555, 627)
            precondition(direct.step == .ready && fresh.inUtility)
            fresh.closePanel()
            print("PASS manual-to-browser handoff while a different account is signed in")
        }
        let catalog = try await CLI.run(["models", "--compact"], profile:"work")
        let matches = catalog["models"].array.filter { AgentModelPicker.compatible($0,target:"codex") }.map { $0["id"].text }
        precondition(Set(matches) == ["gpt-5.5","gpt-5.4","gpt-5.4-mini"])
        for client in studio.clients {
            let check = try await CLI.run(["configure", "--target", client.target, "--use-login", "--base-url", base, "--dry-run"], profile: "work")
            let id = check["models"][client.target].text
            precondition(check["dry_run"].bool && !check["changed"].bool && !check.pretty.contains(key))
            precondition(check["checks"][client.target]["compatible"].bool)
            precondition(catalog["models"].array.contains { $0["id"].text == id && AgentModelPicker.compatible($0, target:client.target) })
        }
        print("PASS authorized automatic preview for all 11 targets")
        let args = ["configure", "--target", "codex", "--use-login", "--base-url", base]
        let preview = try await CLI.run(args + ["--dry-run"], profile:"work")
        let file = home + "/.codex/config.toml"
        precondition(preview["dry_run"].bool && preview["would_change"].bool && !preview["changed"].bool)
        precondition(!files.fileExists(atPath:file) && preview["models"]["codex"].text == "gpt-5.5")
        precondition(preview["checks"]["codex"]["compatible"].bool && preview["base_url"].text == base)
        for id in ["gpt-image-1.5","gpt-4.1","gpt-5.3-codex","gpt-5.5-pro"] {
            do {
                _ = try await CLI.run(args + ["--model", id, "--dry-run"], profile:"work")
                fatalError("Unauthorized or incompatible model accepted")
            } catch is StudioFailure { }
        }
        let change = try await CLI.run(args + ["--model", preview["models"]["codex"].text], profile:"work")
        precondition(change["changed"].bool && !change.pretty.contains(key))
        let configured = try String(contentsOfFile:file, encoding:.utf8)
        precondition(configured.contains("gpt-5.5") && !configured.contains(key))
        await studio.detect()
        let installed = studio.installed.first { $0.target == "codex" }!
        precondition(installed.model == "gpt-5.5")
        print("PASS profile isolation, login resumption, filtered catalog, dry run and pinned model")
        let homeView = await sample("work", installed: ["codex","claude"])
        try await capture(StudioWindow(), "agents-light", scheme:.light, subject: homeView)
        try await capture(StudioWindow(), "agents", subject: homeView)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
            precondition(!window.isOpaque && window.backgroundColor.alphaComponent == 0)
        }
        if CommandLine.arguments.contains("--click-through") {
            try await localClick(495, 268)
            guard case .usage(let model) = homeView.panel, model == "gpt-5.5" else {
                throw StudioFailure("Model legend did not open the matching log filter")
            }
            try await Task.sleep(for: .milliseconds(650))
            try snap("filtered-logs")
            try await localClick(336, 37)
            try await localClick(945, 531)
            guard case .library = homeView.panel else { throw StudioFailure("Add Agent did not open") }
            try await Task.sleep(for: .milliseconds(350))
            try snap("library")
            try await localClick(143, 394)
            guard case .install = homeView.panel, homeView.tab == .agents, window.attachedSheet == nil else {
                throw StudioFailure("Library did not show inline installation")
            }
            try snap("inline-install")
            homeView.select(.home)
            print("PASS model legend to log filter and Agent library to inline installer")
        }
        homeView.select(.agents)
        try await capture(StudioWindow(), "agent-workspace", subject: homeView)
        if CommandLine.arguments.contains("--click-through") {
            try await localClick(120, 640)
            guard case .guides = homeView.panel else { fatalError("Agent guide list did not open") }
            try await Task.sleep(for: .milliseconds(350))
            try await localClick(120, 300)
            guard case .editor(.guide) = homeView.panel else { fatalError("Guide details missing") }
            try await localClick(120, 640)
            precondition(homeView.tab == .agents && homeView.panel == nil && window.attachedSheet == nil)
            try await localClick(600, 37)
            precondition(homeView.tab == .mcp)
            print("PASS Agent guide list, embedded detail, return and MCP tab")
        }
        homeView.select(.mcp)
        try await capture(StudioWindow(), "mcp-account", subject: homeView)
        if CommandLine.arguments.contains("--click-through") {
            studio.select(.mcp)
            try await capture(StudioWindow(), "mcp-before-full")
            try await localClick(930, 388)
            try await Task.sleep(for: .milliseconds(400))
            try await localClick(669, 378)
            try await Task.sleep(for: .milliseconds(450))
            try snap("mcp-full-preview")
            precondition(!files.fileExists(atPath: home + "/.claude.json"))
            try await localClick(932, 627)
            try await Task.sleep(for: .milliseconds(850))
            try snap("mcp-full-installed")
            let entry = studio.clients.first { $0.target == "claude" }!.registration
            guard entry["status"].text == "registered", entry["scope"].text == "user",
                  !entry["read_only"].bool, entry["bundled"].bool, entry["profile"].text == "work" else {
                throw StudioFailure("Full MCP permissions or user-level binding was lost")
            }
            let uuid = studio.lastChangeID
            try await localClick(930, 410)
            try await Task.sleep(for: .milliseconds(400))
            try await localClick(550, 627)
            precondition(studio.lastChangeID == uuid && files.fileExists(atPath: home + "/.claude.json"))
            _ = try await CLI.run(["undo", uuid])
            await studio.didUndo(uuid)
            precondition(!files.fileExists(atPath: home + "/.claude.json"))
            studio.select(.home)
            print("PASS full MCP permission selection, user profile binding and removal cancellation")
        }
        homeView.show(.guides)
        try await capture(StudioWindow(), "guides", seconds: 0.95, subject: homeView)
        homeView.show(.editor(.diagnostics))
        try await capture(StudioWindow(), "diagnostics", subject: homeView)
        homeView.closePanel()
        guard case .guides = homeView.panel else { fatalError("Utility lost its original page") }
        homeView.select(.home)
        homeView.show(.accounts)
        try await capture(StudioWindow(), "accounts", subject: homeView)
        if CommandLine.arguments.contains("--click-through") {
            precondition(homeView.accounts.filter(\.configured).map(\.id) == ["work"])
            for expected in ["work", "default"] {
                try await localClick(550, 300)
                for _ in 0..<60 {
                    if homeView.active == expected && homeView.canNavigate { break }
                    try await Task.sleep(for: .milliseconds(60))
                }
                precondition(homeView.active == expected && homeView.canNavigate && homeView.profile == "work")
            }
            print("PASS restoring the CLI default with a single named login")
            try await localClick(525, 445)
            try snap("remove-confirm")
            precondition(window.attachedSheet == nil && homeView.configured && homeView.inUtility)
            try await localClick(487, 359) // Cancel without modifying the local login.
            precondition(homeView.configured && homeView.canNavigate && homeView.profile == "work")
            print("PASS inline account confirmation with login preserved")
        }
        homeView.closePanel()
        homeView.show(.editor(.model(installed)))
        try await capture(StudioWindow(), "agent-models", seconds: 0.95, subject: homeView)
        homeView.select(.home)
        let one = await sample("work", installed: ["codex"])
        try await capture(StudioWindow(), "single", subject: one)
        try await capture(StudioWindow(), "many-agents")
        let usage = try await CLI.run(["usage","--recent","--by-model"], profile:"work")
        let summary = usage["totals"]
        precondition(summary["net_quota"].text == "199000" && summary["charges"].text == "200")
        precondition(summary["entries"].text == "205" && summary["errors"].text == "3" && summary["refunds"].text == "2")
        precondition(summary["input_tokens"].text == "818000" && summary["completion_tokens"].text == "128000")
        let chart = ModelBreakdown(usage)!
        precondition(chart.count == 3 && chart.shares.map(\.amount) == [108640,60000,31360])
        precondition(chart.shares.map(\.percentage) == ["54%", "30%","16%"])
        let many = JSON(["totals":["consumed_quota":21], "by_model":(1...6).map { ["model":"m\($0)","consumed_quota":$0] }])
        let grouped = ModelBreakdown(many)!
        precondition(grouped.shares.map(\.amount) == [6,5,4,6] && grouped.shares.last?.model == nil)
        precondition(ModelBreakdown(JSON(["totals":["consumed_quota":42],"by_model":[["model":"missing"]]])) == nil)
        precondition(UsageDashboard.windowLabel(JSON(["totals":["entries":1000],"window":["possibly_truncated":true]])).contains("可能不完整"))
        print("PASS dashboard totals, model shares, grouping and incomplete windows")
        for id in ["empty","partial","denied"] {
            _ = try await CLI.run(["profile","add",id,"--base-url",base,"--key-stdin"], input:"fake-key-"+id)
        }
        let originalID = homeView.dashboardID
        await homeView.loadAccounts(refreshUsage:false)
        precondition(homeView.dashboardID == originalID)
        let empty = await sample("empty",installed:[])
        try await capture(StudioWindow(), "empty", subject: empty)
        let emptyReport = try await CLI.run(["usage","--recent","--by-model"],profile:"empty")
        precondition(emptyReport["totals"]["entries"].text == "0" && ModelBreakdown(emptyReport) == nil)
        homeView.switchTo("partial")
        precondition(homeView.dashboardID != originalID)
        try await capture(StudioWindow(), "partial", subject: homeView)
        homeView.switchTo("denied")
        try await Task.sleep(for:.seconds(0.7))
        try snap("denied")
        homeView.switchTo("work")
        try await Task.sleep(for:.seconds(0.7))
        try snap("switched")
        studio.show(.usage(model: "gpt-5.5"))
        try await capture(StudioWindow(), "model-usage")
        studio.select(.home)
        print("PASS first run, zero/one/two/many agents, scoped reload, partial failures and usage drill-down")
        let priorID = studio.lastChangeID
        studio.show(.editor(.model(installed)))
        try await capture(StudioWindow(), "models", seconds: 0.85)
        if CommandLine.arguments.contains("--click-through") {
            try await localClick(423, 342)
            try snap("picked")
            try await localClick(929,625)
            try await Task.sleep(for:.seconds(1.0))
            try snap("preview")
            let beforeConfirmation = try String(contentsOfFile:file, encoding:.utf8)
            precondition(studio.lastChangeID == priorID && beforeConfirmation == configured)
            try await localClick(929,625)
            try await Task.sleep(for:.seconds(0.8))
            try snap("applied")
            let afterConfirmation = try String(contentsOfFile:file, encoding:.utf8)
            let activeChange = studio.lastChangeID
            precondition(!activeChange.isEmpty && activeChange != priorID && afterConfirmation.contains("gpt-5.4"))
            try await localClick(929,625)
            try await Task.sleep(for:.seconds(0.8))
            try snap("undo")
            precondition(studio.lastChangeID == activeChange)
            try await localClick(929,625)
            try await Task.sleep(for:.seconds(0.8))
            try snap("restored")
            let afterRestore = try String(contentsOfFile:file, encoding:.utf8)
            precondition(studio.lastChangeID.isEmpty && studio.notice?.text == "已撤销配置")
            precondition(configured == afterRestore)
            print("PASS native click-through model selection, preview, confirmation and exact restoration")
        }
        if let client = studio.clients.first(where: { !$0.installed && $0.package?.manager == "brew" }) {
            studio.show(.install(client))
            try await capture(StudioWindow(), "install")
        }
        studio.select(.home)
        _ = try await CLI.run(["profile","add","default","--base-url",base,"--key-stdin"], input:key)
        await studio.loadAccounts()
        studio.switchTo("default")
        precondition(studio.configured && studio.profile == "default")
        studio.switchTo("work")
        let restarted = Studio()
        await restarted.loadAccounts()
        precondition(restarted.profile == "work" && restarted.active == "default")
        studio.select(.usage)
        try await capture(StudioWindow(), "usage", seconds: 0.9)
        studio.select(.home)
        func undo(_ result: JSON) async throws {
            guard let uuid = result["change_id"].string else { fatalError("No undo ID") }
            let review = try await CLI.run(["undo",uuid,"--dry-run"])
            precondition(review["dry_run"].bool)
            let restored = try await CLI.run(["undo",uuid])
            precondition(restored["changed"].bool)
        }
        let selected = args + ["--model","gpt-5.4-mini"]
        let plan = try await CLI.run(selected + ["--dry-run"], profile:"work")
        precondition(plan["models"]["codex"].text == "gpt-5.4-mini")
        let switchResult = try await CLI.run(selected, profile:"work")
        await studio.detect()
        precondition(studio.installed.first { $0.target == "codex" }?.model == "gpt-5.4-mini")
        try await undo(switchResult)
        let restored = try String(contentsOfFile:file, encoding:.utf8)
        precondition(restored == configured)
        try await undo(change)
        precondition(!files.fileExists(atPath:file))
        let setup = ["agent","workbuddy","--install","--read-only"]
        let registration = try await CLI.run(setup + ["--dry-run"], profile:"work")
        precondition(registration["dry_run"].bool && registration["would_change"].bool && !registration["changed"].bool)
        let mcp = try await CLI.run(setup, profile:"work")
        try await undo(mcp)
        print("PASS model switch, exact undo, read-only MCP registration/undo, usage and native views")
        window.orderOut(nil)
    }
}
