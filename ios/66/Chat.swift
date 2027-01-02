import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import PDFKit
import ImageIO
#if os(macOS)
import AppKit
#else
import UIKit
#endif

#if os(iOS)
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
                            Label(conversation.title, systemImage: conversation.mode == .temporary ? "clock" :
                                    conversation.mode == .project ? "folder" : "bubble.left")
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
            failure = "Check that Tailscale is connected on this device."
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

#endif

@Observable final class ChatComposer {
    var createdID: Int?
    var draft = ""
    var sending = false
    var accepted = false
    var pending: Turn?
    var echo: Turn?
    var echoFiles: [String] = []
    var echoBaseline: Int?
    var echoEntryID: Int?
    var effort = false
    var image: ChatImage?
    var importing = false
    var attachments: [AttachmentDraft] = []
    var pdfSelection: PDFSelection?
    var pendingPDFs: [PDFSelection] = []
    var cancelUpload = false
    var removingFile: String?
    var draftMode: ChatContextMode?
    var draftProject: ChatProject?
    var controlMode = false
    var steerTarget: Int?
    var lastControl: TurnControl?
    var lastRevision: ReplyRevision?
    var failure: String?

    var retryingSend: Bool { pending != nil || lastControl != nil }
    var locked: Bool { sending || retryingSend }
    var canStartSend: Bool { !sending && !importing && removingFile == nil }

    func canRemoveAttachment(_ id: String) -> Bool {
        !sending && !importing && removingFile == nil && pending?.parts?.items.contains { $0.id == id } != true
    }

    func turn(or proposed: @autoclosure () -> Turn) -> Turn { pending ?? proposed() }

    func sendFailed(_ error: Error, wasRetry: Bool) {
        // A rejection of a retry does not prove the original request was rejected.
        if !wasRetry, case APIError.status(let code, _) = error, [400, 403, 404, 409, 413, 415, 422].contains(code) {
            pending = nil
            lastControl = nil
        }
        failure = error.localizedDescription
    }

    func checkUploadCancelled() throws {
        if cancelUpload { throw CancellationError() }
    }
}

struct Chat: View {
    @Environment(Session.self) private var session
    let api: API
    let conversationID: Int?
    let selectedBriefing: String?
    let push: (Int, String?) -> Void
    let newChat: () -> Void
    var retainedInput: ChatComposer? = nil
    var onCreated: ((Int) -> Void)? = nil

    @State private var localInput = ChatComposer()
    private var input: ChatComposer { retainedInput ?? localInput }

    @State private var conversation: Conversation?
    @State private var transcript: Transcript?
    @State private var progress = Progress.idle
    @State private var connection = Connection.connecting
    @State private var capabilities: ChatCapabilities?
    @State private var pickerOpen = false
    @State private var multiPhotoPicker = false
    @State private var photo: PhotosPickerItem?
    @State private var photos: [PhotosPickerItem] = []
    @State private var filePicker = false
    @State private var attachmentPreview: AttachmentDraft?
    @State private var savingMemory: MemoryDraft?
    @State private var inspectingContext: Message?
    @State private var choosingProject = false
    @State private var loadingEarlier = false
    @State private var historyError: String?
    @State private var stopping = false
    @State private var editingControl: ConversationControls.Item?
    @State private var editingMessage: Message?
    @State private var searching = false
    @State private var historyWindow: Transcript?
    @State private var selectedHistoryID: Int?
    @State private var artifacts: [ChatArtifact] = []
    @State private var recentBriefing = false
    @State private var selectedArtifact: ChatArtifact?
    @State private var makingArtifact: ArtifactDraft?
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

