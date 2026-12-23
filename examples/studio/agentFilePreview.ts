/**
 * Universal Multi-Format File Preview Engine for Web# Agent Right Sidebar.
 *
 * Supports:
 * - PDF (.pdf) via native browser PDF viewer (Blob URL + iframe + open in new tab)
 * - Images (.png, .jpg, .jpeg, .gif, .webp, .bmp, .ico, .avif, .svg w/ source toggle)
 * - Video (.mp4, .webm, .mov, .m4v, .ogv) & Audio (.mp3, .wav, .ogg, .m4a, .flac, .aac, .opus)
 * - Markdown (.md, .mdx) with rendered/raw toggle
 * - HTML (.html, .htm) with source/sandboxed preview toggle
 * - CSV / TSV (.csv, .tsv) with RFC-4180 table view & raw toggle
 * - Office OpenXML (.docx, .pptx, .xlsx) & Archives (.zip, .xpi, .jar, .whl, .epub) via JSZip
 * - JSON (.json, .jsonl) with pretty-print toggle
 * - Code & Plain Text (up to 512 KB, auto binary guard)
 * - Arbitrary Binary files (magic signature detection + 512-byte Hex/ASCII inspector)
 */
import type { Session } from "@websharp/sdk";
import JSZip from "jszip";
import { L } from "./i18n";

export type FilePreviewData =
  | {
      kind: "pdf";
      name: string;
      relPath: string;
      size: number;
      blobUrl: string;
      mime: "application/pdf";
    }
  | {
      kind: "image";
      name: string;
      relPath: string;
      size: number;
      blobUrl: string;
      mime: string;
      svgText?: string;
    }
  | {
      kind: "video";
      name: string;
      relPath: string;
      size: number;
      blobUrl: string;
      mime: string;
    }
  | {
      kind: "audio";
      name: string;
      relPath: string;
      size: number;
      blobUrl: string;
      mime: string;
    }
  | {
      kind: "markdown";
      name: string;
      relPath: string;
      size: number;
      text: string;
      truncated: boolean;
    }
  | {
      kind: "html";
      name: string;
      relPath: string;
      size: number;
      text: string;
      truncated: boolean;
    }
  | {
      kind: "csv";
      name: string;
      relPath: string;
      size: number;
      text: string;
      headers: string[];
      rows: string[][];
      delimiter: string;
      truncated: boolean;
    }
  | {
      kind: "json";
      name: string;
      relPath: string;
      size: number;
      text: string;
      pretty: string;
      truncated: boolean;
    }
  | {
      kind: "office";
      name: string;
      relPath: string;
      size: number;
      officeKind: "docx" | "pptx" | "xlsx";
      sections: { title: string; body?: string; table?: string[][] }[];
      blobUrl: string;
      mime: string;
    }
  | {
      kind: "archive";
      name: string;
      relPath: string;
      size: number;
      entries: { name: string; dir: boolean; size: number }[];
      totalCount: number;
      blobUrl: string;
      mime: string;
    }
  | {
      kind: "code";
      name: string;
      relPath: string;
      size: number;
      text: string;
      lang: string;
      truncated: boolean;
      lineCount: number;
    }
  | {
      kind: "binary";
      name: string;
      relPath: string;
      size: number;
      signature: string;
      hexDump: string;
      blobUrl?: string;
      mime: string;
    }
  | {
      kind: "too_large";
      name: string;
      relPath: string;
      size: number;
      maxBytes: number;
      reason: string;
    }
  | {
      kind: "error";
      name: string;
      relPath: string;
      size?: number;
      message: string;
    };

const MAX_PDF_BYTES = 45 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_MEDIA_BYTES = 80 * 1024 * 1024;
const MAX_OFFICE_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_BINARY_SAMPLE = 8 * 1024;

const IMAGE_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  svg: "image/svg+xml",
};

const VIDEO_MIMES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
};

const AUDIO_MIMES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  aac: "audio/aac",
  opus: "audio/opus",
};

const OFFICE_EXTS = new Set(["docx", "pptx", "xlsx"]);
const ARCHIVE_EXTS = new Set(["zip", "xpi", "jar", "whl", "epub"]);
const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const HTML_EXTS = new Set(["html", "htm"]);
const CSV_EXTS = new Set(["csv", "tsv"]);
const JSON_EXTS = new Set(["json", "jsonl", "geojson"]);

