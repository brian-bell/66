import Foundation

struct Conversation: Decodable, Identifiable, Hashable {
    let id: Int
    let title: String
    let kind: String?
}
struct Conversations: Decodable { let conversations: [Conversation] }
struct CreatedConversation: Decodable { let id: Int }
struct TurnAccepted: Decodable { let submissionId: Int; let entryId: Int? }
struct RequestID: Encodable { let requestId: String }
struct ChatCapabilities: Decodable {
    let images, reasoning, web: Bool
}
struct ChatImage: Codable, Equatable {
    let mimeType: String
    let data: Data
}
struct Memories: Decodable {
    struct Item: Decodable, Identifiable { let id, text: String }
    let memories: [Item]
}
struct SaveMemory: Encodable { let text: String }
struct Turn: Encodable {
    let text, requestId: String
    let briefingRequestId: String?
    var effort: String?
    var image: ChatImage?
}
struct RetryTurn: Encodable { let submissionId: Int }
struct Transcript: Decodable, Equatable {
    let messages: [Message]
    let earlier: Bool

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
    struct Offer: Decodable { let name, question: String; let unavailable: String? }
    let offer: Offer
    let run: SkillRun?
}
struct SkillRun: Decodable {
    let conversationId: Int
    let status, progress: String
    struct Result: Decodable { let summary: String; let partial: Bool }
    let result: Result?
    var working: Bool { status == "running" || status == "stopping" }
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
