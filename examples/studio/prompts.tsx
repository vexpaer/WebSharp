import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Bookmark,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileText,
  Folder,
  FolderPlus,
  GitCompare,
  History as HistoryIcon,
  Layers,
  Moon,
  PanelLeft,
  PanelRight,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Sliders,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  Header,
  History,
  Icon,
  Menu,
  choose,
  download,
  mount,
  uid,
  useApp,
  useProject,
} from "./common";
import { computeLineDiff } from "./agentTools";
import { L, useLang } from "./i18n";
import "./prompts.css";

type PromptRole = "system" | "user" | "assistant";
type PromptMode = "single" | "chat";
type SortMode = "updated" | "uses" | "title" | "starred";
type InspectorTab = "playground" | "versions" | "patterns";
type FilterView = "all" | "starred" | "pinned" | string; // string folderId

interface PromptBlock {
  id: string;
  role: PromptRole;
  label: string;
  content: string;
  enabled: boolean;
}

interface PromptVersion {
  id: string;
  version: number;
  note: string;
  createdAt: number;
  mode: PromptMode;
  content: string;
  blocks: PromptBlock[];
}

interface VariablePreset {
  id: string;
  name: string;
  values: Record<string, string>;
}

interface PromptItem {
  id: string;
  title: string;
  description: string;
  folderId: string;
  tags: string[];
  modelHint: string;
  starred: boolean;
  pinned: boolean;
  mode: PromptMode;
  content: string;
  blocks: PromptBlock[];
  varValues: Record<string, string>;
  presets: VariablePreset[];
  versions: PromptVersion[];
  notes: string;
  uses: number;
  createdAt: number;
  updatedAt: number;
}

interface PromptFolder {
  id: string;
  name: string;
  builtin?: boolean;
}

interface PromptLibrary {
  title: string;
  folders: PromptFolder[];
  items: PromptItem[];
  activeId: string;
}

interface DetectedVar {
  name: string;
  defaultValue: string;
}

const THEME_KEY = "websharp.prompts.theme";
const VAR_REGEX = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5.-]+)(?:\s*:\s*([^}]*))?\s*\}\}/g;

function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.45 + other / 3.8));
}

function serializePromptBody(
  mode: PromptMode,
  content: string,
  blocks: PromptBlock[],
): string {
  if (mode === "single") return content;
  return blocks
    .filter((b) => b.enabled)
    .map((b) => `[${b.role.toUpperCase()}${b.label ? " · " + b.label : ""}]\n${b.content}`)
    .join("\n\n---\n\n");
}

function extractVariables(item: PromptItem): DetectedVar[] {
  const source =
    item.mode === "single"
      ? item.content
      : item.blocks
          .filter((b) => b.enabled)
          .map((b) => b.content)
          .join("\n");
  const seen = new Map<string, string>();
  let match: RegExpExecArray | null;
  VAR_REGEX.lastIndex = 0;
  while ((match = VAR_REGEX.exec(source)) !== null) {
    const name = match[1].trim();
    const def = (match[2] ?? "").trim();
    if (!seen.has(name)) seen.set(name, def);
    else if (!seen.get(name) && def) seen.set(name, def);
  }
  return Array.from(seen.entries()).map(([name, defaultValue]) => ({
    name,
    defaultValue,
  }));
}

function renderTemplate(
  text: string,
  values: Record<string, string>,
): string {
  return text.replace(VAR_REGEX, (_, rawName: string, rawDef?: string) => {
    const name = rawName.trim();
    const userVal = values[name];
    if (userVal !== undefined && userVal !== "") return userVal;
    if (rawDef !== undefined && rawDef.trim() !== "") return rawDef.trim();
    return `{{${name}}}`;
  });
}

function renderItemText(item: PromptItem): string {
  if (item.mode === "single") {
    return renderTemplate(item.content, item.varValues);
  }
  return item.blocks
    .filter((b) => b.enabled)
    .map((b) => {
      const body = renderTemplate(b.content, item.varValues).trim();
      return `[${b.role.toUpperCase()}]\n${body}`;
    })
    .join("\n\n");
}

function renderOpenAIMessages(item: PromptItem): { role: PromptRole; content: string }[] {
  if (item.mode === "single") {
    return [{ role: "user", content: renderTemplate(item.content, item.varValues) }];
  }
  return item.blocks
    .filter((b) => b.enabled && b.content.trim())
    .map((b) => ({
      role: b.role,
      content: renderTemplate(b.content, item.varValues),
    }));
}

function formatRelativeTime(ts: number, lang: "zh" | "en"): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return lang === "zh" ? "刚刚" : "Just now";
  if (mins < 60) return lang === "zh" ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === "zh" ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return lang === "zh" ? `${days} 天前` : `${days}d ago`;
  return new Date(ts).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US");
}

function defaultFolders(): PromptFolder[] {
  return [
    { id: "system", name: L("系统提示词", "System Prompts"), builtin: true },
    { id: "coding", name: L("编程与工程", "Coding & Engineering"), builtin: true },
    { id: "writing", name: L("写作与翻译", "Writing & Translation"), builtin: true },
    { id: "analysis", name: L("分析与结构化", "Analysis & Extraction"), builtin: true },
    { id: "design", name: L("产品与设计", "Product & Design"), builtin: true },
  ];
}

function folderDisplayName(folder: PromptFolder, lang: "zh" | "en"): string {
  if (!folder.builtin) return folder.name;
  const map: Record<string, [string, string]> = {
    system: ["系统提示词", "System Prompts"],
    coding: ["编程与工程", "Coding & Engineering"],
    writing: ["写作与翻译", "Writing & Translation"],
    analysis: ["分析与结构化", "Analysis & Extraction"],
    design: ["产品与设计", "Product & Design"],
  };
  const pair = map[folder.id];
  return pair ? (lang === "zh" ? pair[0] : pair[1]) : folder.name;
}

