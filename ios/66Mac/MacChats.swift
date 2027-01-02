import SwiftUI

private enum MacDestination: Hashable {
    case chat(Int), new(UUID), routines, watches, activity, settings
}

private enum MacChatRoute: Hashable {
    case existing(Int, String?)
    case draft(UUID)
}

struct MacChats: View {
    @Environment(Session.self) private var session
    let api: API

    @State private var selection: MacDestination?
    @State private var chatRoute: MacChatRoute?
    @State private var conversations: [Conversation]?
    @State private var failure: String?
    @State private var refresh = 0

    var body: some View {
        NavigationSplitView {
            List(selection: Binding(get: { selection }, set: select)) {
                Section {
                    Label("Routines", systemImage: "calendar").tag(MacDestination.routines)
                    Label("Watches", systemImage: "eye").tag(MacDestination.watches)
                    Label("Activity", systemImage: "waveform.path").tag(MacDestination.activity)
                    Label("Settings", systemImage: "gearshape").tag(MacDestination.settings)
                }
                Section("Chats") {
                    if case .new = selection, let selection {
                        Label("New chat", systemImage: "square.and.pencil").tag(selection)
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
                if let chatRoute { chat(chatRoute).id(chatRoute) }
            case .routines:
                NavigationStack { Routines(api: api, open: open) }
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
        .task(id: [session.wake, refresh]) { await load() }
        .task {
            if selection == nil, let id = session.lastChat { open(id, nil) }
        }
    }

    private func chat(_ route: MacChatRoute) -> some View {
        let id: Int?
        let briefing: String?
        switch route {
        case .existing(let existing, let request): (id, briefing) = (existing, request)
        case .draft: (id, briefing) = (nil, nil)
        }
        return NavigationStack {
            Chat(api: api, conversationID: id, selectedBriefing: briefing, push: open, newChat: newChat) { id in
                if chatRoute == route { selection = .chat(id) }
                refresh += 1
            }
        }
    }

    private func select(_ destination: MacDestination?) {
        guard selection != destination else { return }
        switch destination {
        case .chat(let id):
            open(id, nil)
        case .new(let draft):
            selection = destination
            chatRoute = .draft(draft)
        default:
            selection = destination
            chatRoute = nil
        }
    }

    private func open(_ id: Int, _ briefing: String?) {
        selection = .chat(id)
        chatRoute = .existing(id, briefing)
        session.lastChat = id
        if conversations?.contains(where: { $0.id == id }) != true { refresh += 1 }
    }

    private func newChat() {
        select(.new(UUID()))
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
