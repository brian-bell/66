import Foundation

struct Conversation: Decodable, Identifiable, Hashable {
    let id: Int
    let title: String
    let kind: String?
    let mode: ChatContextMode?
    let projectId: String?
}
enum ChatContextMode: String, Codable { case temporary, project }
struct Conversations: Decodable { let conversations: [Conversation] }
struct CreatedConversation: Decodable { let id: Int }
struct TurnAccepted: Decodable { let submissionId: Int; let entryId: Int? }
struct FirstTurnAccepted: Decodable { let conversationId: Int; let submissionId: Int; let entryId: Int? }
struct CreateConversation: Encodable {
    let requestId: String
    let mode: ChatContextMode?
    let projectId: String?
}
struct ChatCapabilities: Decodable {
    let images, reasoning, web: Bool
    let conversationControls, files, artifacts: Bool?
    let privateContext: Bool?
    let watches: Bool?
}
struct ChatImage: Codable, Equatable {
    let mimeType: String
    let data: Data
}
struct Memories: Decodable {
    struct Item: Decodable, Identifiable {
        let id, text: String
        let kind: MemoryKind?
        let topic: String?
        let source: MemoryOrigin?
        let createdAt, updatedAt: Double?
        let revision: Int?
        let reason, scope: String?
        let projectId: String?
    }
    let memories: [Item]
}
enum MemoryKind: String, Codable, CaseIterable {
    case preference, decision
    var title: String { rawValue.capitalized }
}
struct MemorySource: Encodable {
    let conversationId, entryId: Int
}
struct MemoryOrigin: Decodable, Identifiable {
    let conversationId, entryId: Int
    let timestamp: Double
    var id: String { "\(conversationId)/\(entryId)" }
}
struct SaveMemory: Encodable {
    let text: String
    var kind: MemoryKind?
    var topic: String?
    var source: MemorySource?
    var projectId: String?
}
struct CorrectMemory: Encodable {
    let text: String
    let baseRevision: Int
    var source: MemorySource?
}
struct ChatProject: Decodable, Identifiable {
    let id, name: String
    let conversationIds: [Int]
    let memoryIds, fileIds: [String]
    let revision: Int
}
struct ChatProjects: Decodable { let projects: [ChatProject] }
struct ChatFiles: Decodable { let files: [ChatFile] }
struct SaveProject: Encodable {
    let name: String
    let conversationIds: [Int]
    let memoryIds, fileIds: [String]
    var baseRevision: Int?
}
struct Turn: Encodable {
    let text, requestId: String
    let briefingRequestId: String?
    var effort: String?
    var image: ChatImage?
    var parts: MessageParts?
    var mode: ChatContextMode?
    var projectId: String?
}
struct RetryTurn: Encodable { let submissionId: Int }
struct TurnControl: Encodable, Equatable {
    let action: String
    var requestId: String? = nil
    var targetSubmissionId: Int? = nil
    var text: String? = nil
}
struct ConversationControls: Decodable, Equatable {
    struct Item: Decodable, Equatable, Identifiable {
        let requestId, text, kind, status: String
        let targetSubmissionId, entryId: Int?
        var id: String { requestId }
        var stateLabel: String {
            switch (kind, status) {
            case ("steer", "applied"): "Correction applied"
            case ("steer", "queued"): "Correction queued"
            case (_, "queued"): "Follow-up queued"
            case (_, "sent"): "Follow-up sent"
            case (_, "cancelled"): "Cancelled"
            default: "Follow-up"
            }
        }
    }
    let paused: Bool
    let items: [Item]
}
struct ReplyRevision: Encodable, Equatable {
    let action, requestId: String
    let entryId: Int
    var text: String? = nil
}
struct ReplyRevisionResult: Decodable { let conversationId: Int; let submissionId, entryId: Int? }
struct ChatFile: Decodable, Equatable, Identifiable {
    struct Preview: Decodable, Equatable {
        let kind: String
        let text: String?
        let pages: [Int]?
        let pageCount: Int?
        let truncated: Bool?
    }
    let id, name, mimeType: String
    let size: Int
    let preview: Preview?
}
struct UploadChatFile: Encodable {
    let name, mimeType: String
    let data: Data
    var pages: [Int]? = nil
}
struct MessageParts: Codable, Equatable {
    struct Item: Codable, Equatable, Identifiable {
        let type, id: String
        var file: FileMetadata?
    }
    struct FileMetadata: Codable, Equatable { let id, name, mimeType: String; let size: Int }
    let version: Int
    let items: [Item]

    init(version: Int, items: [Item]) {
        self.version = version
        self.items = items
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        items = version == 1 ? try container.decode([Item].self, forKey: .items).filter { $0.type == "file" } : []
    }
}
struct Transcript: Decodable, Equatable {
    let messages: [Message]
    let earlier: Bool
    var later: Bool?

