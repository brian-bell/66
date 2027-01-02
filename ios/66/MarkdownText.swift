import SwiftUI

struct MarkdownText: View {
    let text: String
    @Environment(\.openURL) private var systemOpen

    private struct Block: Identifiable {
        let id: Int
        let kind: Kind
        var text: AttributedString
    }
    private struct Row: Identifiable {
        let id: Int
        let header: Bool
        var cells: [Block]
    }
    private enum Kind {
        case paragraph, heading(Int), code(String?), bullet(String), quote, rule, cell(row: Int, header: Bool), table([Row])
    }

    var body: some View {
        let blocks = parsed()
        VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { block in
                switch block.kind {
                case .heading(let level):
                    Text(block.text).font(level == 1 ? .title2 : .headline).bold().accessibilityAddTraits(.isHeader)
                case .code(let language):
                    VStack(alignment: .leading, spacing: 0) {
                        HStack {
                            Text(language ?? "Code").font(.caption.monospaced()).foregroundStyle(.secondary)
                            Spacer()
                            Button("Copy code", systemImage: "doc.on.doc") {
                                copyText(String(block.text.characters))
                            }.font(.footnote).frame(minHeight: 44)
                        }.padding(.horizontal, 12)
                        Divider()
                        ScrollView(.horizontal) {
                            Text(block.text).font(.system(.callout, design: .monospaced)).padding(12)
                        }
                    }.background(Color.panel, in: .rect(cornerRadius: 12))
                case .bullet(let mark):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(mark).accessibilityHidden(true)
                        Text(block.text)
                    }
                case .quote:
                    Text(block.text).italic().foregroundStyle(.secondary).padding(.leading, 12)
                case .rule: Divider()
                case .table(let rows):
                    ScrollView(.horizontal) {
                        Grid(alignment: .topLeading, horizontalSpacing: 18, verticalSpacing: 10) {
                            ForEach(rows) { row in
                                GridRow {
                                    ForEach(row.cells) { cell in
                                        Text(cell.text)
                                            .font(row.header ? .subheadline.weight(.semibold) : .callout)
                                            .frame(maxWidth: 240, alignment: .leading)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                                if row.header { Divider().gridCellUnsizedAxes(.horizontal) }
                            }
                        }.padding(12)
                    }.background(Color.panel, in: .rect(cornerRadius: 12))
                case .cell:
                    Text(block.text)
                case .paragraph:
                    Text(block.text)
                }
            }
        }.textSelection(.enabled)
            .environment(\.openURL, OpenURLAction { url in
                guard let target = externalURL(url.absoluteString) else { return .discarded }
                systemOpen(target)
                return .handled
            })
    }

    private func groupTables(_ blocks: [Block]) -> [Block] {
        var output: [Block] = []
        var rows: [Row] = []
        func flush() {
            if let first = rows.first {
                output.append(Block(id: first.id, kind: .table(rows), text: AttributedString()))
                rows = []
            }
        }
        for block in blocks {
            guard case let .cell(row, header) = block.kind else {
                flush()
                output.append(block)
                continue
            }
            if rows.last?.id != row {
                if header { flush() }
                rows.append(Row(id: row, header: header, cells: []))
            }
            rows[rows.count - 1].cells.append(block)
        }
        flush()
        return output
    }

    private func parsed() -> [Block] {
        guard let attributed = try? AttributedString(markdown: text) else {
            return [.init(id: 0, kind: .paragraph, text: AttributedString(text))]
        }
        var blocks: [Block] = []
        for run in attributed.runs {
            var value = AttributedString(attributed[run.range])
            value.presentationIntent = nil
            let intent = run.presentationIntent?.components ?? []
            let identity = intent.first?.identity ?? 0
            if blocks.last?.id == identity {
                blocks[blocks.count - 1].text += value
                continue
            }
            var kind = Kind.paragraph
            var ordinal: Int?
            var ordered = false
            var tableRow: (Int, Bool)?
            for part in intent {
                switch part.kind {
                case .header(let level): kind = .heading(level)
                case .codeBlock(let language): kind = .code(language)
                case .blockQuote: kind = .quote
                case .thematicBreak: kind = .rule
                case .listItem(let item): ordinal = item
                case .orderedList: ordered = true
                case .tableHeaderRow: tableRow = (part.identity, true)
                case .tableRow: tableRow = (part.identity, false)
                default: break
                }
            }
            if let ordinal { kind = .bullet(ordered ? "\(ordinal)." : "•") }
            if let (row, header) = tableRow { kind = .cell(row: row, header: header) }
            blocks.append(Block(id: identity, kind: kind, text: value))
        }
        return groupTables(blocks)
    }
}

func externalURL(_ raw: String?) -> URL? {
    guard let raw, let url = URL(string: raw), url.scheme == "https" || url.scheme == "http", url.host != nil else { return nil }
    return url
}
