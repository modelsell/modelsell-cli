import AppKit
import SwiftUI

private struct RecordID: View {
    let value: String
    var body: some View {
        HStack(spacing: 6) {
            Text(value.isEmpty ? "—" : value)
                .font(.system(.caption, design: .monospaced))
                .lineLimit(1).truncationMode(.middle).help(value).textSelection(.enabled)
            if !value.isEmpty {
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(value, forType: .string)
                } label: {
                    Image(systemName: "doc.on.doc")
                }
                .buttonStyle(.borderless).help("复制 ID").accessibilityLabel("复制 ID")
            }
        }
    }
}

private struct RecordFilter: Equatable {
    var model = ""
    var requestID = ""
    var type = ""

    var flags: [String] {
        [("model", model), ("request-id", requestID), ("type", type)].compactMap { name, input in
            let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty ? nil : "--\(name)=\(value)"
        }
    }
}

func units(_ value: JSON?) -> String {
    guard let raw = value?.text, !raw.isEmpty else { return "—" }
    return Int64(raw)?.formatted() ?? raw
}

private func localTime(_ value: JSON) -> String {
    guard let seconds = Double(value.text), seconds > 0, seconds < 8_640_000_000_000 else { return "—" }
    return Date(timeIntervalSince1970: seconds)
        .formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute().second())
}

private struct ActivityRow: Identifiable {
    let id: Int
    let item: JSON
    var model: String { item["model"].text }
    var consumed: Double? { Double(item["consumed_quota"].text) }

    var tokens: some View {
        Text("\(units(item["input_tokens"])) / \(units(item["completion_tokens"]))")
            .monospacedDigit().lineLimit(1)
            .help("缓存读取 \(units(item["cache_read_tokens"])) · 写入 \(units(item["cache_write_tokens"]))")
    }

    var kind: some View {
        let label: (String, Color)
        switch item["type"].text {
        case "consume": label = ("消费", .brandInk)
        case "refund": label = ("退款", .cyan)
        case "error": label = ("错误", .orange)
        default: label = ("其他", .secondary)
        }
        return Text(label.0).foregroundStyle(label.1)
    }
}

struct UsageView: View {
    @EnvironmentObject private var app: Studio
    @State private var logs = false
    @State private var filter = RecordFilter()
    @State private var applied = RecordFilter()
    @State private var report: JSON?
    @State private var quota: JSON?
    @State private var issue: String?
    @State private var quotaIssue: String?
    @State private var query = UUID()
    @State private var refresh = UUID()
    @State private var loading = true

    init(model: String? = nil) {
        _logs = State(initialValue: model != nil)
        _filter = State(initialValue: RecordFilter(model: model ?? ""))
    }