function createSampleLibrary(): PromptLibrary {
  const now = Date.now();
  const reviewBlocksV1: PromptBlock[] = [
    {
      id: "b-rev-1",
      role: "system",
      label: "Reviewer persona",
      content:
        "You are a principal {{language:TypeScript}} engineer performing a strict code review focused on {{focus:correctness, edge cases, and security}}.",
      enabled: true,
    },
    {
      id: "b-rev-2",
      role: "user",
      label: "Patch / snippet",
      content:
        "Review the following code. Group findings by severity (Critical / Major / Minor) and provide exact line-level fixes.\n\n```{{language:TypeScript}}\n{{code}}\n```",
      enabled: true,
    },
  ];
  const reviewBlocksV2: PromptBlock[] = [
    {
      ...reviewBlocksV1[0],
      content:
        "You are a principal {{language:TypeScript}} engineer performing a strict, high-signal code review focused on {{focus:correctness, race conditions, and security}}.\nSkip nitpicks unless they cause bugs or maintainability traps.",
    },
    {
      ...reviewBlocksV1[1],
      content:
        "Review the following code for {{repo_context:a production web application}}.\n1. List findings ordered by severity (Critical / Major / Minor) with concrete exploit or failure scenarios.\n2. Provide minimal, drop-in code fixes.\n3. End with a 1-line ship/no-ship verdict.\n\n```{{language:TypeScript}}\n{{code}}\n```",
    },
  ];

  const items: PromptItem[] = [
    {
      id: "p-code-review",
      title: L("代码审查与安全审计", "Code Review & Security Audit"),
      description: L(
        "按严重级别输出问题、复现路径与最小修复补丁的多角色模板",
        "Multi-role reviewer outputting severity-ranked findings and minimal drop-in fixes",
      ),
      folderId: "coding",
      tags: ["review", "security", "engineering"],
      modelHint: "gpt-5.4 / claude-sonnet",
      starred: true,
      pinned: true,
      mode: "chat",
      content: serializePromptBody("chat", "", reviewBlocksV2),
      blocks: reviewBlocksV2,
      varValues: {
        language: "TypeScript",
        focus: "race conditions, XSS, and error handling",
        repo_context: "Web# Studio browser-to-local runtime",
        code: "export async function loadDraft(id: string) {\n  const res = await fetch('/api/draft?id=' + id);\n  return res.json();\n}",
      },
      presets: [
        {
          id: "pr-ts-sec",
          name: "TS Security",
          values: {
            language: "TypeScript",
            focus: "XSS, SSRF, and auth bypasses",
            repo_context: "Browser extension + local host IPC",
            code: "export function renderHtml(raw: string) { el.innerHTML = raw; }",
          },
        },
        {
          id: "pr-rust-async",
          name: "Rust Async",
          values: {
            language: "Rust",
            focus: "deadlocks, cancellation safety, and panic paths",
            repo_context: "Tokio supervisor process manager",
            code: "let guard = state.lock().unwrap();\nspawn_worker(&guard).await?;",
          },
        },
      ],
      versions: [
        {
          id: "v-rev-1",
          version: 1,
          note: L("初始基础审查模板", "Initial baseline review template"),
          createdAt: now - 86400_000 * 3,
          mode: "chat",
          content: serializePromptBody("chat", "", reviewBlocksV1),
          blocks: reviewBlocksV1,
        },
        {
          id: "v-rev-2",
          version: 2,
          note: L("加入仓库上下文与发布结论", "Added repo context & ship/no-ship verdict"),
          createdAt: now - 3600_000 * 4,
          mode: "chat",
          content: serializePromptBody("chat", "", reviewBlocksV2),
          blocks: reviewBlocksV2,
        },
      ],
      notes: L(
        "实测高推理强度下误报率最低；如果代码超过 400 行，建议先拆模块再审。",
        "Works best with Medium/High reasoning effort; split files >400 LOC for sharper findings.",
      ),
      uses: 14,
      createdAt: now - 86400_000 * 5,
      updatedAt: now - 3600_000 * 4,
    },
    {
      id: "p-bug-rca",
      title: L("根因排查与最小复现", "Root-Cause Bug Investigator"),
      description: L(
        "从症状与报错出发，列举假设、设计验证实验并定位根因",
        "Structured hypothesis-driven debugging from symptom & logs to root cause",
      ),
      folderId: "coding",
      tags: ["debug", "rca", "agent"],
      modelHint: "gpt-5.4",
      starred: true,
      pinned: false,
      mode: "single",
      content: `Investigate the following bug thoroughly before proposing any code edits.

## Symptom
{{symptom}}

## Environment
{{environment:Windows 11 / Node 22 / Chrome}}

## Logs / Stack Trace
\`\`\`
{{logs}}
\`\`\`

## Required Workflow
1. List the top 3 concrete hypotheses ranked by likelihood.
2. Specify the exact read-only command or check that falsifies each hypothesis.
3. Identify the single root cause with file + line evidence, explain why superficial fixes fail, and propose a minimal verified fix.`,
      blocks: [],
      varValues: {
        symptom: "Worker process fails immediately with IO_ERROR on Windows",
        environment: "Windows 11 · PowerShell 7.4",
        logs: "WebSharpError: IO_ERROR (CreateProcess error 206)",
      },
      presets: [],
      versions: [
        {
          id: "v-rca-1",
          version: 1,
          note: "v1",
          createdAt: now - 86400_000 * 2,
          mode: "single",
          content:
            "Investigate the bug below:\nSymptom: {{symptom}}\nLogs: {{logs}}\nGive root cause and fix.",
          blocks: [],
        },
      ],
      notes: L("适合直接发送到 Web# Agent 执行只读诊断。", "Great to send directly to Web# Agent for read-only diagnosis."),
      uses: 9,
      createdAt: now - 86400_000 * 4,
      updatedAt: now - 3600_000 * 9,
    },
    {
      id: "p-rfc-spec",
      title: L("技术方案与 RFC 撰写", "Architecture Spec & RFC Writer"),
      description: L(
        "生成含目标、非目标、权衡矩阵和分阶段验证计划的设计文档",
        "Drafts crisp RFCs with goals, non-goals, trade-off tables, and rollout checks",
      ),
      folderId: "system",
      tags: ["architecture", "rfc", "planning"],
      modelHint: "claude-opus / gpt-5.4",
      starred: false,
      pinned: false,
      mode: "chat",
      content: "",
      blocks: [
        {
          id: "b-rfc-1",
          role: "system",
          label: "Architect role",
          content:
            "You are a staff systems architect writing a concise engineering RFC for {{audience:senior engineers}}. Favor concrete interfaces, failure modes, and trade-offs over buzzwords.",
          enabled: true,
        },
        {
          id: "b-rfc-2",
          role: "user",
          label: "Requirements",
          content:
            "Write an RFC for: {{feature}}\n\nHard constraints:\n{{constraints:Zero breaking changes to protocol v2; offline single-HTML compatible}}\n\nInclude sections: Context, Goals / Non-Goals, Proposed Design, Alternatives Considered (table), Failure Modes, Verification Plan.",
          enabled: true,
        },
      ],
      varValues: {
        audience: "core runtime & frontend maintainers",
        feature: "Multi-agent Swarm mode with shared board & isolated task shards",
        constraints: "Runs inside single-HTML Studio with OpenAI-compatible streaming APIs",
      },
      presets: [],
      versions: [],
      notes: "",
      uses: 5,
      createdAt: now - 86400_000 * 3,
      updatedAt: now - 86400_000,
    },
    {
      id: "p-bilingual-trans",
      title: L("技术文档双语精译", "Bilingual Tech Translator (ZH ↔ EN)"),
      description: L(
        "保留术语、代码块与格式，输出地道自然的技术文档翻译",
        "Preserves technical identifiers, markdown, and code blocks with idiomatic phrasing",
      ),
      folderId: "writing",
      tags: ["translation", "docs", "bilingual"],
      modelHint: "general",
      starred: true,
      pinned: false,
      mode: "single",
      content: `Translate the following technical text into {{target_lang:English}}.

Rules:
- Tone: {{tone:clear, concise, and idiomatic engineering documentation}}.
- Keep all code blocks, CLI flags, API identifiers, and file paths verbatim.
- Do not translate product names unless an official localized term exists.
- Output ONLY the translated text without preamble.

---
{{source_text}}`,
      blocks: [],
      varValues: {
        target_lang: "English",
        tone: "concise developer docs",
        source_text: "连接本机后，Agent 支持在工作区内读写文件、审查 Diff 并启动蜂群协作。",
      },
      presets: [],
      versions: [],
      notes: "",
      uses: 11,
      createdAt: now - 86400_000 * 6,
      updatedAt: now - 86400_000 * 2,
    },
    {
      id: "p-json-extract",
      title: L("严格 JSON 结构化抽取", "Strict JSON Structured Extractor"),
      description: L(
        "从非结构化文本或日志中零幻觉抽取符合 Schema 的 JSON",
        "Zero-hallucination schema-guided extraction from unstructured text or logs",
      ),
      folderId: "analysis",
      tags: ["json", "extraction", "structured"],
      modelHint: "gpt-5-mini / flash",
      starred: false,
      pinned: false,
      mode: "chat",
      content: "",
      blocks: [
        {
          id: "b-ext-1",
          role: "system",
          label: "Strict parser",
          content:
            "Extract information strictly matching the provided JSON Schema. Never invent missing fields—use null when absent. Output raw valid JSON only with no markdown fences.",
          enabled: true,
        },
        {
          id: "b-ext-2",
          role: "user",
          label: "Schema & Source",
          content: "Schema:\n{{schema}}\n\nSource text:\n{{raw_text}}",
          enabled: true,
        },
      ],
      varValues: {
        schema: '{ "owner": "string", "deadline": "YYYY-MM-DD | null", "action_items": ["string"] }',
        raw_text: "Alex will finish the Illustrator export tests by Friday and tag v0.1.0 next week.",
      },
      presets: [],
      versions: [],
      notes: "",
      uses: 4,
      createdAt: now - 86400_000 * 7,
      updatedAt: now - 86400_000 * 3,
    },
    {
      id: "p-ui-spec",
      title: L("界面视觉与交互规范", "UI & Design System Spec"),
      description: L(
        "快速输出配色令牌、排版层级、交互状态与信息架构清单",
        "Generates design tokens, typography hierarchy, component states, and IA checklists",
      ),
      folderId: "design",
      tags: ["ui", "design-system", "frontend"],
      modelHint: "claude-sonnet / gemini-pro",
      starred: false,
      pinned: false,
      mode: "single",
      content: `Design a crisp UI specification for {{product:a desktop-class vector editor}}.

Visual Direction: {{style:refined dark studio tool with warm orange accent and generous whitespace}}
Target Viewport: {{viewport:1440x900 desktop + 1024px compact laptop}}

Deliverables:
1. Color token table (surface, elevated, border, ink, muted, accent, semantic states).
2. Typography scale & spacing rhythm (4px base grid).
3. Layout geometry (header, left tools, canvas, right inspector) with keyboard shortcuts.
4. Micro-interaction checklist (hover, focus, drag, subtle transitions).`,
      blocks: [],
      varValues: {},
      presets: [],
      versions: [],
      notes: "",
      uses: 3,
      createdAt: now - 86400_000 * 8,
      updatedAt: now - 86400_000 * 4,
    },
  ];

  return {
    title: L("我的提示词本", "My Prompt Notebook"),
    folders: defaultFolders(),
    items,
    activeId: items[0].id,
  };
}

interface PromptPattern {
  id: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  snippet: string;
}

