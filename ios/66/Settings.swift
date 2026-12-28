import SwiftUI

struct Settings: View {
    @Environment(Session.self) private var session
    let api: API
    @State private var status = "Checking…"

    var body: some View {
        List {
            Section {
                NavigationLink { ProfileSettings(api: api) } label: {
                    Label { VStack(alignment: .leading) { Text("About you"); Text("What 66 keeps in mind").font(.footnote).foregroundStyle(.secondary) } }
                    icon: { Image(systemName: "person.crop.circle").foregroundStyle(Color.gold) }
                }
                NavigationLink { MemorySettings(api: api) } label: {
                    Label { Text("Memories") }
                    icon: { Image(systemName: "bookmark").foregroundStyle(Color.gold) }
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
    @Environment(\.dismiss) private var dismiss
    @State private var saved: Memories?
    @State private var removal: Memories.Item?
    @State private var busy = false
    @State private var failure: String?
    private let path = "/api/chat/memories"
    private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            Section {
                TextField("A decision, preference or project detail", text: $draft, axis: .vertical)
                    .lineLimit(2...6).accessibilityLabel("New memory").disabled(busy)
                if text.unicodeScalars.count > 1_000 {
                    Text("Keep your memory to 1,000 characters or fewer.").font(.footnote).foregroundStyle(.secondary)
                }
                Button("Save memory") { Task { await update(.save(text)) } }
                    .disabled(saved == nil || busy || text.isEmpty || text.unicodeScalars.count > 1_000)
            } footer: {
                Text("66 can share memories with the model in future chats. Recognized draft requests omit saved notes, but chat history can still contain personal details. Keep secrets out of memories.")
            }
            if let failure { InlineFailure(text: failure) { Task { await update(.load) } } }
            if let saved {
                Section {
                    if saved.memories.isEmpty { Text("No saved memories yet.").foregroundStyle(.secondary) }
                    ForEach(saved.memories) { memory in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(memory.text).textSelection(.enabled)
                            Button("Forget", role: .destructive) { removal = memory }
                                .buttonStyle(.borderless).disabled(busy)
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
        } message: { _ in Text("Past conversations and exports will still contain any details you shared.") }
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
                saved = try await api.post(path, SaveMemory(text: text))
                if fromChat { dismiss() }
                draft = ""
            case .remove(let id):
                let data = try await api.data("\(path)/\(id)", method: "DELETE")
                saved = try JSONDecoder().decode(Memories.self, from: data)
            }
            failure = nil
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
}
