import SwiftUI

struct Activity: View {
    let api: API
    let open: (Int, String?) -> Void
    @ScaledMetric(relativeTo: .body) private var periodWidth = 94.0
    @State private var period = Period.week
    @State private var usage: Usage?
    @State private var usageError: String?
    @State private var runs: [RoutineActivity]?
    @State private var runsError: String?
    @State private var watches: [Watch]?
    @State private var watchesError: String?
    @State private var watchesSupported = false
    @State private var usageReload = UUID()
    @State private var runsReload = UUID()
    private enum Period: String, CaseIterable {
        case today, week = "7d", month = "30d", quarter = "90d", thisMonth = "this-month", lastMonth = "last-month"
        var title: String {
            switch self { case .today: "Today"; case .week: "7 days"; case .month: "30 days"; case .quarter: "90 days"
            case .thisMonth: "This month"; case .lastMonth: "Last month" }
        }
    }
    private let purposeNames = ["chat": "Chat", "routine-draft": "Routine drafting", "briefing-question": "Briefing questions",
        "briefing-summary": "Briefing summaries", "compaction": "Compaction", "skill": "Skills", "reply-suggestion": "Reply suggestions"]
    private struct Request: Hashable { let period: Period; let reload: UUID }

    var body: some View {
        List {
            Section {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: periodWidth), spacing: 8)]) {
                    ForEach(Period.allCases, id: \.self) { item in
                        Button {
                            if item != period { usage = nil; usageError = nil; period = item }
                        } label: { Text(item.title).frame(maxWidth: .infinity, minHeight: 34) }
                            .buttonStyle(.borderless).foregroundStyle(item == period ? Color.onAccent : Color.gold)
                            .background(item == period ? Color.actionTint : Color.panel, in: .capsule)
                            .accessibilityAddTraits(item == period ? .isSelected : [])
                    }
                }.listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
            }
            if let usage {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Estimated cost of 66").foregroundStyle(.secondary)
                        Text(money(usage.total.estimatedUsd)).font(.largeTitle.bold()).foregroundStyle(Color.gold)
                        Text("\(usage.total.requests) requests").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if !usage.purposes.isEmpty {
                    Section("By purpose") {
                        ForEach(usage.purposes) { purpose in
                            LabeledContent(purposeNames[purpose.purpose] ?? purpose.purpose, value: money(purpose.estimatedUsd))
                        }
                    }
                }
                Section {
                    LabeledContent("Actual charges", value: money(usage.actual.usd))
                    Text(usage.actual.partial ? "Cloudflare account total, partial data" : "The whole Cloudflare account")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            } else if let usageError { InlineFailure(text: usageError) { usageReload = UUID() } }
            else { ProgressView("Loading usage…") }
            if watchesSupported {
                Section("Watches") {
                    if let watches {
                        if watches.isEmpty { Text("No watches yet.").foregroundStyle(.secondary) }
                        ForEach(watches) { watch in
                            NavigationLink {
                                WatchDetail(api: api, id: watch.id, open: open)
                            } label: { WatchRow(watch: watch) }
                        }
                    } else if let watchesError {
                        InlineFailure(text: watchesError) { Task { await loadWatches() } }
                    } else {
                        ProgressView("Loading watches…")
                    }
                }
            }
            Section("Briefing runs") {
                if let runs {
                    if runs.isEmpty { Text("No briefing runs yet.").foregroundStyle(.secondary) }
                    ForEach(runs) { run in RunRow(run: run, open: open) }
                } else if let runsError { InlineFailure(text: runsError) { runsReload = UUID() } }
                else { ProgressView("Loading runs…") }
            }
        }.navigationTitle("Activity")
            .task(id: Request(period: period, reload: usageReload)) { await loadUsage() }
            .task(id: runsReload) { await loadRuns() }
            .task { await watchActivity() }
            .refreshable { await loadUsage(); await loadRuns(); await loadWatches() }
    }
    private func money(_ amount: Double?) -> String { amount?.formatted(.currency(code: "USD")) ?? "Unavailable" }
    private func loadUsage() async {
        do {
            let result: Usage = try await api.get("/api/model-usage?period=\(period.rawValue)")
            try Task.checkCancellation()
            usage = result; usageError = nil
        } catch { if !Task.isCancelled { usageError = "Couldn’t load model usage." } }
    }
    private func loadRuns() async {
        do {
            let result: [RoutineActivity] = try await api.get("/api/activity")
            try Task.checkCancellation()
            runs = result; runsError = nil
        } catch { if !Task.isCancelled { runsError = "Couldn’t load briefing runs." } }
    }
    private func watchActivity() async {
        guard let capabilities: ChatCapabilities = try? await api.get("/api/chat/capabilities"),
              capabilities.watches == true else { return }
        watchesSupported = true
        repeat {
            await loadWatches()
            try? await Task.sleep(for: .seconds(5))
        } while !Task.isCancelled
    }

    private func loadWatches() async {
        guard watchesSupported else { return }
        do {
            let result: WatchCollection = try await api.get("/api/watches")
            try Task.checkCancellation()
            watches = result.watches
            watchesError = nil
        } catch { if !Task.isCancelled { watchesError = "Couldn’t load watches." } }
    }
}
