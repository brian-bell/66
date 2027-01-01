import SwiftUI

struct Settings: View {
    @Environment(Session.self) private var session
    let api: API
    @State private var status = "Checking…"
    @State private var privateContext = false

    var body: some View {
        List {
            Section {
                NavigationLink { ProfileSettings(api: api) } label: {
                    Label { VStack(alignment: .leading) { Text("About you"); Text("What 66 keeps in mind").font(.footnote).foregroundStyle(.secondary) } }
                    icon: { Image(systemName: "person.crop.circle").foregroundStyle(Color.gold) }
                }
                NavigationLink { MemorySettings(api: api, privateContext: privateContext) } label: {
                    Label { Text("Memories") }
                    icon: { Image(systemName: "bookmark").foregroundStyle(Color.gold) }
                }
                if privateContext {
                    NavigationLink { ProjectSettings(api: api) } label: {
                        Label("Projects", systemImage: "folder")
                    }
                }
                NavigationLink { Connections(api: api) } label: {
                    Label { VStack(alignment: .leading) { Text("Connections"); Text("Calendar, Gmail and GitHub").font(.footnote).foregroundStyle(.secondary) } }
                    icon: { Image(systemName: "link").foregroundStyle(Color.gold) }
                }
            }
            Section("Server") {
                VStack(alignment: .leading, spacing: 4) {
                    Text(api.credentials.origin.host() ?? "66")
                    Text(status).font(.footnote).foregroundStyle(.secondary)
                }
                Button("Sign out", role: .destructive) { session.signOut() }
            }.listSectionSpacing(.compact)
        }.navigationTitle("Settings").navigationBarTitleDisplayMode(.inline).toolbarVisibility(.hidden, for: .tabBar)
            .task(id: session.wake) {
                do { try await api.validate(); try Task.checkCancellation(); status = "Connected" }
                catch { if !Task.isCancelled { status = "Couldn’t reach 66" } }
            }
            .task(id: session.wake) {
                let capabilities: ChatCapabilities? = try? await api.get("/api/chat/capabilities")
                if !Task.isCancelled { privateContext = capabilities?.privateContext == true }
            }
    }
}

private struct ProfileSettings: View {
    let api: API
    @State private var profile: Profile?
    @State private var original = ""
    @State private var message: String?
    @State private var loading = UUID()
    @State private var busy = false
    private let path = "/api/settings/profile"
    private let limit = 4_000

    var body: some View {
        Form {
            if let profile {
                Section {
                    TextEditor(text: Binding(get: { self.profile?.profile ?? "" }, set: { self.profile?.profile = $0; message = nil }))
                        .frame(minHeight: 140).accessibilityLabel("Your profile")
                    Text("\(profile.profile.unicodeScalars.count) of \(limit.formatted()) characters").font(.footnote).foregroundStyle(.secondary)
                } footer: { Text("66 can share your profile with the model to personalize replies. Keep secrets out of your profile.") }
                Section {
                    Button("Save profile", action: save).disabled(busy || profile.profile == original || profile.profile.unicodeScalars.count > limit)
                    if let message { Text(message).font(.footnote) }
                }
            } else if let message { InlineFailure(text: message) { loading = UUID() } }
            else { ProgressView("Loading profile…") }
        }.navigationTitle("About you").navigationBarTitleDisplayMode(.inline)
            .task(id: loading) {
                do {
                    let value: Profile = try await api.get(path)
                    try Task.checkCancellation()
                    profile = value; original = value.profile; message = nil
                } catch { if !Task.isCancelled { message = "Couldn’t load your profile." } }
            }
    }
    private func save() {
        guard let profile else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let value: Profile = try await api.post(path, profile)
                if self.profile?.profile == profile.profile { self.profile = value }
                original = value.profile
                message = "Profile saved."
            } catch { message = error.localizedDescription }
        }
    }
}

