import Foundation
import Testing
import UIKit
@testable import SixtySix

struct TransportTests {
    @Test("Approved iOS plan: the wire stream preserves framing, full snapshots and partial replies")
    func realServiceFrames() throws {
        let fixture = try #require(Bundle(for: FixtureBundle.self).url(forResource: "chat", withExtension: "sse"))
        let data = try Data(contentsOf: fixture)
        var reader = EventReader()
        let events = try data.compactMap { try reader.push($0) }
        #expect(events == [
            .transcript(.init(messages: [], earlier: false)),
            .progress(.idle),
            .transcript(.init(messages: [question], earlier: false)),
            .progress(.init(status: .running, partial: "", retrySubmissionId: nil, historySummaryFailed: nil)),
            .transcript(.init(messages: [question], earlier: false)),
            .progress(.init(status: .running, partial: "", retrySubmissionId: nil, historySummaryFailed: nil)),
            .progress(.init(status: .running, partial: "Streaming **Markdown**", retrySubmissionId: nil, historySummaryFailed: nil)),
        ])
    }
    private let question = Message(id: 16, role: "user", text: "Show streamed reply", incomplete: false,
                                   briefing: nil, routineDraft: nil, skillOffer: nil, skillDraft: nil, skillReport: nil)

    @Test("Approved iOS plan: retry doubles to ten seconds and reconnect resets it")
    func retrySchedule() {
        var delay = ReconnectDelay()
        #expect((0..<7).map { _ in delay.next() } == [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(10), .seconds(10), .seconds(10)])
        delay.reset()
        #expect(delay.next() == .seconds(1))
    }

    @Test("Approved iOS plan: requests carry authorization and a canonical Origin for writes")
    func requestHeaders() throws {
        let credentials = try Credentials(address: "https://assistant.tailnet.ts.net:443/", key: "synthetic-owner-token")
        let api = API(credentials: credentials, onUnauthorized: {})
        let read = try api.request("/api/chat", method: "HEAD")
        #expect(read.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic-owner-token")
        #expect(read.value(forHTTPHeaderField: "Origin") == nil)
        let forget = try api.request("/api/chat/memories/one", method: "DELETE")
        #expect(forget.value(forHTTPHeaderField: "Origin") == "https://assistant.tailnet.ts.net")
        let revise = try api.request("/api/conversations/1/skill-offers/2", method: "PUT")
        #expect(revise.value(forHTTPHeaderField: "Origin") == "https://assistant.tailnet.ts.net")
        let write = try api.request("/api/conversations", method: "POST", body: Data("{}".utf8))
        #expect(write.url?.absoluteString == "https://assistant.tailnet.ts.net/api/conversations")
        #expect(write.value(forHTTPHeaderField: "Origin") == "https://assistant.tailnet.ts.net")
        #expect(write.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(throws: APIError.self) { try Credentials(address: "http://assistant.tailnet.ts.net", key: "synthetic-owner-token") }
    }
}

private class FixtureBundle: NSObject {}

struct ConversationTests {
    @Test("Control status comes from live progress and survives reply deltas")
    func correctionStatus() throws {
        let frames = """
        event: progress
        data: {"status":"running","partial":"","activeSubmissionId":17,"controls":{"paused":false,"items":[{"requestId":"123","text":"Drop Kite. Only compare warranty.","kind":"steer","status":"applied","targetSubmissionId":17}]}}

        event: delta
        data: {"offset":0,"text":"Finch and Lark"}

        """ + "\n"
        var reader = EventReader()
        let events = try frames.utf8.compactMap { try reader.push($0) }
        let progress = try #require(events.last)
        guard case .progress(let reply) = progress else {
            Issue.record("Expected progress")
            return
        }
        #expect(reply.partial == "Finch and Lark")
        #expect(reply.controls?.items.first?.stateLabel == "Correction applied")
        #expect(reply.controls?.items.first?.targetSubmissionId == 17)
        #expect(Progress.idle.controls == nil)
    }