    func merging(_ updated: Transcript) -> Transcript {
        guard updated.earlier, let first = updated.messages.first,
              let index = messages.firstIndex(where: { $0.id == first.id }) else { return updated }
        return Transcript(messages: messages.prefix(index) + updated.messages, earlier: earlier)
    }
}
struct Message: Decodable, Identifiable, Equatable {
    let id: Int
    let role, text: String
    let incomplete: Bool
    let briefing: BriefingReference?
    let routineDraft, skillOffer, skillDraft: Bool?
    let skillReport: SkillReportEntry?
    var image: ChatImage?
    var parts: MessageParts?
    var completion: String?
    var continuationOf: Int?
    var watchDraft: Bool?
    var watchAlert: Bool?
}
struct Progress: Decodable, Equatable {
    enum Status: String, Decodable { case idle, running, interrupted, failed }
    let status: Status
    var partial: String
    let retrySubmissionId: Int?
    let historySummaryFailed: Bool?
    var activeSubmissionId: Int?
    var activity: String?
    var effort: String?
    var stopped: Bool?
    var controls: ConversationControls?
    static let idle = Self(status: .idle, partial: "", retrySubmissionId: nil, historySummaryFailed: nil)

    var liveActivity: String? {
        guard status == .running else { return nil }
        if let activity, !activity.isEmpty { return activity }
        return partial.isEmpty ? "Thinking…" : "Writing reply…"
    }

    var reasoningLabel: String? {
        guard status == .running else { return nil }
        switch effort {
        case "low": return "Quick"
        case "medium": return "Standard"
        case "high": return "Deep"
        default: return nil
        }
    }
}
enum ChatEvent { case update(Transcript?, Progress) }

struct SkillReportEntry: Decodable, Equatable { let report: SkillReport; let initial: Bool }
struct SkillReport: Decodable, Equatable {
    struct Source: Decodable, Equatable, Identifiable { let number: Int; let url, title: String; var id: Int { number } }
    struct Unread: Decodable, Equatable { let url, reason: String; let site: String? }
    struct ShortPart: Decodable, Equatable { let part: String; let sites, required: Int }
    let markdown, summary: String
    let sources: [Source]
    let unread: [Unread]
    let partial: Bool
    let shortParts: [ShortPart]?
}
struct SkillCard: Decodable {
    struct Preview: Codable, Equatable {
        let revision: Int
        let question: String
        let queries, urls: [String]
    }
    struct Offer: Decodable {
        let name, question: String
        let unavailable: String?
        let preview: Preview?
    }
    let offer: Offer
    let run: SkillRun?
}
struct RevisionApproval: Encodable { let revision: Int }

struct ChatArtifact: Decodable, Identifiable, Equatable {
    struct Revision: Decodable, Identifiable, Equatable {
        let revision: Int
        let text, createdAt: String
        var id: Int { revision }
    }
    let id, kind, title: String
    let sourceTurnId: Int
    let current: Revision
    let revisions: [Revision]?
}
struct ChatArtifacts: Decodable { let artifacts: [ChatArtifact] }
struct CreateArtifact: Encodable { let kind, title, text, requestId: String; let sourceTurnId: Int }
struct ReviseArtifact: Encodable { let baseRevision: Int; let requestId: String; var text: String?; var undoRevision: Int? }
struct SkillRun: Decodable {
    let conversationId: Int
    let status, progress: String
    struct Result: Decodable {
        let summary: String
        let partial: Bool
        let evidence: ResearchEvidence?
    }
    let result: Result?
    var working: Bool { status == "running" || status == "stopping" }
}
struct ResearchEvidence: Decodable {
    struct Finding: Decodable, Identifiable {
        let id, part, text: String
        let source: Int
    }
    struct Passage: Decodable {
        let id, passage: String
        let source: SkillReport.Source
    }
    let scope, reportLink: String
    let reportRevision, unreadCount: Int
    let findings: [Finding]
    let sources: [SkillReport.Source]
    let shortParts: [SkillReport.ShortPart]
}
struct SkillDraft: Decodable {
    struct Fields: Codable {
        var name, description, instructions: String
        var abilities: [String]
        var limits: [String: Int]
    }
    struct Saved: Decodable { let name: String; let revision: Int }
    let action, state: String
    var fields: Fields
    let saved: Saved?
}
struct SaveSkill: Encodable { let fields: SkillDraft.Fields? }

