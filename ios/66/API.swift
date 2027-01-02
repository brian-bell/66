import Foundation

struct Credentials: Codable, Sendable {
    let origin: URL
    let key: String

    init(address: String, key: String) throws {
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let raw = address.contains("://") ? address : "https://\(address)"
        guard var url = URLComponents(string: raw), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              ["", "/"].contains(url.path), !key.isEmpty else { throw APIError.invalidAddress }
        #if DEBUG && (targetEnvironment(simulator) || os(macOS))
        let loopback = url.scheme == "http" && host == "127.0.0.1"
        #else
        let loopback = false
        #endif
        guard url.scheme == "https" || loopback else { throw APIError.invalidAddress }
        url.host = host.lowercased()
        if url.scheme == "https" && url.port == 443 { url.port = nil }
        url.path = ""
        guard let origin = url.url else { throw APIError.invalidAddress }
        self.origin = origin
        self.key = key
    }
}

enum APIError: LocalizedError {
    case invalidAddress, response, status(Int, String?)

    var errorDescription: String? {
        switch self {
        case .invalidAddress: "Enter a server address that uses HTTPS and your API key."
        case .status(401, _): "66 didn’t accept that API key."
        case .status(409, let detail): detail ?? "This changed elsewhere. Reload before trying again."
        case .status(422, let detail): detail ?? "Run a briefing before asking about it."
        case .status(400, let detail): detail ?? "Check your changes and try again."
        default: "Couldn’t reach 66. Try again."
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct API: Sendable {
    let credentials: Credentials
    let onUnauthorized: @Sendable () async -> Void

    private static func session(idleTimeout: TimeInterval) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = idleTimeout
        return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }
    private static let transport = session(idleTimeout: 15)
    private static let streamTransport = session(idleTimeout: 35)

    func request(_ path: String, method: String = "GET", body: Data? = nil, timeout: TimeInterval = 15) throws -> URLRequest {
        guard path.hasPrefix("/api/"), let url = URL(string: credentials.origin.absoluteString + path) else { throw APIError.response }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue("Bearer \(credentials.key)", forHTTPHeaderField: "Authorization")
        if method != "GET" && method != "HEAD" {
            request.setValue(credentials.origin.absoluteString, forHTTPHeaderField: "Origin")
        }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func checked(_ response: URLResponse, body: Data? = nil) async throws -> Int {
        guard let http = response as? HTTPURLResponse else { throw APIError.response }
        if http.statusCode == 401 { await onUnauthorized() }
        guard (200..<300).contains(http.statusCode) else {
            let detail = body.flatMap { try? JSONDecoder().decode(ErrorBody.self, from: $0).error }
            throw APIError.status(http.statusCode, detail)
        }
        return http.statusCode
    }

    private struct ErrorBody: Decodable { let error: String }

    func validate() async throws {
        let (_, response) = try await Self.transport.data(for: request("/api/chat", method: "HEAD"))
        guard try await checked(response) == 204 else { throw APIError.response }
    }

    func data(_ path: String, method: String = "GET", body: Data? = nil, timeout: TimeInterval = 15) async throws -> Data {
        let (data, response) = try await Self.transport.data(for: request(path, method: method, body: body, timeout: timeout))
        _ = try await checked(response, body: data)
        return data
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: await data(path))
    }

    func post<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: await data(path, method: "POST"))
    }

    func post<T: Decodable>(_ path: String, _ body: some Encodable, timeout: TimeInterval = 15) async throws -> T {
        try JSONDecoder().decode(T.self, from: await data(path, method: "POST", body: JSONEncoder().encode(body), timeout: timeout))
    }

    func put<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
        try JSONDecoder().decode(T.self, from: await data(path, method: "PUT", body: JSONEncoder().encode(body)))
    }

    func patch<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
        try JSONDecoder().decode(T.self, from: await data(path, method: "PATCH", body: JSONEncoder().encode(body)))
    }

    func events(_ id: Int, receive: @MainActor (ChatEvent) throws -> Void) async throws {
        var request = try request("/api/conversations/\(id)/events", timeout: 35)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("1", forHTTPHeaderField: "X-66-Deltas")
        let (bytes, response) = try await Self.streamTransport.bytes(for: request)
        defer { bytes.task.cancel() }
        _ = try await checked(response)
        guard response.mimeType == "text/event-stream" else { throw APIError.response }
        var parser = EventReader()
        var snapshot: Transcript?
        for try await byte in bytes {
            guard let event = try parser.push(byte) else { continue }
            switch event {
            case .transcript(let transcript): snapshot = transcript
            case .progress(let progress):
                try await receive(.update(snapshot, progress))
                snapshot = nil
            }
        }
    }
}

func requestID() -> String { UUID().uuidString.lowercased() }

struct EventReader {
    enum Event: Equatable {
        case transcript(Transcript)
        case progress(Progress)
    }
    private struct Delta: Decodable { let offset: Int; let text: String }
    private var progress: Progress?
    private var line = Data()
    private var payload = Data()
    private var name = ""
    private var previousCR = false
    private var firstLine = true

    mutating func push(_ byte: UInt8) throws -> Event? {
        defer { previousCR = byte == 13 }
        if byte == 10 && previousCR { return nil }
        guard byte == 10 || byte == 13 else {
            line.append(byte)
            return nil
        }
        if firstLine && line.starts(with: [0xEF, 0xBB, 0xBF]) { line.removeFirst(3) }
        firstLine = false
        defer { line.removeAll(keepingCapacity: true) }
        if line.isEmpty {
            defer { name = ""; payload.removeAll(keepingCapacity: true) }
            guard !payload.isEmpty else { return nil }
            payload.removeLast()
            switch name {
            case "transcript": return .transcript(try JSONDecoder().decode(Transcript.self, from: payload))
            case "progress":
                let next = try JSONDecoder().decode(Progress.self, from: payload)
                progress = next
                return .progress(next)
            case "delta":
                let delta = try JSONDecoder().decode(Delta.self, from: payload)
                guard var next = progress, next.status == .running, next.partial.utf16.count == delta.offset else {
                    throw APIError.response
                }
                next.partial += delta.text
                progress = next
                return .progress(next)
            default: return nil
            }
        }
        let separator = line.firstIndex(of: 58) ?? line.endIndex
        let field = String(decoding: line[..<separator], as: UTF8.self)
        var start = separator == line.endIndex ? separator : line.index(after: separator)
        if start != line.endIndex && line[start] == 32 { start = line.index(after: start) }
        switch field {
        case "event": name = String(decoding: line[start...], as: UTF8.self)
        case "data": payload.append(contentsOf: line[start...]); payload.append(10)
        default: break
        }
        return nil
    }
}

struct ReconnectDelay {
    private var seconds = 1
    mutating func next() -> Duration {
        defer { seconds = min(seconds * 2, 10) }
        return .seconds(seconds)
    }
    mutating func reset() { seconds = 1 }
}