const PROMPT_PATTERNS: PromptPattern[] = [
  {
    id: "pat-role",
    titleZh: "角色与专业上下文",
    titleEn: "Role & Expert Context",
    descZh: "设定清晰专家视角、受众与判定标准",
    descEn: "Establishes expert persona, target audience, and quality bar",
    snippet:
      "\n\nYou are a senior {{role:domain specialist}} helping {{audience:an engineering team}}. Optimize for precision, verifiable evidence, and minimal fluff.",
  },
  {
    id: "pat-verify",
    titleZh: "先验证后结论",
    titleEn: "Verify Before Answering",
    descZh: "要求列出边界条件与反例再输出最终答案",
    descEn: "Prompts explicit edge-case and counterexample verification",
    snippet:
      "\n\nBefore finalizing your answer:\n1. Check all assumptions and edge cases.\n2. Verify every code symbol, command flag, or number against the given context.\n3. Explicitly state any uncertainty instead of guessing.",
  },
  {
    id: "pat-xml",
    titleZh: "XML 分段输出结构",
    titleEn: "Structured XML Output",
    descZh: "便于程序解析与区分推理和最终结论",
    descEn: "Cleanly separates reasoning from final deliverables for parsing",
    snippet:
      "\n\nFormat your response using:\n<analysis>\nKey findings and trade-offs\n</analysis>\n<result>\nFinal actionable output\n</result>",
  },
  {
    id: "pat-guardrails",
    titleZh: "严格约束清单",
    titleEn: "Strict Guardrails",
    descZh: "限制幻觉、越界改动与冗长套话",
    descEn: "Prevents hallucinations, scope creep, and filler prose",
    snippet:
      "\n\nConstraints:\n- Do NOT invent APIs, file paths, or citations not present in the input.\n- Keep changes strictly scoped to {{scope:the requested task}}.\n- Be concise and direct.",
  },
  {
    id: "pat-fewshot",
    titleZh: "Few-Shot 示例模板",
    titleEn: "Few-Shot Examples",
    descZh: "通过输入/输出对快速锁定风格和格式",
    descEn: "Locks output format and style using concrete input/output pairs",
    snippet:
      "\n\nExamples:\nInput: {{example_in_1}}\nOutput: {{example_out_1}}\n\nInput: {{example_in_2}}\nOutput: {{example_out_2}}",
  },
];

