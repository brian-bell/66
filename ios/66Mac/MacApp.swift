import SwiftUI

@main struct SixtySixMacApp: App {
    @Environment(\.scenePhase) private var phase
    @State private var session = Session()

    var body: some Scene {
        Window("66", id: "main") {
            Group {
                if let api = session.api {
                    MacChats(api: api)
                } else {
                    MacSignIn()
                }
            }
            .environment(session)
            .frame(minWidth: 640, minHeight: 480)
            .task { session.activate() }
            .onChange(of: phase) { _, phase in
                if phase == .active { session.activate() }
            }
        }
        .defaultSize(width: 980, height: 700)
    }
}

private struct MacSignIn: View {
    @Environment(Session.self) private var session
    @State private var address = ""
    @State private var key = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Image("Brand").resizable().scaledToFit().frame(width: 44).accessibilityHidden(true)
                Text("Sign in to 66").font(.largeTitle.bold())
            }
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 12) {
                GridRow {
                    Text("Server address")
                    TextField("Server address", text: $address, prompt: Text("https://"))
                        .labelsHidden()
                        .accessibilityIdentifier("server-address")
                        .autocorrectionDisabled()
                }
                GridRow {
                    Text("API key")
                    SecureField("API key", text: $key)
                        .labelsHidden()
                        .accessibilityIdentifier("api-key")
                }
            }
            Text(session.verifying ? "Checking your API key…" : session.message ?? "Your API key is stored in this Mac’s Keychain.")
                .font(.callout)
                .foregroundStyle(.secondary)

            Button("Sign in", action: signIn)
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(address.isEmpty || key.isEmpty || session.verifying)
        }
        .frame(maxWidth: 400)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func signIn() {
        let submittedKey = key
        key = ""
        Task { await session.signIn(address: address, key: submittedKey) }
    }
}