    var body: some View {
        VStack(spacing: 16) {
            HStack(spacing: 14) {
                Text("用量与日志").font(.system(size: 23, weight: .bold))
                Text("当前 Key · 服务端额度单位").foregroundStyle(.secondary)
                Spacer()
                if app.configured {
                    if loading { ProgressView().controlSize(.small) }
                    Picker("视图", selection: $logs) {
                        Text("模型汇总").tag(false)
                        Text("请求日志").tag(true)
                    }
                    .labelsHidden().pickerStyle(.segmented).frame(width: 202)
                    .onChange(of: logs) { _, _ in query = UUID() }
                }
            }
            if app.configured {
                metrics.task(id: refresh) { await loadQuota() }
                filters.task(id: query) { await loadActivity() }
                if let issue {
                    ContentUnavailableView {
                        Label("无法获取近期记录", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(issue).lineLimit(3).textSelection(.enabled)
                    } actions: {
                        Button("重试") { query = UUID() }.buttonStyle(StudioButton())
                    }
                } else if let report {
                    activity(report)
                } else {
                    Spacer()
                }
            }
        }
        .onChange(of: app.dashboardID) { _, _ in
            refresh = UUID()
            query = UUID()
        }
    }

    private var metrics: some View {
        let entries = report?["totals"]["entries"]
        let totals = entries?.text == "0" ? nil : report?["totals"]
        return HStack(spacing: 20) {
            metric("Key 剩余额度", quota?["unlimited"].bool == true ? "无限制" : units(quota?["remaining"]),
                   quotaIssue ?? "已用 \(units(quota?["used"]))", color: quotaIssue == nil ? .brandInk : .orange)
            Divider()
            metric("近期净消耗", units(totals?["net_quota"]), "匹配 \(units(entries)) 条")
            Divider()
            metric("消费", units(totals?["consumed_quota"]), "消费 \(units(totals?["charges"])) 笔")
            Divider()
            metric("退款", units(totals?["refunded_quota"]),
                   "退款 \(units(totals?["refunds"])) 笔 · 错误 \(units(totals?["errors"])) 条")
        }
        .frame(height: 74).padding(.horizontal, 22).padding(.vertical, 16).plate(18)
    }

    private func metric(_ title: String, _ number: String, _ caption: String, color: Color = .primary) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).foregroundStyle(.secondary)
            Text(number).font(.system(size: 23, weight: .semibold, design: .rounded))
                .monospacedDigit().foregroundStyle(color).minimumScaleFactor(0.6).textSelection(.enabled)
            Text(caption).font(.caption).foregroundStyle(.secondary).help(caption)
        }
        .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
    }

    private var filters: some View {
        HStack(spacing: 12) {
            input("模型 ID（精确匹配）", text: $filter.model, symbol: "magnifyingglass")
            input("请求 ID", text: $filter.requestID, symbol: "number")
            Picker("类型", selection: Binding(get: { filter.type }, set: { type in
                filter.type = type
                query = UUID()
            })) {
                Text("全部类型").tag("")
                Text("消费").tag("consume")
                Text("退款").tag("refund")
                Text("错误").tag("error")
                Text("其他").tag("other")
            }
            .labelsHidden().frame(width: 118)
            Button("清空") {
                filter = RecordFilter()
                query = UUID()
            }.buttonStyle(StudioButton()).disabled(filter == RecordFilter())
            Button { query = UUID() } label: {
                Label(filter == applied ? "查询" : "应用筛选", systemImage: "magnifyingglass")
            }
                .buttonStyle(StudioButton(primary: true))
        }
        .controlSize(.large).onSubmit { query = UUID() }
    }

    private func input(_ title: String, text: Binding<String>, symbol: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).foregroundStyle(.secondary)
            TextField(title, text: text).textFieldStyle(.plain).font(.body)
        }.padding(.horizontal, 12).frame(height: 34)
            .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 10))
    }

    private func activity(_ report: JSON) -> some View {
        let window = report["window"]
        let records = report[logs ? "logs" : "by_model"].array
        let rows = records.enumerated().map { ActivityRow(id: $0.offset, item: $0.element) }
        return VStack(spacing: 10) {
            if rows.isEmpty {
                ContentUnavailableView {
                    Label(window["count"].text == "0" ? "暂无近期记录" : "没有匹配的近期记录",
                          systemImage: "chart.bar.xaxis")
                } description: {
                    Text("请求可能尚未入账或已超出近期范围，未查到记录不能说明没有扣费。")
                }
            } else if logs {
                logTable(rows)
            } else {
                modelTable(rows)
            }
            HStack {
                Text("近期 \(units(window["count"])) 条")
                if !window["oldest"].text.isEmpty {
                    Text("\(localTime(window["oldest"])) – \(localTime(window["newest"]))")
                }
                Spacer()
                if report["limited"].bool {
                    Text("仅统计前 \(units(report["totals"]["entries"])) 条匹配记录")
                } else if window["possibly_truncated"].bool {
                    Text("已达近期记录上限，可能有遗漏")
                }
                Text("仅供核对，完整账单以平台为准")
            }
            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    private func modelTable(_ rows: [ActivityRow]) -> some View {
        let sorted = rows.sorted { ($0.consumed ?? -.infinity) > ($1.consumed ?? -.infinity) }
        let peak = max(1, sorted.first?.consumed ?? 0)
        return Table(sorted) {
            TableColumn("模型") { row in
                Button {
                    filter = applied
                    filter.model = row.model
                    logs = true
                } label: {
                    HStack {
                        Text(row.model.isEmpty ? "—" : row.model).lineLimit(1).truncationMode(.middle)
                        if !row.model.isEmpty { Image(systemName: "chevron.right").font(.caption2) }
                    }
                }
                .buttonStyle(.plain).disabled(row.model.isEmpty).help("查看 \(row.model) 的请求日志")
            }.width(min: 150, ideal: 220)
            TableColumn("消费额度") { row in
                HStack {
                    if let amount = row.consumed, amount >= 0 {
                        ProgressView(value: amount, total: peak).tint(Color.brandInk)
                            .frame(maxWidth: 96).help("相对本次最高模型消费额")
                    }
                    Text(units(row.item["consumed_quota"])).monospacedDigit()
                }
            }.width(min: 108, ideal: 180)
            TableColumn("退款") { Text(units($0.item["refunded_quota"])) }.width(min: 68, ideal: 96)
            TableColumn("净消耗") { Text(units($0.item["net_quota"])).fontWeight(.semibold) }.width(min: 78, ideal: 104)
            TableColumn("消费 / 退款 / 错误") { row in
                Text(["charges", "refunds", "errors"].map { units(row.item[$0]) }.joined(separator: " / "))
            }.width(min: 112, ideal: 128)
            TableColumn("输入 / 输出 Token") { $0.tokens }.width(min: 124, ideal: 166)
        }
        .alternatingRowBackgrounds(.disabled).scrollContentBackground(.hidden).padding(8).plate(16)
    }

    private func logTable(_ rows: [ActivityRow]) -> some View {
        Table(rows) {
            TableColumn("时间") { Text(localTime($0.item["created_at"])).monospacedDigit() }.width(min: 120, ideal: 144)
            TableColumn("类型") { $0.kind }.width(44)
            TableColumn("模型") { Text($0.model).lineLimit(1).truncationMode(.middle).help($0.model) }.width(min: 126)
            TableColumn("额度") { Text(units($0.item["quota"])) }.width(min: 68, ideal: 94)
            TableColumn("输入 / 输出 Token") { $0.tokens }.width(min: 122, ideal: 156)
            TableColumn("耗时 (s)") { row in
                HStack {
                    Text(units(row.item["elapsed_seconds"]))
                    if row.item["stream"].bool { Image(systemName: "waveform").help("流式请求") }
                }
            }.width(66)
            TableColumn("请求 ID") { RecordID(value: $0.item["request_id"].text) }.width(min: 132, ideal: 216)
        }
        .alternatingRowBackgrounds(.disabled).scrollContentBackground(.hidden).padding(8).plate(16)
    }

    private func loadQuota() async {
        quota = nil
        quotaIssue = nil
        do {
            quota = try await CLI.run(["quota"], profile: app.profile)
        } catch {
            if !Task.isCancelled { quotaIssue = error.localizedDescription }
        }
    }

    private func loadActivity() async {
        issue = nil
        report = nil
        loading = true
        applied = filter
        defer { if !Task.isCancelled { loading = false } }
        let args = logs ? ["logs", "--limit", "1000"] : ["usage", "--recent", "--by-model"]
        do {
            report = try await CLI.run(args + applied.flags, profile: app.profile)
        } catch {
            if !Task.isCancelled { issue = error.localizedDescription }
        }
    }
}