function PromptNotebook() {
  const { rt, notice, run } = useApp();
  const { lang, t } = useLang();
  const project = useProject<PromptLibrary>(
    "studio.prompts.1",
    createSampleLibrary,
  );
  const lib = project.data;

  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
      return window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    } catch {
      return "light";
    }
  });

  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [filterView, setFilterView] = useState<FilterView>("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("updated");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("playground");
  const [tagDraft, setTagDraft] = useState("");
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [showPresetInput, setShowPresetInput] = useState(false);
  const [snapshotNote, setSnapshotNote] = useState("");
  const [compareVersionId, setCompareVersionId] = useState<string>("");
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [multilineVars, setMultilineVars] = useState<Record<string, boolean>>({});
  const [syncPath, setSyncPath] = useState<string>("");

  const searchRef = useRef<HTMLInputElement>(null);
  const singleEditorRef = useRef<HTMLTextAreaElement>(null);
  const varInputRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({});

  useEffect(() => {
    document.body.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const activeItem = useMemo(
    () => lib.items.find((x) => x.id === lib.activeId) || lib.items[0] || null,
    [lib.items, lib.activeId],
  );

  // Keep compareVersionId valid when switching prompt
  useEffect(() => {
    if (!activeItem) {
      setCompareVersionId("");
      return;
    }
    if (
      !activeItem.versions.some((v) => v.id === compareVersionId)
    ) {
      const latest = activeItem.versions[activeItem.versions.length - 1];
      setCompareVersionId(latest ? latest.id : "");
    }
  }, [activeItem?.id, activeItem?.versions.length]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of lib.items) {
      for (const tg of item.tags) {
        counts.set(tg, (counts.get(tg) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [lib.items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = lib.items.filter((item) => {
      if (filterView === "starred" && !item.starred) return false;
      if (filterView === "pinned" && !item.pinned) return false;
      if (
        filterView !== "all" &&
        filterView !== "starred" &&
        filterView !== "pinned" &&
        item.folderId !== filterView
      ) {
        return false;
      }
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (q) {
        const hay = [
          item.title,
          item.description,
          item.modelHint,
          item.tags.join(" "),
          item.notes,
          item.content,
          ...item.blocks.map((b) => b.content),
        ]
          .join("\n")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortMode === "uses") return b.uses - a.uses || b.updatedAt - a.updatedAt;
      if (sortMode === "title") return a.title.localeCompare(b.title);
      if (sortMode === "starred") {
        if (a.starred !== b.starred) return a.starred ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      }
      return b.updatedAt - a.updatedAt;
    });
  }, [lib.items, filterView, tagFilter, searchQuery, sortMode]);

  const detectedVars = useMemo(
    () => (activeItem ? extractVariables(activeItem) : []),
    [activeItem],
  );

  const renderedText = useMemo(
    () => (activeItem ? renderItemText(activeItem) : ""),
    [activeItem],
  );

  const rawBodyText = useMemo(
    () =>
      activeItem
        ? serializePromptBody(activeItem.mode, activeItem.content, activeItem.blocks)
        : "",
    [activeItem],
  );

  const rawTokens = useMemo(() => estimateTokens(rawBodyText), [rawBodyText]);
  const renderedTokens = useMemo(() => estimateTokens(renderedText), [renderedText]);

  const activeDiff = useMemo(() => {
    if (!activeItem || !compareVersionId) return null;
    const ver = activeItem.versions.find((v) => v.id === compareVersionId);
    if (!ver) return null;
    const verText = serializePromptBody(ver.mode, ver.content, ver.blocks);
    return {
      version: ver,
      diff: computeLineDiff(`v${ver.version}`, verText, rawBodyText),
    };
  }, [activeItem, compareVersionId, rawBodyText]);

  function updateLibrary(
    fn: (cur: PromptLibrary) => PromptLibrary,
    remember = true,
  ) {
    project.change(fn, remember);
  }

  function updateActive(
    fn: (item: PromptItem) => PromptItem,
    remember = true,
  ) {
    if (!activeItem) return;
    const targetId = activeItem.id;
    updateLibrary(
      (cur) => ({
        ...cur,
        items: cur.items.map((it) =>
          it.id === targetId ? { ...fn(it), updatedAt: Date.now() } : it,
        ),
      }),
      remember,
    );
  }

  function createNewPrompt(mode: PromptMode = "single") {
    const folderId =
      filterView !== "all" && filterView !== "starred" && filterView !== "pinned"
        ? filterView
        : lib.folders[0]?.id || "system";
    const now = Date.now();
    const id = uid();
    const fresh: PromptItem = {
      id,
      title: t("新建提示词", "Untitled Prompt"),
      description: "",
      folderId,
      tags: tagFilter ? [tagFilter] : [],
      modelHint: "",
      starred: filterView === "starred",
      pinned: filterView === "pinned",
      mode,
      content:
        mode === "single"
          ? t(
              "你是一位经验丰富的 {{role:领域专家}}。\n\n任务：{{task}}\n\n输出要求：\n- 条理清晰、直接给出可执行结论",
              "You are an experienced {{role:domain specialist}}.\n\nTask: {{task}}\n\nOutput requirements:\n- Concise, structured, and directly actionable",
            )
          : "",
      blocks:
        mode === "chat"
          ? [
              {
                id: uid(),
                role: "system",
                label: t("系统角色", "System persona"),
                content: t(
                  "你是一位严谨的 {{role:技术顾问}}。",
                  "You are a precise {{role:technical advisor}}.",
                ),
                enabled: true,
              },
              {
                id: uid(),
                role: "user",
                label: t("用户输入", "User request"),
                content: "{{input}}",
                enabled: true,
              },
            ]
          : [],
      varValues: {},
      presets: [],
      versions: [],
      notes: "",
      uses: 0,
      createdAt: now,
      updatedAt: now,
    };
    updateLibrary((cur) => ({
      ...cur,
      items: [fresh, ...cur.items],
      activeId: id,
    }));
  }

  function duplicateActive() {
    if (!activeItem) return;
    const copyId = uid();
    const now = Date.now();
    const clone: PromptItem = {
      ...structuredClone(activeItem),
      id: copyId,
      title: `${activeItem.title} (${t("副本", "Copy")})`,
      pinned: false,
      uses: 0,
      createdAt: now,
      updatedAt: now,
    };
    updateLibrary((cur) => ({
      ...cur,
      items: [clone, ...cur.items],
      activeId: copyId,
    }));
    notice(t("已复制提示词", "Prompt duplicated"));
  }

  function deletePrompt(id: string) {
    updateLibrary((cur) => {
      const remaining = cur.items.filter((x) => x.id !== id);
      const nextActive =
        cur.activeId === id ? remaining[0]?.id || "" : cur.activeId;
      return { ...cur, items: remaining, activeId: nextActive };
    });
    notice(t("已删除提示词", "Prompt deleted"));
  }

  function switchMode(nextMode: PromptMode) {
    if (!activeItem || activeItem.mode === nextMode) return;
    updateActive((it) => {
      if (nextMode === "chat") {
        const blocks: PromptBlock[] =
          it.blocks.length > 0
            ? it.blocks
            : [
                {
                  id: uid(),
                  role: "system",
                  label: t("系统提示", "System"),
                  content: "",
                  enabled: true,
                },
                {
                  id: uid(),
                  role: "user",
                  label: t("主模板", "Main prompt"),
                  content: it.content,
                  enabled: true,
                },
              ];
        return { ...it, mode: "chat", blocks };
      } else {
        const merged =
          it.blocks.length > 0
            ? it.blocks
                .filter((b) => b.enabled && b.content.trim())
                .map((b) => b.content)
                .join("\n\n")
            : it.content;
        return { ...it, mode: "single", content: merged || it.content };
      }
    });
  }

  function saveSnapshot(customNote?: string) {
    if (!activeItem) return;
    const nextNum =
      (activeItem.versions[activeItem.versions.length - 1]?.version || 0) + 1;
    const snapId = uid();
    const snap: PromptVersion = {
      id: snapId,
      version: nextNum,
      note:
        (customNote ?? snapshotNote).trim() ||
        t(`快照 v${nextNum}`, `Snapshot v${nextNum}`),
      createdAt: Date.now(),
      mode: activeItem.mode,
      content: activeItem.content,
      blocks: structuredClone(activeItem.blocks),
    };
    updateActive((it) => ({
      ...it,
      versions: [...it.versions, snap].slice(-30),
    }));
    setSnapshotNote("");
    setCompareVersionId(snapId);
    notice(t(`已保存版本 v${nextNum}`, `Saved version v${nextNum}`));
  }

  function restoreVersion(ver: PromptVersion) {
    updateActive((it) => ({
      ...it,
      mode: ver.mode,
      content: ver.content,
      blocks: structuredClone(ver.blocks),
    }));
    notice(t(`已恢复至 v${ver.version}`, `Restored version v${ver.version}`));
  }

  function insertSnippet(snippet: string) {
    if (!activeItem) return;
    if (activeItem.mode === "single") {
      const el = singleEditorRef.current;
      if (el && document.activeElement === el) {
        const start = el.selectionStart ?? activeItem.content.length;
        const end = el.selectionEnd ?? start;
        const next =
          activeItem.content.slice(0, start) +
          snippet +
          activeItem.content.slice(end);
        updateActive((it) => ({ ...it, content: next }));
      } else {
        updateActive((it) => ({ ...it, content: it.content + snippet }));
      }
    } else {
      updateActive((it) => {
        if (!it.blocks.length) {
          return {
            ...it,
            blocks: [
              {
                id: uid(),
                role: "user",
                label: t("主块", "Main"),
                content: snippet.trimStart(),
                enabled: true,
              },
            ],
          };
        }
        const idx = it.blocks.length - 1;
        return {
          ...it,
          blocks: it.blocks.map((b, i) =>
            i === idx ? { ...b, content: b.content + snippet } : b,
          ),
        };
      });
    }
    notice(t("已插入片段", "Snippet inserted"));
  }

  async function copyText(key: string, text: string, countUse = true) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (countUse && activeItem) {
      updateActive((it) => ({ ...it, uses: it.uses + 1 }), false);
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 1500);
    notice(t("已复制到剪贴板", "Copied to clipboard"));
  }

  function sendToAgent() {
    if (!activeItem) return;
    const text = renderedText.trim();
    if (!text) {
      notice(t("当前提示词内容为空", "Prompt content is empty"));
      return;
    }
    try {
      localStorage.setItem("websharp.agent.incomingPrompt", text);
    } catch {
      /* ignore */
    }
    updateActive((it) => ({ ...it, uses: it.uses + 1 }), false);
    const popup = window.open("agent.html", "_blank");
    if (!popup) {
      notice(
        t(
          "已暂存到剪贴交接区，可直接打开 Agent 页面粘贴使用",
          "Prompt queued for Agent — open agent.html to load it automatically",
        ),
      );
    } else {
      notice(t("已发送至 Web# Agent", "Sent to Web# Agent"));
    }
  }

  function addTagFromDraft() {
    if (!activeItem) return;
    const parts = tagDraft
      .split(/[,，\s]+/)
      .map((s) => s.trim().replace(/^#/, ""))
      .filter(Boolean);
    if (!parts.length) return;
    updateActive((it) => ({
      ...it,
      tags: Array.from(new Set([...it.tags, ...parts])),
    }));
    setTagDraft("");
  }

  function addCustomFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    const id = "folder-" + uid().slice(0, 8);
    updateLibrary((cur) => ({
      ...cur,
      folders: [...cur.folders, { id, name }],
    }));
    setNewFolderName("");
    setAddingFolder(false);
    setFilterView(id);
  }

  function removeFolder(folderId: string) {
    updateLibrary((cur) => ({
      ...cur,
      folders: cur.folders.filter((f) => f.id !== folderId),
      items: cur.items.map((it) =>
        it.folderId === folderId ? { ...it, folderId: "system" } : it,
      ),
    }));
    if (filterView === folderId) setFilterView("all");
  }

  function savePreset() {
    if (!activeItem) return;
    const name = presetNameDraft.trim();
    if (!name) return;
    const values: Record<string, string> = {};
    for (const v of detectedVars) {
      values[v.name] = activeItem.varValues[v.name] ?? v.defaultValue;
    }
    const preset: VariablePreset = { id: uid(), name, values };
    updateActive((it) => ({
      ...it,
      presets: [...it.presets, preset],
    }));
    setPresetNameDraft("");
    setShowPresetInput(false);
    notice(t(`已保存变量预设「${name}」`, `Saved preset "${name}"`));
  }

  function exportLibraryJson() {
    const blob = new Blob([JSON.stringify(lib, null, 2)], {
      type: "application/json",
    });
    download(blob, "websharp-prompts.json");
    notice(t("已导出 JSON 提示词库", "Exported prompt library JSON"));
  }

  function exportActiveMarkdown() {
    if (!activeItem) return;
    const lines = [
      `# ${activeItem.title}`,
      activeItem.description ? `\n> ${activeItem.description}` : "",
      activeItem.tags.length
        ? `\nTags: ${activeItem.tags.map((tg) => `\`#${tg}\``).join(" ")}`
        : "",
      activeItem.modelHint ? `\nModel: \`${activeItem.modelHint}\`` : "",
      "\n## Template\n",
      rawBodyText,
      detectedVars.length
        ? `\n## Rendered Preview\n\n${renderedText}`
        : "",
      activeItem.notes ? `\n## Notes\n\n${activeItem.notes}` : "",
    ].filter(Boolean);
    const slug =
      activeItem.title
        .trim()
        .replace(/[\\/:*?"<>|]+/g, "-")
        .slice(0, 48) || "prompt";
    download(
      new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" }),
      `${slug}.md`,
    );
  }

  async function importFile() {
    const files = await choose(".json,.md,.txt");
    const file = files[0];
    if (!file) return;
    const text = await file.text();
    if (file.name.toLowerCase().endsWith(".json")) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.items)) {
          updateLibrary((cur) => {
            const existingIds = new Set(cur.items.map((x) => x.id));
            const mergedItems: PromptItem[] = [
              ...cur.items,
              ...parsed.items.map((it: PromptItem) => ({
                ...it,
                id: existingIds.has(it.id) ? uid() : it.id,
              })),
            ];
            const folderIds = new Set(cur.folders.map((f) => f.id));
            const mergedFolders = [
              ...cur.folders,
              ...(Array.isArray(parsed.folders)
                ? parsed.folders.filter((f: PromptFolder) => !folderIds.has(f.id))
                : []),
            ];
            return {
              ...cur,
              folders: mergedFolders,
              items: mergedItems,
              activeId: mergedItems[mergedItems.length - 1]?.id || cur.activeId,
            };
          });
          notice(
            t(
              `已导入 ${parsed.items.length} 条提示词`,
              `Imported ${parsed.items.length} prompts`,
            ),
          );
          return;
        }
      } catch {
        notice(t("JSON 格式无效", "Invalid JSON file"));
        return;
      }
    }
    // Import Markdown / plain text as a new prompt
    const id = uid();
    const now = Date.now();
    const title = file.name.replace(/\.(md|txt)$/i, "");
    const item: PromptItem = {
      id,
      title,
      description: t("从外部文件导入", "Imported from file"),
      folderId: lib.folders[0]?.id || "system",
      tags: ["imported"],
      modelHint: "",
      starred: false,
      pinned: false,
      mode: "single",
      content: text,
      blocks: [],
      varValues: {},
      presets: [],
      versions: [],
      notes: "",
      uses: 0,
      createdAt: now,
      updatedAt: now,
    };
    updateLibrary((cur) => ({
      ...cur,
      items: [item, ...cur.items],
      activeId: id,
    }));
    notice(t(`已导入「${title}」`, `Imported "${title}"`));
  }

  function syncSaveNative() {
    if (!rt) return;
    run(async () => {
      const dir = await rt.fs.select({ kind: "directory", access: "readwrite" });
      const target = rt.fs.child(dir, "websharp-prompts.json");
      const blob = new Blob([JSON.stringify(lib, null, 2)], {
        type: "application/json",
      });
      await blob.stream().pipeTo(await rt.fs.write(target, { mode: "replace" }));
      setSyncPath(target.path);
      notice(
        t(
          `已同步保存到 ${target.path}`,
          `Synced library to ${target.path}`,
        ),
      );
    });
  }

  function syncLoadNative() {
    if (!rt) return;
    run(async () => {
      const ref = await rt.fs.select({ kind: "file", access: "read" });
      const text = await new Response(await rt.fs.read(ref)).text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.items)) {
        throw new Error(
          t("文件不是有效的提示词库 JSON", "Not a valid prompt library JSON"),
        );
      }
      updateLibrary(() => parsed);
      setSyncPath(ref.path);
      notice(
        t(
          `已从本机载入 ${parsed.items.length} 条提示词`,
          `Loaded ${parsed.items.length} prompts from disk`,
        ),
      );
    });
  }

  // Global keyboard shortcuts: Ctrl+K search, Ctrl+S save version
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowLeft(true);
        requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveSnapshot();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const bodyClass =
    "pnBody" +
    (showLeft ? "" : " noLeft") +
    (showRight ? "" : " noRight");

  return (
    <div className="pnShell">
      <Header
        title={lib.title}
        rename={(title) => updateLibrary((cur) => ({ ...cur, title }), false)}
        leading={
          <div className="line">
            <Menu label={t("文件", "File")} side="left">
              <button type="button" onClick={() => createNewPrompt("single")}>
                <Plus /> {t("新建单模板提示词", "New Template Prompt")}
              </button>
              <button type="button" onClick={() => createNewPrompt("chat")}>
                <Layers /> {t("新建多角色对话提示词", "New Multi-Role Prompt")}
              </button>
              <hr />
              <button type="button" onClick={() => void importFile()}>
                <Upload /> {t("导入 JSON / Markdown…", "Import JSON / Markdown…")}
              </button>
              <button type="button" onClick={exportLibraryJson}>
                <FileJson /> {t("导出全部提示词库 (.json)", "Export Library (.json)")}
              </button>
              <button
                type="button"
                disabled={!activeItem}
                onClick={exportActiveMarkdown}
              >
                <Download /> {t("导出当前提示词 (.md)", "Export Prompt (.md)")}
              </button>
              {rt && (
                <>
                  <hr />
                  <button type="button" onClick={syncSaveNative}>
                    <Save /> {t("同步保存到本机文件夹…", "Sync Save to Local Folder…")}
                  </button>
                  <button type="button" onClick={syncLoadNative}>
                    <Folder /> {t("从本机 JSON 载入…", "Load from Local JSON…")}
                  </button>
                </>
              )}
              <hr />
              <button
                type="button"
                onClick={() => {
                  updateLibrary(() => createSampleLibrary());
                  notice(t("已重置为默认示例库", "Reset to starter library"));
                }}
              >
                <RotateCcw /> {t("恢复示例提示词库", "Reset Starter Library")}
              </button>
            </Menu>
            <History history={project} />
          </div>
        }
      >
        <span className="pnHeaderStatus">{project.status}</span>
        <Icon
          label={t("切换左侧库栏", "Toggle Library Sidebar")}
          active={showLeft}
          onClick={() => setShowLeft((v) => !v)}
        >
          <PanelLeft />
        </Icon>
        <Icon
          label={t("切换右侧工作台", "Toggle Workbench Inspector")}
          active={showRight}
          onClick={() => setShowRight((v) => !v)}
        >
          <PanelRight />
        </Icon>
        <Icon
          label={
            theme === "dark"
              ? t("切换浅色主题", "Switch to Light Theme")
              : t("切换深色主题", "Switch to Dark Theme")
          }
          onClick={() => setTheme((v) => (v === "dark" ? "light" : "dark"))}
        >
          {theme === "dark" ? <Sun /> : <Moon />}
        </Icon>
        <button
          type="button"
          className="pnSendAgentTop"
          onClick={sendToAgent}
          title={t(
            "将当前渲染后的提示词发送到 Web# Agent 输入框",
            "Send rendered prompt directly to Web# Agent composer",
          )}
        >
          <Send />
          <span>{t("发给 Agent", "Send to Agent")}</span>
        </button>
      </Header>

      <div className={bodyClass}>
        {/* Left Rail */}
        {showLeft && (
          <aside className="pnRail" aria-label={t("提示词库", "Prompt Library")}>
            <div className="pnRailTop">
              <div className="pnSearchWrap">
                <Search />
                <input
                  ref={searchRef}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("搜索标题、标签或正文…", "Search title, tags, content…")}
                  aria-label={t("搜索提示词", "Search prompts")}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="pnMiniIconBtn"
                    onClick={() => setSearchQuery("")}
                    aria-label={t("清空搜索", "Clear search")}
                  >
                    <X />
                  </button>
                ) : (
                  <kbd>Ctrl+K</kbd>
                )}
              </div>
              <div className="pnRailActions">
                <button
                  type="button"
                  className="pnNewBtn"
                  onClick={() => createNewPrompt("single")}
                >
                  <Plus />
                  <span>{t("新建提示词", "New Prompt")}</span>
                </button>
                <select
                  className="pnSortSelect"
                  value={sortMode}
                  aria-label={t("排序方式", "Sort order")}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                >
                  <option value="updated">{t("最近修改", "Recent")}</option>
                  <option value="uses">{t("最常使用", "Most Used")}</option>
                  <option value="starred">{t("收藏优先", "Starred")}</option>
                  <option value="title">{t("按名称", "A–Z")}</option>
                </select>
              </div>
            </div>

            <div className="pnCollections">
              <button
                type="button"
                className={"pnNavRow" + (filterView === "all" ? " active" : "")}
                onClick={() => setFilterView("all")}
              >
                <BookMarked />
                <span className="pnNavName">{t("全部提示词", "All Prompts")}</span>
                <span className="pnNavCount">{lib.items.length}</span>
              </button>
              <button
                type="button"
                className={"pnNavRow" + (filterView === "starred" ? " active" : "")}
                onClick={() => setFilterView("starred")}
              >
                <Star />
                <span className="pnNavName">{t("收藏夹", "Starred")}</span>
                <span className="pnNavCount">
                  {lib.items.filter((x) => x.starred).length}
                </span>
              </button>
              <button
                type="button"
                className={"pnNavRow" + (filterView === "pinned" ? " active" : "")}
                onClick={() => setFilterView("pinned")}
              >
                <Pin />
                <span className="pnNavName">{t("置顶", "Pinned")}</span>
                <span className="pnNavCount">
                  {lib.items.filter((x) => x.pinned).length}
                </span>
              </button>

              <div className="pnSectionLabel">
                <span>{t("分组文件夹", "Collections")}</span>
                <button
                  type="button"
                  className="pnMiniIconBtn"
                  title={t("新建文件夹", "New collection")}
                  onClick={() => setAddingFolder((v) => !v)}
                >
                  <FolderPlus />
                </button>
              </div>

              {addingFolder && (
                <div className="pnFolderAdd">
                  <input
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder={t("文件夹名称", "Collection name")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addCustomFolder();
                      if (e.key === "Escape") setAddingFolder(false);
                    }}
                  />
                  <button type="button" onClick={addCustomFolder}>
                    {t("添加", "Add")}
                  </button>
                </div>
              )}

              {lib.folders.map((f) => {
                const count = lib.items.filter((x) => x.folderId === f.id).length;
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={"pnNavRow" + (filterView === f.id ? " active" : "")}
                    onClick={() => setFilterView(f.id)}
                  >
                    <Folder />
                    <span className="pnNavName">
                      {folderDisplayName(f, lang)}
                    </span>
                    <span className="pnNavCount">{count}</span>
                    {!f.builtin && (
                      <span
                        className="pnNavDel"
                        role="button"
                        tabIndex={0}
                        title={t("删除文件夹", "Delete collection")}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeFolder(f.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.stopPropagation();
                            removeFolder(f.id);
                          }
                        }}
                      >
                        <X size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {allTags.length > 0 && (
              <div className="pnTagFilterBar">
                {allTags.map(([tg, count]) => (
                  <button
                    key={tg}
                    type="button"
                    className={"pnTagChip" + (tagFilter === tg ? " active" : "")}
                    onClick={() => setTagFilter((cur) => (cur === tg ? "" : tg))}
                  >
                    #{tg} <span>{count}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="pnList">
              {filteredItems.length === 0 ? (
                <div className="pnEmptyList">
                  <span>
                    {t("没有匹配的提示词", "No matching prompts")}
                  </span>
                  {(searchQuery || tagFilter || filterView !== "all") && (
                    <button
                      type="button"
                      className="pnBtn"
                      onClick={() => {
                        setSearchQuery("");
                        setTagFilter("");
                        setFilterView("all");
                      }}
                    >
                      {t("清除筛选", "Clear filters")}
                    </button>
                  )}
                </div>
              ) : (
                filteredItems.map((item) => {
                  const vars = extractVariables(item);
                  const toks = estimateTokens(
                    serializePromptBody(item.mode, item.content, item.blocks),
                  );
                  const active = activeItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      className={"pnCard" + (active ? " active" : "")}
                      onClick={() =>
                        updateLibrary((cur) => ({ ...cur, activeId: item.id }), false)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          updateLibrary(
                            (cur) => ({ ...cur, activeId: item.id }),
                            false,
                          );
                        }
                      }}
                    >
                      <div className="pnCardHead">
                        <span className="pnCardTitle">
                          {item.title || t("未命名提示词", "Untitled Prompt")}
                        </span>
                        <span className="pnCardFlags">
                          {item.pinned && <Pin className="pinned" />}
                          {item.starred && <Star className="starred" />}
                        </span>
                      </div>
                      {item.description && (
                        <div className="pnCardDesc">{item.description}</div>
                      )}
                      <div className="pnCardMeta">
                        <span className="pnBadge">
                          {item.mode === "chat"
                            ? t("多角色", "Chat")
                            : t("模板", "Template")}
                        </span>
                        {vars.length > 0 && (
                          <span className="pnBadge var">
                            {vars.length} {t("变量", vars.length === 1 ? "var" : "vars")}
                          </span>
                        )}
                        <span>~{toks} tok</span>
                        <span>· {formatRelativeTime(item.updatedAt, lang)}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Center Editor */}
        <main className="pnEditorPane">
          {!activeItem ? (
            <div className="pnEmptyList" style={{ margin: "auto" }}>
              <BookMarked size={32} opacity={0.4} />
              <div>{t("选择一条提示词或新建开始创作", "Select a prompt or create a new one")}</div>
              <button
                type="button"
                className="pnNewBtn"
                style={{ flex: "none", padding: "0 16px" }}
                onClick={() => createNewPrompt("single")}
              >
                <Plus /> {t("新建提示词", "New Prompt")}
              </button>
            </div>
          ) : (
            <>
              <div className="pnMetaCard">
                <div className="pnTitleRow">
                  <input
                    className="pnTitleInput"
                    value={activeItem.title}
                    onChange={(e) =>
                      updateActive((it) => ({ ...it, title: e.target.value }))
                    }
                    placeholder={t("提示词标题", "Prompt title")}
                    aria-label={t("提示词标题", "Prompt title")}
                  />
                  <button
                    type="button"
                    className={"pnFlagBtn" + (activeItem.starred ? " starred" : "")}
                    title={t("收藏", "Star")}
                    aria-label={t("收藏", "Star")}
                    onClick={() =>
                      updateActive((it) => ({ ...it, starred: !it.starred }))
                    }
                  >
                    <Star
                      fill={activeItem.starred ? "currentColor" : "none"}
                    />
                  </button>
                  <button
                    type="button"
                    className={"pnFlagBtn" + (activeItem.pinned ? " pinned" : "")}
                    title={t("置顶", "Pin")}
                    aria-label={t("置顶", "Pin")}
                    onClick={() =>
                      updateActive((it) => ({ ...it, pinned: !it.pinned }))
                    }
                  >
                    <Pin />
                  </button>
                  <button
                    type="button"
                    className="pnFlagBtn"
                    title={t("复制一份", "Duplicate")}
                    aria-label={t("复制一份", "Duplicate")}
                    onClick={duplicateActive}
                  >
                    <Copy />
                  </button>
                  <button
                    type="button"
                    className="pnFlagBtn"
                    title={t("删除此提示词", "Delete prompt")}
                    aria-label={t("删除此提示词", "Delete prompt")}
                    onClick={() => deletePrompt(activeItem.id)}
                  >
                    <Trash2 />
                  </button>
                </div>

                <input
                  className="pnDescInput"
                  value={activeItem.description}
                  onChange={(e) =>
                    updateActive((it) => ({ ...it, description: e.target.value }))
                  }
                  placeholder={t(
                    "一句话说明适用场景或预期效果…",
                    "Short summary of purpose or expected output…",
                  )}
                />

                <div className="pnMetaRow">
                  <select
                    className="pnMetaSelect"
                    value={activeItem.folderId}
                    aria-label={t("所属分组", "Collection")}
                    onChange={(e) =>
                      updateActive((it) => ({ ...it, folderId: e.target.value }))
                    }
                  >
                    {lib.folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {folderDisplayName(f, lang)}
                      </option>
                    ))}
                  </select>

                  <input
                    className="pnModelInput"
                    value={activeItem.modelHint}
                    onChange={(e) =>
                      updateActive((it) => ({ ...it, modelHint: e.target.value }))
                    }
                    placeholder={t("适用模型 (可选)", "Model hint (optional)")}
                    aria-label={t("适用模型", "Model hint")}
                  />

                  <div className="pnTagsEditor">
                    {activeItem.tags.map((tg) => (
                      <span key={tg} className="pnTagPill">
                        #{tg}
                        <button
                          type="button"
                          aria-label={t(`移除标签 ${tg}`, `Remove tag ${tg}`)}
                          onClick={() =>
                            updateActive((it) => ({
                              ...it,
                              tags: it.tags.filter((x) => x !== tg),
                            }))
                          }
                        >
                          <X />
                        </button>
                      </span>
                    ))}
                    <input
                      className="pnTagInput"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      placeholder={t("+ 标签 (回车)", "+ tag (Enter)")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") {
                          e.preventDefault();
                          addTagFromDraft();
                        }
                      }}
                      onBlur={addTagFromDraft}
                    />
                  </div>
                </div>
              </div>

              <div className="pnToolbar">
                <div className="pnSegGroup" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeItem.mode === "single"}
                    className={
                      "pnSegBtn" + (activeItem.mode === "single" ? " active" : "")
                    }
                    onClick={() => switchMode("single")}
                  >
                    <FileText /> {t("单模板", "Single")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeItem.mode === "chat"}
                    className={
                      "pnSegBtn" + (activeItem.mode === "chat" ? " active" : "")
                    }
                    onClick={() => switchMode("chat")}
                  >
                    <Layers /> {t("多角色块", "Multi-Role")}
                  </button>
                </div>

                <div className="pnToolBtns">
                  <button
                    type="button"
                    className="pnBtn"
                    onClick={() => insertSnippet("{{variable:default}}")}
                    title={t("插入动态变量占位符", "Insert dynamic variable placeholder")}
                  >
                    <Code2 /> {"+ {{var}}"}
                  </button>
                  <button
                    type="button"
                    className="pnBtn"
                    onClick={() => saveSnapshot()}
                    title={t("保存当前版本快照 (Ctrl+S)", "Save version snapshot (Ctrl+S)")}
                  >
                    <Bookmark />
                    {t("存快照", "Snapshot")}
                    {activeItem.versions.length > 0
                      ? ` (v${activeItem.versions[activeItem.versions.length - 1].version})`
                      : ""}
                  </button>
                  <button
                    type="button"
                    className="pnBtn"
                    onClick={() => void copyText("raw", rawBodyText, false)}
                  >
                    {copiedKey === "raw" ? <Check /> : <Copy />}
                    {t("复制模板", "Copy Raw")}
                  </button>
                  <button
                    type="button"
                    className="pnBtn accent"
                    onClick={() => void copyText("rendered", renderedText, true)}
                  >
                    {copiedKey === "rendered" ? <Check /> : <Sparkles />}
                    {t("复制成品", "Copy Rendered")}
                  </button>
                </div>
              </div>

              {detectedVars.length > 0 && (
                <div className="pnVarRibbon">
                  <span>{t("检测到变量：", "Variables:")}</span>
                  {detectedVars.map((v) => (
                    <button
                      key={v.name}
                      type="button"
                      className="pnVarPill"
                      title={t(
                        "点击跳到右侧调试栏填写该变量",
                        "Click to edit variable in Playground",
                      )}
                      onClick={() => {
                        setShowRight(true);
                        setInspectorTab("playground");
                        requestAnimationFrame(() =>
                          varInputRefs.current[v.name]?.focus(),
                        );
                      }}
                    >
                      {"{{"}
                      {v.name}
                      {v.defaultValue ? `:${v.defaultValue}` : ""}
                      {"}}"}
                    </button>
                  ))}
                </div>
              )}

              <div className="pnEditorScroll">
                {activeItem.mode === "single" ? (
                  <textarea
                    ref={singleEditorRef}
                    className="pnSingleEditor"
                    value={activeItem.content}
                    onChange={(e) =>
                      updateActive((it) => ({ ...it, content: e.target.value }))
                    }
                    placeholder={t(
                      "在这里编写提示词，使用 {{变量名}} 或 {{变量名:默认值}} 定义可复用插槽…",
                      "Write your prompt here. Use {{variable}} or {{variable:default}} for reusable slots…",
                    )}
                    spellCheck={false}
                  />
                ) : (
                  <>
                    {activeItem.blocks.map((block, idx) => (
                      <div
                        key={block.id}
                        className={
                          "pnBlockCard" + (block.enabled ? "" : " disabled")
                        }
                      >
                        <div className="pnBlockHead">
                          <span className={`pnRoleDot ${block.role}`} />
                          <select
                            className="pnBlockRole"
                            value={block.role}
                            aria-label={t("消息角色", "Block role")}
                            onChange={(e) =>
                              updateActive((it) => ({
                                ...it,
                                blocks: it.blocks.map((b) =>
                                  b.id === block.id
                                    ? { ...b, role: e.target.value as PromptRole }
                                    : b,
                                ),
                              }))
                            }
                          >
                            <option value="system">system</option>
                            <option value="user">user</option>
                            <option value="assistant">assistant</option>
                          </select>
                          <input
                            className="pnBlockLabel"
                            value={block.label}
                            placeholder={t("块备注（可选）", "Block note (optional)")}
                            onChange={(e) =>
                              updateActive((it) => ({
                                ...it,
                                blocks: it.blocks.map((b) =>
                                  b.id === block.id
                                    ? { ...b, label: e.target.value }
                                    : b,
                                ),
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="pnMiniIconBtn"
                            title={
                              block.enabled
                                ? t("暂时禁用此块", "Disable block")
                                : t("启用此块", "Enable block")
                            }
                            onClick={() =>
                              updateActive((it) => ({
                                ...it,
                                blocks: it.blocks.map((b) =>
                                  b.id === block.id
                                    ? { ...b, enabled: !b.enabled }
                                    : b,
                                ),
                              }))
                            }
                          >
                            {block.enabled ? <Eye /> : <EyeOff />}
                          </button>
                          <button
                            type="button"
                            className="pnMiniIconBtn"
                            disabled={idx === 0}
                            title={t("上移", "Move up")}
                            onClick={() =>
                              updateActive((it) => {
                                const arr = [...it.blocks];
                                [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                                return { ...it, blocks: arr };
                              })
                            }
                          >
                            <ArrowUp />
                          </button>
                          <button
                            type="button"
                            className="pnMiniIconBtn"
                            disabled={idx === activeItem.blocks.length - 1}
                            title={t("下移", "Move down")}
                            onClick={() =>
                              updateActive((it) => {
                                const arr = [...it.blocks];
                                [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
                                return { ...it, blocks: arr };
                              })
                            }
                          >
                            <ArrowDown />
                          </button>
                          <button
                            type="button"
                            className="pnMiniIconBtn"
                            title={t("删除块", "Delete block")}
                            onClick={() =>
                              updateActive((it) => ({
                                ...it,
                                blocks: it.blocks.filter((b) => b.id !== block.id),
                              }))
                            }
                          >
                            <Trash2 />
                          </button>
                        </div>
                        <textarea
                          className="pnBlockTextarea"
                          value={block.content}
                          spellCheck={false}
                          placeholder={t(
                            "输入该角色的消息内容，支持 {{变量:默认值}}…",
                            "Enter message content for this role. Supports {{var:default}}…",
                          )}
                          onChange={(e) =>
                            updateActive((it) => ({
                              ...it,
                              blocks: it.blocks.map((b) =>
                                b.id === block.id
                                  ? { ...b, content: e.target.value }
                                  : b,
                              ),
                            }))
                          }
                        />
                      </div>
                    ))}
                    <div className="pnAddBlockBar">
                      {(["system", "user", "assistant"] as PromptRole[]).map(
                        (role) => (
                          <button
                            key={role}
                            type="button"
                            className="pnBtn"
                            onClick={() =>
                              updateActive((it) => ({
                                ...it,
                                blocks: [
                                  ...it.blocks,
                                  {
                                    id: uid(),
                                    role,
                                    label: "",
                                    content: "",
                                    enabled: true,
                                  },
                                ],
                              }))
                            }
                          >
                            <Plus /> {role}
                          </button>
                        ),
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="pnFooter">
                <div className="pnFooterGroup">
                  <span>
                    {t("字符", "Chars")}: {rawBodyText.length}
                  </span>
                  <span>
                    {t("模板估算", "Template")}: ~{rawTokens} tok
                  </span>
                  <span>
                    {t("渲染估算", "Rendered")}: ~{renderedTokens} tok
                  </span>
                  <span>
                    {t("变量", "Vars")}: {detectedVars.length}
                  </span>
                </div>
                <div className="pnFooterGroup">
                  <span>
                    {t(`已使用 ${activeItem.uses} 次`, `Used ${activeItem.uses}×`)}
                  </span>
                  {syncPath && (
                    <span title={syncPath}>
                      {t("本地同步", "Synced")}: {syncPath.split(/[\\/]/).pop()}
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </main>

        {/* Right Workbench Inspector */}
        {showRight && activeItem && (
          <aside
            className="pnInspector"
            aria-label={t("提示词工作台", "Prompt Workbench")}
          >
            <div className="pnTabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "playground"}
                className={
                  "pnTab" + (inspectorTab === "playground" ? " active" : "")
                }
                onClick={() => setInspectorTab("playground")}
              >
                <Sliders /> {t("变量调试", "Playground")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "versions"}
                className={
                  "pnTab" + (inspectorTab === "versions" ? " active" : "")
                }
                onClick={() => setInspectorTab("versions")}
              >
                <GitCompare /> {t("版本对比", "Versions")}
                {activeItem.versions.length > 0 && (
                  <span>({activeItem.versions.length})</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "patterns"}
                className={
                  "pnTab" + (inspectorTab === "patterns" ? " active" : "")
                }
                onClick={() => setInspectorTab("patterns")}
              >
                <Wand2 /> {t("技巧与笔记", "Patterns")}
              </button>
            </div>

            <div className="pnInspectorBody">
              {inspectorTab === "playground" && (
                <>
                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>
                        {t("变量填充", "Variable Inputs")} ({detectedVars.length})
                      </h3>
                      {detectedVars.length > 0 && (
                        <div className="line" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className="pnBtn"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() => setShowPresetInput((v) => !v)}
                          >
                            <Plus /> {t("存预设", "Save Preset")}
                          </button>
                          <button
                            type="button"
                            className="pnBtn"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() =>
                              updateActive((it) => ({ ...it, varValues: {} }))
                            }
                          >
                            {t("重置", "Reset")}
                          </button>
                        </div>
                      )}
                    </div>

                    {showPresetInput && (
                      <div className="pnFolderAdd">
                        <input
                          autoFocus
                          value={presetNameDraft}
                          onChange={(e) => setPresetNameDraft(e.target.value)}
                          placeholder={t("输入预设名称…", "Preset name…")}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") savePreset();
                            if (e.key === "Escape") setShowPresetInput(false);
                          }}
                        />
                        <button type="button" onClick={savePreset}>
                          {t("保存", "Save")}
                        </button>
                      </div>
                    )}

                    {activeItem.presets.length > 0 && (
                      <div className="pnPresetRow">
                        {activeItem.presets.map((pr) => (
                          <span key={pr.id} className="pnPresetPill">
                            <span
                              onClick={() =>
                                updateActive((it) => ({
                                  ...it,
                                  varValues: { ...pr.values },
                                }))
                              }
                            >
                              {pr.name}
                            </span>
                            <span
                              className="pnPresetX"
                              onClick={() =>
                                updateActive((it) => ({
                                  ...it,
                                  presets: it.presets.filter(
                                    (x) => x.id !== pr.id,
                                  ),
                                }))
                              }
                            >
                              <X size={11} />
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {detectedVars.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--p-muted)" }}>
                        {t(
                          "在正文中使用 {{变量名}} 或 {{变量名:默认值}}，这里会自动生成表单并实时预览替换结果。",
                          "Use {{var}} or {{var:default}} in the editor to generate live inputs here.",
                        )}
                      </div>
                    ) : (
                      detectedVars.map((v) => {
                        const val = activeItem.varValues[v.name] ?? "";
                        const isMulti =
                          multilineVars[v.name] ||
                          val.includes("\n") ||
                          val.length > 56;
                        return (
                          <div key={v.name} className="pnVarField">
                            <label>
                              <span>{v.name}</span>
                              <button
                                type="button"
                                className="pnMiniIconBtn"
                                style={{ width: "auto", padding: "0 4px", fontSize: 10.5 }}
                                onClick={() =>
                                  setMultilineVars((m) => ({
                                    ...m,
                                    [v.name]: !isMulti,
                                  }))
                                }
                              >
                                {isMulti
                                  ? t("单行", "1-line")
                                  : t("多行", "Multi")}
                              </button>
                            </label>
                            {isMulti ? (
                              <textarea
                                ref={(el) => {
                                  varInputRefs.current[v.name] = el;
                                }}
                                rows={3}
                                value={val}
                                placeholder={
                                  v.defaultValue
                                    ? `${t("默认", "Default")}: ${v.defaultValue}`
                                    : `{{${v.name}}}`
                                }
                                onChange={(e) =>
                                  updateActive(
                                    (it) => ({
                                      ...it,
                                      varValues: {
                                        ...it.varValues,
                                        [v.name]: e.target.value,
                                      },
                                    }),
                                    false,
                                  )
                                }
                              />
                            ) : (
                              <input
                                ref={(el) => {
                                  varInputRefs.current[v.name] = el;
                                }}
                                value={val}
                                placeholder={
                                  v.defaultValue
                                    ? `${t("默认", "Default")}: ${v.defaultValue}`
                                    : `{{${v.name}}}`
                                }
                                onChange={(e) =>
                                  updateActive(
                                    (it) => ({
                                      ...it,
                                      varValues: {
                                        ...it.varValues,
                                        [v.name]: e.target.value,
                                      },
                                    }),
                                    false,
                                  )
                                }
                              />
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>
                        {t("实时渲染结果", "Rendered Output")} (~{renderedTokens} tok)
                      </h3>
                    </div>

                    <div className="pnPreviewBox" data-testid="prompt-preview">
                      {activeItem.mode === "single" ? (
                        renderedText || t("（空）", "(Empty)")
                      ) : (
                        activeItem.blocks
                          .filter((b) => b.enabled)
                          .map((b) => (
                            <div key={b.id} className="pnPreviewBlock">
                              <div className="pnPreviewRoleTag">{b.role}</div>
                              <div>
                                {renderTemplate(b.content, activeItem.varValues)}
                              </div>
                            </div>
                          ))
                      )}
                    </div>

                    <div className="pnPreviewActions">
                      <button
                        type="button"
                        className="pnBtn accent"
                        onClick={() => void copyText("preview", renderedText, true)}
                      >
                        {copiedKey === "preview" ? <Check /> : <Copy />}
                        {t("复制成品", "Copy Rendered")}
                      </button>
                      <button
                        type="button"
                        className="pnBtn"
                        onClick={() =>
                          void copyText(
                            "json",
                            JSON.stringify(
                              { messages: renderOpenAIMessages(activeItem) },
                              null,
                              2,
                            ),
                            true,
                          )
                        }
                      >
                        {copiedKey === "json" ? <Check /> : <FileJson />}
                        {t("复制 API JSON", "Copy API JSON")}
                      </button>
                      <button
                        type="button"
                        className="pnBtn"
                        onClick={sendToAgent}
                      >
                        <Send /> {t("发给 Agent", "Send to Agent")}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {inspectorTab === "versions" && (
                <>
                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>{t("保存新快照", "Save Snapshot")}</h3>
                    </div>
                    <div className="pnFolderAdd" style={{ padding: 0 }}>
                      <input
                        value={snapshotNote}
                        onChange={(e) => setSnapshotNote(e.target.value)}
                        placeholder={t(
                          "变更说明（如：收敛输出格式）…",
                          "Version note (e.g. tightened output rules)…",
                        )}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveSnapshot();
                        }}
                      />
                      <button type="button" onClick={() => saveSnapshot()}>
                        {t("保存", "Save")}
                      </button>
                    </div>
                  </div>

                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>
                        {t("历史版本", "Snapshots")} ({activeItem.versions.length})
                      </h3>
                    </div>
                    {activeItem.versions.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--p-muted)" }}>
                        {t(
                          "尚无版本快照。按 Ctrl+S 或点击上方按钮记录里程碑，随时对比 Diff 并一键回滚。",
                          "No snapshots yet. Press Ctrl+S or save above to track iterations and view line diffs.",
                        )}
                      </div>
                    ) : (
                      [...activeItem.versions].reverse().map((v) => (
                        <div
                          key={v.id}
                          className={
                            "pnVersionCard" +
                            (compareVersionId === v.id ? " active" : "")
                          }
                          onClick={() => setCompareVersionId(v.id)}
                        >
                          <div className="pnVersionHead">
                            <strong>v{v.version}</strong>
                            <span className="pnVersionTime">
                              {formatRelativeTime(v.createdAt, lang)}
                            </span>
                          </div>
                          <div className="pnVersionNote">{v.note}</div>
                          <div className="line" style={{ gap: 6, marginTop: 2 }}>
                            <button
                              type="button"
                              className="pnBtn"
                              style={{ height: 22, fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                restoreVersion(v);
                              }}
                            >
                              <HistoryIcon /> {t("恢复此版", "Restore")}
                            </button>
                            <button
                              type="button"
                              className="pnBtn danger"
                              style={{ height: 22, fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateActive((it) => ({
                                  ...it,
                                  versions: it.versions.filter(
                                    (x) => x.id !== v.id,
                                  ),
                                }));
                              }}
                            >
                              <Trash2 />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {activeDiff && (
                    <div className="pnPanelSection">
                      <div className="pnDiffBox">
                        <div className="pnDiffHead">
                          <span>
                            v{activeDiff.version.version} → {t("当前草稿", "Current")}
                          </span>
                          <span>
                            <span style={{ color: "var(--p-add-fg)" }}>
                              +{activeDiff.diff.added}
                            </span>{" "}
                            <span style={{ color: "var(--p-del-fg)" }}>
                              -{activeDiff.diff.removed}
                            </span>
                          </span>
                        </div>
                        <div className="pnDiffLines">
                          {activeDiff.diff.added === 0 &&
                          activeDiff.diff.removed === 0 ? (
                            <div
                              className="pnDiffLine"
                              style={{ color: "var(--p-muted)" }}
                            >
                              {t("与当前内容完全一致", "Identical to current draft")}
                            </div>
                          ) : (
                            activeDiff.diff.patch.split("\n").map((line, i) => {
                              const cls = line.startsWith("+")
                                ? "add"
                                : line.startsWith("-")
                                  ? "del"
                                  : line.startsWith("@@")
                                    ? "hunk"
                                    : "";
                              return (
                                <div key={i} className={`pnDiffLine ${cls}`}>
                                  {line || " "}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {inspectorTab === "patterns" && (
                <>
                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>{t("一键插入提示词技巧", "Prompt Engineering Snippets")}</h3>
                    </div>
                    {PROMPT_PATTERNS.map((pat) => (
                      <div key={pat.id} className="pnPatternCard">
                        <div className="pnPatternTop">
                          <strong>
                            {lang === "zh" ? pat.titleZh : pat.titleEn}
                          </strong>
                          <button
                            type="button"
                            className="pnBtn"
                            style={{ height: 22, fontSize: 11 }}
                            onClick={() => insertSnippet(pat.snippet)}
                          >
                            <Plus /> {t("插入", "Insert")}
                          </button>
                        </div>
                        <p>{lang === "zh" ? pat.descZh : pat.descEn}</p>
                      </div>
                    ))}
                  </div>

                  <div className="pnPanelSection">
                    <div className="pnPanelHeader">
                      <h3>{t("评测笔记与调优记录", "Evaluation Notes")}</h3>
                    </div>
                    <textarea
                      className="pnNotesArea"
                      value={activeItem.notes}
                      onChange={(e) =>
                        updateActive((it) => ({ ...it, notes: e.target.value }))
                      }
                      placeholder={t(
                        "记录哪些模型效果最好、推荐温度、常见翻车点或迭代心得…",
                        "Record which models worked best, ideal temperature, failure cases, or tuning insights…",
                      )}
                    />
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

mount("prompts", PromptNotebook);