private struct Connections: View {
    let api: API
    @State private var calendar: CalendarSettings?
    @State private var gmail: GmailSettings?
    @State private var github: GitHubSettings?
    @State private var errors: [String: String] = [:]
    @State private var calendarIDs = ""
    @State private var teams = ""
    @State private var busy = Set<String>()
    @State private var messages: [String: String] = [:]
    private let root = "/api/settings"

    var body: some View {
        Form {
            Section("Calendar") {
                if let calendar {
                    Text(googleLabel(calendar.google)).foregroundStyle(.secondary)
                    TextField("Calendar IDs, one per line", text: $calendarIDs, axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Time zone", text: Binding(get: { self.calendar?.timeZone ?? "" }, set: { self.calendar?.timeZone = $0 }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Save calendar settings") { saveCalendar() }.disabled(busy.contains("calendar"))
                } else { loading("calendar", action: loadCalendar) }
                note("calendar")
            }
            Section("Gmail") {
                if let gmail {
                    Text(googleLabel(gmail.google)).foregroundStyle(.secondary)
                    TextField("Gmail search query", text: Binding(get: { self.gmail?.query ?? "" }, set: { self.gmail?.query = $0 }), axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Save Gmail settings") { saveGmail() }.disabled(busy.contains("gmail"))
                } else { loading("gmail", action: loadGmail) }
                note("gmail")
            }
            Section("GitHub") {
                if let github {
                    Text(["configured": "Configured", "invalid": "Credentials need attention"][github.credentials] ?? "Credentials missing")
                        .foregroundStyle(.secondary)
                    TextField("GitHub login", text: Binding(get: { self.github?.login ?? "" }, set: { self.github?.login = $0 }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Teams, one per line", text: $teams, axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Save GitHub settings") { saveGitHub() }.disabled(busy.contains("github"))
                } else { loading("github", action: loadGitHub) }
                note("github")
            }
            Section { Text("Connect or reconnect Google in the web app on the server.").font(.footnote).foregroundStyle(.secondary) }
        }.navigationTitle("Connections").navigationBarTitleDisplayMode(.inline)
            .task { await loadCalendar() }
            .task { await loadGmail() }
            .task { await loadGitHub() }
    }
    private func googleLabel(_ status: String) -> String {
        ["connected": "Connected", "reconnect": "Reconnect needed", "disconnected": "Not connected"][status] ?? "Not configured"
    }
    @ViewBuilder private func loading(_ key: String, action: @escaping () async -> Void) -> some View {
        if let error = errors[key] { InlineFailure(text: error) { Task { await action() } } }
        else { ProgressView("Loading settings…") }
    }
    @ViewBuilder private func note(_ key: String) -> some View {
        if let message = messages[key] { Text(message).font(.footnote).foregroundStyle(.secondary) }
    }
    private func list(_ raw: String) -> [String] {
        raw.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
    private func loadCalendar() async {
        do { let result: CalendarSettings = try await api.get("\(root)/calendar"); try Task.checkCancellation(); calendar = result
            calendarIDs = result.calendarIds.joined(separator: "\n"); errors["calendar"] = nil }
        catch { if !Task.isCancelled { errors["calendar"] = error.localizedDescription } }
    }
    private func loadGmail() async {
        do { gmail = try await api.get("\(root)/gmail"); errors["gmail"] = nil }
        catch { if !Task.isCancelled { errors["gmail"] = error.localizedDescription } }
    }
    private func loadGitHub() async {
        do { let result: GitHubSettings = try await api.get("\(root)/github"); try Task.checkCancellation(); github = result
            teams = result.teams.joined(separator: "\n"); errors["github"] = nil }
        catch { if !Task.isCancelled { errors["github"] = error.localizedDescription } }
    }
    private func saveCalendar() {
        guard let calendar else { return }
        let ids = list(calendarIDs)
        save("calendar") {
            self.calendar = try await api.post("\(root)/calendar", CalendarSave(calendarIds: ids, timeZone: calendar.timeZone))
        }
    }
    private func saveGmail() {
        guard let gmail else { return }
        save("gmail") { self.gmail = try await api.post("\(root)/gmail", GmailSave(query: gmail.query)) }
    }
    private func saveGitHub() {
        guard let github else { return }
        let list = list(teams)
        save("github") { self.github = try await api.post("\(root)/github", GitHubSave(login: github.login, teams: list)) }
    }
    private func save(_ key: String, work: @escaping () async throws -> Void) {
        guard busy.insert(key).inserted else { return }
        Task {
            defer { busy.remove(key) }
            do { try await work(); messages[key] = "Settings saved." }
            catch { messages[key] = error.localizedDescription }
        }
    }
}

struct MemorySettings: View {
    let api: API
    @State var draft = ""
    var fromChat = false
    var privateContext = false
    var source: MemorySource?
    var projectId: String?
    @Environment(\.dismiss) private var dismiss
    @State private var saved: Memories?
    @State private var removal: Memories.Item?
    @State private var correction: Memories.Item?
    @State private var latestCorrection: Memories.Item?
    @State private var kind = MemoryKind.decision
    @State private var topic = ""
    @State private var busy = false
    @State private var failure: String?
    private let path = "/api/chat/memories"
    private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var topicText: String { topic.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            Section {
                if privateContext, correction == nil {
                    Picker("Kind", selection: $kind) {
                        ForEach(MemoryKind.allCases, id: \.self) { item in Text(item.title).tag(item) }
                    }
                    TextField("Topic", text: $topic).accessibilityIdentifier("memory-topic").disabled(busy)
                }
                TextField("A decision, preference or project detail", text: $draft, axis: .vertical)
                    .lineLimit(2...6).accessibilityLabel(correction == nil ? "New memory" : "Corrected memory").disabled(busy)
                if correction != nil, !draft.isEmpty {
                    Button("Clear text") { draft = "" }.disabled(busy)
                }
                if text.unicodeScalars.count > 1_000 {
                    Text("Keep your memory to 1,000 characters or fewer.").font(.footnote).foregroundStyle(.secondary)
                }
                if privateContext, correction == nil, topicText.unicodeScalars.count > 80 {
                    Text("Keep the topic to 80 characters or fewer.").font(.footnote).foregroundStyle(.secondary)
                }
                Button(correction == nil ? "Save memory" : "Save correction") {
                    Task { await update(.save(text)) }
                }
                    .disabled(saved == nil || busy || latestCorrection != nil || text.isEmpty || text.unicodeScalars.count > 1_000
                              || (privateContext && correction == nil && (topicText.isEmpty || topicText.unicodeScalars.count > 80)))
                if correction != nil { Button("Cancel correction") { clearEditor() }.disabled(busy) }
            } footer: {
                Text("66 can use relevant memories in future chats. Forgetting removes a memory from retrieval. Its original transcript and backups remain.")
            }
            if let latestCorrection {
                Section("Latest saved memory") {
                    Text(latestCorrection.text)
                    Button("Use saved text") { use(latestCorrection, keepDraft: false) }
                    Button("Keep my edit") { use(latestCorrection, keepDraft: true) }
                }
            }
            if let failure { InlineFailure(text: failure) { Task { await update(.load) } } }
            if let saved {
                Section {
                    if saved.memories.isEmpty { Text("No saved memories yet.").foregroundStyle(.secondary) }
                    ForEach(saved.memories) { memory in
                        VStack(alignment: .leading, spacing: 8) {
                            MemoryDetails(api: api, memory: memory)
                            HStack {
                                if privateContext {
                                    Button("Correct") {
                                        use(memory, keepDraft: false)
                                    }.buttonStyle(.borderless)
                                }
                                Button("Forget", role: .destructive) { removal = memory }.buttonStyle(.borderless)
                            }.disabled(busy)
                        }.padding(.vertical, 4)
                    }
                } header: { Text("Saved memories") }
            } else if failure == nil { ProgressView("Loading memories…") }
        }
        .navigationTitle("Memories").navigationBarTitleDisplayMode(.inline)
        .task { await update(.load) }
        .alert("Forget this memory?", isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
               presenting: removal) { memory in
            Button("Forget", role: .destructive) { Task { await update(.remove(memory.id)) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("66 will stop retrieving this memory. Its original transcript and backups remain.") }
    }

    private enum Change { case load, save(String), remove(String) }

    private func update(_ change: Change) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            switch change {
            case .load: saved = try await api.get(path)
            case .save(let text):
                if let correction {
                    saved = try await api.patch("\(path)/\(correction.id)",
                                                CorrectMemory(text: text, baseRevision: correction.revision ?? 0))
                } else {
                    saved = try await api.post(path, SaveMemory(text: text, kind: privateContext ? kind : nil,
                                                               topic: privateContext && !topicText.isEmpty ? topicText : nil,
                                                               source: source, projectId: projectId))
                }
                if fromChat { dismiss() }
                clearEditor()
            case .remove(let id):
                let data = try await api.data("\(path)/\(id)", method: "DELETE")
                saved = try JSONDecoder().decode(Memories.self, from: data)
                if correction?.id == id { clearEditor() }
            }
            failure = nil
        } catch APIError.status(409, let detail) {
            if let latest: Memories = try? await api.get(path) {
                saved = latest
                if let correction {
                    latestCorrection = latest.memories.first { $0.id == correction.id && $0.revision != correction.revision }
                }
            }
            failure = detail ?? "This memory changed on another device. Review the latest saved memory."
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    private func clearEditor() {
        correction = nil
        latestCorrection = nil
        draft = ""
        topic = ""
    }

    private func use(_ memory: Memories.Item, keepDraft: Bool) {
        correction = memory
        latestCorrection = nil
        failure = nil
        if !keepDraft { draft = memory.text }
    }
}

private struct MemoryDetails: View {
    let api: API
    let memory: Memories.Item

    var body: some View {
        Text(memory.text).textSelection(.enabled)
        if let kind = memory.kind {
            Text(memory.topic.map { "\(kind.title) · \($0)" } ?? kind.title)
                .font(.caption).foregroundStyle(.secondary)
        }
        if memory.kind != nil || memory.reason != nil {
            Text(memory.scope == "project" || memory.projectId != nil ? "Project scope" : "Personal scope")
                .font(.caption).foregroundStyle(.secondary)
        }
        if let time = memory.source?.timestamp ?? memory.createdAt {
            let date = Date(timeIntervalSince1970: time / 1_000).formatted(date: .abbreviated, time: .shortened)
            Text(memory.source == nil ? "Saved \(date)" : "Source from \(date)").font(.caption).foregroundStyle(.secondary)
        }
        if let updated = memory.updatedAt, updated != memory.createdAt {
            let date = Date(timeIntervalSince1970: updated / 1_000).formatted(date: .abbreviated, time: .shortened)
            Text("Updated \(date)").font(.caption).foregroundStyle(.secondary)
        }
        if let reason = memory.reason { Text(reason).font(.footnote).foregroundStyle(.secondary) }
        if let source = memory.source {
            NavigationLink("View source message") { MemorySourceMessage(api: api, source: source) }
                .buttonStyle(.borderless)
        }
    }
}

struct RetrievedMemorySettings: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let path: String
    @State private var used: Memories?
    @State private var failure: String?
    @State private var reload = UUID()

    var body: some View {
        List {
            if let used {
                if used.memories.isEmpty { Text("No saved memories were used for this reply.").foregroundStyle(.secondary) }
                ForEach(used.memories) { memory in
                    VStack(alignment: .leading, spacing: 8) { MemoryDetails(api: api, memory: memory) }
                }
            } else if let failure { InlineFailure(text: failure) { reload = UUID() } }
            else { ProgressView("Loading context…") }
        }.navigationTitle("Memories used").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: reload) {
                failure = nil
                do { used = try await api.get(path) }
                catch { if !Task.isCancelled { failure = error.localizedDescription } }
            }
    }
}

private struct MemorySourceMessage: View {
    let api: API
    let source: MemoryOrigin
    @State private var message: Message?
    @State private var failure = false
    @State private var reload = UUID()

    var body: some View {
        ScrollView {
            Group {
                if let message { MarkdownText(text: message.text) }
                else if failure { InlineFailure(text: "Couldn’t load the source message.") { reload = UUID() } }
                else { ProgressView("Loading source…") }
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
        }.background(Color.ink).navigationTitle("Source message").navigationBarTitleDisplayMode(.inline)
            .task(id: reload) {
                failure = false
                do {
                    let result: Transcript = try await api.get("/api/conversations/\(source.conversationId)/messages?around=\(source.entryId)")
                    guard let entry = result.messages.first(where: { $0.id == source.entryId }) else { throw APIError.response }
                    try Task.checkCancellation()
                    message = entry
                } catch { if !Task.isCancelled { failure = true } }
            }
    }
}

private let projectsPath = "/api/chat/projects"

struct ProjectSettings: View {
    let api: API
    var choose: ((ChatProject) -> Void)? = nil
    @State private var projects: ChatProjects?
    @State private var failure: String?
    @State private var reload = UUID()

    var body: some View {
        List {
            if let projects {
                if projects.projects.isEmpty { Text("No projects yet.").foregroundStyle(.secondary) }
                ForEach(projects.projects) { project in
                    if let choose {
                        VStack(alignment: .leading, spacing: 8) {
                            Button(project.name) { choose(project) }.buttonStyle(.borderless)
                            NavigationLink("Edit scope") { editor(project) }
                        }
                    } else {
                        NavigationLink(project.name) { editor(project) }
                    }
                }
                NavigationLink("New project") { editor(nil) }
            } else if let failure { InlineFailure(text: failure) { reload = UUID() } }
            else { ProgressView("Loading projects…") }
        }.navigationTitle("Projects").navigationBarTitleDisplayMode(.inline)
            .task(id: reload) {
                failure = nil
                do { projects = try await api.get(projectsPath) }
                catch { if !Task.isCancelled { failure = error.localizedDescription } }
            }
    }

    private func editor(_ project: ChatProject?) -> some View {
        ProjectEditor(api: api, project: project) { projects = $0 }
    }
}

private struct ProjectEditor: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let update: (ChatProjects) -> Void
    @State private var project: ChatProject?
    @State private var name: String
    @State private var conversationIDs: Set<Int>
    @State private var memoryIDs: Set<String>
    @State private var fileIDs: Set<String>
    @State private var conversations: [Conversation]?
    @State private var memories: [Memories.Item]?
    @State private var files: [ChatFile]?
    @State private var failure: String?
    @State private var conflict: ChatProject?
    @State private var reload = UUID()
    @State private var saving = false

    init(api: API, project: ChatProject?, update: @escaping (ChatProjects) -> Void) {
        self.api = api
        self.update = update
        _project = State(initialValue: project)
        _name = State(initialValue: project?.name ?? "")
        _conversationIDs = State(initialValue: Set(project?.conversationIds ?? []))
        _memoryIDs = State(initialValue: Set(project?.memoryIds ?? []))
        _fileIDs = State(initialValue: Set(project?.fileIds ?? []))
    }

    var body: some View {
        Form {
            Section {
                TextField("Project name", text: $name)
            } footer: {
                Text("Project chats retrieve only relevant context from the chats, decisions and files selected here.")
            }
            if let conversations, let memories, let files {
                let hiddenChatIDs = conversationIDs.subtracting(conversations.map(\.id))
                Section("Chats") {
                    if conversations.isEmpty && hiddenChatIDs.isEmpty { Text("No chats available.").foregroundStyle(.secondary) }
                    ForEach(conversations) { chat in Toggle(chat.title, isOn: binding($conversationIDs, chat.id)) }
                    ForEach(hiddenChatIDs.sorted(), id: \.self) { id in Toggle("Hidden chat", isOn: binding($conversationIDs, id)) }
                }
                Section("Decisions") {
                    if memories.isEmpty { Text("No saved decisions available.").foregroundStyle(.secondary) }
                    ForEach(memories) { memory in Toggle(memory.text, isOn: binding($memoryIDs, memory.id)) }
                }
                Section("Files") {
                    if files.isEmpty { Text("No files available.").foregroundStyle(.secondary) }
                    ForEach(files) { file in Toggle(file.name, isOn: binding($fileIDs, file.id)) }
                }
                if let conflict {
                    Section("Project changed on another device") {
                        Button("Load saved scope") { use(conflict, keepChanges: false) }
                        Button("Keep my changes") { use(conflict, keepChanges: true) }
                    }
                }
                if let failure { Text(failure).font(.footnote).foregroundStyle(.secondary) }
                Button("Save project") { save() }
                    .disabled(saving || conflict != nil || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } else if let failure { InlineFailure(text: failure) { reload = UUID() } }
            else { ProgressView("Loading project sources…") }
        }.navigationTitle(project == nil ? "New project" : "Project scope").navigationBarTitleDisplayMode(.inline)
            .disabled(saving)
            .task(id: reload) { await load() }
    }

    private func binding<ID: Hashable>(_ selection: Binding<Set<ID>>, _ value: ID) -> Binding<Bool> {
        Binding(get: { selection.wrappedValue.contains(value) }, set: { selected in
            if selected { selection.wrappedValue.insert(value) }
            else { selection.wrappedValue.remove(value) }
        })
    }

    private func load() async {
        failure = nil
        do {
            async let chatResponse: Conversations = api.get("/api/conversations")
            async let memoryResponse: Memories = api.get("/api/chat/memories")
            async let fileResponse: ChatFiles = api.get("/api/chat/files")
            let (chats, notes, uploads) = try await (chatResponse, memoryResponse, fileResponse)
            try Task.checkCancellation()
            conversations = chats.conversations.filter {
                $0.kind == nil && $0.mode != .temporary && ($0.projectId == nil || $0.projectId == project?.id)
            }
            memories = notes.memories.filter { note in
                (note.kind == .decision || memoryIDs.contains(note.id)) &&
                    (note.projectId == nil || note.projectId == project?.id)
            }
            files = uploads.files
            discardUnavailable()
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    private func use(_ latest: ChatProject, keepChanges: Bool) {
        project = latest
        conflict = nil
        failure = nil
        if !keepChanges {
            name = latest.name
            conversationIDs = Set(latest.conversationIds)
            memoryIDs = Set(latest.memoryIds)
            fileIDs = Set(latest.fileIds)
        }
        discardUnavailable()
    }

    private func discardUnavailable() {
        if let conversations {
            conversationIDs.formIntersection(Set(conversations.map(\.id)).union(project?.conversationIds ?? []))
        }
        if let memories { memoryIDs.formIntersection(memories.map(\.id)) }
        if let files { fileIDs.formIntersection(files.map(\.id)) }
    }

    private func save() {
        let body = SaveProject(name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                               conversationIds: conversationIDs.sorted(), memoryIds: memoryIDs.sorted(),
                               fileIds: fileIDs.sorted(), baseRevision: project?.revision)
        saving = true
        failure = nil
        Task {
            defer { saving = false }
            do {
                let value: ChatProjects
                if let project { value = try await api.patch("\(projectsPath)/\(project.id)", body) }
                else { value = try await api.post(projectsPath, body) }
                update(value)
                dismiss()
            } catch APIError.status(409, let detail) {
                if let latest: ChatProjects = try? await api.get(projectsPath) {
                    update(latest)
                    conflict = latest.projects.first { $0.id == project?.id }
                }
                failure = detail ?? "Review the saved project scope before retrying."
            } catch { failure = error.localizedDescription }
        }
    }
}
