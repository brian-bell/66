import SwiftUI

struct WatchSource: Codable, Equatable {
    var kind: String
    var url: String?
    var owner: String?
    var repo: String?
    var number: Int?

    var label: String {
        if kind == "github", let owner, let repo, let number { return "\(owner)/\(repo) #\(number)" }
        return url ?? "Public page"
    }
}

struct WatchDestination: Codable, Equatable {
    let kind: String
    var conversationId: Int?
}

struct WatchConfiguration: Codable, Equatable {
    struct QuietHours: Codable, Equatable { var start, end: String }
    var name: String
    var source: WatchSource
    var trigger: String
    var schedule: Schedule
    var timeZone: String
    var quietHours: QuietHours?
    var expiresAt: String
    var destination: WatchDestination

    var triggerLabel: String {
        switch trigger {
        case "version": "Version changes"
        case "change": "Page content changes"
        case "checks-fail": "Pull request checks begin failing"
        default: trigger
        }
    }

    var scheduleLabel: String {
        let names = Calendar.current.shortWeekdaySymbols
        let days = schedule.weekdays.filter { (1...7).contains($0) }.map { names[$0 % 7] }
        return "\(days.joined(separator: ", ")) at \(schedule.localTime)"
    }
}

struct WatchBaseline: Decodable {
    let value, observedAt, url: String
}

struct WatchPreview: Decodable {
    let id: String
    let revision: Int
    let configuration: WatchConfiguration
    let baseline: WatchBaseline?
    let coverageGap: String?
    let nextAt: String?
    let exampleAlert: String
    let canStart: Bool
}

struct Watch: Decodable, Identifiable {
    struct Check: Decodable, Identifiable {
        let scheduledAt, checkedAt, status, detail: String
        var id: String { scheduledAt }
        var label: String {
            switch status {
            case "unchanged": "Unchanged"
            case "changed": "Changed"
            case "unavailable": "Unavailable"
            default: status.capitalized
            }
        }
    }
    struct Alert: Decodable, Identifiable { let id, createdAt, text, url: String }
    let id: String
    let revision: Int
    let configuration: WatchConfiguration
    let state: String
    let baseline: WatchBaseline
    let nextAt, coverageGap: String?
    let checks: [Check]
    let alerts: [Alert]
}

struct WatchCollection: Decodable { let watches: [Watch] }

struct WatchDraft: Decodable {
    let revision: Int
    let configuration: WatchConfiguration
    let preview: WatchPreview?
    let watch: Watch?
}

private struct SaveWatchDraft: Encodable {
    let revision: Int
    let configuration: WatchConfiguration
}

private struct ActivateWatch: Encodable {
    let revision: Int
    let previewId: String
}

struct WatchDraftCard: View {
    let api: API
    let conversation, entry: Int
    let open: (Int, String?) -> Void
    @State private var draft: WatchDraft?
    @State private var error: String?
    @State private var reload = UUID()
    @State private var presenting = false

    private var path: String { "/api/conversations/\(conversation)/watch-drafts/\(entry)" }

    var body: some View {
        Card {
            Label("Watch", systemImage: "eye").font(.headline)
            if let draft {
                if let watch = draft.watch {
                    WatchRow(watch: watch)
                    NavigationLink("Watch details") {
                        WatchDetail(api: api, id: watch.id, open: open, originConversation: conversation)
                    }
                } else {
                    Text(draft.configuration.name)
                    Text(draft.configuration.triggerLabel).foregroundStyle(.secondary)
                    Button("Review watch") { presenting = true }.buttonStyle(.bordered)
                }
            } else if !presenting && error == nil {
                ProgressView("Loading watch…")
            }
            if let error { InlineFailure(text: error) { reload = UUID() } }
        }
        .sheet(isPresented: $presenting) {
            if let draft {
                NavigationStack {
                    WatchDraftReview(api: api, path: path, conversation: conversation, draft: draft) { updated in
                        self.draft = updated
                    }
                }
            }
        }
        .task(id: reload) { await poll() }
        .onChange(of: presenting) { _, open in if !open { reload = UUID() } }
    }

    private func poll() async {
        repeat {
            do {
                let latest: WatchDraft = try await api.get(path)
                try Task.checkCancellation()
                if !presenting { draft = latest }
                error = nil
                if latest.watch?.state == "expired" || latest.watch?.state == "cancelled" { return }
                try await Task.sleep(for: .seconds(5))
            } catch APIError.status(404, _) {
                error = "This watch preview is unavailable."
                return
            } catch {
                if !Task.isCancelled { self.error = "Couldn’t load this watch." }
                return
            }
        } while !Task.isCancelled
    }
}

