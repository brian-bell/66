import { parentPort, workerData } from "node:worker_threads";
import { Parser } from "htmlparser2";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { maxChatFilePages, maxChatFileText, type ChatFilePreview, type ChatFileType } from "../shared/contracts/chat-files.ts";

type TextPreview = Extract<ChatFilePreview, { kind: "text" }>;

function preview(text: string, metadata?: Pick<TextPreview, "pageCount" | "pages" | "truncated">): TextPreview {
  const cleaned = text.replaceAll("\u0000", "").trim();
  if (!cleaned) throw new Error("No readable text was found in the selected pages.");
  return { kind: "text", text: cleaned.slice(0, maxChatFileText), ...metadata,
    truncated: metadata?.truncated || cleaned.length > maxChatFileText };
}

async function pdf(bytes: Uint8Array, pages?: number[]) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: bytes, stopAtErrors: true,
    useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  try {
    const doc = await loading.promise;
    const selected = pages ?? Array.from({ length: Math.min(doc.numPages, maxChatFilePages) }, (_, index) => index + 1);
    if (selected.some((page) => page > doc.numPages)) throw new Error("A selected PDF page does not exist.");
    const sections: string[] = [];
    const read: number[] = [];
    let length = 0;
    for (const number of selected) {
      const page = await doc.getPage(number);
      const { items } = await page.getTextContent();
      const text = items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      const section = `[Page ${number}]\n${text || "(No extractable text)"}`;
      if (length + section.length > maxChatFileText && read.length) break;
      sections.push(section);
      read.push(number);
      length += section.length + 2;
      page.cleanup();
    }
    if (sections.every((section) => section.endsWith("\n(No extractable text)"))) {
      throw new Error("No readable text was found in the selected pages.");
    }
    return preview(sections.join("\n\n"), { pageCount: doc.numPages, pages: read, truncated: read.length < doc.numPages });
  } finally {
    await loading.destroy();
  }
}

const maxDocumentXml = 2 * 1024 * 1024;

function docx(bytes: Uint8Array) {
  return new Promise<TextPreview>((resolve, reject) => {
    fromBuffer(Buffer.from(bytes), { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) return reject(new Error("Invalid DOCX file."));
      zip.on("error", reject);
      zip.on("end", () => reject(new Error("The DOCX document body is missing.")));
      if (zip.entryCount > 500) {
        zip.close();
        return reject(new Error("The DOCX contains too many entries."));
      }
      zip.on("entry", (entry: Entry) => {
        if (entry.fileName !== "word/document.xml") return zip.readEntry();
        if (entry.uncompressedSize > maxDocumentXml) {
          zip.close();
          return reject(new Error("The DOCX text exceeds the processing limit."));
        }
        documentText(zip, entry).then((value) => {
          zip.close();
          resolve(value);
        }, (failure) => {
          zip.close();
          reject(failure);
        });
      });
      zip.readEntry();
    });
  });
}

async function documentText(zip: ZipFile, entry: Entry) {
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zip.openReadStream(entry, (error, value) => error || !value ? reject(error) : resolve(value));
  });
  let inText = false;
  const pieces: string[] = [];
  const parser = new Parser({
    onopentag(name) { if (name === "w:t") inText = true; },
    ontext(value) { if (inText) pieces.push(value); },
    onclosetag(name) {
      if (name === "w:t") inText = false;
      if (name === "w:p") pieces.push("\n");
    },
  }, { xmlMode: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of stream) parser.write(decoder.decode(Buffer.from(chunk), { stream: true }));
  parser.end(decoder.decode());
  return preview(pieces.join(""));
}

const { bytes, mimeType, pages } = workerData as { bytes: Uint8Array; mimeType: ChatFileType; pages?: number[] };
try {
  const value = mimeType === "application/pdf" ? await pdf(bytes, pages) : await docx(bytes);
  parentPort!.postMessage({ value });
} catch {
  parentPort!.postMessage({ error: "Couldn’t extract readable text from this file or the selected pages." });
}