struct BriefingReference: Decodable, Equatable, Hashable { let requestId, requestedAt, timeZone: String }
struct StartBriefing: Encodable { let requestId: String; let routineId: String? }
struct BriefingRun: Decodable, Identifiable {
    struct Summary: Decodable { let status: String; let text: String? }
    struct Calendar: Decodable {
        struct Event: Decodable, Identifiable { let id, title, start, end: String; let allDay: Bool; let url: String? }
        let status: String; let reason: String?; let events: [Event]; let conflictIds: [String]
    }
    struct Gmail: Decodable {
        struct Candidate: Decodable, Identifiable { let id, subject, from, url: String }
        let status: String; let reason: String?; let candidates: [Candidate]
    }
    struct GitHub: Decodable {
        struct Review: Decodable, Identifiable { let repository, title, url: String; let number: Int; var id: String { url } }
        let status: String; let reason: String?; let reviews: [Review]
    }
    struct Web: Decodable, Identifiable {
        let url: String
        let title: String?
        let status: String
        let articles: [Web]?
        var id: String { url }
    }
    let requestId, date, timeZone, status: String
    let routineName: String?
    let conversationId: Int
    let summary: Summary?
    let calendar: Calendar?
    let gmail: Gmail?
    let github: GitHub?
    let web: [Web]?
    var id: String { requestId }
    var working: Bool { status == "running" || summary?.status == "pending" }
}
struct MailSuggestion: Decodable { let text: String }
struct MailRequest: Encodable { let messageId: String }

struct Profile: Codable { var profile: String }
struct CalendarSettings: Codable { var calendarIds: [String]; var timeZone: String; let google: String }
struct CalendarSave: Encodable { let calendarIds: [String]; let timeZone: String }
struct GmailSettings: Decodable { var query: String; let google: String }
struct GmailSave: Encodable { let query: String }
struct GitHubSettings: Decodable { var login: String; var teams: [String]; let credentials: String }
struct GitHubSave: Encodable { let login: String; let teams: [String] }

struct Schedule: Codable, Equatable { var weekdays: [Int]; var localTime: String }
struct RoutineActivity: Decodable, Identifiable, Hashable {
    let requestId, status: String
    let conversationId: Int
    let requestedAt, scheduledAt, routineName, reason: String?
    var id: String { requestId }
}
struct Routine: Decodable, Identifiable {
    let id, name, status, timeZone: String
    let revision: Int
    let conversationId: Int?
    let schedule: Schedule
    let sourceIds: [String]
    let webSources: [WebSource]?
    let nextAt: String?
    let recentRuns: [RoutineActivity]
}
struct WebSource: Decodable, Identifiable { let url: String; let title: String?; var id: String { url } }
struct RoutinePreview: Decodable {
    struct Sources: Decodable { let calendar: CalendarSettings; let gmail: GmailSettings; let github: GitHubSettings }
    let upcoming: [String]
    let canEnable: Bool
    let version: String
    let timeZone: String
    let sources: Sources
}
struct RoutineDraft: Decodable {
    struct Fields: Decodable {
        let type: String
        var timeZone: String
        var name: String
        var instructions: String?
        var webSources: [WebSource]?
        var sourceIds: [String]
        var schedule: Schedule
    }
    struct Saved: Decodable { let id, status: String }
    var draft: Fields
    let preview: RoutinePreview
    let revision: Int
    let savedRoutine: Saved?
}
struct DraftRoutineSave: Encodable {
    struct Link: Encodable { let url: String }
    struct Fields: Encodable {
        let type, name, timeZone: String
        let instructions: String?
        let webSources: [Link]?
        let sourceIds: [String]
        let schedule: Schedule
    }
    let draft: Fields
    let revision: Int
    init(_ fields: RoutineDraft.Fields, revision: Int) {
        draft = Fields(type: fields.type, name: fields.name, timeZone: fields.timeZone, instructions: fields.instructions,
                       webSources: fields.webSources?.map { Link(url: $0.url) }, sourceIds: fields.sourceIds, schedule: fields.schedule)
        self.revision = revision
    }
}
struct CreateRoutine: Encodable {
    let name, timeZone, requestId: String
    let sourceIds: [String]
    let schedule: Schedule
}
struct SaveRoutine: Encodable { let schedule: Schedule; let version: String; let enable: Bool }
struct RoutineRevision: Encodable { let revision: Int }
struct ConfirmRoutine: Encodable { let revision: Int; let version: String; let enable: Bool }

struct Usage: Decodable {
    struct Total: Decodable { let requests: Int; let estimatedUsd: Double? }
    struct Purpose: Decodable, Identifiable { let purpose: String; let estimatedUsd: Double?; var id: String { purpose } }
    struct Actual: Decodable { let usd: Double?; let partial: Bool }
    let total: Total
    let purposes: [Purpose]
    let actual: Actual
}