private struct WatchDraftReview: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let path: String
    let conversation: Int
    let changed: (WatchDraft) -> Void
    @State private var draft: WatchDraft
    @State private var configuration: WatchConfiguration
    @State private var busy = false
    @State private var error: String?
    @State private var stale = false
    @State private var latest: WatchDraft?

    init(api: API, path: String, conversation: Int, draft: WatchDraft, changed: @escaping (WatchDraft) -> Void) {
        self.api = api
        self.path = path
        self.conversation = conversation
        self.changed = changed
        _draft = State(initialValue: draft)
        _configuration = State(initialValue: draft.configuration)
    }

    var body: some View {
        Form {
            if let watch = draft.watch {
                Section { WatchRow(watch: watch) }
            } else {
                WatchConfigurationFields(configuration: $configuration, conversation: conversation)
                    .disabled(busy || stale)
                if let preview = reviewedPreview {
                    WatchPreviewSummary(preview: preview)
                    if preview.canStart {
                        Section {
                            Button("Activate watch", action: activate).disabled(busy || stale)
                        }
                    }
                }
                if let latest {
                    Section(latest.watch == nil ? "This watch draft changed" : "This watch already started") {
                        Button("Load the saved copy") { resolve(latest, keepMine: false) }
                        if latest.watch == nil { Button("Keep mine") { resolve(latest, keepMine: true) } }
                    }.disabled(busy)
                }
                Section {
                    Button("Check source and preview", action: preview).disabled(busy || stale || !configuration.isReady)
                }
            }
            if let error, latest == nil {
                Section {
                    InlineFailure(text: error)
                    if stale { Button("Check for the saved copy", action: reload).disabled(busy) }
                }
            }
        }
        .navigationTitle("Review watch")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() }.disabled(busy) } }
    }

    private var reviewedPreview: WatchPreview? {
        guard configuration == draft.configuration, let preview = draft.preview,
              preview.revision == draft.revision else { return nil }
        return preview
    }

    private func update(_ work: @escaping () async throws -> WatchDraft, resetEditor: Bool = false) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let updated = try await work()
                draft = updated
                if resetEditor { configuration = updated.configuration }
                stale = false
                changed(updated)
            } catch APIError.status(409, let detail) {
                stale = true
                error = detail
                await fetchConflict()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func preview() {
        update({
            if configuration != draft.configuration {
                let saved: WatchDraft = try await api.put(path, SaveWatchDraft(revision: draft.revision, configuration: configuration))
                draft = saved
                configuration = saved.configuration
                changed(saved)
            }
            return try await api.post("\(path)/preview", RevisionApproval(revision: draft.revision), timeout: 25)
        }, resetEditor: true)
    }

    private func activate() {
        guard let reviewedPreview, reviewedPreview.canStart else { return }
        update {
            try await api.post("\(path)/start", ActivateWatch(revision: draft.revision, previewId: reviewedPreview.id))
        }
    }

    private func resolve(_ copy: WatchDraft, keepMine: Bool) {
        draft = copy
        if !keepMine { configuration = copy.configuration }
        changed(copy)
        latest = nil
        stale = false
        error = nil
    }

    private func reload() {
        busy = true
        Task {
            defer { busy = false }
            await fetchConflict()
        }
    }

    private func fetchConflict() async {
        do { latest = try await api.get(path) }
        catch { self.error = "Couldn’t load the saved draft. Try again." }
    }
}

private extension WatchConfiguration {
    var isReady: Bool {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              TimeZone(identifier: timeZone) != nil, !schedule.weekdays.isEmpty,
              expiresAt.dateValue.map({ $0 > Date() }) == true else { return false }
        if source.kind == "github" {
            return source.number.map({ $0 > 0 }) == true
                && source.owner?.isEmpty == false && source.repo?.isEmpty == false
        }
        return externalURL(source.url) != nil
    }
}

private extension String {
    var dateValue: Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(self))
            ?? (try? Date.ISO8601FormatStyle().parse(self))
    }
}

private struct WatchConfigurationFields: View {
    @Binding var configuration: WatchConfiguration
    let conversation: Int?

