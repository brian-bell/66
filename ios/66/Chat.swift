import SwiftUI
import UniformTypeIdentifiers

struct Chats: View {
    @Environment(Session.self) private var session
    let api: API
    let open: (Int, String?) -> Void
    let new: () -> Void
    @State private var conversations: [Conversation]?
    @State private var failure: String?
    @State private var request = UUID()
    @State private var startID = requestID()
    @State private var running = false

    var body: some View {
        Group {
            if let conversations {
                List {
                    if conversations.isEmpty { Text("No chats yet.").foregroundStyle(.secondary) }
                    ForEach(conversations) { conversation in
                        Button { open(conversation.id, nil) } label: {
                            Label(conversation.title, systemImage: "bubble.left")
                                .foregroundStyle(.primary).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    Button(action: startBriefing) { Label("Run briefing", systemImage: "sun.horizon") }
                        .disabled(running)
                    if let failure { Text(failure).foregroundStyle(.secondary) }
                }.refreshable { await load() }
            } else if let failure {
                FailureView(title: "Couldn’t reach 66", detail: failure) { request = UUID() }
            } else { ProgressView("Loading chats…") }
        }
        .navigationTitle("Chats")
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                NavigationLink { Settings(api: api) } label: { Label("Settings", systemImage: "gearshape") }
                Button(action: new) { Label("New chat", systemImage: "square.and.pencil") }
            }
        }
        .task(id: LoadID(wake: session.wake, request: request)) { await load() }
    }

    private struct LoadID: Hashable { let wake: Int; let request: UUID }
    private func load() async {
        do {
            let list: Conversations = try await api.get("/api/conversations")
            try Task.checkCancellation()
            conversations = list.conversations
            failure = nil
        } catch {
            guard !Task.isCancelled else { return }
            conversations = nil
            failure = "Check that Tailscale is connected on this iPhone."
        }
    }
    private func startBriefing() {
        guard !running else { return }
        running = true
        Task {
            defer { running = false }
            do {
                let run: BriefingRun = try await api.post("/api/briefings", StartBriefing(requestId: startID, routineId: nil))
                startID = requestID()
                failure = nil
                open(run.conversationId, run.requestId)
            } catch { failure = error.localizedDescription }
        }
    }
}

struct Chat: View {
    @Environment(Session.self) private var session
    let api: API
    let conversationID: Int?
    let selectedBriefing: String?
    let push: (Int, String?) -> Void
    let newChat: () -> Void

    @State private var createdID: Int?
    @State private var conversation: Conversation?
    @State private var transcript: Transcript?
    @State private var progress = Progress.idle
    @State private var connection = Connection.connecting
    @State private var draft = ""
    @State private var sending = false
    @State private var accepted = false
    @State private var pending: Turn?
    @State private var failure: String?
    @State private var reload = UUID()
    @State private var briefingID = requestID()
    @State private var briefingRuns: [BriefingRun] = []
    @State private var chosenBriefing: String?
    @State private var export: ChatExport?
    @State private var bottomVisible = true
    @State private var position = ScrollPosition()
    @FocusState private var composerFocused: Bool

