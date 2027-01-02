import Foundation

@main struct SidebarSmoke {
    @MainActor static func main() {
        var failures = 0
        func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
            guard !condition() else { return }
            failures += 1
            print("FAIL: \(message)")
        }

        let sidebar = MacChatSelection()
        let first = MacChatRoute.existing(1, nil)
        sidebar.select(.chat(1), route: first)
        let draft = sidebar.input!
        draft.draft = "Unsent existing message"
        let file = ChatFile(id: "file-1", name: "fixture.txt", mimeType: "text/plain", size: 5, preview: nil)
        draft.attachments = [.init(file: file, image: nil)]
        sidebar.select(.chat(2), route: .existing(2, nil))
        expect(sidebar.input?.draft.isEmpty == true, "Chat B must not show chat A's text")
        sidebar.select(.chat(1), route: first)
        expect(sidebar.input?.draft == draft.draft, "Chat A must restore its text")
        expect(sidebar.input?.attachments.map(\.id) == [file.id], "Chat A must restore the uploaded file ID")

        let oldVisit = sidebar.visit
        expect(sidebar.canNavigate(from: oldVisit), "A branch may open while its origin is still selected")
        sidebar.select(.settings, route: nil)
        expect(!sidebar.canNavigate(from: oldVisit), "A late branch must not replace Settings")
        sidebar.select(.chat(1), route: first)
        expect(!sidebar.canNavigate(from: oldVisit), "Revisiting the origin must not reactivate its old navigation")

        sidebar.createDraft()
        let newDraft = sidebar.input!
        newDraft.draft = "Unsent new message"
        let parts = MessageParts(version: 1, items: [.init(type: "file", id: file.id)])
        newDraft.pending = Turn(text: newDraft.draft, requestId: "pending-request", briefingRequestId: nil, parts: parts)
        newDraft.sending = true
        expect(!newDraft.canRemoveAttachment(file.id), "A file in an active send must not be deleted")
        newDraft.sending = false
        expect(!newDraft.canRemoveAttachment(file.id), "A file in an unresolved send must not be deleted")
        let changed = Turn(text: "Changed input", requestId: "another-request", briefingRequestId: nil)
        expect(newDraft.turn(or: changed).requestId == "pending-request", "Retry must reuse the unresolved request")
        newDraft.sending = true
        sidebar.select(.chat(1), route: first)
        newDraft.attachments.append(.init(file: file, image: nil))
        sidebar.createDraft()
        expect(sidebar.input?.draft == newDraft.draft, "New chat must restore its text")
        expect(sidebar.input?.attachments.map(\.id) == [file.id], "An upload finished off-screen must still have a draft")
        expect(sidebar.input?.pending?.requestId == "pending-request", "Switching must preserve the pending request ID")
        expect(sidebar.input?.canStartSend == false, "Switching must preserve the in-flight send lock")

        sidebar.select(.activity, route: nil)
        expect(!sidebar.created(3, input: newDraft), "A background first turn must not select its new chat")
        expect(sidebar.destination == .activity, "Background creation must leave the selection alone")
        sidebar.select(.chat(3), route: .existing(3, nil))
        expect(sidebar.input === newDraft, "The created chat must adopt its original composer")
        expect(sidebar.input?.canStartSend == false, "Promotion must not release an in-flight send")
        expect(sidebar.newDraft == nil, "A promoted chat must not also remain in the New chat slot")

        newDraft.sending = false
        newDraft.sendFailed(APIError.status(422, nil), wasRetry: true)
        expect(!newDraft.canRemoveAttachment(file.id), "A retry rejection cannot release an unresolved file")
        draft.pending = newDraft.pending
        draft.sendFailed(APIError.status(422, nil), wasRetry: false)
        expect(draft.canRemoveAttachment(file.id), "A definitively rejected first attempt must allow explicit removal")

        if failures > 0 { exit(1) }
        print("PASS: Mac sidebar draft, attachment, send and navigation state")
    }
}