    var body: some View {
        Section("Source") {
            TextField("Watch name", text: $configuration.name)
            Picker("Source type", selection: sourceKind) {
                Text("Public page").tag("web")
                Text("GitHub pull request").tag("github")
            }
            if configuration.source.kind == "github" {
                TextField("Repository owner", text: sourceField(\.owner))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Repository name", text: sourceField(\.repo))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Pull request number", text: pullRequestNumber).keyboardType(.numberPad)
                LabeledContent("Trigger", value: configuration.triggerLabel)
            } else {
                TextField("Public page URL", text: sourceField(\.url))
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Picker("Trigger", selection: $configuration.trigger) {
                    Text("Version changes").tag("version")
                    Text("Page content changes").tag("change")
                }
            }
        }
        ScheduleControls(schedule: $configuration.schedule)
        Section {
            TextField("Time zone", text: $configuration.timeZone)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            Toggle("Quiet hours", isOn: quietHoursEnabled)
            if configuration.quietHours != nil {
                DatePicker("Quiet hours start", selection: clock(\.start), displayedComponents: .hourAndMinute)
                DatePicker("Quiet hours end", selection: clock(\.end), displayedComponents: .hourAndMinute)
            }
            DatePicker("Expires", selection: expires).environment(\.timeZone, TimeZone(identifier: configuration.timeZone) ?? .current)
            Picker("Delivery", selection: destination) {
                Text("Activity").tag("activity")
                if let id = configuration.destination.conversationId, id != conversation {
                    Text("Chat \(id) and Activity").tag("conversation")
                } else if conversation != nil {
                    Text("This chat and Activity").tag("conversation")
                }
            }
        }
    }

    private var sourceKind: Binding<String> {
        Binding(get: { configuration.source.kind }, set: { kind in
            guard configuration.source.kind != kind else { return }
            configuration.source = WatchSource(kind: kind)
            configuration.trigger = kind == "github" ? "checks-fail" : "version"
        })
    }

    private var pullRequestNumber: Binding<String> {
        Binding(get: { configuration.source.number.map(String.init) ?? "" }, set: { configuration.source.number = Int($0) })
    }

    private func sourceField(_ key: WritableKeyPath<WatchSource, String?>) -> Binding<String> {
        Binding(get: { configuration.source[keyPath: key] ?? "" }, set: { configuration.source[keyPath: key] = $0 })
    }

    private var quietHoursEnabled: Binding<Bool> {
        Binding(get: { configuration.quietHours != nil }, set: { enabled in
            configuration.quietHours = enabled ? .init(start: "22:00", end: "07:00") : nil
        })
    }

    private func clock(_ key: WritableKeyPath<WatchConfiguration.QuietHours, String>) -> Binding<Date> {
        Binding {
            let parts = configuration.quietHours?[keyPath: key].split(separator: ":").compactMap { Int($0) } ?? []
            return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.last ?? 0, second: 0, of: Date()) ?? Date()
        } set: { date in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            configuration.quietHours?[keyPath: key] = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        }
    }

    private var expires: Binding<Date> {
        Binding(get: { configuration.expiresAt.dateValue ?? Date() }, set: { configuration.expiresAt = $0.ISO8601Format() })
    }

    private var destination: Binding<String> {
        Binding(get: { configuration.destination.kind }, set: { kind in
            configuration.destination = .init(kind: kind, conversationId: kind == "conversation" ? conversation : nil)
        })
    }
}

private struct WatchPreviewSummary: View {
    let preview: WatchPreview

    var body: some View {
        Section("Approval preview") {
            if let baseline = preview.baseline {
                Text(baseline.value).accessibilityIdentifier("watch-baseline")
                Text("Baseline observed \(dateLabel(baseline.observedAt, timeZone: preview.configuration.timeZone))")
                    .font(.footnote).foregroundStyle(.secondary)
                if let url = externalURL(baseline.url) { Link("Open baseline source", destination: url) }
            }
            if let gap = preview.coverageGap { WatchGap(text: gap) }
            if let next = preview.nextAt {
                LabeledContent("Next check", value: dateLabel(next, timeZone: preview.configuration.timeZone))
            } else {
                Text("No check is scheduled before expiry.").foregroundStyle(.secondary)
            }
            Text("Example alert").font(.subheadline.weight(.semibold))
            Text(preview.exampleAlert)
        }
    }
}