    private enum Connection { case connecting, connected, reconnecting }
    private struct StreamKey: Hashable { let id: Int?; let wake: Int; let reload: UUID }
    private var id: Int? { conversationID ?? createdID }
    private var path: String { "/api/conversations/\(id ?? 0)" }
    private var isBriefing: Bool { conversation?.kind == "briefing" || selectedBriefing != nil }
    private var latestBriefing: String? { chosenBriefing ?? selectedBriefing ?? briefingRuns.first?.id }
    private var visibleMessages: [Message] {
        guard let messages = transcript?.messages else { return [] }
        guard isBriefing else { return messages }
        var current = false
        return messages.filter { message in
            if message.role == "user" { current = message.briefing?.requestId == latestBriefing && latestBriefing != nil }
            return current
        }
    }
    private var canSend: Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty && text.unicodeScalars.count <= 8_000 && !sending && progress.status != .running && !accepted
            && (id == nil || connection == .connected || pending != nil)
            && (!isBriefing || latestBriefing != nil)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                // Eager layout keeps expanded cards stable as the service appends new replies.
                VStack(alignment: .leading, spacing: 18) {
                    if let id, isBriefing {
                        if let target = latestBriefing {
                            BriefingCard(api: api, conversation: id, requestID: target).id(target)
                        } else if connection == .connected {
                            Text("Run a briefing before asking about its results.").foregroundStyle(.secondary)
                        }
                        if briefingRuns.count > 1 {
                            Menu("Past briefings") {
                                ForEach(briefingRuns) { run in
                                    Button(run.date) { chosenBriefing = run.id }
                                }
                            }
                        }
                    }
                    if transcript?.earlier == true { Text("Earlier messages are in the chat export.").font(.footnote).foregroundStyle(.secondary) }
                    if let transcript, transcript.messages.isEmpty, !isBriefing { Text("No messages yet.").foregroundStyle(.secondary) }
                    if id == nil {
                        Card {
                            Skyline().clipShape(.rect(cornerRadius: 8))
                            Text("Start a conversation").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                            Text("Your conversation is saved on the host.").foregroundStyle(.secondary)
                        }.padding(.top, 28)
                    }
                    if id != nil, transcript == nil, connection == .reconnecting {
                        Text("Couldn’t reach 66").font(.headline)
                        Text("Check that Tailscale is connected on this iPhone.").foregroundStyle(.secondary)
                    }
                    if let id {
                        ForEach(visibleMessages) { message in
                            ChatRow(message: message, api: api, conversation: id, open: push)
                        }
                    }
                    if !progress.partial.isEmpty { MarkdownText(text: progress.partial).accessibilityIdentifier("partial-reply") }
                    if let id, conversation?.kind == "skill", !hasSkillReport {
                        SkillProgress(api: api, conversation: id)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(16)
            }
            .defaultScrollAnchor(isBriefing ? .top : .bottom, for: .initialOffset)
            .scrollPosition($position)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY < 56
            } action: { _, nearLatest in bottomVisible = nearLatest }
            .onChange(of: transcript) { _, _ in if bottomVisible { position.scrollTo(edge: .bottom) } }
            .onChange(of: progress.partial) { _, _ in if bottomVisible { position.scrollTo(edge: .bottom) } }
            .overlay(alignment: .bottomTrailing) {
                if !bottomVisible {
                    Button { position.scrollTo(edge: .bottom) } label: {
                        Label("Jump to latest", systemImage: "arrow.down").labelStyle(.iconOnly).foregroundStyle(Color.ink)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.circle).padding()
                }
            }
            composer
        }
        .background(Color.ink)
        .toolbarBackground(Color.ink, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .navigationTitle(conversation?.title ?? (isBriefing ? "Briefing" : "New chat"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if id != nil { Button("New chat", systemImage: "square.and.pencil", action: newChat) }
                    Button("Run briefing", systemImage: "sun.horizon", action: startBriefing)
                    if id != nil { Button("Export chat", systemImage: "square.and.arrow.up", action: loadExport) }
                } label: { Label("Conversation options", systemImage: "ellipsis.circle") }
            }
        }
        .sheet(item: $export) { item in
            ExportSheet(item: item)
        }
        .task(id: StreamKey(id: id, wake: session.wake, reload: reload)) {
            if let id { await stream(id) }
        }
        .task(id: id) {
            if let id { session.lastChat = id }
        }
    }

    private var hasSkillReport: Bool { transcript?.messages.contains { $0.skillReport != nil } == true }
    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let status = failure ?? statusText {
                ViewThatFits(in: .horizontal) {
                    HStack { Text(status); retryButton }
                    VStack(alignment: .leading) { Text(status); retryButton }
                }.font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("chat-status")
            }
            HStack(alignment: .bottom) {
                TextField(isBriefing ? "Ask a follow-up…" : "Message 66…", text: $draft, axis: .vertical)
                    .accessibilityIdentifier("chat-message").focused($composerFocused).lineLimit(1...5).padding(10)
                    .background(Color.panel, in: .rect(cornerRadius: 12))
                Button(action: send) {
                    Label("Send", systemImage: "arrow.up").labelStyle(.iconOnly).foregroundStyle(Color.ink)
                }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.circle).controlSize(.large).disabled(!canSend)
            }
        }.padding(.horizontal, 16).padding(.vertical, 8).background(.bar)
    }

    @ViewBuilder private var retryButton: some View {
        if let submission = progress.retrySubmissionId, connection == .connected {
            Button("Retry") { retry(submission) }.foregroundStyle(Color.gold).disabled(sending || accepted)
        } else if connection == .reconnecting {
            Button("Try again") { reload = UUID() }.foregroundStyle(Color.gold)
        }
    }

    private var statusText: String? {
        if id != nil {
            if connection == .reconnecting { return "Connection lost. Reconnecting…" }
            if connection == .connecting { return "Connecting…" }
        }
        if draft.unicodeScalars.count > 8_000 { return "Keep your message to 8,000 characters or fewer." }
        if sending { return "Sending…" }
        if progress.status == .running { return "66 is replying…" }
        if accepted { return "Message accepted" }
        if progress.status == .interrupted { return "Reply interrupted by a restart." }
        if progress.historySummaryFailed == true { return "Couldn’t summarize earlier messages. Try again." }
        if progress.status == .failed { return "66 couldn’t finish the reply. Try again." }
        return nil
    }

    private func stream(_ id: Int) async {
        var delays = ReconnectDelay()
        while !Task.isCancelled {
            do {
                let summary: Conversation = try await api.get("/api/conversations/\(id)")
                try Task.checkCancellation()
                conversation = summary
                if summary.kind == "briefing" {
                    let runs: [BriefingRun] = try await api.get("/api/conversations/\(id)/briefings")
                    try Task.checkCancellation()
                    briefingRuns = runs
                }
                try await api.events(id) { event in
                    try Task.checkCancellation()
                    guard case let .update(snapshot, next) = event else { return }
                    if let snapshot { transcript = snapshot }
                    progress = next
                    accepted = false
                    connection = .connected
                    delays.reset()
                }
            } catch APIError.status(401, _) { return }
            catch APIError.status(404, _) {
                failure = "Couldn’t find this chat. Go back to Chats."
                connection = .reconnecting
                return
            } catch {
                guard !Task.isCancelled else { return }
            }
            guard !Task.isCancelled else { return }
            connection = .reconnecting
            try? await Task.sleep(for: delays.next())
        }
    }

    private func send() {
        guard canSend else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let turn = pending.flatMap { $0.text == text && $0.briefingRequestId == latestBriefing ? $0 : nil }
            ?? Turn(text: text, requestId: requestID(), briefingRequestId: isBriefing ? latestBriefing : nil)
        pending = turn
        sending = true
        failure = nil
        composerFocused = false
        Task {
            defer { sending = false }
            do {
                let thread: Int
                if let id { thread = id }
                else {
                    let created: CreatedConversation = try await api.post("/api/conversations", RequestID(requestId: turn.requestId))
                    thread = created.id
                    createdID = thread
                }
                let _: TurnAccepted = try await api.post("/api/conversations/\(thread)/turns", turn)
                pending = nil
                if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text { draft = "" }
                if progress.status != .running && transcript?.messages.last?.text != text { accepted = true }
                reload = UUID()
            } catch { failure = error.localizedDescription }
        }
    }

    private func retry(_ submission: Int) {
        sending = true
        failure = nil
        Task {
            defer { sending = false }
            do {
                let _: TurnAccepted = try await api.post("\(path)/turns/retry", RetryTurn(submissionId: submission))
                reload = UUID()
            } catch { failure = error.localizedDescription }
        }
    }

    private func startBriefing() {
        Task {
            do {
                let run: BriefingRun = try await api.post("/api/briefings", StartBriefing(requestId: briefingID, routineId: nil))
                briefingID = requestID()
                push(run.conversationId, run.requestId)
            } catch { failure = error.localizedDescription }
        }
    }

    private func loadExport() {
        Task {
            do { export = ChatExport(data: try await api.data("\(path)/export", timeout: 30)) }
            catch { failure = error.localizedDescription }
        }
    }
}

