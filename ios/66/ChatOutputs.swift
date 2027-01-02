import SwiftUI
import UniformTypeIdentifiers

struct SearchChat: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let path: String
    let select: (Int) -> Void
    @State private var search = ""
    @State private var page: Transcript?
    @State private var error: String?
    @State private var loading = false

    var body: some View {
        List {
            ForEach(page?.messages ?? []) { message in
                Button { select(message.id) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(message.role == "user" ? "You" : "66").font(.caption).foregroundStyle(.secondary)
                        Text(message.text).lineLimit(3).foregroundStyle(.primary)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if loading { ProgressView("Searching…") }
            else if let error { InlineFailure(text: error) { Task { await load() } } }
            else if page?.messages.isEmpty == true { Text("No matching messages.").foregroundStyle(.secondary) }
            if page?.earlier == true, let entry = page?.messages.last?.id {
                Button("More results") { Task { await load(before: entry) } }.disabled(loading)
            }
        }
        .navigationTitle("Search chat")
        .searchable(text: $search, prompt: "Find a message")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        .task(id: search) {
            page = nil
            error = nil
            loading = false
            guard !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            do {
                try await Task.sleep(for: .milliseconds(250))
                await load()
            } catch { }
        }
    }

    private func load(before: Int? = nil) async {
        let requested = search
        var query = URLComponents()
        query.queryItems = [URLQueryItem(name: "q", value: requested.trimmingCharacters(in: .whitespacesAndNewlines))]
        if let before { query.queryItems?.append(URLQueryItem(name: "before", value: String(before))) }
        guard let encoded = query.percentEncodedQuery else { return }
        loading = true
        error = nil
        defer { if !Task.isCancelled && requested == search { loading = false } }
        do {
            let value: Transcript = try await api.get("\(path)/search?\(encoded.replacingOccurrences(of: "+", with: "%2B"))")
            guard !Task.isCancelled, requested == search else { return }
            page = Transcript(messages: (before == nil ? [] : page?.messages ?? []) + value.messages, earlier: value.earlier)
        } catch {
            if !Task.isCancelled && requested == search { self.error = error.localizedDescription }
        }
    }
}

struct ChatTextEditor: View {
    @Environment(\.dismiss) private var dismiss
    let title, action: String
    let submit: (String) -> Void
    @State private var text: String

    init(title: String, initial: String, action: String, submit: @escaping (String) -> Void) {
        self.title = title
        self.action = action
        self.submit = submit
        _text = State(initialValue: initial)
    }

    var body: some View {
        TextEditor(text: $text).padding().accessibilityLabel(title)
            .navigationTitle(title).inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action) { submit(text.trimmingCharacters(in: .whitespacesAndNewlines)) }
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.unicodeScalars.count > 8_000)
                }
            }
    }
}

struct CreateArtifactEditor: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let path: String
    let message: Message
    let kind, requestID: String
    let created: (ChatArtifact) -> Void
    @State private var title = ""
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        Form {
            TextField("Title", text: $title)
            Section("Content") { MarkdownText(text: message.text) }
            if let failure { Text(failure).foregroundStyle(.secondary) }
        }.disabled(busy).interactiveDismissDisabled(busy)
            .navigationTitle(kind == "draft" ? "Save draft" : "Save comparison")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save).disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
    }

    private func save() {
        busy = true
        failure = nil
        let input = CreateArtifact(kind: kind, title: title.trimmingCharacters(in: .whitespacesAndNewlines), text: message.text,
                                   requestId: requestID, sourceTurnId: message.id)
        Task {
            defer { busy = false }
            do { created(try await api.post("\(path)/artifacts", input)) }
            catch { failure = error.localizedDescription }
        }
    }
}

