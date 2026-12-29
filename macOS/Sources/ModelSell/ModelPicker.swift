import SwiftUI

struct AgentModelPicker: View {
    let target: String
    let profile: String
    @Binding var selection: String
    var current: String? = nil

    private enum Catalog {
        case loading, ready([String]), unavailable(String)
    }

    @State private var catalog = Catalog.loading
    @State private var query = ""
    @State private var attempt = 0

    // Match checkAgentModel in src/agent-models.js against the compact catalog.
    nonisolated static func compatible(_ model: JSON, target: String) -> Bool {
        guard let id = model["id"].string, !id.isEmpty, model["category"].string == "text" else { return false }
        if model.keys.contains("capabilities") {
            let capabilities = model["capabilities"].array.compactMap(\.string)
            guard capabilities.contains("tools") || capabilities.contains("function_calling") else { return false }
        }

        let routes = Set(model["endpoints"].array.compactMap(\.string))
            .subtracting(model["catalog_only"].array.compactMap(\.string))
        switch target {
        case "codex": return routes.contains("openai-response")
        case "claude": return routes.contains("anthropic")
        case "gemini": return routes.contains("gemini")
        case "openclaw", "qwen", "kimi", "droid":
            // routeOf prefers a vendor route but can use any of these three.
            return !routes.isDisjoint(with: ["openai", "openai-response", "anthropic"])
        default: return routes.contains("openai")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Button { selection = "" } label: {
                    Label("自动推荐", systemImage: "sparkles")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(selection.isEmpty ? Color.brandInk : .primary)
                        .padding(.horizontal, 10).frame(height: 28)
                        .background(selection.isEmpty ? Color.brandInk.opacity(0.12) : .primary.opacity(0.055),
                                    in: RoundedRectangle(cornerRadius: 8))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selection.isEmpty ? .isSelected : [])
                Spacer(minLength: 0)
                if !selection.isEmpty {
                    Text(selection).lineLimit(1).truncationMode(.middle).help(selection)
                }
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.brandInk)
            }
            .padding(.leading, 8).padding(.trailing, 14).frame(height: 44)
            Divider()
            switch catalog {
            case .loading:
                ProgressView("正在读取授权模型…").controlSize(.small)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .ready(let models):
                choices(models)
            case .unavailable(let message):
                manualEntry(message)
            }
        }
        .frame(minHeight: 146, maxHeight: .infinity)
        .plate()
        .task(id: [profile, target, String(attempt)]) { await load() }
    }

    private func choices(_ models: [String]) -> some View {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let shown = term.isEmpty ? models : models.filter { $0.localizedCaseInsensitiveContains(term) }
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                TextField("搜索模型 ID", text: $query).textFieldStyle(.plain).foregroundStyle(.primary)
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill")
                    }.buttonStyle(.plain).help("清除搜索")
                }
                Text("\(shown.count) 个模型").font(.caption).monospacedDigit()
            }
            .padding(.horizontal, 14).frame(height: 35).foregroundStyle(.secondary)
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(spacing: 3) {
                        ForEach(shown, id: \.self) { id in
                            let selected = selection == id
                            Button { selection = id } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(selected ? Color.brandInk : Color.secondary)
                                    Text(id).lineLimit(1).truncationMode(.middle)
                                    if id == current {
                                        Spacer()
                                        Text("当前配置").font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                                .background(selected ? Color.brandInk.opacity(0.10) : .clear, in: RoundedRectangle(cornerRadius: 8))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).help(id)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }.padding(5)
                }
                .id(term)
                .onAppear {
                    if term.isEmpty && shown.contains(selection) { reader.scrollTo(selection, anchor: .center) }
                }
                .overlay {
                    if shown.isEmpty { Text("没有匹配的模型").foregroundStyle(.secondary) }
                }
            }
        }
    }

    private func manualEntry(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(message, systemImage: "exclamationmark.triangle")
                .foregroundStyle(.orange).lineLimit(1).help(message)
            HStack(spacing: 10) {
                TextField("手动输入模型 ID", text: $selection).textFieldStyle(.plain)
                    .padding(.horizontal, 10).frame(height: 34).plate(9)
                Button("重试") { attempt += 1 }.buttonStyle(StudioButton())
            }
        }
        .padding(.horizontal, 14).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @MainActor private func load() async {
        catalog = .loading
        query = ""
        do {
            let response = try await CLI.run(["models", "--compact"], profile: profile)
            try Task.checkCancellation()
            guard response["scope"].string == "api-key" else {
                catalog = .unavailable("无法确认模型权限，请检查登录状态。")
                return
            }
            let models = response["models"].array.filter { Self.compatible($0, target: target) }
                .compactMap { $0["id"].string }
            let sorted = Set(models).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            let ordered = sorted.filter { $0 == current } + sorted.filter { $0 != current }
            catalog = ordered.isEmpty ? .unavailable("当前账户没有匹配的模型。") : .ready(ordered)
        } catch {
            if !Task.isCancelled { catalog = .unavailable(error.localizedDescription) }
        }
    }
}