export function fileExt(name: string): string {
  const base = name.split(/[\\/]/).pop() || name;
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx + 1).toLowerCase();
}

export function formatFileSize(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function classifyFileIcon(
  name: string,
): "pdf" | "image" | "video" | "audio" | "office" | "archive" | "code" | "text" {
  const ext = fileExt(name);
  if (ext === "pdf") return "pdf";
  if (ext in IMAGE_MIMES) return "image";
  if (ext in VIDEO_MIMES) return "video";
  if (ext in AUDIO_MIMES) return "audio";
  if (OFFICE_EXTS.has(ext) || CSV_EXTS.has(ext)) return "office";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (
    [
      "ts",
      "tsx",
      "js",
      "jsx",
      "mjs",
      "cjs",
      "py",
      "rs",
      "go",
      "java",
      "c",
      "cpp",
      "cc",
      "h",
      "hpp",
      "cs",
      "css",
      "scss",
      "html",
      "htm",
      "json",
      "yaml",
      "yml",
      "toml",
      "xml",
      "sql",
      "sh",
      "ps1",
      "bat",
      "cmd",
    ].includes(ext)
  ) {
    return "code";
  }
  return "text";
}

export function revokePreviewUrl(preview: FilePreviewData | null) {
  if (!preview) return;
  if ("blobUrl" in preview && preview.blobUrl) {
    try {
      URL.revokeObjectURL(preview.blobUrl);
    } catch {
      /* ignore */
    }
  }
}

export function detectMagicSignature(bytes: Uint8Array): string {
  if (bytes.length >= 5) {
    const head5 = String.fromCharCode(...bytes.slice(0, 5));
    if (head5 === "%PDF-") return "PDF Document (%PDF)";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "PNG Image";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "JPEG Image";
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
    return "GIF Image";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "WebP Image";
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05)
  )
    return "ZIP / OpenXML Archive (PK)";
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
    return "GZIP Compressed Archive";
  if (
    bytes.length >= 16 &&
    String.fromCharCode(...bytes.slice(0, 15)) === "SQLite format 3"
  )
    return "SQLite 3 Database";
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  )
    return "WebAssembly Binary (.wasm)";
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a)
    return "Windows PE Executable / DLL (MZ)";
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46
  )
    return "Linux ELF Binary";
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) ||
      (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xcf))
  )
    return "macOS Mach-O Binary";
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "wOF2")
    return "WOFF2 Web Font";
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "OTTO")
    return "OpenType Font (OTF)";
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x37 &&
    bytes[1] === 0x7a &&
    bytes[2] === 0xbc &&
    bytes[3] === 0xaf
  )
    return "7-Zip Archive";
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "Rar!")
    return "RAR Archive";
  return L("二进制文件", "Binary file");
}

export function isLikelyBinary(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 4096);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious++;
    }
  }
  return suspicious / sampleLen > 0.14;
}

export function formatHexDump(bytes: Uint8Array, maxBytes = 512): string {
  const len = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let off = 0; off < len; off += 16) {
    const addr = off.toString(16).padStart(4, "0");
    let hex = "";
    let ascii = "";
    for (let i = 0; i < 16; i++) {
      if (off + i < len) {
        const b = bytes[off + i];
        hex += b.toString(16).padStart(2, "0") + " ";
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        hex += "   ";
      }
      if (i === 7) hex += " ";
    }
    lines.push(`${addr}  ${hex} |${ascii}|`);
  }
  if (bytes.length > maxBytes) {
    lines.push(
      `… (+${(bytes.length - maxBytes).toLocaleString()} ${L("字节未展开", "more bytes")})`,
    );
  }
  return lines.join("\n");
}

export function parseCsvTable(
  text: string,
  delimiter = ",",
  maxRows = 400,
): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row.slice(0, 40));
      row = [];
      cell = "";
      if (rows.length > maxRows) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (rows.length <= maxRows) rows.push(row.slice(0, 40));
  }
  if (rows.length === 0) return { headers: [], rows: [] };
  const [headers, ...body] = rows;
  return { headers, rows: body };
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, n - 1);
}

