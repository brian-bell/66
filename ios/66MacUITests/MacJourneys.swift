#if DEBUG
import Foundation
import XCTest

final class MacJourneys: XCTestCase {
    @MainActor
    func testSignInStreamReconnectAndRelaunch() async throws {
        continueAfterFailure = false
        try await control("reset")

        let app = XCUIApplication()
        app.launchArguments = ["-test-keychain"]
        app.launch()
        if app.menuButtons["Chat Options"].exists { signOut(app) }

        let server = app.textFields["server-address"]
        XCTAssertTrue(server.waitForExistence(timeout: 10))
        server.click()
        server.typeText("http://127.0.0.1:4966")
        let key = app.secureTextFields["api-key"]
        key.click()
        key.typeText("synthetic-owner-token")
        app.buttons["Sign in"].click()

        let newChat = app.buttons["New Chat"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 10))
        newChat.click()
        let message = app.textFields["chat-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        message.click()
        message.typeText("Show streamed reply")
        app.buttons["Send"].click()
        XCTAssertTrue(textContaining("Streaming Markdown", in: app).waitForExistence(timeout: 15))

        try await control("finish")
        XCTAssertTrue(textContaining("example()", in: app).waitForExistence(timeout: 15))
        try await control("disconnect")
        XCTAssertTrue(app.staticTexts["Connection lost. Reconnecting…"].waitForExistence(timeout: 10))
        try await control("resume")
        XCTAssertTrue(message.waitForExistence(timeout: 15))
        let send = app.buttons["Send"]
        message.click()
        message.typeText("Show streamed reply again")
        waitUntilEnabled(send)
        send.click()
        XCTAssertTrue(textContaining("Completed reply", in: app).waitForExistence(timeout: 15))

        app.terminate()
        app.launch()
        XCTAssertTrue(textContaining("Completed reply", in: app).waitForExistence(timeout: 15))
        signOut(app)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.textFields["server-address"].waitForExistence(timeout: 10))
    }

    @MainActor
    private func textContaining(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    @MainActor
    private func waitUntilEnabled(_ element: XCUIElement) {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 20), .completed)
    }

    @MainActor
    private func signOut(_ app: XCUIApplication) {
        app.menuButtons["Chat Options"].click()
        app.menuItems["Sign Out"].click()
    }

    @MainActor
    private func control(_ action: String) async throws {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:4966/test/\(action)")!)
        request.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }
}
#endif
