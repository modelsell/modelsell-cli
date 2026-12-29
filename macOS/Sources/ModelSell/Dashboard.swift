import Charts
import SwiftUI

/// A share is based on charges, never on net usage. A refund may refer to an
/// earlier charge outside this key's recent window.
struct ModelBreakdown {
    struct Share: Identifiable {
        let id: Int
        let model: String?
        let label: String
        let amount: Int64
        let total: Int64
        var percentage: String {
            let value = Double(amount) / Double(total) * 100
            if value < 1 { return "<1%" }
            if value > 99 && amount != total { return ">99%" }
            return "\(Int(value.rounded()))%"
        }
    }
    let count: Int
    let shares: [Share]

    init?(_ report: JSON) {
        guard let gross = Int64(report["totals"]["consumed_quota"].text), gross > 0 else { return nil }
        var rows: [(name: String, amount: Int64)] = []
        var remaining = gross
        for item in report["by_model"].array {
            guard let value = Int64(item["consumed_quota"].text), value >= 0, value <= remaining else { return nil }
            remaining -= value
            if value > 0 { rows.append((item["model"].text, value)) }
        }
        guard remaining == 0 else { return nil }
        rows.sort { $0.amount == $1.amount ? $0.name < $1.name : $0.amount > $1.amount }
        count = rows.count
        let shown = rows.count > 4 ? 3 : rows.count
        var parts = rows.prefix(shown).enumerated().map { index, item in
            Share(id: index, model: item.name.isEmpty ? nil : item.name,
                  label: item.name.isEmpty ? "未标注模型" : item.name, amount: item.amount, total: gross)
        }
        if rows.count > shown {
            parts.append(Share(id: shown, model: nil, label: "其他 \(rows.count - shown) 个",
                               amount: rows.dropFirst(shown).reduce(0) { $0 + $1.amount }, total: gross))
        }
        shares = parts
    }
}

private struct ModelChart: View {
    @EnvironmentObject private var app: Studio
    @Environment(\.colorScheme) private var scheme
    @State private var hovered: Int?
    let data: ModelBreakdown

    private func color(_ index: Int) -> Color {
        let dark = scheme == .dark
        switch index {
        case 0: return dark ? .brandFill : Color(red: 0.91, green: 0.62, blue: 0.10)
        case 1: return dark ? Color(red: 0.56, green: 0.73, blue: 1) : .blue
        case 2: return dark ? Color(red: 0.42, green: 0.87, blue: 0.74) : Color(red: 0.10, green: 0.65, blue: 0.54)
        default: return dark ? Color(red: 0.78, green: 0.66, blue: 0.99) : .purple
        }
    }

    var body: some View {
        HStack(spacing: 15) {
            Chart(data.shares) { part in
                SectorMark(angle: .value("消费额度", part.amount), innerRadius: .ratio(0.76),
                           angularInset: data.count > 1 ? 1.3 : 0)
                    .cornerRadius(2)
                    .foregroundStyle(color(part.id))
                    .opacity(hovered == nil || hovered == part.id ? 1 : 0.42)
            }
            .frame(width: 114, height: 114)
            .overlay {
                if let hovered, let part = data.shares.first(where: { $0.id == hovered }) {
                    Text(part.percentage).font(.system(size: 17, weight: .semibold, design: .rounded))
                } else {
                    VStack(spacing: 0) {
                        Text(data.count.formatted()).font(.system(size: 22, weight: .semibold, design: .rounded))
                        Text("模型").font(.caption).foregroundStyle(Color.subInk)
                    }
                }
            }
            .accessibilityHidden(true)
            VStack(spacing: 2) {
                ForEach(data.shares) { part in
                    Button { app.show(.usage(model: part.model)) } label: {
                        HStack(spacing: 7) {
                            Circle().fill(color(part.id)).frame(width: 8, height: 8)
                            Text(part.label).lineLimit(1).minimumScaleFactor(0.87).truncationMode(.middle)
                            Spacer(minLength: 2)
                            Text(part.percentage).monospacedDigit().foregroundStyle(Color.subInk)
                        }
                        .font(.callout).padding(.horizontal, 5).frame(height: 29)
                        .background(.primary.opacity(hovered == part.id ? 0.075 : 0), in: RoundedRectangle(cornerRadius: 6))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("\(part.label) · 消费 \(part.amount.formatted()) 额度 · 查看明细")
                    .onHover { inside in
                        if inside { hovered = part.id } else if hovered == part.id { hovered = nil }
                    }
                }
            }
        }
    }
}

struct UsageDashboard: View {
    @EnvironmentObject private var app: Studio
    let profile: String
    @State private var quota: JSON?
    @State private var activity: JSON?
    @State private var quotaError: String?
    @State private var activityError: String?

    private var totals: JSON? {
        guard let activity, activity["totals"]["entries"].text != "0" else { return nil }
        return activity["totals"]
    }