struct ArtifactEditor: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let api: API
    let path: String
    let updated: (ChatArtifact) -> Void
    @State private var artifact: ChatArtifact
    @State private var draft: String
    @State private var conflict: ChatArtifact?
    @State private var busy = false
    @State private var error: String?
    @State private var refreshError: String?
    @State private var waitingForLatest = false
    @State private var pending: ReviseArtifact?
    @State private var restore: ChatArtifact.Revision?
    private var endpoint: String { "\(path)/artifacts/\(artifact.id)" }
    private var changed: Bool { draft != artifact.current.text }
    private var blocked: Bool { busy || waitingForLatest || conflict != nil }

    init(api: API, path: String, initial: ChatArtifact, updated: @escaping (ChatArtifact) -> Void) {
        self.api = api
        self.path = path
        self.updated = updated
        _artifact = State(initialValue: initial)
        _draft = State(initialValue: initial.current.text)
    }

    var body: some View {
        Form {
            Section("Revision \(artifact.current.revision)") {
                TextEditor(text: $draft).frame(minHeight: 180).accessibilityLabel("Output text")
                Button("Copy", systemImage: "doc.on.doc") { copyText(draft) }
            }
            if let conflict {
                Section("Latest revision · \(conflict.current.revision)") {
                    Text(conflict.current.text).textSelection(.enabled)
                    Button("Use latest version") { resolve(conflict, keepEdits: false) }
                    Button("Keep my edits") { resolve(conflict, keepEdits: true) }
                }
            }
            let prior = (artifact.revisions ?? []).filter { $0.revision != artifact.current.revision }
            if !prior.isEmpty {
                Section("Earlier revisions") {
                    ForEach(prior.sorted { $0.revision > $1.revision }) { revision in
                        Button("Restore revision \(revision.revision)") { restore = revision }.disabled(changed || blocked)
                    }
                }
            }
            if conflict != nil || waitingForLatest {
                Text("This output changed on another device. Review both versions before saving.").foregroundStyle(.secondary)
            }
            if let message = error ?? refreshError { Text(message).foregroundStyle(.secondary) }
        }.disabled(busy).interactiveDismissDisabled(changed || busy)
        .navigationTitle(artifact.title).inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(changed ? "Discard changes" : "Done") { dismiss() }.disabled(busy) }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save() }.disabled(blocked || !changed || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            #if os(macOS)
            ToolbarItem {
                Button("Reload", systemImage: "arrow.clockwise") { Task { await load() } }.disabled(busy)
            }
            #else
            ToolbarItem(placement: .bottomBar) {
                Button("Reload", systemImage: "arrow.clockwise") { Task { await load() } }.disabled(busy)
            }
            #endif
        }
        .confirmationDialog("Restore previous revision?", isPresented: Binding(get: { restore != nil }, set: { if !$0 { restore = nil } })) {
            if let restore { Button("Restore revision \(restore.revision)") { save(undo: restore.revision) } }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await load()
                do { try await Task.sleep(for: .seconds(3)) }
                catch { return }
            }
        }
    }

    private func resolve(_ latest: ChatArtifact, keepEdits: Bool) {
        if latest.current.revision != artifact.current.revision { restore = nil }
        artifact = latest
        if !keepEdits { draft = latest.current.text }
        conflict = nil
        pending = nil
        error = nil
        waitingForLatest = false
        updated(latest)
    }

    private func load() async {
        guard !busy else { return }
        do {
            let latest: ChatArtifact = try await api.get(endpoint)
            try Task.checkCancellation()
            guard !busy, latest.current.revision >= (conflict ?? artifact).current.revision else { return }
            refreshError = nil
            if latest.current.revision == artifact.current.revision {
                if latest != artifact { artifact = latest }
            } else if changed {
                conflict = latest
                waitingForLatest = false
            } else {
                resolve(latest, keepEdits: false)
            }
        } catch { if !Task.isCancelled && !busy { refreshError = error.localizedDescription } }
    }

    private func save(undo: Int? = nil) {
        guard !blocked else { return }
        let text = undo == nil ? draft : nil
        let input = pending.flatMap { $0.text == text && $0.undoRevision == undo ? $0 : nil }
            ?? ReviseArtifact(baseRevision: artifact.current.revision, requestId: requestID(), text: text, undoRevision: undo)
        pending = input
        busy = true
        error = nil
        Task {
            do {
                let value: ChatArtifact = try await api.post(endpoint, input)
                resolve(value, keepEdits: false)
            } catch APIError.status(409, _) {
                waitingForLatest = true
            } catch { self.error = error.localizedDescription }
            busy = false
            await load()
        }
    }
}