async function parseDocx(
  bytes: Uint8Array,
): Promise<{ title: string; body?: string }[]> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) {
    return [{ title: "DOCX", body: L("未找到 word/document.xml", "word/document.xml not found") }];
  }
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const paragraphs = Array.from(doc.getElementsByTagName("w:p"));
  const lines: string[] = [];
  for (const p of paragraphs) {
    const runs = Array.from(p.getElementsByTagName("w:t"))
      .map((n) => n.textContent || "")
      .join("");
    if (runs.trim()) lines.push(runs);
  }
  return [
    {
      title: L(`文档正文（${lines.length} 段）`, `Document (${lines.length} paragraphs)`),
      body: lines.join("\n\n") || L("(空文档)", "(Empty document)"),
    },
  ];
}

async function parsePptx(
  bytes: Uint8Array,
): Promise<{ title: string; body?: string }[]> {
  const zip = await JSZip.loadAsync(bytes);
  const slideFiles = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
      return na - nb;
    });
  if (!slideFiles.length) {
    return [{ title: "PPTX", body: L("未找到幻灯片内容", "No slides found") }];
  }
  const sections: { title: string; body?: string }[] = [];
  for (let idx = 0; idx < slideFiles.length; idx++) {
    const xml = await zip.file(slideFiles[idx])!.async("string");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const paras = Array.from(doc.getElementsByTagName("a:p"))
      .map((p) =>
        Array.from(p.getElementsByTagName("a:t"))
          .map((t) => t.textContent || "")
          .join(""),
      )
      .filter((s) => s.trim());
    sections.push({
      title: L(`第 ${idx + 1} 页`, `Slide ${idx + 1}`),
      body: paras.join("\n") || L("(纯图形/无文本)", "(Visual slide / no text)"),
    });
  }
  return sections;
}

async function parseXlsx(
  bytes: Uint8Array,
): Promise<{ title: string; table?: string[][]; body?: string }[]> {
  const zip = await JSZip.loadAsync(bytes);
  const sharedStrings: string[] = [];
  const ssXml = await zip.file("xl/sharedStrings.xml")?.async("string");
  if (ssXml) {
    const doc = new DOMParser().parseFromString(ssXml, "application/xml");
    for (const si of Array.from(doc.getElementsByTagName("si"))) {
      const txt = Array.from(si.getElementsByTagName("t"))
        .map((t) => t.textContent || "")
        .join("");
      sharedStrings.push(txt);
    }
  }
  const sheetNames: string[] = [];
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  if (wbXml) {
    const doc = new DOMParser().parseFromString(wbXml, "application/xml");
    for (const sh of Array.from(doc.getElementsByTagName("sheet"))) {
      sheetNames.push(sh.getAttribute("name") || "");
    }
  }
  const sheetPaths = Object.keys(zip.files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml/i)?.[1] || 0);
      const nb = Number(b.match(/sheet(\d+)\.xml/i)?.[1] || 0);
      return na - nb;
    })
    .slice(0, 6);

  const sections: { title: string; table?: string[][]; body?: string }[] = [];
  for (let sIdx = 0; sIdx < sheetPaths.length; sIdx++) {
    const xml = await zip.file(sheetPaths[sIdx])!.async("string");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const rowEls = Array.from(doc.getElementsByTagName("row")).slice(0, 250);
    const grid: string[][] = [];
    let maxCols = 0;
    for (const rEl of rowEls) {
      const rowArr: string[] = [];
      for (const cEl of Array.from(rEl.getElementsByTagName("c"))) {
        const ref = cEl.getAttribute("r") || "";
        const colIdx = ref ? colRefToIndex(ref) : rowArr.length;
        if (colIdx >= 30) continue;
        const tAttr = cEl.getAttribute("t");
        let val = "";
        if (tAttr === "s") {
          const v = cEl.getElementsByTagName("v")[0]?.textContent;
          val = v !== undefined && v !== null ? sharedStrings[Number(v)] ?? v : "";
        } else if (tAttr === "inlineStr") {
          val = Array.from(cEl.getElementsByTagName("t"))
            .map((t) => t.textContent || "")
            .join("");
        } else {
          val = cEl.getElementsByTagName("v")[0]?.textContent || "";
        }
        while (rowArr.length < colIdx) rowArr.push("");
        rowArr[colIdx] = val;
      }
      maxCols = Math.max(maxCols, rowArr.length);
      grid.push(rowArr);
    }
    for (const r of grid) {
      while (r.length < maxCols) r.push("");
    }
    sections.push({
      title: sheetNames[sIdx] || `Sheet ${sIdx + 1}`,
      table: grid,
      body: grid.length === 0 ? L("(空工作表)", "(Empty sheet)") : undefined,
    });
  }
  return sections.length
    ? sections
    : [{ title: "XLSX", body: L("未找到工作表", "No worksheets found") }];
}

