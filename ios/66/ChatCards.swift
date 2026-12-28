import SwiftUI
import UIKit

struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.panel, in: .rect(cornerRadius: 14))
    }
}

struct InlineFailure: View {
    let text: String
    var retry: (() -> Void)? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text).font(.footnote).foregroundStyle(.secondary)
            if let retry { Button("Try again", action: retry) }
        }
    }
}

struct ResearchCard: View {
    let report: SkillReport
    var body: some View {
        Card {
            Label("Research report", systemImage: "magnifyingglass").font(.headline)
            MarkdownText(text: report.summary)
            NavigationLink("Open report") {
                ResearchReport(report: report)
            }
        }
    }
}

private struct ResearchReport: View {
    let report: SkillReport
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MarkdownText(text: report.markdown)
                if !report.sources.isEmpty { Text("Sources").font(.title3.bold()).accessibilityAddTraits(.isHeader) }
                ForEach(report.sources) { source in
                    if let url = externalURL(source.url) {
                        Link("\(source.number). \(source.title)", destination: url)
                            .accessibilityIdentifier("research-source-\(source.number)")
                    } else { Text("\(source.number). \(source.title)") }
                }
                if report.partial || !report.unread.isEmpty || report.shortParts?.isEmpty == false {
                    Text("What 66 couldn’t cover").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                    ForEach(Array(report.unread.enumerated()), id: \.offset) { _, page in
                        Text(page.site ?? page.url).font(.headline)
                        Text(page.reason).foregroundStyle(.secondary)
                    }
                    ForEach(Array((report.shortParts ?? []).enumerated()), id: \.offset) { _, part in
                        Text("\(part.part): \(part.sites) of \(part.required) sites")
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
        }.background(Color.ink).navigationTitle("Research report").navigationBarTitleDisplayMode(.inline)
            .toolbar { ShareLink(item: report.markdown) }
    }
}

private struct LinkedResearch: View {
    let api: API
    let conversation: Int
    @State private var report: SkillReport?
    @State private var error: String?
    @State private var reload = UUID()

    var body: some View {
        Group {
            if let report { ResearchReport(report: report) }
            else if let error { InlineFailure(text: error) { reload = UUID() } }
            else { ProgressView("Opening report…") }
        }.task(id: reload) {
            error = nil
            do {
                var path = "/api/conversations/\(conversation)/messages"
                let root = path
                while !Task.isCancelled {
                    let page: Transcript = try await api.get(path)
                    if let initial = page.messages.compactMap(\.skillReport).first(where: \.initial) {
                        report = initial.report
                        return
                    }
                    guard page.earlier, let first = page.messages.first else { throw APIError.response }
                    path = "\(root)?before=\(first.id)"
                }
            } catch { if !Task.isCancelled { self.error = "Couldn’t load the research report." } }
        }
    }
}

