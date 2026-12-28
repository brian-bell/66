import SwiftUI
import PhotosUI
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
    @State private var echo: Turn?
    @State private var echoBaseline: Int?
    @State private var echoEntryID: Int?
    @State private var capabilities: ChatCapabilities?
    @State private var effort = false
    @State private var pickerOpen = false
    @State private var photo: PhotosPickerItem?
    @State private var image: ChatImage?
    @State private var importing = false
    @State private var savingMemory: MemoryDraft?
    @State private var loadingEarlier = false
    @State private var historyError: String?
    @State private var stopping = false
    @State private var briefingTarget: BriefingRun?
    @State private var failure: String?
    @State private var reload = UUID()
    @State private var briefingID = requestID()
    @State private var briefingRuns: [BriefingRun] = []
    @State private var chosenBriefing: String?
    @State private var export: ChatExport?
    @State private var bottomVisible = true
    @State private var position = ScrollPosition()
    @FocusState private var composerFocused: Bool

    private struct MemoryDraft: Identifiable { let id = UUID(); let text: String }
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
    private var ordinary: Bool { !isBriefing && conversation?.kind == nil }
    private var canSend: Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return (!text.isEmpty || image != nil) && text.unicodeScalars.count <= 8_000
            && !sending && !stopping && !importing && progress.status != .running && !accepted
            && (id == nil || connection == .connected || pending != nil)
            && (!isBriefing || (briefingTarget?.id == latestBriefing && briefingTarget?.status == "completed"))
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                // Eager layout keeps expanded cards stable as the service appends new replies.
                VStack(alignment: .leading, spacing: 18) {
                    if let id, isBriefing {
                        if let target = latestBriefing {
                            BriefingCard(api: api, conversation: id, requestID: target) { briefingTarget = $0 }.id(target)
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
                    if transcript?.earlier == true, let first = transcript?.messages.first {
                        Button(loadingEarlier ? "Loading…" : "Load earlier messages") { earlier(before: first.id) }
                            .buttonStyle(.bordered).disabled(loadingEarlier)
                        if let historyError { Text(historyError).font(.footnote).foregroundStyle(.secondary) }
                    }
                    if let transcript, transcript.messages.isEmpty, !isBriefing, echo == nil { Text("No messages yet.").foregroundStyle(.secondary) }
                    if id == nil && echo == nil {
                        Card {
                            Skyline().clipShape(.rect(cornerRadius: 8))
                            Text("Start a conversation").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                            Text("Your conversation is saved on the host.").foregroundStyle(.secondary)
                            if capabilities?.web == true {
                                Button { draft = "Search the web for "; composerFocused = true } label: {
                                    Label("Search the web", systemImage: "globe")
                                }.disabled(!draft.isEmpty)
                            }
                        }.padding(.top, 28)
                    }
                    if id != nil, transcript == nil, connection == .reconnecting {
                        Text("Couldn’t reach 66").font(.headline)
                        Text("Check that Tailscale is connected on this iPhone.").foregroundStyle(.secondary)
                    }
                    if let id {
                        ForEach(visibleMessages) { message in
                            ChatRow(message: message, api: api, conversation: id, open: push)
                                .id(message.id)
                                .contextMenu {
                                    if !message.text.isEmpty {
                                        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
                                        if ordinary {
                                            Button("Save to memories", systemImage: "bookmark") {
                                                savingMemory = MemoryDraft(text: message.text)
                                            }
                                        }
                                        Button("Quote", systemImage: "quote.bubble") {
                                            draft += (draft.isEmpty ? "" : "\n") + "> " + message.text.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n"
                                            composerFocused = true
                                        }
                                    }
                                }
                        }
                    }
                    if let echo { Outgoing(text: echo.text, image: echo.image).opacity(0.8) }
                    if !progress.partial.isEmpty { MarkdownText(text: progress.partial).accessibilityIdentifier("partial-reply") }
                    if let id, conversation?.kind == "skill", !hasSkillReport {
                        SkillProgress(api: api, conversation: id)
                    }
                }.scrollTargetLayout().frame(maxWidth: .infinity, alignment: .leading).padding(16)
            }
            .defaultScrollAnchor(isBriefing ? .top : .bottom, for: .initialOffset)
            .scrollPosition($position)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY < 56
            } action: { _, nearLatest in bottomVisible = nearLatest }
            .onChange(of: transcript?.messages.last?.id) { old, _ in
                if bottomVisible && (!isBriefing || old != nil) { position.scrollTo(edge: .bottom) }
            }
            .onChange(of: echo?.requestId) { _, value in if value != nil { position.scrollTo(edge: .bottom) } }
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
                    Button("Memories", systemImage: "bookmark") { savingMemory = MemoryDraft(text: "") }
                    Button("Run briefing", systemImage: "sun.horizon", action: startBriefing)
                    if id != nil { Button("Export chat", systemImage: "square.and.arrow.up", action: loadExport) }
                } label: { Label("Conversation options", systemImage: "ellipsis.circle") }
            }
        }
        .sheet(item: $savingMemory) { memory in
            NavigationStack {
                MemorySettings(api: api, draft: memory.text, fromChat: !memory.text.isEmpty)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(memory.text.isEmpty ? "Done" : "Cancel") { savingMemory = nil }
                        }
                    }
            }.tint(.gold)
        }
        .photosPicker(isPresented: $pickerOpen, selection: $photo, matching: .images)
        .task(id: photo) {
            guard let photo else { return }
            importing = true
            defer { if !Task.isCancelled { importing = false; self.photo = nil } }
            do {
                guard let data = try await photo.loadTransferable(type: Data.self),
                      let attachment = await ChatImage.prepare(data) else { throw APIError.response }
                try Task.checkCancellation()
                image = attachment
                failure = nil
            } catch { if !Task.isCancelled { failure = "Couldn’t attach this image. Try a different photo." } }
        }
        .task(id: session.wake) {
            capabilities = try? await api.get("/api/chat/capabilities")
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
            if let activity = liveActivity {
                ReplyActivity(title: activity, effort: stopping ? nil : progress.reasoningLabel)
            }
            if let status = failure ?? statusText {
                ViewThatFits(in: .horizontal) {
                    HStack { Text(status); retryButton }
                    VStack(alignment: .leading) { Text(status); retryButton }
                }.font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("chat-status")
            }
            if isBriefing, let target = briefingTarget, target.id == latestBriefing {
                Label(target.status == "completed" ? "Briefing · \(target.date)" : "Briefing · \(target.status)",
                      systemImage: "calendar").font(.caption).foregroundStyle(.secondary)
            }
            if importing { ProgressView("Preparing photo…").font(.footnote) }
            if let image {
                HStack {
                    PhotoThumbnail(image: image).frame(width: 64, height: 64)
                    Text("Attached photo").font(.footnote)
                    Spacer()
                    Button("Remove photo", systemImage: "xmark.circle.fill") { self.image = nil }
                        .labelStyle(.iconOnly).frame(width: 44, height: 44)
                }.disabled(sending)
            }
            if effort {
                Button { effort = false } label: {
                    Label("Think harder", systemImage: "xmark.circle").font(.footnote.weight(.medium))
                }.buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(sending)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if ordinary, let capabilities, capabilities.images || capabilities.reasoning {
                    Menu {
                        if capabilities.images {
                            Button(image == nil ? "Attach photo" : "Replace photo", systemImage: "photo") { pickerOpen = true }
                        }
                        if capabilities.reasoning {
                            Picker("Reasoning for this message", selection: $effort) {
                                Label("Automatic", systemImage: "sparkles").tag(false)
                                Label("Think harder", systemImage: "brain").tag(true)
                            }.pickerStyle(.inline)
                        }
                    } label: {
                        Label("Message options", systemImage: "plus").labelStyle(.iconOnly).frame(width: 44, height: 44)
                            .background(Color.panel, in: .circle)
                    }.disabled(importing || sending)
                }
                TextField(isBriefing ? "Ask a follow-up…" : "Message 66…", text: $draft, axis: .vertical)
                    .accessibilityIdentifier("chat-message").focused($composerFocused).lineLimit(1...5).padding(10)
                    .frame(minHeight: 44).background(Color.panel, in: .rect(cornerRadius: 14)).disabled(sending)
                if let active = progress.activeSubmissionId, progress.status == .running {
                    Button { stop(active) } label: {
                        Label("Stop", systemImage: "stop.fill").labelStyle(.iconOnly).foregroundStyle(Color.ink)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.circle).controlSize(.large).disabled(stopping)
                } else {
                    Button(action: send) {
                        Label("Send", systemImage: "arrow.up").labelStyle(.iconOnly).foregroundStyle(Color.ink)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.circle).controlSize(.large).disabled(!canSend)
                }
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

    private var liveActivity: String? {
        guard failure == nil, connection != .reconnecting else { return nil }
        if stopping { return "Stopping…" }
        if let activity = progress.liveActivity { return activity }
        if sending { return echo?.image == nil ? "Sending message…" : "Sending photo…" }
        if accepted { return "Waiting for reply…" }
        return nil
    }

    private var statusText: String? {
        if id != nil && connection == .reconnecting { return "Connection lost. Reconnecting…" }
        if liveActivity != nil { return nil }
        if id != nil && connection == .connecting { return "Connecting…" }
        if draft.unicodeScalars.count > 8_000 { return "Keep your message to 8,000 characters or fewer." }
        if progress.stopped == true { return "Reply stopped." }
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
                    if let snapshot {
                        transcript = transcript?.merging(snapshot) ?? snapshot
                        if let echo, snapshot.messages.contains(where: {
                            if let echoEntryID { return $0.id == echoEntryID }
                            return $0.id > (echoBaseline ?? 0) && $0.role == "user" && $0.text == echo.text
                        }) { self.echo = nil }
                    }
                    progress = next
                    if echo == nil || next.status == .running { accepted = false }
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
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = trimmed.isEmpty ? "Describe this image" : trimmed
        let high = ordinary && effort ? "high" : nil
        let target = isBriefing ? latestBriefing : nil
        let turn = pending.flatMap {
            $0.text == text && $0.briefingRequestId == target && $0.image == image && $0.effort == high ? $0 : nil
        } ?? Turn(text: text, requestId: requestID(), briefingRequestId: target, effort: high, image: image)
        echoEntryID = nil
        echoBaseline = transcript?.messages.last?.id
        echo = turn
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
                let result: TurnAccepted = try await api.post("/api/conversations/\(thread)/turns", turn,
                                                              timeout: turn.image == nil ? 15 : 60)
                echoEntryID = result.entryId
                if let entryID = result.entryId, transcript?.messages.contains(where: { $0.id == entryID }) == true {
                    echo = nil
                }
                pending = nil
                draft = ""
                image = nil
                effort = false
                accepted = echo != nil
                if connection != .connected { reload = UUID() }
            } catch {
                echo = nil
                failure = error.localizedDescription
            }
        }
    }

    private func stop(_ submission: Int) {
        guard !stopping else { return }
        stopping = true
        failure = nil
        Task {
            defer { stopping = false }
            do {
                let body = try JSONEncoder().encode(RetryTurn(submissionId: submission))
                _ = try await api.data("\(path)/stop", method: "POST", body: body)
            } catch { failure = error.localizedDescription; reload = UUID() }
        }
    }

    private func earlier(before: Int) {
        guard !loadingEarlier else { return }
        loadingEarlier = true
        historyError = nil
        Task {
            defer { loadingEarlier = false }
            do {
                let page: Transcript = try await api.get("\(path)/messages?before=\(before)")
                guard let current = transcript, current.messages.first?.id == before else { return }
                let anchor = visibleMessages.first?.id
                transcript = Transcript(messages: page.messages + current.messages, earlier: page.earlier)
                if let anchor { position.scrollTo(id: anchor, anchor: .top) }
            } catch { historyError = "Couldn’t load earlier messages. Try again." }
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

private struct ReplyActivity: View {
    let title: String
    let effort: String?
    @State private var started = Date()

    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small).tint(.gold).accessibilityHidden(true)
            Text(title).font(.footnote.weight(.medium))
            Spacer(minLength: 0)
            if let effort {
                Text(effort).font(.caption.weight(.medium)).foregroundStyle(Color.gold)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Color.gold.opacity(0.12), in: .capsule)
            }
            TimelineView(.periodic(from: started, by: 1)) { context in
                let seconds = Int(context.date.timeIntervalSince(started))
                if seconds >= 5 {
                    Text("\(seconds)s").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
            }.accessibilityHidden(true)
        }.accessibilityElement(children: .combine).accessibilityIdentifier("live-activity")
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
            Outgoing(text: message.text, image: message.image)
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
            if message.incomplete { Text("Incomplete reply").font(.caption).foregroundStyle(.secondary) }
        }
    }
}

private struct Outgoing: View {
    let text: String
    let image: ChatImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let image { PhotoThumbnail(image: image).frame(maxHeight: 240) }
            Text(text).textSelection(.enabled)
        }
        .padding(12).background(Color.outgoing, in: .rect(cornerRadius: 20))
        .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 24)
    }
}

private struct PhotoThumbnail: View {
    let image: ChatImage
    var body: some View {
        if let decoded = UIImage(data: image.data) {
            Image(uiImage: decoded).resizable().scaledToFit().clipShape(.rect(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.white.opacity(0.1), lineWidth: 1) }
                .accessibilityLabel("Attached photo")
        }
    }
}

extension ChatImage {
    static func prepare(_ data: Data) async -> ChatImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else { return nil }
        for size in [2048, 1280] {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: size
            ]
            if let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
               let bytes = UIImage(cgImage: thumb).jpegData(compressionQuality: 0.86), bytes.count <= 3_000_000 {
                return ChatImage(mimeType: "image/jpeg", data: bytes)
            }
        }
        return nil
    }
}
