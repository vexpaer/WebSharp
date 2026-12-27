export type UiStyle = "m3e" | "minimal" | "glass";
export type ThemeMode = "normal" | "light" | "dark";
export type SeedColor = "indigo" | "emerald" | "amber" | "rose";

export type UiAppearance = {
  style: UiStyle;
  theme: ThemeMode;
  seed: SeedColor;
  customAccent: string;
  popupOpacity: number;
  lang: "zh" | "en";
};

export type DecorConfig = {
  text: string;
  sig: string;
  align: "left" | "center" | "right";
  size: "sm" | "md" | "lg";
  textTone: "auto" | "light" | "dark";
  bgImage: string;
};

export type PopupModuleType =
  | "status"
  | "sandbox"
  | "permissions"
  | "detail"
  | "processes"
  | "workspace"
  | "resources"
  | "rules"
  | "killswitch"
  | "custom_api"
  | "decor";

export type PopupGridItem = {
  id: string;
  type: PopupModuleType;
  x: number;
  y: number;
  w: number;
  h: number;
  display: "simple" | "detailed";
  color: string; // "auto" | preset name | "#RRGGBB"
  decor?: DecorConfig;
};

export type PopupLayoutConfig = {
  width: number;
  height: number;
  cols: number;
  aspect: number;
  activePreset: string;
  decorSeq: number;
  items: PopupGridItem[];
};

export type CustomEndpoint = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
};

export type { AuditEntry, AuditSource } from "./audit";

export type UpdateCheckState = {
  checkedAt: number;
  latestVersion: string;
  releaseUrl: string;
  error?: string;
};

export const REPO_RELEASES_URL =
  "https://github.com/vexpaer/WebSharp/releases/latest";

export const BG_PRESETS = [
  {
    id: "aurora",
    url:
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1E1848"/><stop offset="55%" stop-color="#4B36A8"/><stop offset="100%" stop-color="#0E5F5C"/></linearGradient><radialGradient id="r" cx="80%" cy="20%" r="55%"><stop offset="0%" stop-color="#C6BFFF" stop-opacity="0.72"/><stop offset="100%" stop-color="#C6BFFF" stop-opacity="0"/></radialGradient></defs><rect width="400" height="260" fill="url(#g)"/><rect width="400" height="260" fill="url(#r)"/><circle cx="80" cy="220" r="110" fill="#7AE8B0" fill-opacity="0.22"/></svg>`,
      ),
  },
  {
    id: "sunset",
    url:
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3E1938"/><stop offset="52%" stop-color="#A83862"/><stop offset="100%" stop-color="#E6864C"/></linearGradient></defs><rect width="400" height="260" fill="url(#g)"/><circle cx="315" cy="70" r="88" fill="#FFE0B5" fill-opacity="0.30"/><path d="M0 190 Q120 140 230 185 T400 165 L400 260 L0 260 Z" fill="#1A0E22" fill-opacity="0.38"/></svg>`,
      ),
  },
  {
    id: "forest",
    url:
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0E2822"/><stop offset="60%" stop-color="#1A5C46"/><stop offset="100%" stop-color="#48A87E"/></linearGradient></defs><rect width="400" height="260" fill="url(#g)"/><circle cx="330" cy="210" r="120" fill="#AEEAC8" fill-opacity="0.22"/><path d="M0 170 Q150 120 280 175 T400 150 L400 260 L0 260 Z" fill="#0B1E18" fill-opacity="0.42"/></svg>`,
      ),
  },
  {
    id: "ocean",
    url:
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0F1F3A"/><stop offset="55%" stop-color="#1E4D8C"/><stop offset="100%" stop-color="#38A3C7"/></linearGradient></defs><rect width="400" height="260" fill="url(#g)"/><circle cx="95" cy="50" r="95" fill="#90D5FF" fill-opacity="0.26"/><path d="M0 185 Q110 155 215 190 T400 170 L400 260 L0 260 Z" fill="#0A1629" fill-opacity="0.35"/></svg>`,
      ),
  },
] as const;

export const TILE_COLORS = [
  {
    id: "auto",
    en: "Default",
    zh: "默认",
    swatch: "linear-gradient(135deg,#EAE6FF 50%,#D5F3E2 50%)",
  },
  { id: "violet", en: "Violet", zh: "靛紫", swatch: "#7C6CE6" },
  { id: "emerald", en: "Emerald", zh: "翡翠", swatch: "#1B9C68" },
  { id: "sky", en: "Sky", zh: "天蓝", swatch: "#2788D9" },
  { id: "rose", en: "Rose", zh: "樱粉", swatch: "#D64984" },
  { id: "peach", en: "Peach", zh: "暖橘", swatch: "#DF7535" },
  { id: "neutral", en: "Neutral", zh: "纯净", swatch: "#9492A8" },
] as const;