private struct ResearchFindings: View {
    let api: API
    let path: String
    let evidence: ResearchEvidence

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Research scope").font(.subheadline.weight(.semibold))
            Text(evidence.scope).font(.subheadline)
            if !evidence.findings.isEmpty {
                Text("Findings").font(.subheadline.weight(.semibold))
            }
            ForEach(evidence.findings) { finding in
                VStack(alignment: .leading, spacing: 4) {
                    Text(finding.part).font(.caption).foregroundStyle(.secondary)
                    Text(finding.text)
                    NavigationLink {
                        ResearchPassage(api: api, path: "\(path)/evidence/\(finding.id)", finding: finding)
                    } label: {
                        Label("View passage", systemImage: "quote.opening")
                    }.accessibilityIdentifier("research-passage-\(finding.id)")
                    if let source = evidence.sources.first(where: { $0.number == finding.source }) {
                        Text(source.title).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if !evidence.shortParts.isEmpty || evidence.unreadCount > 0 {
                Text("Coverage gaps").font(.subheadline.weight(.semibold))
                ForEach(evidence.shortParts, id: \.part) { part in
                    Text("\(part.part) · \(part.sites) of \(part.required) sites")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if evidence.unreadCount > 0 {
                    Text("Unavailable pages (\(evidence.unreadCount))")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}

private struct ResearchPassage: View {
    let api: API
    let path: String
    let finding: ResearchEvidence.Finding
    @State private var passage: ResearchEvidence.Passage?
    @State private var failed = false
    @State private var reload = UUID()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(finding.text).font(.headline)
                if let passage {
                    Text(passage.passage).textSelection(.enabled).accessibilityIdentifier("research-source-excerpt")
                    if let url = externalURL(passage.source.url) { Link(passage.source.title, destination: url) }
                    else { Text(passage.source.title).foregroundStyle(.secondary) }
                } else if failed {
                    InlineFailure(text: "Couldn’t load this source passage.") { reload = UUID() }
                } else {
                    ProgressView("Loading passage…")
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
        }.background(Color.ink).navigationTitle("Source passage").navigationBarTitleDisplayMode(.inline)
            .task(id: reload) {
                failed = false
                do {
                    let value: ResearchEvidence.Passage = try await api.get(path)
                    try Task.checkCancellation()
                    guard value.id == finding.id else { throw APIError.response }
                    passage = value
                } catch { if !Task.isCancelled { failed = true } }
            }
    }
}

struct SkillOfferCard: View {
    @Environment(Session.self) private var session
    let api: API
    let conversation, entry: Int
    let open: (Int, String?) -> Void
    @State private var card: SkillCard?
    @State private var error: String?
    @State private var request = UUID()
    @State private var acting = false
    @State private var reviewing = false
    private struct Refresh: Hashable { let request: UUID; let wake: Int }
    private var path: String { "/api/conversations/\(conversation)/skill-offers/\(entry)" }

    var body: some View {
        Card {
            if let card {
                Text(card.offer.name).font(.headline)
                Text(card.offer.question)
                if let run = card.run {
                    if let result = run.result {
                        Divider()
                        MarkdownText(text: result.summary)
                        if result.partial { Text("Partial coverage").font(.footnote).foregroundStyle(.secondary) }
                        if let evidence = result.evidence {
                            ResearchFindings(api: api, path: path, evidence: evidence)
                        }
                        NavigationLink("Open report") { LinkedResearch(api: api, conversation: run.conversationId) }
                    } else if !run.progress.isEmpty { Text(run.progress).foregroundStyle(.secondary) }
                    if run.working { Button("Stop", role: .destructive) { act("stop") }.disabled(acting || run.status == "stopping") }
                    Button("Open research chat") { open(run.conversationId, nil) }
                } else if let reason = card.offer.unavailable { Text(reason).foregroundStyle(.secondary) }
                else if card.offer.preview != nil {
                    Button { reviewing = true } label: { Text("Review search terms").foregroundStyle(Color.ink) }
                        .buttonStyle(.borderedProminent).disabled(acting)
                } else {
                    Text("Ask 66 for a fresh research brief to review its public search terms.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            } else if error == nil { ProgressView("Loading research…") }
            if let error { InlineFailure(text: error) { request = UUID() } }
        }.sheet(isPresented: $reviewing) {
            if let preview = card?.offer.preview {
                NavigationStack {
                    SkillPreviewEditor(api: api, path: path, preview: preview) { value in
                        card = value
                        if value.run != nil { reviewing = false; request = UUID() }
                    }
                }.tint(.gold)
            }
        }.task(id: Refresh(request: request, wake: session.wake)) {
            repeat {
                do {
                    let value: SkillCard = try await api.get(path)
                    try Task.checkCancellation()
                    if !acting { card = value; error = nil }
                    if let run = value.run, !run.working { return }
                    if value.offer.unavailable != nil && value.run == nil { return }
                    try await Task.sleep(for: .seconds(value.run?.working == true ? 1 : 5))
                } catch {
                    if !Task.isCancelled { self.error = "Couldn’t reach this skill run. Try again." }
                    return
                }
            } while !Task.isCancelled
        }
    }

    private func act(_ action: String) {
        acting = true
        Task {
            defer { acting = false }
            do {
                let result: SkillCard = try await api.post("\(path)/\(action)")
                card = result
                error = nil
                request = UUID()
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct SkillPreviewEditor: View {
    @Environment(\.dismiss) private var dismiss
    let api: API
    let path: String
    let updated: (SkillCard) -> Void
    @State private var preview: SkillCard.Preview
    @State private var question: String
    @State private var queries: String
    @State private var urls: String
    @State private var busy = false
    @State private var failure: String?
    @State private var conflict: SkillCard.Preview?

    init(api: API, path: String, preview: SkillCard.Preview, updated: @escaping (SkillCard) -> Void) {
        self.api = api
        self.path = path
        self.updated = updated
        _preview = State(initialValue: preview)
        _question = State(initialValue: preview.question)
        _queries = State(initialValue: preview.queries.joined(separator: "\n"))
        _urls = State(initialValue: preview.urls.joined(separator: "\n"))
    }

    private func lines(_ value: String) -> [String] {
        value.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private var edited: SkillCard.Preview {
        .init(revision: preview.revision, question: question.trimmingCharacters(in: .whitespacesAndNewlines),
              queries: lines(queries), urls: lines(urls))
    }

    var body: some View {
        Form {
            Section("Brief") {
                TextField("Public objective", text: $question, axis: .vertical)
                    .accessibilityIdentifier("research-objective")
            }
            Section("Public search terms") {
                TextField("One search term per line", text: $queries, axis: .vertical)
                    .accessibilityIdentifier("research-queries")
            }
            Section {
                TextField("One URL per line", text: $urls, axis: .vertical)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .accessibilityIdentifier("research-urls")
            } header: { Text("Direct page URLs") } footer: {
                Text("66 sends the search terms to public services and may open pages from the results.")
            }
            if let conflict {
                Section("Latest brief from the server") {
                    Text(conflict.question)
                    ForEach(Array((conflict.queries + conflict.urls).enumerated()), id: \.offset) { _, term in Text(term) }
                    Button("Use latest brief") { resolve(conflict, keepEdits: false) }
                    Button("Keep my edits") { resolve(conflict, keepEdits: true) }
                }
            }
            if let failure { Text(failure).foregroundStyle(.secondary) }
            Section {
                if edited != preview {
                    Button("Save brief") { submit(start: false) }
                        .disabled(edited.question.isEmpty || (edited.queries.isEmpty && edited.urls.isEmpty))
                } else {
                    Button("Start") { submit(start: true) }
                }
            }.disabled(busy || conflict != nil)
        }.disabled(busy).interactiveDismissDisabled(busy)
            .navigationTitle("Review research").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() }.disabled(busy) } }
    }

    private func resolve(_ latest: SkillCard.Preview, keepEdits: Bool) {
        preview = latest
        if !keepEdits {
            question = latest.question
            queries = latest.queries.joined(separator: "\n")
            urls = latest.urls.joined(separator: "\n")
        }
        conflict = nil
        failure = nil
    }

    private func submit(start: Bool) {
        let submitted = edited
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                let result: SkillCard
                if start {
                    result = try await api.post("\(path)/start", RevisionApproval(revision: submitted.revision))
                } else {
                    result = try await api.put(path, submitted)
                }
                updated(result)
                if let latest = result.offer.preview { resolve(latest, keepEdits: false) }
            } catch APIError.status(409, _) {
                failure = "The brief changed on another device. Review the latest version before approving."
                if let latest: SkillCard = try? await api.get(path) {
                    updated(latest)
                    conflict = latest.offer.preview
                }
            } catch { failure = error.localizedDescription }
        }
    }
}

struct SkillProgress: View {
    let api: API
    let conversation: Int
    @State private var run: SkillRun?
    @State private var error: String?
    @State private var request = UUID()
    @State private var stopping = false
    private var path: String { "/api/conversations/\(conversation)/skill" }
    var body: some View {
        Card {
            Text("Research").font(.headline)
            if let run {
                if !run.progress.isEmpty { Text(run.progress) }
                switch run.status {
                case "running", "stopping":
                    ProgressView(run.status == "stopping" ? "Stopping…" : "Researching…")
                    if run.status == "running" { Button("Stop", role: .destructive, action: stop).disabled(stopping) }
                case "stopped": Text("Research stopped.")
                case "failed": Text("66 couldn’t finish the research.")
                default: Text("Research finished.")
                }
            } else if error == nil { ProgressView("Loading research…") }
            if let error { InlineFailure(text: error) { request = UUID() } }
        }.task(id: request) {
            repeat {
                do {
                    let value: SkillRun = try await api.get(path)
                    try Task.checkCancellation()
                    if !stopping { run = value; error = nil }
                    if !value.working { return }
                    try await Task.sleep(for: .seconds(1))
                } catch {
                    if !Task.isCancelled { self.error = "Couldn’t reach this skill run. Try again." }
                    return
                }
            } while !Task.isCancelled
        }
    }
    private func stop() {
        stopping = true
        Task {
            defer { stopping = false }
            do { run = try await api.post("\(path)/stop"); request = UUID() }
            catch { self.error = error.localizedDescription }
        }
    }
}

struct SkillDraftCard: View {
    let api: API
    let conversation, entry: Int
    @State private var draft: SkillDraft?
    @State private var error: String?
    @State private var request = UUID()
    private var path: String { "/api/conversations/\(conversation)/skill-drafts/\(entry)" }
    var body: some View {
        Card {
            Text("Skill draft").font(.headline)
            if let draft {
                Text(draft.saved?.name ?? draft.fields.name)
                if draft.state == "saved" { Text("Changes saved.").foregroundStyle(.secondary) }
                else if draft.state == "stale" { Text("This draft is out of date. Ask 66 for a fresh draft to change the skill.") }
                else {
                    NavigationLink("Review skill") {
                        SkillDraftEditor(path: path, api: api, draft: draft) { self.draft = $0 }
                    }
                }
            } else if error == nil { ProgressView("Loading skill draft…") }
            if let error { InlineFailure(text: error) { request = UUID() } }
        }.task(id: request) {
            do { draft = try await api.get(path); error = nil }
            catch { if !Task.isCancelled { self.error = "Couldn’t load this skill draft." } }
        }
    }
}

private struct SkillDraftEditor: View {
    let path: String
    let api: API
    @State var draft: SkillDraft
    let updated: (SkillDraft) -> Void
    @State private var error: String?
    @State private var busy = false
    @State private var conflict = false
    private var canEdit: Bool { ["create", "update"].contains(draft.action) }
    private var title: String {
        ["create": "New skill", "update": "Change skill", "disable": "Turn off skill", "enable": "Turn on skill", "remove": "Remove skill"][draft.action] ?? "Skill draft"
    }
    private let limits: [(String, String, Int)] = [("searches", "Searches", 8), ("pages", "Usable pages", 12),
        ("failedReads", "Failed reads", 6), ("turns", "Model turns", 20), ("milliseconds", "Time (minutes)", 10)]

    var body: some View {
        Form {
            if draft.state == "saved" { Section(draft.saved?.name ?? draft.fields.name) { Text("Changes saved.") } }
            else if draft.state == "stale" { Text("This draft is out of date. Ask 66 for a fresh draft to change the skill.") }
            else if conflict { Button("Reload draft", action: reload).disabled(busy) }
            else if canEdit {
                Section {
                    TextField("Name", text: $draft.fields.name)
                    TextField("When to offer it", text: $draft.fields.description, axis: .vertical)
                    TextField("Instructions", text: $draft.fields.instructions, axis: .vertical)
                }
                Section {
                    DisclosureGroup("Abilities and limits") {
                        ability("Search the public web", key: "web_search")
                        ability("Read public pages", key: "read_page")
                        ForEach(limits, id: \.0) { key, name, cap in
                            if key == "milliseconds" {
                                TextField(name, value: Binding<Double>(get: { Double(draft.fields.limits[key] ?? cap * 60_000) / 60_000 },
                                    set: { if (0...Double(cap)).contains($0) { draft.fields.limits[key] = Int(($0 * 60_000).rounded()) } }),
                                    format: .number).keyboardType(.decimalPad)
                            } else {
                                Stepper("\(name): \(draft.fields.limits[key] ?? cap)", value: Binding(
                                    get: { draft.fields.limits[key] ?? cap }, set: { draft.fields.limits[key] = $0 }), in: 1...cap)
                            }
                        }
                    }
                }
            } else {
                Text(draft.fields.name)
                Text(draft.action == "remove" ? "Past chats stay as they are." : "This changes whether 66 offers the skill in chat.")
            }
            if let error { InlineFailure(text: error) }
        }.navigationTitle(title).toolbar {
            if draft.state == "ready" && !conflict {
                Button("Save", action: save).disabled(busy || (canEdit && [draft.fields.name, draft.fields.description, draft.fields.instructions].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }))
            }
        }
    }
    private func ability(_ label: String, key: String) -> some View {
        Toggle(label, isOn: Binding(get: { draft.fields.abilities.contains(key) }, set: { on in
            if on { draft.fields.abilities.append(key) } else { draft.fields.abilities.removeAll { $0 == key } }
        }))
    }
    private func reload() {
        busy = true
        Task {
            defer { busy = false }
            do { draft = try await api.get(path); error = nil; conflict = false; updated(draft) }
            catch { self.error = error.localizedDescription }
        }
    }
    private func save() {
        busy = true
        Task {
            defer { busy = false }
            do {
                draft = try await api.post(path, SaveSkill(fields: canEdit ? draft.fields : nil))
                error = nil
                updated(draft)
            } catch let failure as APIError {
                if case .status(409, _) = failure { conflict = true }
                error = failure.localizedDescription
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct BriefingCard: View {
    let api: API
    let conversation: Int
    let requestID: String
    let onUpdate: (BriefingRun) -> Void
    @State private var run: BriefingRun?
    @State private var error: String?
    @State private var reload = UUID()
    var body: some View {
        Card {
            if let run {
                Skyline().clipShape(.rect(cornerRadius: 8))
                Text(briefingDate(run.date)).font(.subheadline).foregroundStyle(.secondary)
                Text("Good morning.").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                if run.status == "running" { ProgressView("Running briefing…") }
                else if run.status == "failed" { Text("The briefing couldn’t finish.") }
                else if run.status == "interrupted" { Text("The briefing was interrupted by a restart.") }
                else {
                    if let summary = run.summary {
                        switch summary.status {
                        case "ready": if let text = summary.text { MarkdownText(text: text) }
                        case "pending": ProgressView("Writing the briefing summary…")
                        default: Text("66 couldn’t write a briefing summary.").foregroundStyle(.secondary)
                        }
                    }
                    source("Calendar", icon: "calendar", count: run.calendar?.events.count, singular: "event", plural: "events") {
                        if let calendar = run.calendar {
                            if calendar.status != "available" { coverage(calendar.reason) }
                            if calendar.events.isEmpty && calendar.status == "available" { Text("No events today.") }
                            ForEach(calendar.events) { event in
                                sourceRow(event.title, url: event.url)
                                Text(event.allDay ? "All day" : dateLabel(event.start, timeZone: run.timeZone)).font(.footnote).foregroundStyle(.secondary)
                                if calendar.conflictIds.contains(event.id) { Text("Overlaps another event").font(.footnote) }
                            }
                        } else { Text("Calendar was not included.") }
                    }
                    source("Gmail", icon: "envelope", count: run.gmail?.candidates.count, singular: "candidate", plural: "candidates") {
                        if let gmail = run.gmail {
                            if gmail.status != "available" { coverage(gmail.reason) }
                            if gmail.candidates.isEmpty && gmail.status == "available" { Text("No matching messages.") }
                            if !gmail.candidates.isEmpty {
                                Label("Suggestions use the subject, email excerpt and general writing style. Review before sharing.",
                                      systemImage: "lock").font(.footnote).foregroundStyle(.secondary)
                            }
                            ForEach(gmail.candidates) { candidate in
                                MailRow(api: api, requestID: requestID, message: candidate)
                            }
                        } else { Text("Gmail was not included.") }
                    }
                    source("GitHub", icon: "point.topleft.down.to.point.bottomright.curvepath", count: run.github?.reviews.count, singular: "review", plural: "reviews") {
                        if let github = run.github {
                            if github.status != "available" { coverage(github.reason) }
                            if github.reviews.isEmpty && github.status == "available" { Text("No reviews requested.") }
                            ForEach(github.reviews) { review in
                                sourceRow(review.title, url: review.url)
                                Text(review.repository).font(.footnote).foregroundStyle(.secondary)
                            }
                        } else { Text("GitHub was not included.") }
                    }
                    source("Web sources", icon: "globe", count: run.web?.count, singular: "source", plural: "sources") {
                        if let web = run.web, !web.isEmpty {
                            ForEach(web) { item in
                                sourceRow(item.title ?? item.url, url: item.url)
                                if item.status != "available" { Text("Couldn’t read this source.").foregroundStyle(.secondary) }
                                ForEach(item.articles ?? []) { article in sourceRow(article.title ?? article.url, url: article.url) }
                            }
                        } else { Text("No web sources.") }
                    }
                }
            } else if error == nil { ProgressView("Loading briefing…") }
            if let error { InlineFailure(text: error) { reload = UUID() } }
        }.task(id: reload) {
            repeat {
                do {
                    let value: BriefingRun = try await api.get("/api/conversations/\(conversation)/briefings/\(requestID)")
                    try Task.checkCancellation()
                    run = value
                    onUpdate(value)
                    error = nil
                    if !value.working { return }
                    try await Task.sleep(for: .seconds(1))
                } catch {
                    if !Task.isCancelled { self.error = "Couldn’t load this briefing." }
                    return
                }
            } while !Task.isCancelled
        }
    }
    private func source<Content: View>(_ title: String, icon: String, count: Int?, singular: String, plural: String, @ViewBuilder content: @escaping () -> Content) -> some View {
        DisclosureGroup(content: content) {
            VStack(alignment: .leading, spacing: 3) {
                Label(title, systemImage: icon).font(.headline).foregroundStyle(.primary)
                if let count, count > 0 { Text("\(count) \(count == 1 ? singular : plural)").font(.footnote).foregroundStyle(.secondary) }
            }.frame(minHeight: 32, alignment: .leading)
        }.accessibilityIdentifier(title)
    }
    private func briefingDate(_ date: String) -> String {
        let format = DateFormatter()
        format.calendar = Calendar(identifier: .gregorian)
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = .gmt
        format.dateFormat = "yyyy-MM-dd"
        guard let value = format.date(from: date) else { return date }
        return value.formatted(Date.FormatStyle(date: .complete, time: .omitted, timeZone: .gmt))
    }
    @ViewBuilder private func sourceRow(_ title: String, url: String?) -> some View {
        if let url = externalURL(url) { Link(title, destination: url) }
        else { Text(title) }
    }
    private func coverage(_ reason: String?) -> some View {
        Text(["excluded": "Not included in this briefing.", "connect": "Connect Google from the web app.",
              "unconfigured": "Not configured.", "api_disabled": "Gmail access is not enabled.",
              "setup": "Set up GitHub in Connections."][reason ?? ""] ?? "Some information isn’t available.")
            .font(.footnote).foregroundStyle(.secondary)
    }
}

private struct MailRow: View {
    let api: API
    let requestID: String
    let message: BriefingRun.Gmail.Candidate
    @State private var suggestion: String?
    @State private var error: String?
    @State private var busy = false
    @State private var copied = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let url = externalURL(message.url) { Link(message.subject, destination: url) }
            else { Text(message.subject) }
            Text(message.from).font(.footnote).foregroundStyle(.secondary)
            if let suggestion {
                TextField("Reply suggestion", text: Binding(get: { self.suggestion ?? "" }, set: { self.suggestion = $0; copied = false }), axis: .vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(3...6)
                Button(copied ? "Reply copied" : "Copy reply") {
                    UIPasteboard.general.setItems([["public.utf8-plain-text": suggestion]], options: [.localOnly: true])
                    copied = true
                }
            } else {
                Button(busy ? "Writing suggestion…" : "Generate reply suggestion", action: generate).disabled(busy)
            }
            if let error { InlineFailure(text: error) }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
    }
    private func generate() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let result: MailSuggestion = try await api.post("/api/briefings/\(requestID)/gmail/reply", MailRequest(messageId: message.id), timeout: 125)
                suggestion = result.text
                error = nil
            } catch { self.error = "Couldn’t generate a reply suggestion. Try again." }
        }
    }
}
