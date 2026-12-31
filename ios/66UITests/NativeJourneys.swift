import XCTest

@MainActor final class NativeJourneys: XCTestCase {
    private let service = "http://127.0.0.1:\(ProcessInfo.processInfo.environment["SIXTYSIX_SERVICE_PORT"] ?? "3966")"
    private let key = "synthetic-owner-token"
    private let maximum = ProcessInfo.processInfo.environment["SIXTYSIX_MAX_TEXT"] == "1"

    func testLongKeyEntry() {
        let app = launch()
        let input = app.secureTextFields["api-key"]
        awaitElement(input)
        let token = String(repeating: "test-token-12345", count: 4)
        enter(input, token)
        XCTAssertEqual((input.value as? String)?.count, token.count)
    }

    func testWatchReviewAndActivity() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Watch https://example.com/releases every weekday at 9 and only tell me when the version changes.", in: app)
        let review = app.buttons["Review watch"]
        awaitElement(review, timeout: 15, in: app)
        review.tap()
        awaitElement(app.navigationBars["Review watch"])
        let thread = try await latestThread()
        let offer = try await messages(thread).first { $0["watchDraft"] as? Bool == true }
        let entry = try XCTUnwrap(offer?["id"] as? Int)
        let path = "/api/conversations/\(thread)/watch-drafts/\(entry)"

        let activate = app.buttons["Activate watch"]
        XCTAssertFalse(activate.exists)
        let friday = app.buttons["Friday"]
        reveal(friday, in: app)
        friday.tap()
        let preview = app.buttons["Check source and preview"]
        reveal(preview, in: app)
        preview.tap()
        let baseline = app.staticTexts["watch-baseline"]
        awaitElement(baseline, timeout: 15)
        XCTAssertTrue(baseline.label.contains("v4"))
        let reviewed = try await serviceJSON(path)
        let schedule = (reviewed["configuration"] as? [String: Any])?["schedule"] as? [String: Any]
        XCTAssertEqual(schedule?["weekdays"] as? [Int], [1, 2, 3, 4])
        XCTAssertNil(reviewed["watch"])
        reveal(activate, in: app)
        activate.tap()
        awaitElement(app.staticTexts["Active"], timeout: 15, in: app)
        app.buttons["Done"].tap()

        let started = try await serviceJSON(path)
        let watch = try XCTUnwrap(started["watch"] as? [String: Any])
        let watchId = try XCTUnwrap(watch["id"] as? String)
        let watchPath = "/api/watches/\(watchId)"
        try await control("watch-unchanged")
        try await control("watch-unavailable")
        let impaired = try await serviceJSON(watchPath)
        XCTAssertNotNil(impaired["coverageGap"])
        XCTAssertEqual((impaired["baseline"] as? [String: Any])?["value"] as? String, "v4")
        XCTAssertEqual((impaired["alerts"] as? [[String: Any]])?.count, 0)

        let details = element("Watch details", app)
        awaitElement(details, in: app)
        details.tap()
        awaitElement(app.navigationBars["Watch details"])
        awaitElement(app.staticTexts["Coverage gap"], in: app)
        try await control("watch-changed")
        try await control("watch-repeat")
        let changed = try await serviceJSON(watchPath)
        XCTAssertEqual((changed["baseline"] as? [String: Any])?["value"] as? String, "v5")
        let alerts = try XCTUnwrap(changed["alerts"] as? [[String: Any]])
        let alert = try XCTUnwrap(alerts.first?["text"] as? String)
        XCTAssertEqual(alerts.count, 1)
        let chatAlerts = try await messages(thread).filter {
            $0["watchAlert"] as? Bool == true && ($0["text"] as? String)?.contains(alert) == true
        }
        XCTAssertEqual(chatAlerts.count, 1)

