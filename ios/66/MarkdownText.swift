import SwiftUI

struct MarkdownText: View {
    let text: String
    @Environment(\.openURL) private var systemOpen

    private struct Block: Identifiable {
        let id: Int
        let kind: Kind
        var text: AttributedString
    }
    private enum Kind {
        case paragraph, heading(Int), code, bullet(String), quote, rule, cell(row: Int, header: Bool)
    }

    var body: some View {
        let blocks = parsed()
        VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { block in
                switch block.kind {
                case .heading(let level):
                    Text(block.text).font(level == 1 ? .title2 : .headline).bold().accessibilityAddTraits(.isHeader)
                case .code:
                    ScrollView(.horizontal) {
                        Text(block.text).font(.system(.body, design: .monospaced)).padding(8)
                    }.background(Color.panel, in: .rect(cornerRadius: 8))
                case .bullet(let mark):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(mark).accessibilityHidden(true)
                        Text(block.text)
                    }
                case .quote:
                    Text(block.text).italic().foregroundStyle(.secondary).padding(.leading, 12)
                case .rule: Divider()
                case .cell(let row, let header):
                    let cells = blocks.filter { if case .cell(let candidate, _) = $0.kind { candidate == row } else { false } }
                    if cells.first?.id == block.id {
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .firstTextBaseline, spacing: 16) { tableCells(cells, header: header) }
                            VStack(alignment: .leading, spacing: 4) { tableCells(cells, header: header) }
                        }
                    }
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

    private func tableCells(_ cells: [Block], header: Bool) -> some View {
        ForEach(cells) { cell in Text(cell.text).font(header ? .headline : .body) }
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
                case .codeBlock: kind = .code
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
        return blocks
    }
}