async function parseArchiveEntries(bytes: Uint8Array): Promise<{
  entries: { name: string; dir: boolean; size: number }[];
  totalCount: number;
}> {
  const zip = await JSZip.loadAsync(bytes);
  const all = Object.values(zip.files).map((f: any) => ({
    name: String(f.name || ""),
    dir: Boolean(f.dir),
    size: Number(f._data?.uncompressedSize || 0),
  }));
  all.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return { entries: all.slice(0, 300), totalCount: all.length };
}

async function readBytes(
  rt: Session,
  fullPath: string,
  maxBytes?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = await rt.fs.read(
    { path: fullPath },
    maxBytes ? { length: String(maxBytes) } : undefined,
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Load and classify a workspace file for rich sidebar preview.
 * Works across PDF, images, SVG, video, audio, Markdown, HTML, CSV/TSV,
 * DOCX/PPTX/XLSX, ZIP/XPI, JSON, source code, and arbitrary binary files.
 */
export async function loadWorkspaceFilePreview(
  rt: Session,
  fullPath: string,
  name: string,
  relPath: string,
): Promise<FilePreviewData> {
  try {
    let size = -1;
    try {
      const st = await rt.fs.stat({ path: fullPath });
      if (st && st.size !== undefined) size = Number(st.size);
    } catch {
      /* proceed without stat size */
    }

    const ext = fileExt(name);

    // 1. PDF
    if (ext === "pdf") {
      if (size > MAX_PDF_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_PDF_BYTES,
          reason: L(
            "PDF 文件超过 45 MB，暂不在侧边栏内嵌加载。",
            "PDF exceeds 45 MB inline preview limit.",
          ),
        };
      }
      const bytes = await readBytes(rt, fullPath, MAX_PDF_BYTES);
      const blobUrl = URL.createObjectURL(
        new Blob([bytes], { type: "application/pdf" }),
      );
      return {
        kind: "pdf",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        blobUrl,
        mime: "application/pdf",
      };
    }

    // 2. Images & SVG
    if (ext in IMAGE_MIMES) {
      if (size > MAX_IMAGE_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_IMAGE_BYTES,
          reason: L(
            "图片超过 25 MB，暂不在侧边栏内嵌加载。",
            "Image exceeds 25 MB inline preview limit.",
          ),
        };
      }
      const mime = IMAGE_MIMES[ext];
      const bytes = await readBytes(rt, fullPath, MAX_IMAGE_BYTES);
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const svgText =
        ext === "svg" ? new TextDecoder().decode(bytes.slice(0, MAX_TEXT_BYTES)) : undefined;
      return {
        kind: "image",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        blobUrl,
        mime,
        svgText,
      };
    }

    // 3. Video
    if (ext in VIDEO_MIMES) {
      if (size > MAX_MEDIA_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_MEDIA_BYTES,
          reason: L(
            "视频超过 80 MB，请使用系统播放器或 Video 应用打开。",
            "Video exceeds 80 MB inline preview limit.",
          ),
        };
      }
      const mime = VIDEO_MIMES[ext];
      const bytes = await readBytes(rt, fullPath, MAX_MEDIA_BYTES);
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      return {
        kind: "video",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        blobUrl,
        mime,
      };
    }

    // 4. Audio
    if (ext in AUDIO_MIMES) {
      if (size > MAX_MEDIA_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_MEDIA_BYTES,
          reason: L(
            "音频超过 80 MB，暂不在侧边栏内嵌播放。",
            "Audio exceeds 80 MB inline preview limit.",
          ),
        };
      }
      const mime = AUDIO_MIMES[ext];
      const bytes = await readBytes(rt, fullPath, MAX_MEDIA_BYTES);
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      return {
        kind: "audio",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        blobUrl,
        mime,
      };
    }

    // 5. Office OpenXML (.docx / .pptx / .xlsx)
    if (OFFICE_EXTS.has(ext)) {
      if (size > MAX_OFFICE_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_OFFICE_BYTES,
          reason: L(
            "Office 文档超过 25 MB，暂不在侧边栏解析。",
            "Office file exceeds 25 MB inline parse limit.",
          ),
        };
      }
      const bytes = await readBytes(rt, fullPath, MAX_OFFICE_BYTES);
      const mime =
        ext === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : ext === "pptx"
            ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const sections =
        ext === "docx"
          ? await parseDocx(bytes)
          : ext === "pptx"
            ? await parsePptx(bytes)
            : await parseXlsx(bytes);
      return {
        kind: "office",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        officeKind: ext as "docx" | "pptx" | "xlsx",
        sections,
        blobUrl,
        mime,
      };
    }

    // 6. Archives (.zip / .xpi / .jar / .whl / .epub)
    if (ARCHIVE_EXTS.has(ext)) {
      if (size > MAX_OFFICE_BYTES) {
        return {
          kind: "too_large",
          name,
          relPath,
          size,
          maxBytes: MAX_OFFICE_BYTES,
          reason: L(
            "压缩包超过 25 MB，暂不在侧边栏列出目录。",
            "Archive exceeds 25 MB inline inspection limit.",
          ),
        };
      }
      const bytes = await readBytes(rt, fullPath, MAX_OFFICE_BYTES);
      const mime = "application/zip";
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const parsed = await parseArchiveEntries(bytes);
      return {
        kind: "archive",
        name,
        relPath,
        size: size >= 0 ? size : bytes.length,
        entries: parsed.entries,
        totalCount: parsed.totalCount,
        blobUrl,
        mime,
      };
    }

    // 7. Read sample/text bytes (up to 512 KB) and inspect magic/binary vs text!
    const bytes = await readBytes(rt, fullPath, MAX_TEXT_BYTES);
    const actualSize = size >= 0 ? size : bytes.length;
    const truncated = actualSize > bytes.length;

    // Magic-byte PDF detection even if extension was missing!
    if (
      bytes.length >= 5 &&
      String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-"
    ) {
      const fullBytes =
        truncated && actualSize <= MAX_PDF_BYTES
          ? await readBytes(rt, fullPath, MAX_PDF_BYTES)
          : bytes;
      const blobUrl = URL.createObjectURL(
        new Blob([fullBytes], { type: "application/pdf" }),
      );
      return {
        kind: "pdf",
        name,
        relPath,
        size: actualSize,
        blobUrl,
        mime: "application/pdf",
      };
    }

    if (isLikelyBinary(bytes)) {
      const signature = detectMagicSignature(bytes);
      const blobUrl =
        !truncated && actualSize <= MAX_OFFICE_BYTES
          ? URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }))
          : undefined;
      return {
        kind: "binary",
        name,
        relPath,
        size: actualSize,
        signature,
        hexDump: formatHexDump(bytes.slice(0, MAX_BINARY_SAMPLE), 512),
        blobUrl,
        mime: "application/octet-stream",
      };
    }

    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);

    if (MARKDOWN_EXTS.has(ext)) {
      return { kind: "markdown", name, relPath, size: actualSize, text, truncated };
    }
    if (HTML_EXTS.has(ext)) {
      return { kind: "html", name, relPath, size: actualSize, text, truncated };
    }
    if (CSV_EXTS.has(ext)) {
      const delimiter = ext === "tsv" ? "\t" : ",";
      const parsed = parseCsvTable(text, delimiter);
      return {
        kind: "csv",
        name,
        relPath,
        size: actualSize,
        text,
        headers: parsed.headers,
        rows: parsed.rows,
        delimiter,
        truncated,
      };
    }
    if (JSON_EXTS.has(ext)) {
      let pretty = text;
      if (ext === "json" && !truncated) {
        try {
          pretty = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          /* keep raw */
        }
      }
      return { kind: "json", name, relPath, size: actualSize, text, pretty, truncated };
    }

    return {
      kind: "code",
      name,
      relPath,
      size: actualSize,
      text,
      lang: ext || "text",
      truncated,
      lineCount: text.split(/\r?\n/).length,
    };
  } catch (err) {
    return {
      kind: "error",
      name,
      relPath,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
