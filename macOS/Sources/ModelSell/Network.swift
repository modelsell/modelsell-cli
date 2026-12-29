import SwiftUI

/// Credential destinations only come from the bundled CLI's offline list.
/// Neither saved preferences nor anonymous test results introduce a new host.
struct ServiceNode: Identifiable, Hashable {
    let url: String
    let name: String
    let detail: String
    let isDefault: Bool
    var id: String { url }
    static let standard = ServiceNode(url: "https://api.modelsell.cc", name: "美西节点", detail: "", isDefault: true)

    private init(url: String, name: String, detail: String, isDefault: Bool) {
        self.url = url
        self.name = name
        self.detail = detail
        self.isDefault = isDefault
    }

    static func load() async throws -> [ServiceNode] {
        let rows = try await CLI.run(["network", "list"])["nodes"].array
        let nodes = rows.map {
            ServiceNode(url: $0["url"].text, name: $0["route"].text, detail: $0["description"].text, isDefault: $0["is_default"].bool)
        }
        guard nodes.filter(\.isDefault).count == 1, Set(nodes.map(\.url)).count == nodes.count,
              nodes.allSatisfy({ node in
                  guard let url = URL(string: node.url), let host = url.host else { return false }
                  return !node.name.isEmpty && node.url == "https://" + host
              }) else { throw StudioFailure("无法读取内置接口列表，请检查应用是否完整。") }
        return nodes
    }
}

struct NetworkReport {
    struct Sample {
        let ms: Int?
        let succeeded: Int
        let attempts: Int
        let error: String
        var stable: Bool { ms != nil && succeeded == attempts }
        var label: String {
            guard let ms else { return error.isEmpty ? "未连通" : error }
            return stable ? "\(ms) ms" : "\(succeeded)/\(attempts) · \(ms) ms"
        }
        var tip: String { "\(attempts) 次测试中 \(succeeded) 次成功" + (error.isEmpty ? "" : " · " + error) }
    }

    let samples: [String: Sample]
    let fastest: String?

    init(_ result: JSON, nodes: [ServiceNode]) throws {
        var values = [String: Sample]()
        for row in result["nodes"].array {
            let url = row["url"].text
            guard nodes.contains(where: { $0.url == url }), values[url] == nil,
                  let attempts = Int(row["attempts"].text), attempts > 0,
                  let count = Int(row["succeeded"].text), (0...attempts).contains(count) else { continue }
            let ms = Int(row["latency_ms"].text)
            guard row["reachable"].bool == (count > 0), (ms != nil) == (count > 0), (ms ?? 0) >= 0 else { continue }
            values[url] = Sample(ms: ms, succeeded: count, attempts: attempts, error: row["error"].text)
        }
        guard !nodes.isEmpty, values.count == nodes.count else { throw StudioFailure("测速结果不完整，请重试。") }
        samples = values
        let stable = nodes.filter { values[$0.url]?.stable == true }
        fastest = stable.min { (values[$0.url]?.ms ?? .max) < (values[$1.url]?.ms ?? .max) }?.url
    }
}

struct NetworkPanel: View {
    @EnvironmentObject private var app: Studio
    @State private var selection: ServiceNode?
    @State private var testing = false
    @State private var saving = false
    @State private var confirmation: Account?
    @State private var error: String?
    @State private var report: NetworkReport?
    @State private var copied: String?
    var probe: () async throws -> JSON = { try await CLI.run(["network", "test"], timeout: 22) }

    private var chosen: ServiceNode { selection ?? app.currentNode ?? app.preferredNode }
    private var custom: Bool { app.configured && app.currentNode == nil }
    private var current: Bool { chosen == app.currentNode }
    private var sample: NetworkReport.Sample? { report?.samples[chosen.url] }

    var body: some View {
        HStack(spacing: 18) {
            nodeList.frame(width: 550)
            details
        }
        .disabled(saving)
        .onChange(of: app.account) { _, _ in
            confirmation = nil
            selection = nil
        }
        .task(id: testing) {
            guard testing else { return }
            defer { testing = false }
            do {
                let reply = try await probe()
                try Task.checkCancellation()
                report = try NetworkReport(reply, nodes: app.nodes)
            } catch is CancellationError { }
            catch { self.error = error.localizedDescription }
        }
    }