    var body: some View {
        VStack(spacing: 22) {
            HStack {
                Text("用量概览").font(.system(size: 17, weight: .semibold))
                Spacer()
                Button { app.show(.usage()) } label: {
                    HStack(spacing: 4) {
                        Text("用量明细")
                        Image(systemName: "chevron.right").font(.caption2)
                    }.foregroundStyle(Color.brandInk)
                }.buttonStyle(.plain)
            }
            HStack(spacing: 22) {
                balance.frame(width: 221, alignment: .leading)
                Divider()
                distribution.frame(maxWidth: .infinity, alignment: .leading)
            }.padding(.vertical, 8)
            Divider()
            footer
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).plate(20)
        .task {
            do { quota = try await CLI.run(["quota", "--timeout", "8"], profile: profile, timeout: 12) }
            catch { if !Task.isCancelled { quotaError = error.localizedDescription } }
        }
        .task {
            do {
                activity = try await CLI.run(["usage", "--recent", "--by-model", "--timeout", "8"],
                                             profile: profile, timeout: 12)
            } catch { if !Task.isCancelled { activityError = error.localizedDescription } }
        }
    }

    private var balance: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("API Key 剩余额度").font(.callout).foregroundStyle(Color.subInk)
                .help("当前 API Key 的服务端额度，不含账户余额或工作区限额。")
            if let quotaError {
                retry("额度暂不可用", issue: quotaError).frame(height: 45)
            } else {
                Text(quota?["unlimited"].bool == true ? "不限额" : units(quota?["remaining"]))
                    .font(.system(size: 38, weight: .bold, design: .rounded))
                    .monospacedDigit().lineLimit(1).minimumScaleFactor(0.55).textSelection(.enabled)
                    .foregroundStyle(Color.brandInk).frame(height: 45)
            }
            Spacer(minLength: 8)
            HStack(spacing: 24) {
                metric("近期净消耗", value: units(totals?["net_quota"]))
                    .help("消费额度扣除退款。退款可能对应更早的消费。")
                metric("消费笔数", value: units(totals?["charges"]))
            }
        }.frame(maxHeight: 157)
    }

    private func metric(_ label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.callout).foregroundStyle(Color.subInk)
            Text(value).font(.system(size: 21, weight: .semibold, design: .rounded))
                .monospacedDigit().minimumScaleFactor(0.58).help(value)
        }.lineLimit(1)
    }

    private var distribution: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("模型消费占比").font(.callout).foregroundStyle(Color.subInk)
                .help("按近期消费额度计算，不扣除退款。点选模型可查看请求日志。")
            Group {
                if let activityError {
                    retry("近期记录暂不可用", issue: activityError)
                } else if let activity {
                    if let breakdown = ModelBreakdown(activity) {
                        ModelChart(data: breakdown)
                    } else {
                        let empty = activity["totals"]["entries"].text == "0"
                        Label(empty ? "暂无近期记录" : "暂无可统计的消费占比", systemImage: "chart.pie")
                            .foregroundStyle(Color.subInk)
                    }
                } else {
                    ProgressView("读取用量…").controlSize(.small)
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }.frame(maxHeight: 157)
    }

    private func retry(_ title: String, issue: String) -> some View {
        HStack(spacing: 7) {
            Text(title).foregroundStyle(.secondary).lineLimit(1).help(issue)
            Button("重试") { app.reloadDashboard() }.buttonStyle(.plain).foregroundStyle(Color.brandInk)
        }.font(.callout)
    }

    private var footer: some View {
        HStack(spacing: 12) {
            if let totals {
                Text("Token").fontWeight(.medium)
                Label("输入 \(units(totals["input_tokens"]))", systemImage: "arrow.down.left")
                Label("输出 \(units(totals["completion_tokens"]))", systemImage: "arrow.up.right")
            } else {
                Text("额度单位以平台为准")
            }
            Spacer(minLength: 0)
            if let activity {
                Text(Self.windowLabel(activity))
                    .help("只统计服务端返回的近期记录，完整账单以平台为准。")
            }
        }.font(.callout).monospacedDigit().foregroundStyle(Color.subInk)
            .lineLimit(1).minimumScaleFactor(0.78).frame(height: 17)
    }

    static func windowLabel(_ activity: JSON) -> String {
        let recent = activity["window"]
        let count = units(activity["totals"]["entries"])
        if activity["limited"].bool || recent["possibly_truncated"].bool {
            return "仅近期 \(count) 条 · 可能不完整"
        }
        guard let start = Double(recent["oldest"].text), let end = Double(recent["newest"].text),
              start > 0, end >= start, end < 8_640_000_000_000 else { return "近期 \(count) 条" }
        let from = Date(timeIntervalSince1970: start), to = Date(timeIntervalSince1970: end)
        let format = Date.FormatStyle().month(.twoDigits).day(.twoDigits)
        let dates = Calendar.current.isDate(from, inSameDayAs: to)
            ? from.formatted(format) : "\(from.formatted(format)) – \(to.formatted(format))"
        return "\(dates) · \(count) 条"
    }
}
