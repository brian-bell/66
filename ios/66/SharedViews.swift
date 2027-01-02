import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

extension Color {
    #if os(macOS)
    static let ink = Color(nsColor: .windowBackgroundColor)
    static let panel = Color(nsColor: .controlBackgroundColor)
    static let gold = Color(nsColor: NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 1, green: 0.714, blue: 0.071, alpha: 1)
            : NSColor(srgbRed: 0.48, green: 0.30, blue: 0, alpha: 1)
    })
    static let outgoing = Color.accentColor.opacity(0.14)
    static let onAccent = Color.black
    static let actionTint = Color.accentColor
    #else
    static let ink = Color(red: 16/255, green: 16/255, blue: 16/255)
    static let panel = Color(red: 28/255, green: 28/255, blue: 28/255)
    static let gold = Color(red: 1, green: 182/255, blue: 18/255)
    static let outgoing = Color(red: 60/255, green: 48/255, blue: 22/255)
    static let onAccent = ink
    static let actionTint = gold
    #endif
}

struct Skyline: View {
    var body: some View {
        Image("Skyline", label: Text("Sunrise over the Pittsburgh skyline"))
            .resizable().interpolation(.none).scaledToFit().accessibilityHidden(true)
    }
}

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

@MainActor
func copyText(_ text: String, localOnly: Bool = false) {
    #if os(macOS)
    NSPasteboard.general.prepareForNewContents(with: localOnly ? .currentHostOnly : [])
    NSPasteboard.general.setString(text, forType: .string)
    #else
    if localOnly {
        UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true])
    } else {
        UIPasteboard.general.string = text
    }
    #endif
}

enum InputKeyboard {
    case url, number, decimal
}

extension View {
    @ViewBuilder
    func inlineNavigationTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }

    @ViewBuilder
    func hidePhoneTabs() -> some View {
        #if os(iOS)
        toolbarVisibility(.hidden, for: .tabBar)
        #else
        self
        #endif
    }

    @ViewBuilder
    func uncapitalizedInput() -> some View {
        #if os(iOS)
        textInputAutocapitalization(.never)
        #else
        self
        #endif
    }

    @ViewBuilder
    func inputKeyboard(_ kind: InputKeyboard) -> some View {
        #if os(iOS)
        switch kind {
        case .url: keyboardType(.URL)
        case .number: keyboardType(.numberPad)
        case .decimal: keyboardType(.decimalPad)
        }
        #else
        self
        #endif
    }

    @ViewBuilder
    func editorSheetSize() -> some View {
        #if os(macOS)
        frame(minWidth: 540, idealWidth: 680, minHeight: 420, idealHeight: 560)
        #else
        self
        #endif
    }
}