    @Test("File references use versioned parts with a text fallback for unknown versions")
    func messageParts() throws {
        let turn = Turn(text: "Read the attachment", requestId: requestID(), briefingRequestId: nil,
                        parts: MessageParts(version: 1, items: [.init(type: "file", id: "file-1")]))
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(turn)) as? [String: Any])
        let parts = try #require(object["parts"] as? [String: Any])
        #expect(parts["version"] as? Int == 1)
        #expect(parts["items"] as? [[String: String]] == [["type": "file", "id": "file-1"]])
        let future = Data(#"{"id":30,"role":"user","text":"fallback","incomplete":false,"parts":{"version":2,"items":[{"attachment":"some future shape"}]}}"#.utf8)
        let decoded = try JSONDecoder().decode(Message.self, from: future)
        #expect(decoded.text == "fallback")
        #expect(decoded.parts?.items.isEmpty == true)
    }

    @Test("Research approval binds only the reviewed revision and older offers decode")
    func researchApproval() throws {
        let old = Data(#"{"offer":{"name":"Research","question":"Compare docks"}}"#.utf8)
        #expect(try JSONDecoder().decode(SkillCard.self, from: old).offer.preview == nil)
        let response = Data(#"{"offer":{"name":"Research","question":"Compare docks","preview":{"revision":4,"question":"Compare Finch and Lark USB-C docks","queries":["Finch dock USB-C","Lark dock USB-C"],"urls":[]}}}"#.utf8)
        let preview = try #require(JSONDecoder().decode(SkillCard.self, from: response).offer.preview)
        #expect(preview.queries == ["Finch dock USB-C", "Lark dock USB-C"])
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(RevisionApproval(revision: preview.revision))) as? [String: Int]
        #expect(json == ["revision": 4])
    }

    @Test("Activity tracks the actual source and effort until completion")
    func liveActivity() throws {
        var progress = Progress(status: .running, partial: "", retrySubmissionId: nil, historySummaryFailed: nil)
        #expect(progress.liveActivity == "Thinking…")
        #expect(progress.reasoningLabel == nil)
        for (effort, label) in [("low", "Quick"), ("medium", "Standard"), ("high", "Deep")] {
            progress.effort = effort
            #expect(progress.reasoningLabel == label)
        }
        progress.activity = "Checking your calendar"
        progress.partial = "I’ll check."
        #expect(progress.liveActivity == "Checking your calendar")
        progress.activity = nil
        #expect(progress.liveActivity == "Writing reply…")
        progress.effort = "future"
        #expect(progress.reasoningLabel == nil)
        #expect(Progress.idle.liveActivity == nil)
        let automatic = Turn(text: "Hello", requestId: requestID(), briefingRequestId: nil)
        let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(automatic)) as? [String: Any])
        #expect(json["effort"] == nil)
    }

    @Test("Append UTF-16 deltas and retain active submission and tool activity")
    func deltas() throws {
        var reader = EventReader()
        let frames = """
        event: progress
        data: {"status":"running","partial":"🌅","activeSubmissionId":37,"activity":"Reading public sources","effort":"high"}

        event: delta
        data: {"offset":2,"text":" Pittsburgh"}

        event: delta
        data: {"offset":13,"text":"!"}

        event: progress
        data: {"status":"idle","partial":"","stopped":true}

        """ + "\n"
        let events = try frames.utf8.compactMap { try reader.push($0) }
        #expect(events.count == 4)
        guard case let .progress(answer) = events[2], case let .progress(done) = events[3] else {
            Issue.record("Malformed response")
            return
        }
        #expect(answer.partial == "🌅 Pittsburgh!")
        #expect(answer.activeSubmissionId == 37)
        #expect(answer.activity == "Reading public sources")
        #expect(answer.reasoningLabel == "Deep")
        #expect(done.reasoningLabel == nil)
        #expect(done.stopped == true)
        #expect(done.activeSubmissionId == nil)
    }

    @Test("Out of order or orphaned deltas require a fresh stream")
    func missingDeltas() throws {
        let delta = "event: delta\ndata: {\"offset\":1,\"text\":\"missed\"}\n\n"
        var reader = EventReader()
        #expect(throws: APIError.self) { _ = try delta.utf8.compactMap { try reader.push($0) } }
        let frame = "event: progress\ndata: {\"status\":\"running\",\"partial\":\"🌅\"}\n\n"
        _ = try frame.utf8.compactMap { try reader.push($0) }
        #expect(throws: APIError.self) { _ = try delta.utf8.compactMap { try reader.push($0) } }
    }

    @Test("A moving live window preserves loaded history and replaces overlapping messages")
    func history() throws {
        func snapshot(_ entries: [Int], earlier: Bool, text: String) -> Transcript {
            Transcript(messages: entries.map {
                Message(id: $0, role: "assistant", text: text, incomplete: false, briefing: nil,
                        routineDraft: nil, skillOffer: nil, skillDraft: nil, skillReport: nil)
            }, earlier: earlier)
        }
        let old = snapshot([1, 5, 8], earlier: false, text: "old")
        let new = snapshot([5, 8, 9], earlier: true, text: "new")
        let merged = old.merging(new)
        #expect(merged.messages.map(\.id) == [1, 5, 8, 9])
        #expect(merged.messages.map(\.text) == ["old", "new", "new", "new"])
        #expect(!merged.earlier)
        let disconnected = snapshot([21, 22], earlier: true, text: "newer")
        #expect(merged.merging(disconnected) == disconnected)
    }

    @MainActor @Test("Photos become bounded JPEGs sent with high effort and decoded from transcript")
    func photo() async throws {
        let original = UIGraphicsImageRenderer(size: CGSize(width: 820, height: 410)).image { context in
            UIColor.systemYellow.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 820, height: 410))
        }
        let png = try #require(original.pngData())
        let prepared = await ChatImage.prepare(png)
        let image = try #require(prepared)
        #expect(image.data.starts(with: [0xff, 0xd8, 0xff]))
        #expect(image.data.count <= 3_000_000)
        #expect(UIImage(data: image.data)!.size.width <= 2048)
        let turn = Turn(text: "What is this?", requestId: requestID(), briefingRequestId: nil, effort: "high", image: image)
        let body = try JSONEncoder().encode(turn)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["effort"] as? String == "high")
        #expect((json["image"] as? [String: String])?["data"] == image.data.base64EncodedString())
        let entry = try JSONSerialization.data(withJSONObject: json.merging(["id": 21, "role": "user", "incomplete": false]) { a, _ in a })
        let message = try JSONDecoder().decode(Message.self, from: entry)
        #expect(message.image == image)
        #expect(await ChatImage.prepare(Data([0])) == nil)
    }
}