    private struct MemoryDraft: Identifiable {
        let id = UUID()
        let text: String
        var source: MemorySource?
    }
    private struct ArtifactDraft: Identifiable { let id = requestID(); let message: Message; let kind: String }
    private enum Connection { case connecting, connected, reconnecting }
    private struct StreamKey: Hashable { let id: Int?; let wake: Int; let reload: UUID }
    private var id: Int? { conversationID ?? input.createdID }
    private var path: String { "/api/conversations/\(id ?? 0)" }
    private var isBriefing: Bool { conversation?.kind == "briefing" || selectedBriefing != nil }
    private var latestBriefing: String? { chosenBriefing ?? selectedBriefing ?? briefingRuns.first?.id }
    private var shownTranscript: Transcript? { historyWindow ?? transcript }
    private var visibleMessages: [Message] {
        guard let messages = shownTranscript?.messages else { return [] }
        guard isBriefing else { return messages }
        var current = false
        return messages.filter { message in
            if message.role == "user" { current = message.briefing?.requestId == latestBriefing && latestBriefing != nil }
            return current
        }
    }
    private var ordinary: Bool { !isBriefing && conversation?.kind == nil }
    private var mode: ChatContextMode? { conversation?.mode ?? input.draftMode }
    private var isTemporary: Bool { mode == .temporary }
    private var projectID: String? { conversation?.projectId ?? input.draftProject?.id }
    private var contextSelectable: Bool {
        id == nil && capabilities?.privateContext == true && !input.sending && input.pending == nil && !input.importing
            && input.attachments.isEmpty && input.image == nil && input.pdfSelection == nil
    }
    private var controlsEnabled: Bool { ordinary && capabilities?.conversationControls == true }
    private var queueing: Bool { controlsEnabled && (input.controlMode || progress.controls?.paused == true) }
    private var sendingControl: Bool {
        controlsEnabled && (progress.status == .running || input.steerTarget != nil || queueing || input.lastControl?.text == input.draft.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    private var canSend: Bool {
        guard input.canStartSend, !stopping, input.pdfSelection == nil else { return false }
        if input.retryingSend { return true }
        let text = input.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasInput = sendingControl ? !text.isEmpty && input.attachments.isEmpty && input.image == nil : !text.isEmpty || input.image != nil || !input.attachments.isEmpty
        return hasInput && text.unicodeScalars.count <= 8_000
            && (progress.status != .running || sendingControl) && !input.accepted
            && (id == nil || connection == .connected)
            && (!isBriefing || (briefingTarget?.id == latestBriefing && briefingTarget?.status == "completed"))
    }

    var body: some View {
        @Bindable var input = input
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
                    if shownTranscript?.earlier == true, let first = shownTranscript?.messages.first {
                        Button(loadingEarlier ? "Loading…" : "Load earlier messages") { earlier(before: first.id) }
                            .buttonStyle(.bordered).disabled(loadingEarlier)
                    }
                    if let transcript, transcript.messages.isEmpty, !isBriefing, input.echo == nil { Text("No messages yet.").foregroundStyle(.secondary) }
                    if id == nil && input.echo == nil {
                        Card {
                            Skyline().clipShape(.rect(cornerRadius: 8))
                            Text("Start a conversation").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                            if recentBriefing && mode == nil {
                                Button("What changed since my briefing?", systemImage: "sun.horizon") {
                                    input.draft = "What changed since my briefing?"
                                    composerFocused = true
                                }.disabled(!input.draft.isEmpty || input.locked)
                            }
                        }.padding(.top, 28)
                    }
                    if id != nil, transcript == nil, connection == .reconnecting {
                        Text("Couldn’t reach 66").font(.headline)
                        Text("Check that Tailscale is connected on this device.").foregroundStyle(.secondary)
                    }
                    if let id {
                        ForEach(visibleMessages) { message in
                            VStack(alignment: .leading, spacing: 6) {
                                if let correction = progress.controls?.items.first(where: { $0.entryId == message.id && $0.status == "applied" }) {
                                    Text(correction.stateLabel).font(.caption.weight(.semibold)).foregroundStyle(Color.gold)
                                        .frame(maxWidth: .infinity, alignment: .trailing)
                                }
                                messageRow(message, conversation: id)
                            }.id(message.id)
                            #if os(iOS)
                            .contextMenu { messageActions(message) }
                            #endif
                            ForEach(artifacts.filter { $0.sourceTurnId == message.id }) { artifact in
                                Button { selectedArtifact = artifact } label: { Label(artifact.title, systemImage: "doc.text") }
                                    .buttonStyle(.bordered)
                            }
                            if controlsEnabled, !isTemporary, message.completion == "length", message.id == transcript?.messages.last?.id {
                                Button("Continue", systemImage: "arrow.turn.down.right") { revise("continue", message: message) }
                                    .buttonStyle(.bordered).disabled(input.sending || progress.status == .running)
                            }
                        }
                    }
                    if historyWindow == nil {
                        if let echo = input.echo { Outgoing(text: echo.text, image: echo.image, pendingFiles: input.echoFiles).opacity(0.8) }
                        if !progress.partial.isEmpty { MarkdownText(text: progress.partial).accessibilityIdentifier("partial-reply") }
                        if controlsEnabled, let controls = progress.controls, !controls.items.isEmpty {
                            controlRows(controls)
                        }
                    } else if shownTranscript?.later == true, let last = shownTranscript?.messages.last {
                        Button("Load later messages") { later(after: last.id) }.buttonStyle(.bordered).disabled(loadingEarlier)
                    }
                    if let historyError { Text(historyError).font(.footnote).foregroundStyle(.secondary) }
                    if let id, conversation?.kind == "skill", !hasSkillReport {
                        SkillProgress(api: api, conversation: id)
                    }
                }
                .scrollTargetLayout()
                .frame(maxWidth: chatWidth, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(isBriefing ? .top : .bottom, for: .initialOffset)
            .scrollPosition($position)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY < 56
            } action: { _, nearLatest in bottomVisible = nearLatest }
            .onChange(of: transcript?.messages.last?.id) { old, _ in
                if historyWindow == nil && bottomVisible && (!isBriefing || old != nil) { position.scrollTo(edge: .bottom) }
            }
            .onChange(of: input.echo?.requestId) { _, value in if value != nil { jumpLatest() } }
            .onChange(of: progress.partial) { _, _ in if historyWindow == nil && bottomVisible { position.scrollTo(edge: .bottom) } }
            .onChange(of: progress.controls) { _, _ in if historyWindow == nil && bottomVisible { position.scrollTo(edge: .bottom) } }
            .onChange(of: selectedHistoryID) { _, value in if let value { position.scrollTo(id: value, anchor: .center) } }
            .overlay(alignment: .bottomTrailing) {
                if !bottomVisible || historyWindow != nil {
                    Button(action: jumpLatest) {
                        Label("Jump to latest", systemImage: "arrow.down").labelStyle(.iconOnly).foregroundStyle(Color.onAccent)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.circle).padding()
                }
            }
            composer
        }
        .background(Color.ink)
        #if os(iOS)
        .toolbarBackground(Color.ink, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        #endif
        .navigationTitle(conversation?.title ?? (isBriefing ? "Briefing" : "New chat"))
        .inlineNavigationTitle()
        .hidePhoneTabs()
        .toolbar {
            ToolbarItem(placement: conversationToolbarPlacement) {
                Menu {
                    if id != nil { Button("New chat", systemImage: "square.and.pencil", action: newChat) }
                    if id == nil, capabilities?.privateContext == true {
                        Menu("Chat context", systemImage: "lock") {
                            Button("Personal chat", systemImage: "bubble.left") { selectContext(nil) }
                            Button("Temporary chat", systemImage: "clock") { selectContext(.temporary) }
                            Button("Project chat", systemImage: "folder") { choosingProject = true }
                        }.disabled(!contextSelectable)
                    }
                    Button("Memories", systemImage: "bookmark") { savingMemory = MemoryDraft(text: "") }
                    if ordinary, !isTemporary, capabilities?.privateContext == true,
                       let reply = transcript?.messages.last(where: { $0.role == "assistant" && $0.watchAlert != true && $0.watchDraft != true }) {
                        Button("Memories used for latest reply", systemImage: "text.magnifyingglass") { inspectingContext = reply }
                    }
                    Button("Run briefing", systemImage: "sun.horizon", action: startBriefing)
                    if id != nil {
                        if controlsEnabled { Button("Search chat", systemImage: "magnifyingglass") { searching = true } }
                        if !artifacts.isEmpty {
                            Menu("Outputs", systemImage: "doc.text") {
                                ForEach(artifacts) { artifact in Button(artifact.title) { selectedArtifact = artifact } }
                            }
                        }
                        Button("Export chat", systemImage: "square.and.arrow.up") { loadExport(raw: false) }
                        if capabilities?.conversationControls == true { Button("Export raw archive", systemImage: "archivebox") { loadExport(raw: true) } }
                    }
                } label: { Label("Conversation options", systemImage: "ellipsis.circle") }
            }
        }
        .sheet(item: $savingMemory) { memory in
            NavigationStack {
                MemorySettings(api: api, draft: memory.text, fromChat: !memory.text.isEmpty,
                               privateContext: capabilities?.privateContext == true, source: memory.source,
                               projectId: memory.source == nil ? nil : projectID)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(memory.text.isEmpty ? "Done" : "Cancel") { savingMemory = nil }
                        }
                    }
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $inspectingContext) { message in
            NavigationStack {
                RetrievedMemorySettings(api: api, path: "\(path)/context?entryId=\(message.id)")
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(isPresented: $choosingProject) {
            NavigationStack {
                ProjectSettings(api: api) { project in
                    selectContext(.project, project: project)
                    choosingProject = false
                }.toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { choosingProject = false }
                    }
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .photosPicker(isPresented: $pickerOpen, selection: $photo, matching: .images)
        .photosPicker(isPresented: $multiPhotoPicker, selection: $photos, maxSelectionCount: max(1, attachmentCapacity), matching: .images)
        .fileImporter(isPresented: $filePicker, allowedContentTypes: ChatFilePicker.types, allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): importFiles(urls)
            case .failure(let error): failure = error.localizedDescription
            }
        }
        .onChange(of: photos) { _, selection in
            guard !selection.isEmpty else { return }
            importPhotos(selection)
            photos = []
        }
        .onChange(of: input.draft) { old, current in
            if current.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { input.steerTarget = nil }
            else if controlsEnabled, progress.status == .running, old.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                input.steerTarget = progress.activeSubmissionId
            }
        }
        .sheet(item: $input.pdfSelection, onDismiss: uploadNextPDF) { selection in
            NavigationStack {
                PDFPagePicker(selection: selection) { pages in
                    uploadPDF(selection, pages: pages)
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $attachmentPreview) { item in
            NavigationStack { FilePreview(file: item.file, image: item.image) }.editorSheetSize().tint(.actionTint)
        }
        .onChange(of: photo) { _, selection in
            guard let selection else { return }
            photo = nil
            runUpload {
                guard let data = try await selection.loadTransferable(type: Data.self),
                      let attachment = await ChatImage.prepare(data) else { throw APIError.response }
                try input.checkUploadCancelled()
                input.image = attachment
            }
        }
        .task(id: session.wake) {
            capabilities = try? await api.get("/api/chat/capabilities")
        }
        .task(id: StreamKey(id: id, wake: session.wake, reload: reload)) {
            guard id == nil, let runs: [RoutineActivity] = try? await api.get("/api/activity"), !Task.isCancelled else { return }
            let now = Date()
            let recent = now.addingTimeInterval(-24 * 60 * 60)...now
            recentBriefing = runs.contains { run in
                guard run.status == "completed", let date = run.requestedAt else { return false }
                let parsed = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(date))
                    ?? (try? Date.ISO8601FormatStyle().parse(date))
                return parsed.map(recent.contains) ?? false
            }
        }
        .chatExporter($export) { failure = $0.localizedDescription }
        .sheet(isPresented: $searching) {
            NavigationStack {
                SearchChat(api: api, path: path) { entry in
                    searching = false
                    openHistory(entry)
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $editingMessage) { message in
            NavigationStack {
                ChatTextEditor(title: "Edit message", initial: message.text, action: "Create branch") { text in
                    editingMessage = nil
                    revise("edit", message: message, text: text)
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $editingControl) { item in
            NavigationStack {
                ChatTextEditor(title: "Edit queued message", initial: item.text, action: "Save changes") { text in
                    editingControl = nil
                    updateControl(.init(action: "edit", requestId: item.requestId, text: text))
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $selectedArtifact) { artifact in
            NavigationStack { ArtifactEditor(api: api, path: path, initial: artifact) { replaceArtifact($0) } }.editorSheetSize().tint(.actionTint)
        }
        .sheet(item: $makingArtifact) { item in
            NavigationStack {
                CreateArtifactEditor(api: api, path: path, message: item.message, kind: item.kind, requestID: item.id) { artifact in
                    makingArtifact = nil
                    replaceArtifact(artifact)
                    selectedArtifact = artifact
                }
            }.editorSheetSize().tint(.actionTint)
        }
        .task(id: StreamKey(id: id, wake: session.wake, reload: reload)) {
            if let id { await stream(id) }
        }
        .task(id: id) {
            if let id { session.lastChat = id }
        }
        .task(id: ArtifactRefresh(id: id, entry: transcript?.messages.last?.id, enabled: artifactEnabled, wake: session.wake)) {
            guard let id, artifactEnabled else { return }
            do {
                repeat {
                    let list: ChatArtifacts = try await api.get("/api/conversations/\(id)/artifacts")
                    try Task.checkCancellation()
                    artifacts = list.artifacts
                    try await Task.sleep(for: .seconds(8))
                } while !Task.isCancelled
            } catch { }
        }
    }

    private var conversationToolbarPlacement: ToolbarItemPlacement {
        #if os(macOS)
        .automatic
        #else
        .topBarTrailing
        #endif
    }

    private struct ArtifactRefresh: Hashable { let id, entry: Int?; let enabled: Bool; let wake: Int }
    private var artifactEnabled: Bool { capabilities?.artifacts == true && conversation != nil && ordinary && !isTemporary }

    private var hasSkillReport: Bool { transcript?.messages.contains { $0.skillReport != nil } == true }
    private func selectContext(_ mode: ChatContextMode?, project: ChatProject? = nil) {
        guard contextSelectable else { return }
        input.draftMode = mode
        input.draftProject = project
    }

    private var composer: some View {
        @Bindable var input = input
        return VStack(alignment: .leading, spacing: 8) {
            if let activity = liveActivity {
                ReplyActivity(title: activity, effort: stopping ? nil : progress.reasoningLabel)
            }
            if let status = failure ?? input.failure ?? statusText {
                ViewThatFits(in: .horizontal) {
                    HStack { Text(status); retryButton }
                    VStack(alignment: .leading) { Text(status); retryButton }
                }.font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("chat-status")
            }
            if isBriefing, let target = briefingTarget, target.id == latestBriefing {
                Label(target.status == "completed" ? "Briefing · \(target.date)" : "Briefing · \(target.status)",
                      systemImage: "calendar").font(.caption).foregroundStyle(.secondary)
            }
            if isTemporary {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Temporary chat", systemImage: "clock").font(.subheadline.weight(.semibold))
                    if id == nil {
                        Text("Only your current message is sent to the model. Temporary chats stay in your transcript and backups and are excluded from future retrieval.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
            } else if mode == .project {
                Label(input.draftProject?.name ?? "Project chat", systemImage: "folder").font(.subheadline.weight(.semibold))
            }
            if input.importing {
                HStack {
                    ProgressView(capabilities?.files == true ? "Preparing attachments…" : "Preparing photo…").font(.footnote)
                    Spacer()
                    Button("Cancel") { input.cancelUpload = true }.font(.footnote).disabled(input.cancelUpload)
                }
            }
            if !input.attachments.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(input.attachments) { item in
                            HStack(spacing: 4) {
                                Button { attachmentPreview = item } label: {
                                    Label(item.file.name, systemImage: item.image == nil ? "doc" : "photo").lineLimit(1)
                                }.accessibilityLabel("Preview \(item.file.name)")
                                Button("Remove \(item.file.name)", systemImage: "xmark.circle.fill") { removeAttachment(item) }
                                    .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44).disabled(!input.canRemoveAttachment(item.id))
                            }.padding(.leading, 8).background(Color.panel, in: .capsule)
                        }
                    }
                }.font(.footnote)
            }
            if let image = input.image {
                HStack {
                    PhotoThumbnail(image: image).frame(width: 64, height: 64)
                    Text("Attached photo").font(.footnote)
                    Spacer()
                    Button("Remove photo", systemImage: "xmark.circle.fill") { input.image = nil }
                        .labelStyle(.iconOnly).frame(width: 44, height: 44)
                }.disabled(input.locked)
            }
            if input.effort {
                Button { input.effort = false } label: {
                    Label("Think harder", systemImage: "xmark.circle").font(.footnote.weight(.medium))
                }.buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(input.locked)
            }
            if queueing && input.controlMode {
                Button { input.controlMode = false } label: {
                    Label("Queue follow-up", systemImage: "xmark.circle").font(.footnote)
                }.buttonStyle(.bordered).disabled(input.locked)
            }
            HStack(alignment: .bottom, spacing: 8) {
                if ordinary, let capabilities, (!isTemporary && (capabilities.images || capabilities.files == true)) || capabilities.reasoning || sendingControl {
                    Menu {
                        if !isTemporary && capabilities.files == true && !sendingControl && attachmentCapacity > 0 {
                            Button("Attach files", systemImage: "doc.badge.plus") { filePicker = true }
                            if capabilities.images {
                                Button("Attach photos", systemImage: "photo.on.rectangle") { multiPhotoPicker = true }
                            }
                            PasteButton(supportedContentTypes: capabilities.images ? [.image, .plainText] : [.plainText], payloadAction: importPaste)
                                .accessibilityLabel("Paste attachment")
                        } else if !isTemporary && capabilities.files != true && capabilities.images && !sendingControl {
                            Button(input.image == nil ? "Attach photo" : "Replace photo", systemImage: "photo") { pickerOpen = true }
                        }
                        if capabilities.reasoning && !sendingControl {
                            Picker("Reasoning for this message", selection: $input.effort) {
                                Label("Automatic", systemImage: "sparkles").tag(false)
                                Label("Think harder", systemImage: "brain").tag(true)
                            }.pickerStyle(.inline)
                        }
                        if controlsEnabled && progress.status == .running && progress.controls?.paused != true {
                            Button(input.controlMode ? "Send correction" : "Queue follow-up", systemImage: "text.badge.plus") { input.controlMode.toggle() }
                        }
                    } label: {
                        Label("Message options", systemImage: "plus").labelStyle(.iconOnly)
                            #if os(iOS)
                            .frame(width: 44, height: 44).background(Color.panel, in: .circle)
                            #endif
                    }.disabled(input.importing || input.locked)
                    #if os(macOS)
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    #endif
                }
                TextField(composerPrompt, text: $input.draft, axis: .vertical)
                    .accessibilityIdentifier("chat-message").focused($composerFocused).lineLimit(1...5).padding(10)
                    .frame(minHeight: 44).background(Color.panel, in: .rect(cornerRadius: 14)).disabled(input.locked)
                if let active = progress.activeSubmissionId, progress.status == .running {
                    Button { stop(active) } label: {
                        Label("Stop", systemImage: "stop.fill").labelStyle(.iconOnly).foregroundStyle(Color.onAccent)
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.circle).controlSize(.large).disabled(stopping)
                }
                if progress.status != .running || controlsEnabled || input.retryingSend {
                    Button(action: send) {
                        Label(sendLabel, systemImage: "arrow.up").labelStyle(.iconOnly).foregroundStyle(Color.onAccent)
                    }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.circle).controlSize(.large).disabled(!canSend)
                    #if os(macOS)
                    .keyboardShortcut(.return, modifiers: .command)
                    #endif
                }
            }
        }
        .frame(maxWidth: chatWidth, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }

    private var chatWidth: CGFloat {
        #if os(macOS)
        760
        #else
        .infinity
        #endif
    }

    private var composerPrompt: String {
        if isBriefing { return "Ask a follow-up…" }
        if queueing { return "Queue a follow-up…" }
        if sendingControl { return "Correct the reply…" }
        return "Message 66…"
    }

    private var sendLabel: String {
        if input.retryingSend && !input.sending { return "Retry send" }
        if !sendingControl { return "Send" }
        if queueing { return "Queue follow-up" }
        return "Send correction"
    }

    @ViewBuilder private var retryButton: some View {
        if let submission = progress.retrySubmissionId, connection == .connected {
            Button("Retry") { retry(submission) }.foregroundStyle(Color.gold).disabled(input.locked || input.accepted)
        } else if connection == .reconnecting {
            Button("Try again") { reload = UUID() }.foregroundStyle(Color.gold)
        }
    }

    private var liveActivity: String? {
        guard failure == nil, input.failure == nil, connection != .reconnecting else { return nil }
        if stopping { return "Stopping…" }
        if let activity = progress.liveActivity { return activity }
        if input.sending && input.echo != nil { return input.echo?.image == nil ? "Sending message…" : "Sending photo…" }
        if input.accepted { return "Waiting for reply…" }
        return nil
    }

    private var statusText: String? {
        if id != nil && connection == .reconnecting { return "Connection lost. Reconnecting…" }
        if liveActivity != nil { return nil }
        if id != nil && connection == .connecting { return "Connecting…" }
        if input.draft.unicodeScalars.count > 8_000 { return "Keep your message to 8,000 characters or fewer." }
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
                        if let echo = input.echo, snapshot.messages.contains(where: {
                            if let echoEntryID = input.echoEntryID { return $0.id == echoEntryID }
                            return $0.id > (input.echoBaseline ?? 0) && $0.role == "user" && $0.text == echo.text
                        }) { input.echo = nil }
                    }
                    progress = next
                    if input.echo == nil || next.status == .running { input.accepted = false }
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
        if let control = input.lastControl {
            updateControl(control, submitted: true)
            return
        }
        let wasRetry = input.pending != nil
        let trimmed = input.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !wasRetry && sendingControl {
            let action = queueing ? "queue" : "steer"
            let control = TurnControl(action: action, requestId: requestID(),
                                      targetSubmissionId: action == "steer" ? input.steerTarget ?? progress.activeSubmissionId : nil,
                                      text: trimmed)
            updateControl(control, submitted: true)
            return
        }
        let text = trimmed.isEmpty ? (input.image == nil ? "Review these attachments" : "Describe this image") : trimmed
        let high = ordinary && input.effort ? "high" : nil
        let target = isBriefing ? latestBriefing : nil
        let parts = input.attachments.isEmpty ? nil : MessageParts(version: 1, items: input.attachments.map { .init(type: "file", id: $0.id) })
        let firstMode = id == nil ? input.draftMode : nil
        let firstProject = id == nil ? input.draftProject?.id : nil
        let turn = input.turn(or: Turn(text: text, requestId: requestID(), briefingRequestId: target, effort: high,
                                            image: input.image, parts: parts, mode: firstMode, projectId: firstProject))
        input.echoEntryID = nil
        if !wasRetry { input.echoBaseline = transcript?.messages.last?.id }
        input.echo = turn
        input.echoFiles = input.attachments.map { $0.file.name }
        input.pending = turn
        input.sending = true
        input.failure = nil
        failure = nil
        composerFocused = false
        Task {
            defer { input.sending = false }
            do {
                let entry = try await submitTurn(turn)
                input.echoEntryID = entry
                if let entry, transcript?.messages.contains(where: { $0.id == entry }) == true {
                    input.echo = nil
                }
                input.pending = nil
                input.draft = ""
                input.image = nil
                input.attachments = []
                input.effort = false
                input.accepted = input.echo != nil
                if connection != .connected { reload = UUID() }
            } catch {
                input.echo = nil
                input.sendFailed(error, wasRetry: wasRetry)
            }
        }
    }

    private func submitTurn(_ turn: Turn) async throws -> Int? {
        let timeout: TimeInterval = turn.image == nil ? 15 : 60
        if id == nil, capabilities == nil || capabilities?.conversationControls == true || turn.mode != nil {
            do {
                let result: FirstTurnAccepted = try await api.post("/api/conversations/first-turn", turn, timeout: timeout)
                input.createdID = result.conversationId
                onCreated?(result.conversationId)
                return result.entryId
            } catch APIError.status(404, _) { }
        }
        let thread: Int
        if let id { thread = id }
        else {
            let created: CreatedConversation = try await api.post("/api/conversations", CreateConversation(requestId: turn.requestId,
                                                                                                            mode: turn.mode, projectId: turn.projectId))
            thread = created.id
            input.createdID = thread
            onCreated?(thread)
        }
        var submitted = turn
        submitted.mode = nil
        submitted.projectId = nil
        let result: TurnAccepted = try await api.post("/api/conversations/\(thread)/turns", submitted, timeout: timeout)
        return result.entryId
    }

    private func updateControl(_ control: TurnControl, submitted: Bool = false) {
        guard id != nil, !input.sending, input.pending == nil else { return }
        let wasRetry = input.lastControl != nil
        guard submitted || !wasRetry else { return }
        if submitted { input.lastControl = control }
        input.sending = true
        input.failure = nil
        failure = nil
        Task {
            defer { input.sending = false }
            do {
                let _: ConversationControls = try await api.post("\(path)/controls", control)
                if submitted {
                    input.draft = ""
                    input.lastControl = nil
                    input.controlMode = false
                    composerFocused = false
                    jumpLatest()
                }
                if connection != .connected { reload = UUID() }
            } catch {
                if submitted { input.sendFailed(error, wasRetry: wasRetry) }
                else { input.failure = error.localizedDescription }
            }
        }
    }

    private func revise(_ action: String, message: Message, text: String? = nil) {
        guard id != nil, !input.locked else { return }
        let revision = input.lastRevision.flatMap { $0.action == action && $0.entryId == message.id && $0.text == text ? $0 : nil }
            ?? ReplyRevision(action: action, requestId: requestID(), entryId: message.id, text: text)
        input.lastRevision = revision
        input.failure = nil
        input.sending = true
        failure = nil
        Task {
            defer { input.sending = false }
            do {
                let result: ReplyRevisionResult = try await api.post("\(path)/revisions", revision)
                input.lastRevision = nil
                if result.conversationId != id { push(result.conversationId, nil) }
                else { jumpLatest() }
            } catch { input.failure = error.localizedDescription }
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
                guard let current = shownTranscript, current.messages.first?.id == before else { return }
                let anchor = visibleMessages.first?.id
                let combined = Transcript(messages: page.messages + current.messages, earlier: page.earlier, later: current.later)
                if historyWindow != nil { historyWindow = combined }
                else { transcript = combined }
                if let anchor { position.scrollTo(id: anchor, anchor: .top) }
            } catch { historyError = "Couldn’t load earlier messages. Try again." }
        }
    }

    private func openHistory(_ entry: Int) {
        historyError = nil
        Task {
            do {
                let page: Transcript = try await api.get("\(path)/messages?around=\(entry)")
                historyWindow = page
                selectedHistoryID = entry
            } catch { failure = error.localizedDescription }
        }
    }

    private func later(after entry: Int) {
        guard !loadingEarlier else { return }
        loadingEarlier = true
        historyError = nil
        Task {
            defer { loadingEarlier = false }
            do {
                let page: Transcript = try await api.get("\(path)/messages?around=\(entry)")
                guard let current = historyWindow, current.messages.last?.id == entry else { return }
                historyWindow = Transcript(messages: current.messages + page.messages.filter { $0.id > entry },
                                           earlier: current.earlier, later: page.later)
                position.scrollTo(id: entry, anchor: .top)
            } catch { historyError = "Couldn’t load later messages. Try again." }
        }
    }

    private func jumpLatest() {
        historyWindow = nil
        selectedHistoryID = nil
        historyError = nil
        position.scrollTo(edge: .bottom)
    }

    @ViewBuilder private func messageRow(_ message: Message, conversation: Int) -> some View {
        #if os(macOS)
        HStack(alignment: .top, spacing: 8) {
            ChatRow(message: message, api: api, conversation: conversation, open: push)
                .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                messageActions(message)
            } label: {
                Label("Message actions", systemImage: "ellipsis").labelStyle(.iconOnly)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .accessibilityIdentifier("message-actions-\(message.id)")
        }
        #else
        ChatRow(message: message, api: api, conversation: conversation, open: push)
        #endif
    }

    @ViewBuilder private func messageActions(_ message: Message) -> some View {
        let watchEntry = message.watchDraft == true || message.watchAlert == true
        if !message.text.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") { copyText(message.text) }
            if ordinary, !isTemporary, !watchEntry {
                Button("Save to memories", systemImage: "bookmark") {
                    let source = id.flatMap { value in
                        capabilities?.privateContext == true ? MemorySource(conversationId: value, entryId: message.id) : nil
                    }
                    savingMemory = MemoryDraft(text: message.text, source: source)
                }
            }
            Button("Quote", systemImage: "quote.bubble") {
                guard !input.locked else { return }
                input.draft += (input.draft.isEmpty ? "" : "\n") + "> " + message.text.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n"
                composerFocused = true
            }
        }
        if ordinary, !isTemporary, !watchEntry, capabilities?.privateContext == true, message.role == "assistant" {
            Button("Why did 66 remember this?", systemImage: "bookmark") { inspectingContext = message }
        }
        if controlsEnabled, !isTemporary, !watchEntry {
            Button("Branch here", systemImage: "arrow.triangle.branch") { revise("branch", message: message) }
                .disabled(input.sending)
            if message.role == "user" {
                Button("Edit message", systemImage: "pencil") { editingMessage = message }.disabled(input.sending)
            } else if !message.text.isEmpty {
                Button("Regenerate", systemImage: "arrow.clockwise") { revise("regenerate", message: message) }.disabled(input.sending)
            }
        }
        if artifactEnabled, message.role == "assistant", !message.text.isEmpty,
           message.skillOffer != true, message.routineDraft != true, message.skillDraft != true, !watchEntry {
            Button("Save as draft", systemImage: "doc.text") { makingArtifact = ArtifactDraft(message: message, kind: "draft") }
            Button("Save as comparison", systemImage: "tablecells") { makingArtifact = ArtifactDraft(message: message, kind: "comparison") }
        }
    }

    @ViewBuilder private func controlRows(_ controls: ConversationControls) -> some View {
        ForEach(controls.items.filter { $0.status == "queued" || ($0.status == "applied" && $0.entryId == nil) }) { item in
            Card {
                Text(item.stateLabel).font(.caption.weight(.semibold)).foregroundStyle(Color.gold)
                Text(item.text).textSelection(.enabled)
                if item.status == "queued" {
                    HStack {
                        Button("Edit") { editingControl = item }.accessibilityIdentifier("edit-control-\(item.requestId)")
                        Button("Cancel", role: .destructive) { updateControl(.init(action: "cancel", requestId: item.requestId)) }
                            .accessibilityIdentifier("cancel-control-\(item.requestId)")
                    }.buttonStyle(.bordered).disabled(input.sending || connection != .connected)
                }
            }
        }
        if controls.paused {
            Button("Resume queued messages", systemImage: "play") { updateControl(.init(action: "resume")) }
                .buttonStyle(.bordered).disabled(input.sending || connection != .connected || progress.status == .running)
        }
    }

    private func replaceArtifact(_ artifact: ChatArtifact) {
        artifacts = artifacts.filter { $0.id != artifact.id } + [artifact]
    }

    private func retry(_ submission: Int) {
        guard !input.locked else { return }
        input.sending = true
        failure = nil
        Task {
            defer { input.sending = false }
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

    private func loadExport(raw: Bool) {
        Task {
            do {
                let data: Data
                if raw || capabilities?.conversationControls == true {
                    data = try await api.data("\(path)/\(raw ? "archive" : "export")", timeout: 30)
                } else {
                    data = try await visibleExport(id: id ?? 0)
                }
                export = ChatExport(data: data, name: raw ? "66-chat-raw-archive.json" : "66-chat.json")
            }
            catch { failure = error.localizedDescription }
        }
    }

    private func visibleExport(id: Int) async throws -> Data {
        var page: Transcript = try await api.get("\(path)/messages")
        var messages = page.messages
        while page.earlier, let first = page.messages.first {
            page = try await api.get("\(path)/messages?before=\(first.id)")
            messages.insert(contentsOf: page.messages, at: 0)
        }
        let entries = messages.filter { ["user", "assistant"].contains($0.role) }.map {
            ["id": $0.id, "role": $0.role, "text": $0.text, "incomplete": $0.incomplete] as [String: Any]
        }
        return try JSONSerialization.data(withJSONObject: ["conversationId": id, "messages": entries], options: [.prettyPrinted, .sortedKeys])
    }

    private var attachmentCapacity: Int { ChatFilePicker.maximumFiles - input.attachments.count }

    private func upload(_ body: UploadChatFile, image: ChatImage? = nil) async throws {
        guard input.attachments.count < ChatFilePicker.maximumFiles else { throw ChatFilePicker.FileError.tooMany }
        try input.checkUploadCancelled()
        let file: ChatFile = try await api.post("/api/chat/files", body, timeout: 60)
        if input.cancelUpload {
            // Wait for the upload's ID before discarding a file that could not have been sent.
            do { _ = try await api.data("/api/chat/files/\(file.id)", method: "DELETE"); return }
            catch APIError.status(404, _) { return }
            catch { input.failure = error.localizedDescription }
        }
        input.attachments.append(AttachmentDraft(file: file, image: image))
    }

    private func runUpload(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !input.importing, !input.locked, input.removingFile == nil else { return }
        input.importing = true
        input.cancelUpload = false
        input.failure = nil
        failure = nil
        Task {
            defer { input.importing = false; uploadNextPDF() }
            do { try await operation() }
            catch is CancellationError { }
            catch { input.failure = error.localizedDescription }
        }
    }

    private func importFiles(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        guard urls.count <= ChatFilePicker.maximumFiles - input.attachments.count else {
            input.failure = ChatFilePicker.FileError.tooMany.localizedDescription
            return
        }
        runUpload {
            for url in urls {
                try input.checkUploadCancelled()
                do {
                    let body = try await ChatFilePicker.read(url)
                    try input.checkUploadCancelled()
                    if body.mimeType == "application/pdf" {
                        guard let count = PDFDocument(data: body.data)?.pageCount, count > 0 else { throw ChatFilePicker.FileError.unreadable }
                        input.pendingPDFs.append(PDFSelection(upload: body, pages: count))
                    } else if body.mimeType.hasPrefix("image/") {
                        try await uploadImage(body.data, name: body.name)
                    } else {
                        try await upload(body)
                    }
                } catch {
                    if !input.cancelUpload { input.failure = "\(url.lastPathComponent): \(error.localizedDescription)" }
                }
            }
        }
    }

    private func importPhotos(_ selection: [PhotosPickerItem]) {
        runUpload {
            for (index, photo) in selection.enumerated() {
                try input.checkUploadCancelled()
                do {
                    guard let data = try await photo.loadTransferable(type: Data.self) else { throw ChatFilePicker.FileError.unreadable }
                    try await uploadImage(data, name: "Photo \(index + 1).jpg")
                } catch {
                    if !input.cancelUpload { input.failure = error.localizedDescription }
                }
            }
        }
    }

    private func importPaste(_ providers: [NSItemProvider]) {
        guard let provider = providers.first,
              let type = provider.registeredTypeIdentifiers.first(where: {
                  guard let kind = UTType($0) else { return false }
                  return kind.conforms(to: .image) || kind.conforms(to: .plainText)
              }) else { return }
        runUpload {
            let data: Data = try await withCheckedThrowingContinuation { continuation in
                _ = provider.loadDataRepresentation(forTypeIdentifier: type) { data, error in
                    if let data { continuation.resume(returning: data) }
                    else { continuation.resume(throwing: error ?? ChatFilePicker.FileError.unreadable) }
                }
            }
            try input.checkUploadCancelled()
            if UTType(type)?.conforms(to: .image) == true {
                try await uploadImage(data, name: "Pasted image.jpg")
            } else {
                guard data.count <= ChatFilePicker.maximumFileSize else { throw ChatFilePicker.FileError.tooLarge }
                guard let value = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .utf16), !value.isEmpty else {
                    throw ChatFilePicker.FileError.unreadable
                }
                try await upload(.init(name: "Pasted text.txt", mimeType: "text/plain", data: Data(value.utf8)))
            }
        }
    }

    private func uploadImage(_ data: Data, name: String) async throws {
        guard capabilities?.images == true else { throw ChatFilePicker.FileError.imagesUnavailable }
        guard let prepared = await ChatImage.prepare(data) else { throw ChatFilePicker.FileError.unreadable }
        try input.checkUploadCancelled()
        let filename = URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent + ".jpg"
        try await upload(.init(name: filename, mimeType: prepared.mimeType, data: prepared.data), image: prepared)
    }

    private func uploadNextPDF() {
        guard !input.importing, input.pdfSelection == nil, !input.pendingPDFs.isEmpty else { return }
        input.pdfSelection = input.pendingPDFs.removeFirst()
    }

    private func uploadPDF(_ selection: PDFSelection, pages: [Int]) {
        var upload = selection.upload
        upload.pages = pages
        input.pdfSelection = nil
        runUpload { try await self.upload(upload) }
    }

    private func removeAttachment(_ attachment: AttachmentDraft) {
        guard input.canRemoveAttachment(attachment.id) else { return }
        input.removingFile = attachment.id
        Task {
            defer { input.removingFile = nil }
            do {
                _ = try await api.data("/api/chat/files/\(attachment.id)", method: "DELETE")
                input.attachments.removeAll { $0.id == attachment.id }
            } catch APIError.status(404, _) { input.attachments.removeAll { $0.id == attachment.id } }
            catch { input.failure = error.localizedDescription }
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

struct ChatExport: Identifiable {
    let id = UUID()
    let data: Data
    var name = "66-chat.json"
    var type: UTType = .json
}

#if os(iOS)
private struct ExportSheet: UIViewControllerRepresentable {
    let item: ChatExport
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let attachment = NSItemProvider()
        attachment.suggestedName = item.name
        let data = item.data
        attachment.registerDataRepresentation(for: item.type, visibility: .all) { complete in
            complete(data, nil)
            return nil
        }
        let configuration = UIActivityItemsConfiguration(itemProviders: [attachment])
        let name = item.name
        configuration.metadataProvider = { $0 == .title ? name : nil }
        return UIActivityViewController(activityItemsConfiguration: configuration)
    }
    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
#else
private struct ExportDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.data]
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
#endif

extension View {
    @ViewBuilder
    func chatExporter(_ export: Binding<ChatExport?>, onFailure: @escaping (Error) -> Void) -> some View {
        #if os(macOS)
        fileExporter(
            isPresented: Binding(get: { export.wrappedValue != nil }, set: { if !$0 { export.wrappedValue = nil } }),
            document: export.wrappedValue.map { ExportDocument(data: $0.data) },
            contentType: export.wrappedValue?.type ?? .data,
            defaultFilename: export.wrappedValue?.name
        ) { result in
            if case .failure(let error) = result { onFailure(error) }
        }
        #else
        sheet(item: export) { ExportSheet(item: $0) }
        #endif
    }
}

private struct ChatRow: View {
    let message: Message
    let api: API
    let conversation: Int
    let open: (Int, String?) -> Void

    var body: some View {
        if message.role == "user" {
            Outgoing(text: message.text, image: message.image, api: api, files: message.parts?.items ?? [])
        } else if let report = message.skillReport {
            ResearchCard(report: report.report)
        } else if message.skillOffer == true {
            SkillOfferCard(api: api, conversation: conversation, entry: message.id, open: open)
        } else if message.skillDraft == true {
            SkillDraftCard(api: api, conversation: conversation, entry: message.id)
        } else if message.routineDraft == true {
            RoutineDraftCard(api: api, conversation: conversation, entry: message.id, open: open)
        } else if message.watchDraft == true {
            WatchDraftCard(api: api, conversation: conversation, entry: message.id, open: open)
        } else {
            MarkdownText(text: message.text)
            if let label = completionLabel { Text(label).font(.caption).foregroundStyle(.secondary) }
        }
    }

    private var completionLabel: String? {
        switch message.completion {
        case "stopped": "Stopped reply"
        case "failed": "Failed reply"
        case "length": "Incomplete reply"
        default: message.incomplete ? "Incomplete reply" : nil
        }
    }
}

private struct Outgoing: View {
    let text: String
    let image: ChatImage?
    var api: API?
    var files: [MessageParts.Item] = []
    var pendingFiles: [String] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let image { PhotoThumbnail(image: image).frame(maxHeight: 240) }
            if let api {
                ForEach(files) { item in
                    if let file = item.file { SentFile(api: api, file: file) }
                    else { Label("Attachment deleted", systemImage: "doc").foregroundStyle(.secondary) }
                }
            }
            ForEach(Array(pendingFiles.enumerated()), id: \.offset) { _, name in Label(name, systemImage: "doc") }
            Text(text).textSelection(.enabled)
        }
        .padding(12).background(Color.outgoing, in: .rect(cornerRadius: 20))
        .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 24)
    }
}

struct PhotoThumbnail: View {
    let image: ChatImage
    var body: some View {
        if let decoded = decodedImage {
            decoded.resizable().scaledToFit().clipShape(.rect(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.white.opacity(0.1), lineWidth: 1) }
                .accessibilityLabel("Attached photo")
        }
    }

    private var decodedImage: Image? {
        #if os(macOS)
        NSImage(data: image.data).map(Image.init(nsImage:))
        #else
        UIImage(data: image.data).map(Image.init(uiImage:))
        #endif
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
               let bytes = jpegData(thumb), bytes.count <= 3_000_000 {
                return ChatImage(mimeType: "image/jpeg", data: bytes)
            }
        }
        return nil
    }

    private static func jpegData(_ image: CGImage) -> Data? {
        #if os(macOS)
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.86] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
        #else
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.86)
        #endif
    }
}