        back(app)
        back(app)
        awaitElement(app.navigationBars["Chats"])
        app.tabBars.buttons["Activity"].tap()
        let row = app.buttons.containing(.staticText, identifier: "Release page").firstMatch
        reveal(row, in: app)
        row.tap()
        awaitElement(app.navigationBars["Watch details"])
        let cancel = app.buttons["Cancel watch"]
        reveal(cancel, in: app)
        cancel.tap()
        app.buttons["Stop checks"].tap()
        awaitElement(app.staticTexts["Cancelled"], timeout: 12)
        let cancelled = try await serviceJSON(watchPath)
        XCTAssertEqual(cancelled["state"] as? String, "cancelled")
    }

    // Approved native plan: authentication, chat, streaming, restart, retry and export use the real 66 test service.
    func testChatAndRecovery() async throws {
        continueAfterFailure = false
        try await control("reset")
        try await control("hold")
        let app = launch()
        capture("01-sign-in", app)
        signIn(app, key: "wrong-key")
        XCTAssertTrue(app.staticTexts["66 didn’t accept that API key."].waitForExistence(timeout: 8))
        enter(app.secureTextFields["api-key"], key)
        app.buttons["Sign in"].tap()
        awaitElement(app.navigationBars["Chats"])
        capture("02-chats", app)
        newChat(app)
        send("Could you explain how sourdough starter works?", in: app)
        awaitElement(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Starter ferments flour and water.")).firstMatch)
        capture("03-live-reply", app)
        try await control("disconnect")
        awaitElement(app.staticTexts["Connection lost. Reconnecting…"])
        capture("04-reconnecting", app)
        try await control("resume")
        awaitElement(app.buttons["Retry"], timeout: 18)
        capture("05-interrupted", app)
        app.buttons["Retry"].tap()
        awaitElement(app.staticTexts["Wild yeast and bacteria feed on flour, producing bubbles and acidity."])
        XCTAssertEqual(app.scrollViews.firstMatch.staticTexts.matching(identifier: "Could you explain how sourdough starter works?").count, 1)
        app.buttons["Conversation options"].tap()
        app.buttons["Export chat"].tap()
        let sharedItem = app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR label == %@", "66-chat.json", "Save to Files"
        )).firstMatch
        guard sharedItem.waitForExistence(timeout: 10) else {
            capture("06-export", app)
            XCTFail(app.debugDescription)
            return
        }
        capture("06-export", app)
    }

    // Approved native plan: a silent connection times out and foregrounding reconnects immediately.
    func testSilentStreamAndForeground() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Show streamed reply", in: app)
        let partial = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Streaming Markdown")).firstMatch
        awaitElement(partial)
        let muted = Date()
        try await control("silent")
        awaitElement(app.staticTexts["Connection lost. Reconnecting…"], timeout: 42)
        XCTAssertGreaterThan(Date().timeIntervalSince(muted), 20)
        try await control("finish")
        try await control("audible")
        XCUIDevice.shared.press(.home)
        app.activate()
        awaitElement(app.staticTexts["example()"], timeout: 5)
    }

    // Approved native plan: review research and its sources, and confirm a skill and a routine draft.
    func testResearchAndDrafts() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Dig into the Node.js LTS release schedule and explain when Node.js 24 is supported.", in: app)
        let review = app.buttons["Review search terms"]
        awaitElement(review, timeout: 15, in: app)
        capture("07-research-offer", app)
        review.tap()
        let start = app.buttons["Start"]
        awaitElement(start, timeout: 15, in: app)
        awaitElement(app.descendants(matching: .any)["research-queries"].firstMatch)
        let thread = try await latestThread()
        let offer = try await messages(thread).first { $0["skillOffer"] as? Bool == true }
        let entry = try XCTUnwrap(offer?["id"] as? Int)
        let offerPath = "/api/conversations/\(thread)/skill-offers/\(entry)"
        let card = try await serviceJSON(offerPath)
        let preview = try XCTUnwrap((card["offer"] as? [String: Any])?["preview"] as? [String: Any])
        _ = try await serviceJSON(offerPath, method: "PUT", body: preview)
        start.tap()
        awaitElement(app.buttons["Use latest brief"], in: app)
        app.buttons["Use latest brief"].tap()
        awaitHittable(start)
        start.tap()
        let report = element("Open report", app)
        awaitElement(report, timeout: 30, in: app)
        let evidence = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "research-passage-")).firstMatch
        awaitElement(evidence, in: app)
        evidence.tap()
        awaitElement(app.navigationBars["Source passage"])
        let excerpt = app.staticTexts["research-source-excerpt"]
        awaitElement(excerpt, in: app)
        XCTAssertTrue(excerpt.label.contains("2028-04-30"))
        back(app)
        awaitElement(report, in: app)
        report.tap()
        awaitElement(app.navigationBars["Research report"])
        awaitElement(app.descendants(matching: .any)["research-source-1"].firstMatch, in: app)
        capture("08-research-report", app)
        freshChat(app)
        send("Make a skill that summarizes breaking changes in Node.js releases.", in: app)
        let skill = element("Review skill", app)
        awaitElement(skill, timeout: 15, in: app)
        skill.tap()
        awaitElement(app.navigationBars["New skill"])
        capture("09-skill-draft", app)
        app.buttons["Save"].tap()
        awaitElement(app.staticTexts["Changes saved."])
        freshChat(app)
        send("Draft a weekday briefing called Review queue at 8 AM with GitHub only.", in: app)
        let routine = element("Review routine", app)
        awaitElement(routine, timeout: 15, in: app)
        capture("10-routine-draft-card", app)
        routine.tap()
        let save = app.buttons["Save paused"]
        awaitElement(save, in: app)
        capture("11-routine-draft", app)
        save.tap()
        awaitElement(app.staticTexts["Routine saved paused."])
    }

    // Approved editor review: a stale draft keeps its fields until the person chooses a copy.
    func testRoutineDraftConflict() async throws {
        try await draftConflict(watch: false)
    }

    func testWatchDraftConflict() async throws {
        try await draftConflict(watch: true)
    }

    private func draftConflict(watch: Bool) async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send(watch ? "Watch https://example.com/releases every weekday at 9 and only tell me when the version changes."
             : "Draft a weekday briefing called Review queue at 8 AM with GitHub only.", in: app)
        let review = app.buttons[watch ? "Review watch" : "Review routine"]
        reveal(review, in: app)
        review.tap()
        let thread = try await latestThread()
        let transcript = try await messages(thread)
        let entry = try XCTUnwrap(transcript.first { $0[watch ? "watchDraft" : "routineDraft"] as? Bool == true }?["id"] as? Int)
        let path = "/api/conversations/\(thread)/\(watch ? "watch-drafts" : "routine-drafts")/\(entry)"
        let fields = watch ? "configuration" : "draft"
        let name = app.textFields[watch ? "Watch name" : "Name"]
        let mine = watch ? "Monitor the release candidate" : "Review urgent pull requests"
        let save = app.buttons[watch ? "Check source and preview" : "Update preview"]
        let keep = app.buttons["Keep mine"]
        let load = app.buttons["Load the saved copy"]
        let label = watch ? "watch" : "routine"
        awaitHittable(name)
        enter(name, mine, replacing: true)

        func remoteEdit(_ title: String) async throws {
            let saved = try await serviceJSON(path)
            var configuration = try XCTUnwrap(saved[fields] as? [String: Any])
            configuration["name"] = title
            _ = try await serviceJSON(path, method: watch ? "PUT" : "POST", body: [
                fields: configuration, "revision": try XCTUnwrap(saved["revision"] as? Int),
            ])
        }

        let first = watch ? "Monitor stable releases" : "Review the daily queue"
        try await remoteEdit(first)
        reveal(save, in: app)
        save.tap()
        let conflict = app.buttons.matching(NSPredicate(format: "label IN %@", [
            "Keep mine", "Discard edits and reload", "Reload draft",
        ])).firstMatch
        reveal(conflict, in: app)
        XCTAssertTrue(keep.exists, "A stale draft must offer to retain the typed fields.")
        app.swipeUp()
        capture("\(label)-draft-conflict", app)
        keep.tap()

        let second = watch ? "Monitor security releases" : "Review the weekly queue"
        try await remoteEdit(second)
        reveal(save, in: app)
        save.tap()
        reveal(load, in: app)
        load.tap()
        for _ in 0..<8 where !name.isHittable { app.swipeDown() }
        awaitHittable(name)
        XCTAssertEqual(name.value as? String, second)

        enter(name, mine, replacing: true)
        try await remoteEdit(first)
        reveal(save, in: app)
        save.tap()
        reveal(keep, in: app)
        keep.tap()
        reveal(save, in: app)
        save.tap()
        if watch { awaitElement(app.staticTexts["watch-baseline"], timeout: 15) }
        else { awaitElement(app.buttons["Save paused"], in: app) }
        let saved = try await serviceJSON(path)
        XCTAssertEqual((saved[fields] as? [String: Any])?["name"] as? String, mine)
    }

    // Approved editor review: an existing native editor keeps typed fields across a stale save.
    func testMemoryAndProjectConflicts() async throws {
        continueAfterFailure = false
        try await control("reset")
        let memories = "/api/chat/memories"
        let projects = "/api/chat/projects"
        let note = try await serviceJSON(memories, method: "POST", body: [
            "text": "Use SQLite for the prototype.", "kind": "decision", "topic": "Prototype storage",
        ])
        let memory = try XCTUnwrap((note["memories"] as? [[String: Any]])?.first)
        let memoryPath = "\(memories)/\(try XCTUnwrap(memory["id"] as? String))"
        let scope = try await serviceJSON(projects, method: "POST", body: [
            "name": "Prototype storage", "conversationIds": [], "memoryIds": [], "fileIds": [],
        ])
        let project = try XCTUnwrap((scope["projects"] as? [[String: Any]])?.first)
        let projectPath = "\(projects)/\(try XCTUnwrap(project["id"] as? String))"
        let app = launch()
        signIn(app)
        openSettings(app)
        reveal(element("Memories", app), in: app)
        element("Memories", app).tap()
        reveal(app.buttons["Correct"], in: app)
        app.buttons["Correct"].tap()
        let correction = element("Corrected memory", app)
        let corrected = "Use PostgreSQL for the prototype."
        reveal(app.buttons["Clear text"], in: app)
        app.buttons["Clear text"].tap()
        awaitHittable(correction)
        enter(correction, corrected)
        _ = try await serviceJSON(memoryPath, method: "PATCH", body: [
            "text": "Benchmark SQLite first.", "baseRevision": try XCTUnwrap(memory["revision"] as? Int),
        ])
        let saveCorrection = app.buttons["Save correction"]
        reveal(saveCorrection, in: app)
        saveCorrection.tap()
        let keepMemory = app.buttons["Keep my edit"]
        reveal(keepMemory, in: app)
        keepMemory.tap()
        for _ in 0..<5 where !saveCorrection.isHittable { app.swipeDown() }
        awaitHittable(saveCorrection)
        saveCorrection.tap()
        awaitElement(app.staticTexts[corrected], in: app)
        back(app)

        let openProjects = element("Projects", app)
        for _ in 0..<5 where !openProjects.isHittable { app.swipeDown() }
        awaitHittable(openProjects)
        openProjects.tap()
        let row = app.buttons["Prototype storage"]
        awaitHittable(row)
        row.tap()
        let name = app.textFields["Project name"]
        let typed = "Prototype storage review"
        awaitHittable(name)
        enter(name, typed, replacing: true)
        _ = try await serviceJSON(projectPath, method: "PATCH", body: [
            "name": "Prototype database", "conversationIds": [], "memoryIds": [], "fileIds": [],
            "baseRevision": try XCTUnwrap(project["revision"] as? Int),
        ])
        let saveProject = app.buttons["Save project"]
        reveal(saveProject, in: app)
        saveProject.tap()
        let keepProject = app.buttons["Keep my changes"]
        reveal(keepProject, in: app)
        keepProject.tap()
        reveal(saveProject, in: app)
        saveProject.tap()
        awaitElement(app.buttons[typed])
    }

    func testResearchBriefKeepsTypedObjective() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Dig into the Node.js LTS release schedule and explain when Node.js 24 is supported.", in: app)
        let review = app.buttons["Review search terms"]
        reveal(review, in: app)
        review.tap()
        let objective = app.descendants(matching: .any)["research-objective"].firstMatch
        awaitHittable(objective)
        let original = try XCTUnwrap(objective.value as? String)
        enter(objective, " Focus on maintenance.")
        let typed = try XCTUnwrap(objective.value as? String)
        XCTAssertNotEqual(typed, original)
        let thread = try await latestThread()
        let transcript = try await messages(thread)
        let entry = try XCTUnwrap(transcript.first { $0["skillOffer"] as? Bool == true }?["id"] as? Int)
        let path = "/api/conversations/\(thread)/skill-offers/\(entry)"
        let card = try await serviceJSON(path)
        var preview = try XCTUnwrap((card["offer"] as? [String: Any])?["preview"] as? [String: Any])
        preview["question"] = "Confirm the Node.js 24 support dates."
        _ = try await serviceJSON(path, method: "PUT", body: preview)
        let save = app.buttons["Save brief"]
        reveal(save, in: app)
        save.tap()
        let keep = app.buttons["Keep my edits"]
        reveal(keep, in: app)
        keep.tap()
        reveal(save, in: app)
        save.tap()
        reveal(app.buttons["Start"], in: app)
        let latest = try await serviceJSON(path)
        let result = (latest["offer"] as? [String: Any])?["preview"] as? [String: Any]
        XCTAssertEqual(result?["question"] as? String, typed.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func testSteeringAndHistory() async throws {
        continueAfterFailure = false
        try await control("reset")
        try await control("hold")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Compare Finch, Lark and Kite.", in: app)
        awaitEnabled(app.buttons["Stop"])
        let thread = try await latestThread()
        send("Drop Kite. Only compare warranty.", in: app, button: "Send correction")
        awaitElement(app.staticTexts["Correction queued"], in: app)
        try await control("finish-steer")
        awaitElement(app.staticTexts["Correction applied"], in: app)
        let final = "Finch has a two-year warranty and Lark has a one-year warranty."
        awaitElement(app.staticTexts[final], in: app)
        let entries = try await waitForMessages(thread) { $0.contains { $0["text"] as? String == final } }
        XCTAssertEqual(entries.filter { $0["text"] as? String == "Compare Finch, Lark and Kite." }.count, 1)
        XCTAssertEqual(entries.filter { $0["text"] as? String == "Drop Kite. Only compare warranty." }.count, 1)
        XCTAssertEqual(entries.filter { $0["role"] as? String == "assistant" }.count, 1)
        app.buttons["Conversation options"].tap()
        app.buttons["Search chat"].tap()
        let search = app.searchFields.firstMatch
        awaitElement(search)
        enter(search, "Compare Finch")
        let result = app.buttons.containing(.staticText, identifier: "Compare Finch, Lark and Kite.").firstMatch
        awaitElement(result)
        result.tap()
        awaitElement(app.staticTexts["Compare Finch, Lark and Kite."])
    }

    func testContinueLengthLimitedReply() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("List ten distinct interview questions.", in: app)
        awaitElement(app.staticTexts["Incomplete reply"], in: app)
        let button = app.buttons["Continue"]
        awaitHittable(button)
        button.tap()
        let thread = try await latestThread()
        let assistant = try await waitForMessages(thread) { entries in
            entries.filter { $0["role"] as? String == "assistant" }.count >= 2
        }.filter { $0["role"] as? String == "assistant" }
        let first = try XCTUnwrap(assistant.first?["text"] as? String)
        let second = try XCTUnwrap(assistant.last?["text"] as? String)
        XCTAssertEqual(assistant.last?["continuationOf"] as? Int, assistant.first?["id"] as? Int)
        XCTAssertFalse(second.contains(first))
        XCTAssertTrue(second.contains("10."))
    }

    func testCrossDeviceOutputAndFile() async throws {
        continueAfterFailure = false
        try await control("reset")
        let uploaded = try await serviceJSON("/api/chat/files", method: "POST", body: [
            "name": "meeting-notes.txt", "mimeType": "text/plain", "data": Data("Demo uses staging.".utf8).base64EncodedString(),
        ])
        let file = try XCTUnwrap(uploaded["id"] as? String)
        let accepted = try await serviceJSON("/api/conversations/first-turn", method: "POST", body: [
            "text": "Draft a reply to Jo", "requestId": UUID().uuidString.lowercased(),
            "parts": ["version": 1, "items": [["type": "file", "id": file]]],
        ])
        let thread = try XCTUnwrap(accepted["conversationId"] as? Int)
        let entries = try await waitForMessages(thread) { $0.contains { $0["role"] as? String == "assistant" } }
        let sourceTurn = try XCTUnwrap(entries.first?["id"] as? Int)
        let path = "/api/conversations/\(thread)/artifacts"
        let draft = try await serviceJSON(path, method: "POST", body: [
            "kind": "draft", "sourceTurnId": sourceTurn, "title": "Reply to Jo", "text": "I’ll check staging.",
            "requestId": UUID().uuidString.lowercased(),
        ])
        let artifact = try XCTUnwrap(draft["id"] as? String)
        let app = launch()
        signIn(app)
        let conversation = try await serviceJSON("/api/conversations/\(thread)")
        let row = app.buttons[try XCTUnwrap(conversation["title"] as? String)]
        awaitHittable(row)
        row.tap()
        let output = app.buttons["Reply to Jo"]
        awaitHittable(output)
        output.tap()
        let text = app.textViews["Output text"]
        awaitElement(text)
        _ = try await serviceJSON("\(path)/\(artifact)", method: "POST", body: [
            "baseRevision": 1, "text": "I’ll review PR 7.", "requestId": UUID().uuidString.lowercased(),
        ])
        let remoteEdit = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "I’ll review PR 7."), object: text)
        XCTAssertEqual(XCTWaiter.wait(for: [remoteEdit], timeout: 10), .completed)
        _ = try await serviceJSON("\(path)/\(artifact)", method: "POST", body: [
            "baseRevision": 2, "undoRevision": 1, "requestId": UUID().uuidString.lowercased(),
        ])
        let remoteUndo = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "I’ll check staging."), object: text)
        XCTAssertEqual(XCTWaiter.wait(for: [remoteUndo], timeout: 10), .completed)
        enter(text, " I’ll check staging before the demo. ")
        awaitEnabled(app.buttons["Save"])
        let unsavedText = try XCTUnwrap(text.value as? String)
        _ = try await serviceJSON("\(path)/\(artifact)", method: "POST", body: [
            "baseRevision": 3, "undoRevision": 2, "requestId": UUID().uuidString.lowercased(),
        ])
        awaitElement(app.buttons["Keep my edits"], in: app)
        XCTAssertTrue(app.staticTexts["I’ll review PR 7."].exists)
        XCTAssertEqual(text.value as? String, unsavedText)
        XCTAssertFalse(app.buttons["Save"].isEnabled)
        app.buttons["Keep my edits"].tap()
        awaitEnabled(app.buttons["Save"])
        app.buttons["Save"].tap()
        awaitElement(app.buttons["Done"])
        let latest = try await serviceJSON("\(path)/\(artifact)")
        let latestText = try XCTUnwrap((latest["current"] as? [String: Any])?["text"] as? String)
        XCTAssertTrue(latestText.contains("I’ll check staging before the demo."))
        XCTAssertFalse(latestText.contains("I’ll review PR 7."))
        app.buttons["Done"].tap()
        let fileMenu = app.buttons["meeting-notes.txt"]
        awaitHittable(fileMenu)
        fileMenu.tap()
        app.buttons["Delete file"].tap()
        app.buttons["Delete file"].tap()
        awaitElement(app.staticTexts["Attachment deleted"])
        var request = URLRequest(url: URL(string: service + "/api/chat/files/\(file)")!)
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 404)
    }

    func testQueueEditStopAndResume() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        send("Show streamed reply", in: app)
        awaitElement(app.staticTexts["Streaming Markdown"])
        let thread = try await latestThread()
        let path = "/api/conversations/\(thread)/controls"
        let kept = UUID().uuidString.lowercased()
        let cancelled = UUID().uuidString.lowercased()
        _ = try await serviceJSON(path, method: "POST", body: ["action": "queue", "requestId": kept, "text": "Queued before stop"])
        let edit = app.buttons["edit-control-\(kept)"]
        awaitElement(edit, in: app)
        edit.tap()
        let editor = app.textViews["Edit queued message"]
        awaitElement(editor)
        enter(editor, " Revised follow-up ")
        app.buttons["Save changes"].tap()
        let updated = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Revised follow-up")).firstMatch
        awaitElement(updated, in: app)
        _ = try await serviceJSON(path, method: "POST", body: ["action": "queue", "requestId": cancelled, "text": "Discard this follow-up"])
        let cancel = app.buttons["cancel-control-\(cancelled)"]
        awaitElement(cancel, in: app)
        cancel.tap()
        app.buttons["Stop"].tap()
        awaitElement(app.staticTexts["Reply stopped."])
        let resume = app.buttons["Resume queued messages"]
        awaitElement(resume, in: app)
        let paused = try await messages(thread)
        XCTAssertFalse(paused.contains { ($0["text"] as? String)?.contains("Revised follow-up") == true })
        resume.tap()
        let complete = try await waitForMessages(thread) { $0.contains { $0["text"] as? String == "Completed reply" } }
        XCTAssertEqual(complete.filter { ($0["text"] as? String)?.contains("Revised follow-up") == true }.count, 1)
        XCTAssertFalse(complete.contains { $0["text"] as? String == "Discard this follow-up" })
    }

    // Approved native plan: profile, connections, routines, briefings, reply suggestions, and costs.
    func testBriefingAndSettings() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        awaitElement(app.buttons["Settings"])
        app.buttons["Settings"].tap()
        capture("12-settings", app)
        element("About you", app).tap()
        awaitElement(app.navigationBars["About you"])
        let profile = app.textViews["Your profile"]
        awaitElement(profile)
        let value = "Prefer short replies."
        if profile.value as? String != value {
            enter(profile, value, replacing: true)
            app.buttons["Save profile"].tap()
            awaitElement(app.staticTexts["Profile saved."])
        }
        capture("13-profile", app)
        back(app)
        element("Connections", app).tap()
        awaitElement(app.staticTexts["Connected"].firstMatch)
        capture("14-connections", app)
        let github = app.textFields["GitHub login"]
        awaitElement(github, in: app)
        enter(github, "owner", replacing: true)
        app.buttons["Save GitHub settings"].tap()
        awaitElement(app.staticTexts["Settings saved."].firstMatch)
        back(app); back(app)
        let briefing = app.buttons["Run briefing"]
        awaitElement(briefing, in: app); briefing.tap()
        awaitElement(app.navigationBars["Morning briefing"])
        let gmail = app.buttons["Gmail"]
        awaitElement(gmail, timeout: 25, in: app)
        capture("15-briefing", app)
        gmail.tap()
        let generate = app.buttons["Generate reply suggestion"].firstMatch
        awaitElement(generate, in: app)
        generate.tap()
        let copy = app.buttons["Copy reply"].firstMatch
        awaitElement(copy, timeout: 25, in: app)
        copy.tap()
        awaitElement(app.buttons["Reply copied"])
        capture("16-reply-suggestion", app)
        send("What is on the calendar in this briefing?", in: app)
        awaitElement(app.staticTexts["This saved briefing has 3 calendar events."], timeout: 15, in: app)
        send("Do those events overlap?", in: app)
        awaitElement(app.staticTexts["Daily sync overlaps Design review."], timeout: 15, in: app)
        back(app)
        app.tabBars.buttons["Activity"].tap()
        awaitElement(app.staticTexts["Estimated cost of 66"])
        capture("17-activity", app)
        app.tabBars.buttons["Routines"].tap()
        awaitElement(app.navigationBars["Routines"])
        let firstRoutine = element("Morning briefing", app)
        awaitElement(firstRoutine)
        capture("18-routines", app)
        firstRoutine.tap()
        awaitElement(app.buttons["Run once"])
        capture("19-routine", app)
        let sunday = app.buttons["Sunday"]
        awaitElement(sunday, in: app)
        sunday.tap()
        awaitEnabled(app.buttons["Save"])
        app.buttons["Save"].tap()
        let routineAction = app.buttons.matching(NSPredicate(format: "label IN %@", ["Enable", "Resume", "Pause"])).firstMatch
        for _ in 0..<3 where !routineAction.isHittable { app.swipeDown() }
        awaitHittable(routineAction)
        if routineAction.label != "Pause" {
            awaitEnabled(routineAction)
            routineAction.tap()
        }
        awaitElement(app.buttons["Pause"])
        app.buttons["Pause"].tap()
        awaitElement(app.buttons["Resume"])
        app.buttons["Run once"].tap()
        awaitElement(app.navigationBars["Morning briefing"])
        back(app)
        app.tabBars.buttons["Routines"].tap()
        if !app.buttons["New routine"].exists { back(app) }
        app.buttons["New routine"].tap()
        let name = app.textFields["Name"]
        awaitElement(name)
        let routineName = "iPhone review \(UUID().uuidString.prefix(5))"
        enter(name, routineName)
        capture("20-new-routine", app)
        app.buttons["Save"].tap()
        awaitElement(element(routineName, app), in: app)
    }

    func testMemoryAndInterruption() async throws {
        continueAfterFailure = false
        try await control("multimodal")
        let app = launch()
        signIn(app)
        newChat(app)
        app.buttons["Conversation options"].tap()
        app.buttons["Memories"].tap()
        awaitElement(app.navigationBars["Memories"])
        let topic = app.textFields["memory-topic"]
        awaitElement(topic, in: app)
        enter(topic, "Prototype database")
        let input = element("New memory", app)
        awaitElement(input)
        let decision = "Use SQLite for the prototype."
        enter(input, decision)
        awaitEnabled(app.buttons["Save memory"])
        app.buttons["Save memory"].tap()
        awaitElement(app.staticTexts[decision])
        app.buttons["Done"].tap()
        app.buttons["Conversation options"].tap()
        app.buttons["Memories"].tap()
        awaitElement(app.staticTexts[decision])
        app.buttons["Forget"].tap()
        awaitElement(app.alerts.firstMatch)
        app.alerts.firstMatch.buttons["Forget"].tap()
        awaitElement(app.staticTexts["No saved memories yet."])
        app.buttons["Done"].tap()
        send("Show streamed reply", in: app)
        awaitElement(app.staticTexts["Streaming Markdown"])
        let activity = app.descendants(matching: .any)["live-activity"].firstMatch
        awaitElement(activity)
        let stop = app.buttons["Stop"]
        awaitEnabled(stop)
        stop.tap()
        awaitElement(app.staticTexts["Reply stopped."])
        XCTAssertFalse(activity.exists)
        app.buttons["Message options"].tap()
        awaitElement(element("Automatic", app))
        element("Think harder", app).tap()
        send("Compare both approaches", in: app)
        awaitElement(app.staticTexts["High effort received"], in: app)
        send("Next question", in: app)
        awaitElement(app.staticTexts["Completed reply"], in: app)
    }

    func testPrivateContextAndProjectSelection() async throws {
        continueAfterFailure = false
        try await control("reset")
        let app = launch()
        signIn(app)
        newChat(app)
        let decision = "Use SQLite for prototype storage."
        send(decision, in: app)
        awaitElement(app.staticTexts["Completed reply"], in: app)
        let personalID = try await latestThread()
        let turns = try await messages(personalID)
        let source = try XCTUnwrap(turns.first { $0["text"] as? String == decision }?["id"] as? Int)
        let notes = try await serviceJSON("/api/chat/memories", method: "POST", body: [
            "text": decision, "kind": "decision", "topic": "Prototype storage",
            "source": ["conversationId": personalID, "entryId": source]
        ])
        let note = try XCTUnwrap((notes["memories"] as? [[String: Any]])?.first)
        let noteID = try XCTUnwrap(note["id"] as? String)
        app.buttons["Conversation options"].tap()
        app.buttons["Memories"].tap()
        awaitElement(app.staticTexts[decision], in: app)
        let sourceButton = element("View source message", app)
        awaitElement(sourceButton, in: app)
        sourceButton.tap()
        awaitElement(app.navigationBars["Source message"])
        awaitElement(app.staticTexts[decision], in: app)
        back(app)
        let correct = app.buttons["Correct"]
        awaitElement(correct, in: app)
        correct.tap()
        let edited = "Use PostgreSQL for prototype storage."
        let correction = element("Corrected memory", app)
        awaitElement(correction, in: app)
        app.buttons["Clear text"].tap()
        enter(correction, edited)
        app.buttons["Save correction"].tap()
        awaitElement(app.staticTexts[edited], in: app)
        app.buttons["Done"].tap()

        freshChat(app)
        selectContext("Temporary chat", app)
        awaitElement(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "excluded from future retrieval")).firstMatch)
        send("What was the offer again?", in: app)
        awaitElement(app.staticTexts["Completed reply"], in: app)
        let temporaryID = try await latestThread()
        let temporary = try await serviceJSON("/api/conversations/\(temporaryID)")
        XCTAssertEqual(temporary["mode"] as? String, "temporary")

        let projects = try await serviceJSON("/api/chat/projects", method: "POST", body: [
            "name": "Prototype project", "conversationIds": [personalID], "memoryIds": [noteID], "fileIds": []
        ])
        let project = try XCTUnwrap((projects["projects"] as? [[String: Any]])?.first)
        let projectID = try XCTUnwrap(project["id"] as? String)
        freshChat(app)
        selectContext("Project chat", app)
        awaitElement(app.navigationBars["Projects"])
        let choose = app.buttons["Prototype project"]
        awaitElement(choose, in: app)
        choose.tap()
        awaitElement(app.staticTexts["Prototype project"], in: app)
        send("What did we decide about prototype storage?", in: app)
        let answer = app.staticTexts["Completed reply"]
        awaitElement(answer, in: app)
        let projectChatID = try await latestThread()
        let projectChat = try await serviceJSON("/api/conversations/\(projectChatID)")
        XCTAssertEqual(projectChat["mode"] as? String, "project")
        XCTAssertEqual(projectChat["projectId"] as? String, projectID)
        app.buttons["Conversation options"].tap()
        let inspect = element("Memories used for latest reply", app)
        awaitElement(inspect, in: app)
        inspect.tap()
        awaitElement(app.navigationBars["Memories used"])
        awaitElement(app.staticTexts[edited], in: app)
        awaitElement(app.staticTexts["Project scope"], in: app)
    }

    // Approved native plan: only the signed disposable simulator run may reach the Keychain.
    func testKeychainRelaunchSignOutAndRejection() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["SIXTYSIX_TEST_KEYCHAIN"] == "1")
        continueAfterFailure = false
        try await control("accept")
        let app = launch(memory: false)
        if !app.buttons["Sign in"].waitForExistence(timeout: 3) {
            if !app.navigationBars["Chats"].exists { back(app) }
            openSettings(app)
            app.buttons["Sign out"].tap()
        }
        signIn(app)
        awaitElement(app.navigationBars["Chats"])
        let rootChat = app.buttons["Conversation"]
        awaitHittable(rootChat)
        rootChat.tap()
        awaitElement(app.navigationBars["Conversation"])
        app.terminate()
        app.launch()
        awaitElement(app.navigationBars["Conversation"])
        capture("21-keychain-restored", app)
        try await control("reject")
        XCUIDevice.shared.press(.home)
        app.activate()
        awaitElement(app.staticTexts["66 didn’t accept that API key."])
        try await control("accept")
        app.terminate(); app.launch()
        awaitElement(app.buttons["Sign in"])
        signIn(app)
        openSettings(app)
        app.buttons["Sign out"].tap()
        awaitElement(app.buttons["Sign in"])
        app.terminate(); app.launch()
        awaitElement(app.buttons["Sign in"])
    }

    private func launch(memory: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = memory ? ["-in-memory-key"] : []
        if maximum { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        app.launch()
        return app
    }
    private func signIn(_ app: XCUIApplication, key entered: String? = nil) {
        let server = app.textFields["Server address"]
        awaitElement(server)
        enter(server, service)
        enter(app.secureTextFields["api-key"], entered ?? key)
        app.buttons["Sign in"].tap()
    }
    private func openSettings(_ app: XCUIApplication) {
        awaitHittable(app.buttons["Settings"])
        app.buttons["Settings"].tap()
        awaitElement(app.navigationBars["Settings"])
        awaitHittable(app.buttons["Sign out"])
    }
    private func newChat(_ app: XCUIApplication) {
        let button = app.buttons["New chat"]
        awaitHittable(button); button.tap()
        awaitElement(app.navigationBars["New chat"])
    }
    private func freshChat(_ app: XCUIApplication) {
        for _ in 0..<3 where !app.navigationBars["Chats"].exists { back(app) }
        awaitElement(app.navigationBars["Chats"])
        newChat(app)
    }
    private func selectContext(_ name: String, _ app: XCUIApplication) {
        app.buttons["Conversation options"].tap()
        let context = element("Chat context", app)
        awaitElement(context, in: app)
        context.tap()
        let option = element(name, app)
        awaitElement(option, in: app)
        option.tap()
    }
    private func back(_ app: XCUIApplication) {
        let button = app.navigationBars.buttons.firstMatch
        awaitElement(button); button.tap()
    }
    private func send(_ text: String, in app: XCUIApplication, button: String = "Send") {
        let composer = app.descendants(matching: .any)["chat-message"].firstMatch
        awaitHittable(composer)
        composer.tap()
        if !composer.hasFocus && !app.keyboards.firstMatch.waitForExistence(timeout: 2) {
            composer.tap()
        }
        composer.typeText(text)
        let send = app.buttons[button]
        awaitEnabled(send); send.tap()
    }
    private func enter(_ element: XCUIElement, _ text: String, replacing: Bool = false) {
        element.tap()
        if replacing, let value = element.value as? String, !value.isEmpty {
            element.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
        }
        element.typeText(text)
    }
    private func element(_ label: String, _ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    private func awaitElement(_ element: XCUIElement, timeout: TimeInterval = 10, in app: XCUIApplication? = nil,
                              file: StaticString = #filePath, line: UInt = #line) {
        if let app {
            for _ in 0..<3 where !element.isHittable { app.swipeUp() }
        }
        guard element.waitForExistence(timeout: timeout) else {
            if let app { capture("failure-\(line)", app) }
            XCTFail(element.debugDescription, file: file, line: line)
            return
        }
    }
    private func awaitHittable(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND hittable == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 10), .completed, element.debugDescription, file: file, line: line)
    }
    private func awaitEnabled(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND enabled == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 15), .completed, element.debugDescription, file: file, line: line)
    }
    private func reveal(_ element: XCUIElement, in app: XCUIApplication,
                        file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        awaitHittable(element, file: file, line: line)
    }
    private func control(_ action: String) async throws {
        var request = URLRequest(url: URL(string: "\(service)/test/\(action)")!)
        request.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }
    private func serviceJSON(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: URL(string: service + path)!)
        request.httpMethod = method
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue(service, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = try XCTUnwrap((response as? HTTPURLResponse)?.statusCode)
        XCTAssertTrue((200..<300).contains(status), "\(method) \(path) returned \(status)")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    private func latestThread() async throws -> Int {
        let list = try await serviceJSON("/api/conversations")
        let conversations = try XCTUnwrap(list["conversations"] as? [[String: Any]])
        return try XCTUnwrap(conversations.compactMap { $0["id"] as? Int }.max())
    }
    private func messages(_ id: Int) async throws -> [[String: Any]] {
        let transcript = try await serviceJSON("/api/conversations/\(id)/messages")
        return try XCTUnwrap(transcript["messages"] as? [[String: Any]])
    }
    private func waitForMessages(_ id: Int, matching: ([[String: Any]]) -> Bool) async throws -> [[String: Any]] {
        for _ in 0..<30 {
            let entries = try await messages(id)
            if matching(entries) { return entries }
            try await Task.sleep(for: .milliseconds(300))
        }
        XCTFail("Timed out waiting for transcript in chat \(id)")
        return try await messages(id)
    }
    private func capture(_ title: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = title
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
