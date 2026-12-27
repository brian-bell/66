import Foundation
import Testing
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
        let write = try api.request("/api/conversations", method: "POST", body: Data("{}".utf8))
        #expect(write.url?.absoluteString == "https://assistant.tailnet.ts.net/api/conversations")
        #expect(write.value(forHTTPHeaderField: "Origin") == "https://assistant.tailnet.ts.net")
        #expect(write.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(throws: APIError.self) { try Credentials(address: "http://assistant.tailnet.ts.net", key: "synthetic-owner-token") }
    }
}

private class FixtureBundle: NSObject {}
