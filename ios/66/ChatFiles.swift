import SwiftUI
import UniformTypeIdentifiers

enum ChatFilePicker {
    static let maximumFiles = 4
    static let maximumPages = 12
    static let maximumFileSize = 6 * 1024 * 1024
    private static let docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    private static let typeMap = [
        "pdf": "application/pdf", "docx": docx, "txt": "text/plain", "md": "text/markdown", "markdown": "text/markdown",
        "csv": "text/csv", "png": "image/png", "jpeg": "image/jpeg", "jpg": "image/jpeg",
        "heic": "image/heic", "heif": "image/heif"
    ]
    static let types: [UTType] = [.pdf, .plainText, .commaSeparatedText, .image]
        + [UTType(filenameExtension: "docx"), UTType(filenameExtension: "md")].compactMap { $0 }

    enum FileError: LocalizedError {
        case tooMany, tooLarge, unreadable, unsupported, imagesUnavailable
        var errorDescription: String? {
            switch self {
            case .tooMany: "Attach up to \(ChatFilePicker.maximumFiles) files per message."
            case .tooLarge: "That file is larger than 6 MB."
            case .unreadable: "Couldn’t read this file."
            case .unsupported: "Choose a photo, PDF, Word document, plain text, Markdown or CSV file."
            case .imagesUnavailable: "The server’s current model doesn’t accept images."
            }
        }
    }

    static func read(_ url: URL) async throws -> UploadChatFile {
        try await Task.detached(priority: .userInitiated) {
            guard let type = typeMap[url.pathExtension.lowercased()] else { throw FileError.unsupported }
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            var coordinatorError: NSError?
            var result: Result<Data, Error> = .failure(FileError.unreadable)
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinatorError) { local in
                result = Result {
                    let metadata = try local.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                    guard metadata.isRegularFile == true else { throw FileError.unreadable }
                    guard let size = metadata.fileSize, size <= maximumFileSize else { throw FileError.tooLarge }
                    let handle = try FileHandle(forReadingFrom: local)
                    defer { try? handle.close() }
                    let data = try handle.read(upToCount: maximumFileSize + 1) ?? Data()
                    guard !data.isEmpty else { throw FileError.unreadable }
                    guard data.count <= maximumFileSize else { throw FileError.tooLarge }
                    return data
                }
            }
            if let coordinatorError { throw coordinatorError }
            return UploadChatFile(name: url.lastPathComponent, mimeType: type, data: try result.get())
        }.value
    }
}

struct AttachmentDraft: Identifiable {
    let file: ChatFile
    let image: ChatImage?
    var id: String { file.id }
}

struct PDFSelection: Identifiable {
    let id = UUID()
    let upload: UploadChatFile
    let pages: Int
}

struct PDFPagePicker: View {
    @Environment(\.dismiss) private var dismiss
    let selection: PDFSelection
    let attach: ([Int]) -> Void
    @State private var pages: Set<Int>

    init(selection: PDFSelection, attach: @escaping ([Int]) -> Void) {
        self.selection = selection
        self.attach = attach
        _pages = State(initialValue: Set(1...min(selection.pages, ChatFilePicker.maximumPages)))
    }

    var body: some View {
        List {
            Section {
                ForEach(1...selection.pages, id: \.self) { page in
                    Toggle("Page \(page)", isOn: Binding(get: { pages.contains(page) }, set: { on in
                        if on { pages.insert(page) } else { pages.remove(page) }
                    })).disabled(!pages.contains(page) && pages.count >= ChatFilePicker.maximumPages)
                }
            } header: { Text("Select up to \(ChatFilePicker.maximumPages) pages") }
        }
        .navigationTitle(selection.upload.name).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("Attach") { attach(pages.sorted()) }.disabled(pages.isEmpty) }
        }
    }
}

struct FilePreview: View {
    @Environment(\.dismiss) private var dismiss
    let file: ChatFile
    let image: ChatImage?
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Model input").font(.headline)
                if let image {
                    PhotoThumbnail(image: image)
                } else if let preview = file.preview {
                    if let pages = preview.pages, let pageCount = preview.pageCount {
                        Text("Pages \(pages.map(String.init).joined(separator: ", ")) of \(pageCount)").font(.footnote)
                    }
                    if preview.truncated == true { Text("Text cut short at the processing limit.").font(.footnote) }
                    if let text = preview.text { Text(text).textSelection(.enabled) }
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
        }
        .navigationTitle(file.name).navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
    }
}

struct SentFile: View {
    let api: API
    let file: MessageParts.FileMetadata
    @State private var fileShare: ChatExport?
    @State private var deleting = false
    @State private var busy = false
    @State private var removed = false
    @State private var error: String?
    private var path: String { "/api/chat/files/\(file.id)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if removed {
                Text("Attachment deleted").foregroundStyle(.secondary)
            } else {
                Menu {
                    Button("Download", systemImage: "arrow.down.circle") { fetch() }
                    Button("Delete file", systemImage: "trash", role: .destructive) { deleting = true }
                } label: {
                    Label(file.name, systemImage: file.mimeType.hasPrefix("image/") ? "photo" : "doc")
                }.disabled(busy)
            }
            if let error { Text(error).font(.caption).foregroundStyle(.secondary) }
        }
        .confirmationDialog("Delete this attachment?", isPresented: $deleting) {
            Button("Delete file", role: .destructive) { remove() }
        }
        .sheet(item: $fileShare) { ExportSheet(item: $0) }
    }

    private func fetch() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let data = try await api.data(path, timeout: 30)
                fileShare = ChatExport(data: data, name: file.name, type: UTType(mimeType: file.mimeType) ?? .data)
            } catch APIError.status(404, _) { removed = true }
            catch { self.error = error.localizedDescription }
        }
    }

    private func remove() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.data(path, method: "DELETE")
                removed = true
            } catch APIError.status(404, _) { removed = true }
            catch { self.error = error.localizedDescription }
        }
    }
}