private struct ChatExport: Identifiable {
    let id = UUID()
    let data: Data
}

private struct ExportSheet: UIViewControllerRepresentable {
    let item: ChatExport
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let attachment = NSItemProvider()
        attachment.suggestedName = "66-chat.json"
        let data = item.data
        attachment.registerDataRepresentation(for: .json, visibility: .all) { complete in
            complete(data, nil)
            return nil
        }
        let configuration = UIActivityItemsConfiguration(itemProviders: [attachment])
        configuration.metadataProvider = { $0 == .title ? "66-chat.json" : nil }
        return UIActivityViewController(activityItemsConfiguration: configuration)
    }
    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private struct ChatRow: View {
    let message: Message
    let api: API
    let conversation: Int
    let open: (Int, String?) -> Void

    var body: some View {
        if message.role == "user" {
            Text(message.text).textSelection(.enabled).padding(12).background(Color.outgoing, in: .rect(cornerRadius: 14))
                .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 24)
        } else if let report = message.skillReport {
            ResearchCard(report: report.report)
        } else if message.skillOffer == true {
            SkillOfferCard(api: api, conversation: conversation, entry: message.id, open: open)
        } else if message.skillDraft == true {
            SkillDraftCard(api: api, conversation: conversation, entry: message.id)
        } else if message.routineDraft == true {
            RoutineDraftCard(api: api, conversation: conversation, entry: message.id, open: open)
        } else {
            MarkdownText(text: message.text)
        }
    }
}
