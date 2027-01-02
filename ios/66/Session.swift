import Foundation
import Network
import Observation
import Security

#if DEBUG && os(macOS)
private var isolatedMacTestAccount: Bool {
    ProcessInfo.processInfo.arguments.contains("-test-keychain")
}
#endif

@MainActor
protocol CredentialStore {
    func load() throws -> Credentials?
    func save(_ credentials: Credentials) throws
    func clear() throws
}

struct KeychainStore: CredentialStore {
    private var query: [String: Any] {
        #if os(macOS)
        let service = Bundle.main.bundleIdentifier ?? "app.sixtysix.mac"
        #if DEBUG
        let account = isolatedMacTestAccount ? "test-server" : "server"
        #else
        let account = "server"
        #endif
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                kSecAttrAccount as String: account]
        #else
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.sixtysix.ios",
                kSecAttrAccount as String: "server", kSecAttrSynchronizable as String: false]
        #endif
    }

    func load() throws -> Credentials? {
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw KeychainFailure() }
        return try JSONDecoder().decode(Credentials.self, from: data)
    }

    func save(_ credentials: Credentials) throws {
        let data = try JSONEncoder().encode(credentials)
        #if os(macOS)
        let values: [String: Any] = [kSecValueData as String: data]
        #else
        let values: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        #endif
        let updated = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if updated == errSecItemNotFound {
            guard SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) == errSecSuccess else {
                throw KeychainFailure()
            }
        } else if updated != errSecSuccess { throw KeychainFailure() }
    }

    func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainFailure() }
    }

    struct KeychainFailure: LocalizedError {
        var errorDescription: String? {
            #if os(macOS)
            "Couldn’t access this Mac’s Keychain. Unlock your login keychain and try again."
            #else
            "Couldn’t access this iPhone’s Keychain. Unlock your iPhone and try again."
            #endif
        }
    }
}

#if DEBUG && (os(macOS) || targetEnvironment(simulator))
final class MemoryStore: CredentialStore {
    private var value: Credentials?
    func load() throws -> Credentials? { value }
    func save(_ credentials: Credentials) throws { value = credentials }
    func clear() throws { value = nil }
}
#endif

@MainActor @Observable final class Session {
    private(set) var api: API?
    private(set) var message: String?
    private(set) var verifying = false
    private(set) var wake = 0
    private var version = UUID()
    private let store: any CredentialStore
    private let monitor = NWPathMonitor()
    private var lastPath: NWPath?
    private var clearPending = false
    private var restored = false
    #if DEBUG && os(macOS)
    private var smokeLastChat: Int?
    #endif
    private var lastChatKey: String {
        #if DEBUG && os(macOS)
        return isolatedMacTestAccount ? "testLastChat" : "lastChat"
        #else
        return "lastChat"
        #endif
    }
    var lastChat: Int? {
        get {
            #if DEBUG && os(macOS)
            if store is MemoryStore { return smokeLastChat }
            #endif
            return UserDefaults.standard.object(forKey: lastChatKey) as? Int
        }
        set {
            #if DEBUG && os(macOS)
            if store is MemoryStore { smokeLastChat = newValue; return }
            #endif
            UserDefaults.standard.set(newValue, forKey: lastChatKey)
        }
    }

    init() {
        #if DEBUG && (os(macOS) || targetEnvironment(simulator))
        store = ProcessInfo.processInfo.arguments.contains("-in-memory-key") ? MemoryStore() : KeychainStore()
        #else
        store = KeychainStore()
        #endif
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self else { return }
                if let previous = self.lastPath, previous != path { self.wake += 1 }
                self.lastPath = path
            }
        }
        monitor.start(queue: DispatchQueue(label: "66.network"))
    }

    func activate() {
        wake += 1
        if clearPending { signOut() }
        guard !restored else { return }
        do {
            if let credentials = try store.load() { use(credentials) }
            restored = true
        } catch { message = error.localizedDescription }
    }

    func signIn(address: String, key: String) async {
        guard !verifying else { return }
        verifying = true
        message = nil
        defer { verifying = false }
        do {
            let credentials = try Credentials(address: address, key: key.trimmingCharacters(in: .whitespacesAndNewlines))
            try await API(credentials: credentials, onUnauthorized: {}).validate()
            try Task.checkCancellation()
            try store.save(credentials)
            lastChat = nil
            restored = true
            clearPending = false
            use(credentials)
        } catch is CancellationError {
            return
        } catch { message = error.localizedDescription }
    }

    func signOut(reason: String? = nil) {
        version = UUID()
        api = nil
        lastChat = nil
        message = reason
        do { try store.clear(); clearPending = false }
        catch { clearPending = true; message = error.localizedDescription }
    }

    private func use(_ credentials: Credentials) {
        let version = UUID()
        self.version = version
        api = API(credentials: credentials) { [weak self] in
            await self?.rejected(version)
        }
    }

    private func rejected(_ version: UUID) {
        guard self.version == version else { return }
        signOut(reason: APIError.status(401, nil).localizedDescription)
    }
}
