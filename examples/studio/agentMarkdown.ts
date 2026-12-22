import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "break",
  "continue",
  "import",
  "export",
  "from",
  "default",
  "class",
  "extends",
  "new",
  "async",
  "await",
  "try",
  "catch",
  "finally",
  "throw",
  "type",
  "interface",
  "enum",
  "fn",
  "pub",
  "struct",
  "impl",
  "match",
  "mut",
  "use",
  "mod",
  "def",
  "elif",
  "lambda",
  "with",
  "yield",
  "true",
  "false",
  "null",
  "undefined",
  "None",
  "True",
  "False",
  "self",
  "this",
]);

function highlightCode(code: string, lang: string): string {
  const escaped = escapeHtml(code);
  if (
    !lang ||
    ["text", "txt", "plain", "diff", "markdown", "md"].includes(
      lang.toLowerCase(),
    )
  ) {
    return escaped;
  }
  const tokenRe =
    /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;|'(?:\\.|[^'])*?'|`(?:\\.|[^`])*?`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  return escaped.replace(tokenRe, (tok) => {
    if (tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("#")) {
      return `<span class="tok-c">${tok}</span>`;
    }
    if (
      tok.startsWith("&quot;") ||
      tok.startsWith("'") ||
      tok.startsWith("`")
    ) {
      return `<span class="tok-s">${tok}</span>`;
    }
    if (/^\d/.test(tok)) {
      return `<span class="tok-n">${tok}</span>`;
    }
    if (KEYWORDS.has(tok)) {
      return `<span class="tok-k">${tok}</span>`;
    }
    return tok;
  });
}

import { L } from "./i18n";

const renderer = new Renderer();
renderer.code = ({ text, lang }) => {
  const safeLang = (lang || "").trim().replace(/[^a-zA-Z0-9_+#.-]/g, "");
  const label = safeLang || "code";
  const body = highlightCode(text, safeLang);
  const copyLabel = L("复制", "Copy");
  return `<div class="codeBlock"><div class="codeHead"><span class="codeLang">${escapeHtml(label)}</span><button type="button" class="codeCopy" data-copy="1">${copyLabel}</button></div><pre><code>${body}</code></pre></div>`;
};

export function splitThinkTags(raw: string): {
  thinking: string;
  body: string;
  inThink: boolean;
} {
  if (!raw.includes("<think>")) {
    return { thinking: "", body: raw, inThink: false };
  }
  let thinking = "";
  let body = "";
  let cursor = 0;
  let inThink = false;
  while (cursor < raw.length) {
    const open = raw.indexOf("<think>", cursor);
    if (open < 0) {
      body += raw.slice(cursor);
      break;
    }
    body += raw.slice(cursor, open);
    const close = raw.indexOf("</think>", open + 7);
    if (close < 0) {
      thinking += raw.slice(open + 7);
      inThink = true;
      break;
    }
    thinking += (thinking ? "\n\n" : "") + raw.slice(open + 7, close);
    cursor = close + 8;
  }
  return { thinking: thinking.trim(), body: body.trimStart(), inThink };
}

export function renderMarkdown(source: string): string {
  const html = marked.parse(source || "", {
    async: false,
    renderer,
    gfm: true,
    breaks: true,
  }) as string;
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      "img",
      "video",
      "audio",
      "source",
      "style",
      "form",
      "svg",
      "iframe",
      "script",
    ],
    FORBID_ATTR: ["style", "srcset", "onerror", "onload"],
    ADD_ATTR: ["data-copy"],
  });
}