export const SEEDS: { id: SeedColor; color: string; en: string; zh: string }[] =
  [
    { id: "indigo", color: "#5648D8", en: "Indigo", zh: "靛紫" },
    { id: "emerald", color: "#0D7A56", en: "Emerald", zh: "翡翠" },
    { id: "amber", color: "#B84D14", en: "Amber", zh: "暖橘" },
    { id: "rose", color: "#AD2E64", en: "Rose", zh: "莓红" },
  ];

export const POPUP_PRESETS: Record<
  string,
  {
    en: string;
    zh: string;
    width: number;
    height: number;
    cols: number;
    aspect: number;
    items: PopupGridItem[];
  }
> = {
  default: {
    en: "Default",
    zh: "默认",
    width: 504,
    height: 404,
    cols: 5,
    aspect: 1.48,
    items: [
      {
        id: "status",
        type: "status",
        x: 0,
        y: 0,
        w: 3,
        h: 5,
        display: "detailed",
        color: "auto",
      },
      {
        id: "permissions",
        type: "permissions",
        x: 3,
        y: 0,
        w: 2,
        h: 3,
        display: "simple",
        color: "auto",
      },
      {
        id: "detail",
        type: "detail",
        x: 3,
        y: 3,
        w: 2,
        h: 2,
        display: "detailed",
        color: "auto",
      },
    ],
  },
  classic5: {
    en: "Full 5-Tile",
    zh: "五块完整",
    width: 512,
    height: 590,
    cols: 5,
    aspect: 1.8,
    items: [
      {
        id: "status",
        type: "status",
        x: 0,
        y: 0,
        w: 2,
        h: 7,
        display: "detailed",
        color: "auto",
      },
      {
        id: "sandbox",
        type: "sandbox",
        x: 2,
        y: 0,
        w: 3,
        h: 2,
        display: "detailed",
        color: "auto",
      },
      {
        id: "permissions",
        type: "permissions",
        x: 2,
        y: 2,
        w: 3,
        h: 5,
        display: "detailed",
        color: "auto",
      },
      {
        id: "detail",
        type: "detail",
        x: 0,
        y: 7,
        w: 2,
        h: 2,
        display: "detailed",
        color: "auto",
      },
      {
        id: "processes",
        type: "processes",
        x: 2,
        y: 7,
        w: 3,
        h: 2,
        display: "detailed",
        color: "auto",
      },
    ],
  },
  aesthetic: {
    en: "Aesthetic",
    zh: "装饰桌搭",
    width: 512,
    height: 516,
    cols: 6,
    aspect: 1.12,
    items: [
      {
        id: "status",
        type: "status",
        x: 0,
        y: 0,
        w: 3,
        h: 4,
        display: "detailed",
        color: "auto",
      },
      {
        id: "decor_1",
        type: "decor",
        x: 3,
        y: 0,
        w: 3,
        h: 2,
        display: "detailed",
        color: "auto",
        decor: {
          text: "Keep it calm,\nkeep it sharp.",
          sig: "— Web#",
          align: "left",
          size: "md",
          textTone: "light",
          bgImage: BG_PRESETS[0].url,
        },
      },
      {
        id: "permissions",
        type: "permissions",
        x: 3,
        y: 2,
        w: 2,
        h: 2,
        display: "simple",
        color: "violet",
      },
      {
        id: "killswitch",
        type: "killswitch",
        x: 5,
        y: 2,
        w: 1,
        h: 2,
        display: "detailed",
        color: "auto",
      },
      {
        id: "sandbox",
        type: "sandbox",
        x: 0,
        y: 4,
        w: 3,
        h: 2,
        display: "detailed",
        color: "auto",
      },
      {
        id: "processes",
        type: "processes",
        x: 3,
        y: 4,
        w: 2,
        h: 2,
        display: "simple",
        color: "sky",
      },
      {
        id: "detail",
        type: "detail",
        x: 5,
        y: 4,
        w: 1,
        h: 2,
        display: "detailed",
        color: "auto",
      },
    ],
  },
};

export function defaultAppearance(): UiAppearance {
  return {
    style: "m3e",
    theme: "normal",
    seed: "indigo",
    customAccent: "",
    popupOpacity: 96,
    lang: navigator.language.startsWith("zh") ? "zh" : "en",
  };
}

export function defaultPopupLayout(): PopupLayoutConfig {
  const p = POPUP_PRESETS.default;
  return {
    width: p.width,
    height: p.height,
    cols: p.cols,
    aspect: p.aspect,
    activePreset: "default",
    decorSeq: 2,
    items: structuredClone(p.items),
  };
}

export function contrastFg(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!m) return "#FFFFFF";
  const r = parseInt(m[1], 16),
    g = parseInt(m[2], 16),
    b = parseInt(m[3], 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 152 ? "#1A1A24" : "#F6F5FC";
}