    private var nodeList: some View {
        VStack(spacing: 14) {
            HStack {
                Text("接口地址").font(.system(size: 20, weight: .semibold))
                Spacer()
                Text("\(app.nodes.count) 个官方节点").font(.callout).foregroundStyle(Color.subInk)
            }.padding(.horizontal, 8).frame(height: 28)
            GeometryReader { space in
                let count = CGFloat(max(1, app.nodes.count))
                let height = max(78, floor((space.size.height + 6) / count) - 6)
                ScrollView {
                    VStack(spacing: 6) {
                        ForEach(app.nodes) { node in row(node).frame(height: height) }
                    }
                }
            }
        }
        .padding(.horizontal, 16).padding(.top, 22).padding(.bottom, 16).plate(20)
    }

    private func row(_ node: ServiceNode) -> some View {
        let selected = chosen == node
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return HStack(spacing: 10) {
            Button {
                selection = node
                confirmation = nil
                error = nil
            } label: {
                HStack(spacing: 13) {
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 18)).foregroundStyle(selected ? Color.brandInk : Color.secondary)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 7) {
                            Text(node.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(.primary)
                            if app.currentNode == node {
                                Text(app.configured ? "使用中" : "已选用").foregroundStyle(Color.brandInk)
                            } else if node.isDefault {
                                Text("默认").foregroundStyle(Color.subInk)
                            }
                            if report?.fastest == node.url {
                                Text("最快").foregroundStyle(Color.okInk).help("在三次都成功的线路中响应最快")
                            }
                        }.font(.caption.weight(.medium))
                        Text(node.detail).font(.callout)
                        Text(node.url).font(.system(size: 11.5, design: .monospaced))
                    }
                    .foregroundStyle(Color.subInk).lineLimit(1)
                    Spacer(minLength: 0)
                    if let result = report?.samples[node.url] {
                        HStack(spacing: 5) {
                            Circle().frame(width: 6, height: 6)
                            Text(result.label).monospacedDigit()
                        }.font(.callout.weight(.semibold)).foregroundStyle(result.stable ? Color.okInk : .orange)
                            .help(result.tip).accessibilityLabel(result.label + "，" + result.tip)
                    }
                }
                .frame(maxHeight: .infinity).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(node.url, forType: .string)
                copied = node.url
            } label: {
                Image(systemName: copied == node.url ? "checkmark" : "doc.on.doc")
                    .foregroundStyle(copied == node.url ? Color.okInk : Color.subInk)
                    .frame(width: 30, height: 34).contentShape(Rectangle())
            }.buttonStyle(.plain).help("复制接口地址").accessibilityLabel("复制\(node.name)地址")
                .task(id: copied) {
                    guard copied == node.url else { return }
                    try? await Task.sleep(for: .seconds(1.5))
                    if !Task.isCancelled { copied = nil }
                }
        }
        .padding(.leading, 15).padding(.trailing, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(selected ? Color.brandFill.opacity(0.19) : Color.primary.opacity(0.027), in: shape)
        .overlay { shape.strokeBorder(selected ? Color.brandInk.opacity(0.26) : .clear).allowsHitTesting(false) }
    }

    private var details: some View {
        VStack(spacing: 18) {
            HStack {
                Text("本机网络").font(.system(size: 20, weight: .semibold))
                Spacer()
                if let sample {
                    Text(sample.tip).font(.callout).foregroundStyle(sample.stable ? Color.okInk : .orange)
                }
            }.frame(height: 28)
            GeometryReader { space in
                ScrollView {
                    VStack(spacing: 14) {
                        NetworkDial(sample: sample, testing: testing)
                        VStack(spacing: 6) {
                            Text(chosen.name).font(.system(size: 19, weight: .semibold))
                            Text(chosen.url).font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(Color.subInk).textSelection(.enabled)
                        }
                        explanation.font(.callout).multilineTextAlignment(.center)
                            .foregroundStyle(Color.subInk).lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 10)
                    }.frame(maxWidth: .infinity, minHeight: space.size.height)
                }
            }
            Divider()
            actions
        }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
    }

    @ViewBuilder private var explanation: some View {
        if let error {
            Text(error).textSelection(.enabled).foregroundStyle(.orange)
        } else if let account = confirmation {
            Text("使用账户「\(account.id)」的密钥验证此地址。验证成功后，同步该账户已配置的 Agent，保留原模型和其他设置。")
        } else if custom {
            Text("当前账户使用自定义地址，可在这里测速或复制地址。如需使用官方节点，请添加账户。")
        } else if testing {
            Text("正在从这台 Mac 测试所有节点的 HTTPS 响应时间。")
        } else if report == nil {
            Text("每个节点测试三次，取成功请求的延迟中位数。\n测速无需密钥，不消耗模型额度。")
        } else if sample?.ms == nil {
            Text("此节点暂时无法连通，请检查本机网络或选择其他节点。")
        } else if let fastest = app.nodes.first(where: { $0.url == report?.fastest }) {
            Text("在三次都连通的节点中，\(fastest.name)响应最快。测速不会自动切换地址。")
        } else {
            Text("本次测试有请求失败，建议检查网络后重新测速。")
        }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            if let account = confirmation {
                Button { apply(account) } label: {
                    Text(saving ? "正在切换…" : "验证并切换").frame(maxWidth: .infinity)
                }.buttonStyle(StudioButton(primary: true))
                Button { confirmation = nil } label: {
                    Text("取消").frame(maxWidth: .infinity)
                }.buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
            } else {
                Button {
                    error = nil
                    report = nil
                    testing = true
                } label: {
                    Label(testing ? "测速中…" : report == nil ? "本机测速" : "重新测速", systemImage: "speedometer")
                        .frame(maxWidth: .infinity)
                }.buttonStyle(StudioButton(primary: custom || current)).disabled(testing || app.nodes.isEmpty)
                if !custom {
                    Button {
                        guard let account = app.account else { return }
                        error = nil
                        if account.configured { confirmation = account } else { apply(account) }
                    } label: {
                        Text(current ? (app.configured ? "当前地址" : "已选用") : app.configured ? "切换地址" : "使用此地址")
                            .frame(maxWidth: .infinity)
                    }.buttonStyle(StudioButton(primary: !current))
                        .disabled(testing || current || app.account == nil)
                }
            }
        }
    }

    private func apply(_ account: Account) {
        guard !saving else { return }
        let node = chosen
        saving = true
        app.navigationLocked = true
        error = nil
        Task {
            defer {
                confirmation = nil
                saving = false
                app.navigationLocked = false
            }
            do {
                try await app.useNode(node, for: account)
                selection = nil
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// The arc represents successful requests, never an invented speed scale.
private struct NetworkDial: View {
    let sample: NetworkReport.Sample?
    let testing: Bool

    var body: some View {
        let color: Color = sample.map { $0.stable ? .okInk : .orange } ?? .brandInk
        let ratio = sample.map { Double($0.succeeded) / Double($0.attempts) } ?? 0
        ZStack {
            Circle().fill(RadialGradient(colors: [color.opacity(0.09), .clear], center: .center, startRadius: 0, endRadius: 108))
            Circle().trim(from: 0, to: 0.75)
                .stroke(Color.primary.opacity(0.09), style: StrokeStyle(lineWidth: 12, lineCap: .round))
                .rotationEffect(.degrees(135))
            if ratio > 0 {
                Circle().trim(from: 0, to: 0.75 * ratio)
                    .stroke(color.gradient, style: StrokeStyle(lineWidth: 12, lineCap: .round))
                    .rotationEffect(.degrees(135))
            }
            ForEach(0...30, id: \.self) { tick in
                Capsule().fill(Color.primary.opacity(tick.isMultiple(of: 5) ? 0.34 : 0.13))
                    .frame(width: 1.5, height: tick.isMultiple(of: 5) ? 8 : 4)
                    .offset(y: -84).rotationEffect(.degrees(Double(tick) * 9 - 135))
            }
            VStack(spacing: 7) {
                if testing {
                    ProgressView().controlSize(.regular)
                    Text("正在测速")
                } else if let ms = sample?.ms {
                    Text("\(ms)").font(.system(size: 40, weight: .semibold, design: .rounded))
                        .monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                    Text("毫秒").foregroundStyle(Color.subInk)
                } else {
                    Image(systemName: sample == nil ? "waveform.path.ecg" : "wifi.exclamationmark")
                        .font(.system(size: 30, weight: .medium)).foregroundStyle(color)
                    Text(sample?.label ?? "等待测速")
                }
            }.font(.headline).frame(width: 144)
        }
        .frame(width: 202, height: 202)
        .padding(.top, 8).padding(.bottom, -14)
    }
}