struct WatchRow: View {
    let watch: Watch
    var showsLatest = true

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(watch.configuration.name).font(.headline)
            Text(watch.state.capitalized).font(.footnote).foregroundStyle(.secondary)
            if let gap = watch.coverageGap { WatchGap(text: gap) }
            if showsLatest, let latest = watch.alerts.first { Text(latest.text).font(.subheadline) }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct WatchGap: View {
    let text: String
    var body: some View {
        Label("Coverage gap", systemImage: "exclamationmark.triangle")
            .font(.footnote.weight(.semibold)).foregroundStyle(Color.gold)
        Text(text).font(.footnote).foregroundStyle(.secondary)
    }
}

struct WatchDetail: View {
    let api: API
    let id: String
    let open: (Int, String?) -> Void
    var originConversation: Int?
    @State private var watch: Watch?
    @State private var error: String?
    @State private var reload = UUID()
    @State private var cancelling = false
    @State private var confirm = false

    private var path: String { "/api/watches/\(id)" }

    var body: some View {
        List {
            if let watch {
                Section {
                    WatchRow(watch: watch, showsLatest: false)
                    LabeledContent("Trigger", value: watch.configuration.triggerLabel)
                    Text(watch.configuration.source.label).textSelection(.enabled)
                    if let url = externalURL(watch.baseline.url) { Link("Open watched source", destination: url) }
                    if let next = watch.nextAt { LabeledContent("Next check", value: time(next, watch)) }
                    LabeledContent("Schedule", value: watch.configuration.scheduleLabel)
                    LabeledContent("Time zone", value: watch.configuration.timeZone)
                    if let quiet = watch.configuration.quietHours {
                        LabeledContent("Quiet hours", value: "\(quiet.start)–\(quiet.end)")
                    }
                    LabeledContent("Expires", value: time(watch.configuration.expiresAt, watch))
                    if let conversation = watch.configuration.destination.conversationId {
                        if conversation == originConversation {
                            LabeledContent("Delivery", value: "This chat and Activity")
                        } else {
                            Button("Open watch chat") { open(conversation, nil) }
                        }
                    } else {
                        LabeledContent("Delivery", value: "Activity")
                    }
                    if watch.state == "active" {
                        Button("Cancel watch", role: .destructive) { confirm = true }.disabled(cancelling)
                    }
                }
                Section("Baseline") {
                    Text(watch.baseline.value)
                    Text("Observed \(time(watch.baseline.observedAt, watch))")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Alerts") {
                    if watch.alerts.isEmpty { Text("No alerts yet.").foregroundStyle(.secondary) }
                    ForEach(watch.alerts) { alert in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(alert.text)
                            Text(time(alert.createdAt, watch)).font(.footnote).foregroundStyle(.secondary)
                            if let url = externalURL(alert.url) { Link("Open alert source", destination: url) }
                        }
                    }
                }
                Section("Checks") {
                    if watch.checks.isEmpty { Text("No scheduled checks yet.").foregroundStyle(.secondary) }
                    ForEach(watch.checks) { check in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(check.label).font(.subheadline.weight(.semibold))
                            Text(check.detail)
                            Text(time(check.checkedAt, watch)).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if error == nil {
                ProgressView("Loading watch…")
            }
            if let error { InlineFailure(text: error) { reload = UUID() } }
        }
        .navigationTitle("Watch details")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: reload) {
            repeat {
                await load()
                guard watch?.state == "active" else { return }
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
        .confirmationDialog("Cancel this watch?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Stop checks", role: .destructive, action: cancel)
        } message: {
            Text("Scheduled checks will stop. Previous checks and alerts remain in Activity.")
        }
    }

    private func time(_ value: String, _ watch: Watch) -> String {
        dateLabel(value, timeZone: watch.configuration.timeZone)
    }

    private func load() async {
        guard !cancelling else { return }
        do {
            let latest: Watch = try await api.get(path)
            try Task.checkCancellation()
            if !cancelling, latest.revision >= (watch?.revision ?? 0) { watch = latest; error = nil }
        } catch { if !Task.isCancelled && !cancelling { self.error = error.localizedDescription } }
    }

    private func cancel() {
        guard let watch else { return }
        cancelling = true
        Task {
            defer { cancelling = false }
            do {
                self.watch = try await api.post("\(path)/cancel", RevisionApproval(revision: watch.revision))
                error = nil
            } catch APIError.status(409, let detail) {
                if let latest: Watch = try? await api.get(path) { self.watch = latest }
                error = detail ?? "The watch changed. Review the current state before trying again."
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
