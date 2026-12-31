import SwiftUI

private let sourceNames = ["calendar": "Calendar", "gmail": "Gmail", "github": "GitHub"]
private let sourceOrder = ["calendar", "gmail", "github"]
private let defaultSchedule = Schedule(weekdays: [1, 2, 3, 4, 5], localTime: "08:00")

struct Routines: View {
    let api: API
    let open: (Int, String?) -> Void
    @State private var routines: [Routine]?
    @State private var error: String?
    @State private var reload = UUID()
    @State private var creating = false

    var body: some View {
        Group {
            if let routines {
                List {
                    if routines.isEmpty { Text("No routines yet.").foregroundStyle(.secondary) }
                    ForEach(routines) { routine in
                        NavigationLink {
                            RoutineDetail(api: api, id: routine.id, open: open, changed: invalidate)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(routine.name)
                                Text(routine.nextAt.map { "Next: \(dateLabel($0, timeZone: routine.timeZone))" } ?? "No scheduled run")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }.refreshable { await load() }
            } else if let error { FailureView(title: "Couldn’t load routines", detail: error, retry: invalidate) }
            else { ProgressView("Loading routines…") }
        }.navigationTitle("Routines")
            .toolbar { Button { creating = true } label: { Label("New routine", systemImage: "square.and.pencil") } }
            .sheet(isPresented: $creating) {
                NavigationStack { NewRoutine(api: api, zone: routines?.first?.timeZone ?? TimeZone.current.identifier, changed: invalidate) }
            }
            .task(id: reload) { await load() }
    }
    private func invalidate() { reload = UUID() }
    private func load() async {
        do { routines = try await api.get("/api/routines"); error = nil }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

private struct NewRoutine: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let zone: String
    let changed: () -> Void
    @State private var name = ""
    @State private var timeZone: String?
    @State private var sources = Set(sourceOrder)
    @State private var schedule = defaultSchedule
    @State private var pending = requestID()
    @State private var lastDraft: DraftSignature?
    @State private var error: String?
    @State private var busy = false
    private struct DraftSignature: Equatable { let name, zone: String; let schedule: Schedule; let sources: Set<String> }

    var body: some View {
        Form {
            Section {
                TextField("Name", text: $name)
                TextField("Time zone", text: Binding(get: { timeZone ?? zone }, set: { timeZone = $0 }))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            }
            ScheduleControls(schedule: $schedule)
            SourceControls(ids: $sources)
            if let error { InlineFailure(text: error) }
        }.navigationTitle("New routine").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save).disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || schedule.weekdays.isEmpty || sources.isEmpty)
                }
            }
    }
    private func save() {
        busy = true
        let signature = DraftSignature(name: name.trimmingCharacters(in: .whitespacesAndNewlines), zone: timeZone ?? zone, schedule: schedule, sources: sources)
        if lastDraft != signature { lastDraft = signature; pending = requestID() }
        Task {
            defer { busy = false }
            do {
                let _: Routine = try await api.post("/api/routines", CreateRoutine(name: signature.name, timeZone: signature.zone,
                    requestId: pending, sourceIds: sourceOrder.filter { signature.sources.contains($0) }, schedule: signature.schedule))
                changed()
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct RoutineDetail: View {
    let api: API
    let id: String
    let open: (Int, String?) -> Void
    var changed: () -> Void = {}
    @State private var routine: Routine?
    @State private var schedule = defaultSchedule
    @State private var preview: RoutinePreview?
    @State private var previewed: Schedule?
    @State private var error: String?
    @State private var busy = false
    @State private var conflicted = false
    @State private var reload = UUID()
    @State private var previewError: String?
    @State private var runID = requestID()
    private var path: String { "/api/routines/\(id)" }
    private struct PreviewKey: Hashable {
        let days: [Int]; let time: String; let revision: Int?; let reload: UUID
    }

    var body: some View {
        Group {
            if let routine {
                Form {
                    Section {
                        LabeledContent("State", value: routine.status.capitalized)
                        if routine.status == "enabled" {
                            Button("Pause") { mutate("pause") }.disabled(busy || conflicted)
                        } else {
                            Button(routine.status == "paused" ? "Resume" : "Enable") { mutate("enable") }
                                .disabled(!canSave || preview?.canEnable != true || schedule != routine.schedule || routine.revision == 0)
                        }
                        Button("Run once", action: run).disabled(busy)
                    }
                    ScheduleControls(schedule: $schedule, timeZone: routine.timeZone)
                    Section("Upcoming dates") {
                        if schedule.weekdays.isEmpty { Text("Choose at least one day.") }
                        else if let preview, previewed == schedule {
                            if preview.upcoming.isEmpty { Text("No upcoming dates.") }
                            ForEach(preview.upcoming, id: \.self) { Text(dateLabel($0, timeZone: preview.timeZone)) }
                        } else if let previewError { InlineFailure(text: previewError) { reload = UUID() } }
                        else { ProgressView("Calculating upcoming dates…") }
                    }
                    Section("Sources") {
                        ForEach(routine.sourceIds, id: \.self) { source in
                            Text(sourceNames[source] ?? source)
                        }
                        ForEach(routine.webSources ?? []) { source in
                            if let url = externalURL(source.url) { Link(source.title ?? source.url, destination: url) }
                        }
                        if preview?.canEnable == false { Text("Enablement requires a readable web source or a connected integration.").foregroundStyle(.secondary) }
                    }
                    Section("Recent runs") {
                        if routine.recentRuns.isEmpty { Text("No runs yet.").foregroundStyle(.secondary) }
                        ForEach(routine.recentRuns) { run in RunRow(run: run, open: open) }
                    }
                    if let error { Section { InlineFailure(text: error); if conflicted { Button("Reload routine", action: refresh) } } }
                }
            } else if let error { FailureView(title: "Couldn’t load this routine", detail: error, retry: refresh) }
            else { ProgressView("Loading routine…") }
        }.navigationTitle(routine?.name ?? "Routine").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Save") { mutate("save") }.disabled(!canSave || (routine?.schedule == schedule && routine?.revision != 0)) }
            .task { await load() }
            .task(id: PreviewKey(days: schedule.weekdays, time: schedule.localTime, revision: routine?.revision, reload: reload)) { await loadPreview() }
    }

    private var canSave: Bool { !busy && !conflicted && preview != nil && previewed == schedule }
    private func refresh() { Task { await load(); reload = UUID() } }
    private func load() async {
        do {
            let value: Routine = try await api.get(path)
            try Task.checkCancellation()
            update(value)
            conflicted = false
            error = nil
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
    private func update(_ value: Routine) { routine = value; schedule = value.schedule; preview = nil; previewed = nil }
    private func loadPreview() async {
        guard routine != nil, !schedule.weekdays.isEmpty else { return }
        let requested = schedule
        previewError = nil
        preview = nil
        previewed = nil
        do {
            let result: RoutinePreview = try await api.post("\(path)/preview", requested)
            try Task.checkCancellation()
            preview = result
            previewed = requested
        } catch { if !Task.isCancelled { previewError = "Couldn’t load the preview." } }
    }
    private func mutate(_ operation: String) {
        guard let routine, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let result: Routine
                if operation == "pause" { result = try await api.post("\(path)/pause", RoutineRevision(revision: routine.revision)) }
                else if let preview, previewed == schedule {
                    result = try await api.post(path, SaveRoutine(schedule: schedule, version: preview.version, enable: operation == "enable"))
                } else { return }
                update(result)
                reload = UUID()
                changed()
                error = nil
            } catch let failure as APIError {
                if case .status(409, _) = failure { conflicted = true }
                error = failure.localizedDescription
            } catch { self.error = error.localizedDescription }
        }
    }
    private func run() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let result: BriefingRun = try await api.post("/api/briefings", StartBriefing(requestId: runID, routineId: id))
                runID = requestID()
                error = nil
                open(result.conversationId, result.requestId)
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct RoutineDraftCard: View {
    let api: API
    let conversation, entry: Int
    let open: (Int, String?) -> Void
    @State private var data: RoutineDraft?
    @State private var confirmed: Routine?
    @State private var busy = false
    @State private var error: String?
    @State private var reload = UUID()
    private var path: String { "/api/conversations/\(conversation)/routine-drafts/\(entry)" }
    var body: some View {
        Card {
            Text("Routine draft").font(.headline)
            if let data {
                Text(data.draft.name).font(.title3.bold())
                Text("\(data.draft.schedule.localTime) · \(data.draft.timeZone)").foregroundStyle(.secondary)
                let sources = data.draft.sourceIds.compactMap { sourceNames[$0] } + (data.draft.webSources ?? []).map(\.url)
                if !sources.isEmpty { Text(sources.formatted(.list(type: .and))) }
                if let id = confirmed?.id ?? data.savedRoutine?.id {
                    NavigationLink("Open routine") { RoutineDetail(api: api, id: id, open: open) }
                } else {
                    Button { confirm(data, enable: true) } label: { Text("Create and enable").foregroundStyle(Color.ink) }
                        .buttonStyle(.borderedProminent).disabled(busy || !data.preview.canEnable)
                    Button("Save paused") { confirm(data, enable: false) }.disabled(busy)
                    NavigationLink("Review routine") { RoutineDraftEditor(api: api, path: path, data: data, open: open) { self.data = $0 } }
                }
            } else if error == nil { ProgressView("Loading routine draft…") }
            if let error { InlineFailure(text: error) { reload = UUID() } }
        }.task(id: reload) {
            do { data = try await api.get(path); error = nil }
            catch { if !Task.isCancelled { self.error = "Couldn’t load this routine draft." } }
        }
    }
    private func confirm(_ data: RoutineDraft, enable: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                confirmed = try await api.post("\(path)/confirm", ConfirmRoutine(revision: data.revision,
                    version: data.preview.version, enable: enable))
                error = nil
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct RoutineDraftEditor: View {
    let api: API
    let path: String
    @State var data: RoutineDraft
    let open: (Int, String?) -> Void
    let updated: (RoutineDraft) -> Void
    @State private var error: String?
    @State private var baseline: String?
    @State private var busy = false
    @State private var conflicted = false
    @State private var latest: RoutineDraft?
    @State private var saved: Routine?

    var body: some View {
        Form {
            if let saved {
                Section { Text(saved.status == "enabled" ? "Routine enabled." : "Routine saved paused.")
                    NavigationLink("Open routine") { RoutineDetail(api: api, id: saved.id, open: open) }
                }
            } else if let routine = data.savedRoutine {
                Section { NavigationLink("Open routine") { RoutineDetail(api: api, id: routine.id, open: open) } }
            } else {
                Section {
                    TextField("Name", text: $data.draft.name)
                    TextField("Time zone", text: $data.draft.timeZone).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Instructions", text: Binding(get: { data.draft.instructions ?? "" }, set: { data.draft.instructions = $0 }), axis: .vertical)
                }
                ScheduleControls(schedule: $data.draft.schedule, timeZone: data.draft.timeZone)
                SourceControls(ids: Binding(get: { Set(data.draft.sourceIds) }, set: { ids in data.draft.sourceIds = sourceOrder.filter(ids.contains) }))
                Section("Web sources") {
                    TextField("One URL per line", text: Binding(get: { (data.draft.webSources ?? []).map(\.url).joined(separator: "\n") },
                        set: { data.draft.webSources = $0.split(whereSeparator: \.isNewline).map { WebSource(url: String($0), title: nil) } }), axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if let latest {
                    Section(latest.savedRoutine == nil ? "This routine draft changed" : "This routine is already saved") {
                        Button("Load the saved copy") { resolve(latest, keepMine: false) }
                        if latest.savedRoutine == nil { Button("Keep mine") { resolve(latest, keepMine: true) } }
                    }
                }
                Section {
                    if baseline != signature(data.draft) {
                        Button("Update preview", action: saveDraft).disabled(data.draft.schedule.weekdays.isEmpty)
                    } else {
                        ForEach(data.preview.upcoming, id: \.self) { Text(dateLabel($0, timeZone: data.preview.timeZone)) }
                        Button("Create and enable") { confirm(true) }.disabled(!data.preview.canEnable)
                        Button("Save paused") { confirm(false) }
                    }
                }.disabled(conflicted)
            }
            if let error, latest == nil {
                InlineFailure(text: error)
                if conflicted { Button("Check for the saved copy", action: reload) }
            }
        }.disabled(busy).navigationTitle("Routine draft")
            .onAppear { if baseline == nil { baseline = signature(data.draft) } }
    }
    private func signature(_ draft: RoutineDraft.Fields) -> String {
        let fields = DraftRoutineSave(draft, revision: 0)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(fields)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
    private func resolve(_ copy: RoutineDraft, keepMine: Bool) {
        var next = copy
        if keepMine { next.draft = data.draft }
        data = next
        baseline = signature(copy.draft)
        updated(copy)
        latest = nil
        conflicted = false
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
    private func saveDraft() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let value: RoutineDraft = try await api.post(path, DraftRoutineSave(data.draft, revision: data.revision))
                resolve(value, keepMine: false)
            } catch { await fail(error) }
        }
    }

    private func confirm(_ enable: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let result: Routine = try await api.post("\(path)/confirm", ConfirmRoutine(revision: data.revision, version: data.preview.version, enable: enable))
                saved = result
                if let synced: RoutineDraft = try? await api.get(path) { updated(synced) }
                error = nil
            } catch { await fail(error) }
        }
    }
    private func fail(_ failure: Error) async {
        error = failure.localizedDescription
        if case APIError.status(409, _) = failure {
            conflicted = true
            await fetchConflict()
        }
    }
}

private struct SourceControls: View {
    @Binding var ids: Set<String>
    var body: some View {
        Section("Sources") {
            ForEach(sourceOrder, id: \.self) { id in
                Toggle(sourceNames[id] ?? id, isOn: Binding(get: { ids.contains(id) }, set: { on in
                    if on { ids.insert(id) } else { ids.remove(id) }
                }))
            }
        }
    }
}

struct ScheduleControls: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Binding var schedule: Schedule
    var timeZone: String? = nil
    private let days = Calendar.current.weekdaySymbols
    private var time: Binding<Date> {
        Binding {
            let parts = schedule.localTime.split(separator: ":").compactMap { Int($0) }
            return Calendar.current.date(from: DateComponents(year: 2024, month: 1, day: 1, hour: parts.first ?? 8,
                                                              minute: parts.dropFirst().first ?? 0)) ?? Date()
        } set: { value in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: value)
            schedule.localTime = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        }
    }
    var body: some View {
        Section("Schedule") {
            LazyVGrid(columns: [GridItem(textSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 75),
                                        alignment: .leading)], alignment: .leading) {
                ForEach([1, 2, 3, 4, 5, 6, 7], id: \.self) { day in
                    let selected = schedule.weekdays.contains(day)
                    Button {
                        if selected { schedule.weekdays.removeAll { $0 == day } }
                        else { schedule.weekdays.append(day); schedule.weekdays.sort() }
                    } label: {
                        let dayName = days[day % 7]
                        Label(textSize.isAccessibilitySize ? dayName : String(dayName.prefix(3)),
                              systemImage: selected ? "checkmark.circle.fill" : "circle")
                            .font(.subheadline).frame(minHeight: 44)
                    }.buttonStyle(.borderless).foregroundStyle(selected ? Color.gold : Color.secondary)
                        .accessibilityLabel(days[day % 7]).accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            DatePicker("Local time", selection: time, displayedComponents: .hourAndMinute)
            if let timeZone { Text(timeZone).font(.footnote).foregroundStyle(.secondary) }
        }
    }
}

struct RunRow: View {
    let run: RoutineActivity
    let open: (Int, String?) -> Void
    var body: some View {
        let label = VStack(alignment: .leading, spacing: 4) {
            Text(run.routineName ?? "Morning briefing")
            if let timestamp = run.requestedAt ?? run.scheduledAt { Text(dateLabel(timestamp)).font(.footnote).foregroundStyle(.secondary) }
            Text(run.status.capitalized).font(.footnote).foregroundStyle(.secondary)
            if let reason = run.reason { Text(reason).font(.footnote).foregroundStyle(.secondary) }
        }.frame(maxWidth: .infinity, alignment: .leading)
        if !["queued", "skipped"].contains(run.status) {
            Button { open(run.conversationId, run.requestId) } label: { label.foregroundStyle(.primary) }
        } else { label }
    }
}