export function hexToHsl(hex: string): [number, number, number] {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!m) return [245, 65, 56];
  const r = parseInt(m[1], 16) / 255,
    g = parseInt(m[2], 16) / 255,
    b = parseInt(m[3], 16) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    l = (max + min) / 2;
  let h = 0,
    s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

export function resolveDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-color-scheme: dark)").matches
  );
}

export function customAccentVars(
  hex: string,
  dark: boolean,
): Record<string, string> {
  if (!hex || !hex.startsWith("#")) return {};
  const [h, s] = hexToHsl(hex);
  const sat = Math.max(48, Math.min(88, s));
  if (dark) {
    return {
      "--primary": hex,
      "--primary-hover": hex,
      "--on-primary": contrastFg(hex),
      "--gw-orb1": `hsl(${h} ${sat}% 48%)`,
      "--gw-orb2": `hsl(${(h + 42) % 360} ${sat}% 44%)`,
      "--gw-orb3": `hsl(${(h + 315) % 360} ${Math.max(40, sat - 8)}% 40%)`,
      "--gw-orb4": `hsl(${(h + 20) % 360} ${sat}% 36%)`,
      "--gw-base-a": `hsl(${h} 36% 7%)`,
      "--gw-base-b": `hsl(${(h + 24) % 360} 34% 9%)`,
      "--gw-base-c": `hsl(${(h + 335) % 360} 36% 8%)`,
    };
  }
  return {
    "--primary": hex,
    "--primary-hover": hex,
    "--on-primary": contrastFg(hex),
    "--gw-orb1": `hsl(${h} ${sat}% 64%)`,
    "--gw-orb2": `hsl(${(h + 42) % 360} ${sat}% 68%)`,
    "--gw-orb3": `hsl(${(h + 315) % 360} ${Math.max(44, sat - 6)}% 66%)`,
    "--gw-orb4": `hsl(${(h + 20) % 360} ${sat}% 74%)`,
    "--gw-base-a": `hsl(${h} 58% 91%)`,
    "--gw-base-b": `hsl(${(h + 26) % 360} 52% 92%)`,
    "--gw-base-c": `hsl(${(h + 334) % 360} 54% 91%)`,
  };
}

/** Compare dotted semver strings (e.g. "0.1.6" vs "0.1.5"). Returns >0 if a > b. */
export function compareSemver(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function parseReleaseTagFromUrl(url: string): string {
  const m = /\/releases\/tag\/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(url);
  return m ? m[1] : "";
}

export async function fetchLatestRelease(): Promise<UpdateCheckState> {
  const now = Date.now();
  try {
    const res = await fetch(REPO_RELEASES_URL, {
      method: "HEAD",
      redirect: "follow",
      cache: "no-store",
    });
    const parsed = parseReleaseTagFromUrl(res.url);
    if (parsed) {
      return { checkedAt: now, latestVersion: parsed, releaseUrl: res.url };
    }
  } catch {
    // Fallback to GitHub REST API
  }
  try {
    const res = await fetch(
      "https://api.github.com/repos/vexpaer/WebSharp/releases/latest",
      { cache: "no-store" },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
      };
      const tag = (json.tag_name ?? "").replace(/^v/i, "");
      if (tag) {
        return {
          checkedAt: now,
          latestVersion: tag,
          releaseUrl: json.html_url || REPO_RELEASES_URL,
        };
      }
    }
  } catch {
    // Offline or blocked
  }
  return {
    checkedAt: now,
    latestVersion: "",
    releaseUrl: REPO_RELEASES_URL,
    error: "UNREACHABLE",
  };
}

export function channelLabel(ch: string, lang: "zh" | "en"): string {
  const zh = lang === "zh";
  if (ch === "pty") return zh ? "终端记录" : "Terminal";
  if (ch === "stdout") return zh ? "程序输出" : "Output";
  if (ch === "stderr") return zh ? "诊断信息" : "Diagnostics";
  return ch;
}

export function channelHint(ch: string, lang: "zh" | "en") {
  const zh = lang === "zh";
  if (ch === "pty") return zh ? "PTY 记录交互终端中显示的内容，普通输出和诊断信息会混在一起。" : "PTY shows the interactive terminal, including both output and diagnostics.";
  if (ch === "stdout") return zh ? "stdout 是程序的标准输出，通常包含命令结果或程序打印的内容。" : "Standard output (stdout) usually contains results or text printed by the program.";
  return zh ? "stderr 是程序的诊断通道，也可能包含进度和警告。判断程序是否失败可查看退出码。" : "Standard error (stderr) may contain progress, warnings or errors. Check the exit code for failure.";
}

export function popupOpacity(value: number) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 96;
}
