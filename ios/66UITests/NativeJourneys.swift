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
        let start = app.buttons["Start"]
        awaitElement(start, timeout: 15, in: app)
        capture("07-research-offer", app)
        start.tap()
        let report = element("Open report", app)
        awaitElement(report, timeout: 30, in: app)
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
    private func back(_ app: XCUIApplication) {
        let button = app.navigationBars.buttons.firstMatch
        awaitElement(button); button.tap()
    }
    private func send(_ text: String, in app: XCUIApplication) {
        let composer = app.descendants(matching: .any)["chat-message"].firstMatch
        awaitElement(composer)
        enter(composer, text)
        let send = app.buttons["Send"]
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
    private func control(_ action: String) async throws {
        var request = URLRequest(url: URL(string: "\(service)/test/\(action)")!)
        request.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }
    private func capture(_ title: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = title
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
