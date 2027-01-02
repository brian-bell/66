import SwiftUI

enum MacDestination: Hashable {
    case chat(Int), new, routines, watches, activity, settings
}

enum MacChatRoute: Hashable {
    case existing(Int, String?)
    case draft
}

@Observable final class MacChatSelection {
    private(set) var destination: MacDestination?
    private(set) var route: MacChatRoute?
    private(set) var input: ChatComposer?
    private(set) var visit = UUID()
    private(set) var newDraft: ChatComposer?
    private var drafts: [Int: ChatComposer] = [:]

    var listSelection: MacDestination? {
        get { destination }
        set {
            guard newValue != destination else { return }
            switch newValue {
            case .chat(let id): select(.chat(id), route: .existing(id, nil))
            case .new: createDraft()
            default: select(newValue, route: nil)
            }
        }
    }

    func select(_ destination: MacDestination?, route: MacChatRoute?) {
        guard self.destination != destination || self.route != route else { return }
        switch route {
        case .existing(let id, _):
            let draft = drafts[id] ?? ChatComposer()
            drafts[id] = draft
            input = draft
        case .draft:
            let draft = newDraft ?? ChatComposer()
            newDraft = draft
            input = draft
        case nil:
            input = nil
        }
        self.destination = destination
        self.route = route
        visit = UUID()
    }

    func createDraft() { select(.new, route: .draft) }

    func created(_ id: Int, input: ChatComposer) -> Bool {
        guard newDraft === input else { return false }
        drafts[id] = input
        newDraft = nil
        guard self.input === input else { return false }
        select(.chat(id), route: .existing(id, nil))
        return true
    }

    func canNavigate(from visit: UUID) -> Bool { self.visit == visit }
}

struct MacChats: View {
    @Environment(Session.self) private var session
    let api: API

    @State var sidebar = MacChatSelection()
    private var selection: MacDestination? { sidebar.destination }
    @State private var conversations: [Conversation]?
    @State private var failure: String?
    @State private var refresh = 0

    var body: some View {
        @Bindable var sidebar = sidebar
        NavigationSplitView {
            List(selection: $sidebar.listSelection) {
                Section {
                    Label("Routines", systemImage: "calendar").tag(MacDestination.routines)
                    Label("Watches", systemImage: "eye").tag(MacDestination.watches)
                    Label("Activity", systemImage: "waveform.path").tag(MacDestination.activity)
                    Label("Settings", systemImage: "gearshape").tag(MacDestination.settings)
                }
                Section("Chats") {
                    if sidebar.newDraft != nil {
                        Label("New chat", systemImage: "square.and.pencil").tag(MacDestination.new)
                    }
                    ForEach(conversations ?? []) { conversation in
                        Label(conversation.title, systemImage: icon(for: conversation))
                            .tag(MacDestination.chat(conversation.id))
                    }
                    if let failure {
                        InlineFailure(text: failure) { refresh += 1 }
                    } else if conversations == nil {
                        ProgressView("Loading chats…")
                    } else if conversations?.isEmpty == true {
                        Text("No chats yet").foregroundStyle(.secondary)
                    }
                }
            }
            .navigationSplitViewColumnWidth(min: 200, ideal: 250, max: 360)
            .toolbar {
                Button(action: newChat) { Label("New Chat", systemImage: "square.and.pencil") }
                    .keyboardShortcut("n")
                Menu {
                    Button("Refresh Chats") { refresh += 1 }
                    Button("Sign Out", role: .destructive) { session.signOut() }
                } label: {
                    Label("Chat Options", systemImage: "ellipsis.circle")
                }
            }
        } detail: {
            switch selection {
            case .new, .chat:
                if let route = sidebar.route, let input = sidebar.input { chat(route, input: input).id(route) }
            case .routines:
                NavigationStack { Routines(api: api, open: openFromCurrentVisit()) }
            case .watches:
                NavigationStack { MacWatches(api: api, open: open) }
            case .activity:
                NavigationStack { Activity(api: api, open: open) }
            case .settings:
                NavigationStack { Settings(api: api) }
            case nil:
                ContentUnavailableView("Select a chat", systemImage: "bubble.left")
            }
        }
        .onChange(of: selection) { _, destination in
            guard case .chat(let id) = destination else { return }
            session.lastChat = id
            if conversations?.contains(where: { $0.id == id }) != true { refresh += 1 }
        }
        .task(id: [session.wake, refresh]) { await load() }
        .task {
            if selection == nil, let id = session.lastChat { open(id, nil) }
        }
    }

    private func chat(_ route: MacChatRoute, input: ChatComposer) -> some View {
        let id: Int?
        let briefing: String?
        switch route {
        case .existing(let existing, let request): (id, briefing) = (existing, request)
        case .draft: (id, briefing) = (nil, nil)
        }
        let navigate = openFromCurrentVisit()
        return NavigationStack {
            Chat(api: api, conversationID: id, selectedBriefing: briefing, push: navigate,
                 newChat: newChat, retainedInput: input) { id in
                _ = sidebar.created(id, input: input)
                refresh += 1
            }
        }
    }

    private func openFromCurrentVisit() -> (Int, String?) -> Void {
        let visit = sidebar.visit
        return { id, briefing in
            if sidebar.canNavigate(from: visit) { open(id, briefing) }
            else { refresh += 1 }
        }
    }

    private func open(_ id: Int, _ briefing: String?) {
        sidebar.select(.chat(id), route: .existing(id, briefing))
    }

    private func newChat() {
        sidebar.createDraft()
    }

    private func load() async {
        do {
            let result: Conversations = try await api.get("/api/conversations")
            try Task.checkCancellation()
            conversations = result.conversations
            failure = nil
        } catch {
            guard !Task.isCancelled else { return }
            failure = error.localizedDescription
        }
    }

    private func icon(for conversation: Conversation) -> String {
        switch conversation.kind {
        case "briefing": return "sun.horizon"
        case "skill": return "magnifyingglass"
        default: break
        }
        return switch conversation.mode {
        case .temporary: "clock"
        case .project: "folder"
        case nil: "bubble.left"
        }
    }
}

private struct MacWatches: View {
    @Environment(Session.self) private var session
    let api: API
    let open: (Int, String?) -> Void
    @State private var watches: [Watch]?
    @State private var failure: String?
    @State private var refresh = 0

    var body: some View {
        List {
            ForEach(watches ?? []) { watch in
                NavigationLink {
                    WatchDetail(api: api, id: watch.id, open: open)
                } label: {
                    WatchRow(watch: watch)
                }
            }
            if let failure {
                InlineFailure(text: failure) { refresh += 1 }
            } else if watches == nil {
                ProgressView("Loading watches…")
            } else if watches?.isEmpty == true {
                ContentUnavailableView("No watches yet", systemImage: "eye", description: Text("Ask 66 in chat to draft a watch."))
            }
        }
        .navigationTitle("Watches")
        .toolbar {
            Button("Refresh Watches", systemImage: "arrow.clockwise") { refresh += 1 }
        }
        .task(id: [session.wake, refresh]) {
            while !Task.isCancelled {
                do {
                    let collection: WatchCollection = try await api.get("/api/watches")
                    try Task.checkCancellation()
                    watches = collection.watches
                    failure = nil
                } catch APIError.status(404, _) {
                    failure = "This server doesn’t support watches."
                    return
                } catch {
                    if !Task.isCancelled { failure = error.localizedDescription }
                }
                do { try await Task.sleep(for: .seconds(5)) }
                catch { return }
            }
        }
    }
}
