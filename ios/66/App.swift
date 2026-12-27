import SwiftUI
import UIKit

@main struct SixtySixApp: App {
    @Environment(\.scenePhase) private var phase
    @State private var session = Session()

    var body: some Scene {
        WindowGroup {
            Group {
                if let api = session.api { Tabs(api: api, session: session) }
                else { SignIn(session: session) }
            }
            .environment(session)
            .preferredColorScheme(.dark)
            .tint(.gold)
            .task { session.activate() }
            .onChange(of: phase) { _, new in
                if new == .active { session.activate() }
            }
            .overlay {
                if phase != .active {
                    Color.ink.ignoresSafeArea().accessibilityHidden(true)
                }
            }
        }
    }
}

extension Color {
    static let ink = Color(red: 16/255, green: 16/255, blue: 16/255)
    static let panel = Color(red: 28/255, green: 28/255, blue: 28/255)
    static let gold = Color(red: 1, green: 182/255, blue: 18/255)
    static let outgoing = Color(red: 60/255, green: 48/255, blue: 22/255)
}

struct Skyline: View {
    var body: some View {
        Image("Skyline", label: Text("Sunrise over the Pittsburgh skyline"))
            .resizable().interpolation(.none).scaledToFit().accessibilityHidden(true)
    }
}


struct SignIn: View {
    let session: Session
    @State private var address = ""
    @State private var key = ""
    @FocusState private var field: Field?
    private enum Field { case server, key }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Skyline().clipShape(.rect(cornerRadius: 14))
                Image("Brand").resizable().scaledToFit().frame(width: 51).accessibilityHidden(true)
                Text("Sign in to 66").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading) {
                    Text("Server address").font(.subheadline)
                    TextField("https://", text: $address).accessibilityLabel("Server address")
                        .keyboardType(.URL).textContentType(.URL).focused($field, equals: .server).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().padding(12).background(Color.panel, in: .rect(cornerRadius: 10))
                }
                VStack(alignment: .leading) {
                    Text("API key").font(.subheadline)
                    ViewThatFits(in: .horizontal) {
                        HStack { keyField; paste }
                        VStack(alignment: .leading) { keyField; paste }
                    }
                }
                Text(session.verifying ? "Checking your API key…" : session.message ?? "The key is kept in this iPhone’s Keychain.")
                    .font(.footnote).foregroundStyle(.secondary)
                Button {
                    let submittedKey = key
                    key = ""
                    Task { await session.signIn(address: address, key: submittedKey) }
                } label: {
                    Text("Sign in").foregroundStyle(Color.ink).frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(address.isEmpty || key.isEmpty || session.verifying)
            }.padding(20).frame(maxWidth: 520)
        }.background(Color.ink)
    }

    private var keyField: some View {
        // A server token must not be offered to the system password store.
        SecureField("API key", text: $key).textContentType(.oneTimeCode).focused($field, equals: .key)
            .textInputAutocapitalization(.never).accessibilityIdentifier("api-key")
            .autocorrectionDisabled().padding(12).background(Color.panel, in: .rect(cornerRadius: 10))
    }
    private var paste: some View {
        PasteButton(payloadType: String.self) { values in if let first = values.first { key = first } }
            .labelStyle(.titleOnly).buttonBorderShape(.roundedRectangle)
    }
}

struct Tabs: View {
    let api: API
    let session: Session
    @State private var selected = "chat"
    @State private var chats: [ChatRoute] = []
    @State private var restored = false

    var body: some View {
        TabView(selection: $selected) {
            Tab("Chat", systemImage: "bubble.left", value: "chat") {
                NavigationStack(path: $chats) {
                    Chats(api: api, open: open, new: { chats.append(.new(UUID())) })
                        .navigationDestination(for: ChatRoute.self) { route in
                            switch route {
                            case .chat(let id, let briefing):
                                Chat(api: api, conversationID: id, selectedBriefing: briefing, push: push,
                                     newChat: { chats = [.new(UUID())] }).id(route)
                            case .new:
                                Chat(api: api, conversationID: nil, selectedBriefing: nil, push: push,
                                     newChat: { chats = [.new(UUID())] }).id(route)
                            }
                        }
                }
            }
            Tab("Routines", systemImage: "calendar", value: "routines") {
                NavigationStack { Routines(api: api, open: open) }
            }
            Tab("Activity", systemImage: "waveform.path", value: "activity") {
                NavigationStack { Activity(api: api, open: open) }
            }
        }
        .task {
            guard !restored else { return }
            restored = true
            if let last = session.lastChat { open(last, nil) }
        }
    }

    private func push(_ id: Int, _ briefing: String?) {
        let route = ChatRoute.chat(id, briefing)
        if chats.last != route { chats.append(route) }
    }

    private func open(_ id: Int, _ briefing: String?) {
        selected = "chat"
        chats = [.chat(id, briefing)]
    }
}

enum ChatRoute: Hashable { case chat(Int, String?), new(UUID) }

struct FailureView: View {
    let title: String
    let detail: String?
    let retry: () -> Void
    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "wifi.exclamationmark")
        } description: {
            if let detail { Text(detail) }
        } actions: {
            Button("Try again", action: retry).buttonStyle(.bordered)
        }
    }
}

func dateLabel(_ value: String, timeZone: String? = nil) -> String {
    let date = (try? Date(value, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true).timeZone(separator: .colon)))
        ?? (try? Date.ISO8601FormatStyle().parse(value))
    guard let date else { return value }
    return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened,
                                           timeZone: timeZone.flatMap(TimeZone.init(identifier:)) ?? .current))
}

func externalURL(_ raw: String?) -> URL? {
    guard let raw, let url = URL(string: raw), url.scheme == "https" || url.scheme == "http", url.host != nil else { return nil }
    return url
}
