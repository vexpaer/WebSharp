import { useEffect, useRef, useState } from "react";
import {
  LayoutGrid,
  Settings,
  Shield,
  Terminal,
  Folder,
  Cpu,
  CheckSquare,
  Power,
  Sparkles,
  PenLine,
  ArrowUpRight,
  Maximize2,
  Minimize2,
  Plus,
  X,
  Image as ImageIcon,
  MoveDiagonal2,
} from "lucide-react";
import { displaySite } from "./site";
import { categories, categoryName, groups, type Translate } from "./categories";
import {
  LocalAccessControl,
  localAccessLabel,
  resolveLocalAccessView,
} from "./components/local-access";
import { sandboxTileInteractionMode } from "./local-access-model";
import {
  running,
  siteLabel,
  SlashModePill,
  type Status,
} from "./permissions";
import {
  BG_PRESETS,
  POPUP_PRESETS,
  TILE_COLORS,
  contrastFg,
  defaultPopupLayout,
  type CustomEndpoint,
  type PopupGridItem,
  type PopupLayoutConfig,
  type PopupModuleType,
  type UiStyle,
} from "./theme";
import { ArcGauge, BrandMark, GlassWallpaper, M3StatusBadge } from "./visuals";

type ModuleMeta = {
  en: string;
  zh: string;
  supportsSimple: boolean;
  singleBtn: boolean;
  multi?: boolean;
  minW: number;
  minH: number;
  defW: number;
  defH: number;
  simpleW?: number;
  simpleH?: number;
};

const MODULES: Record<PopupModuleType, ModuleMeta> = {
  status: {
    en: "Status",
    zh: "运行状态",
    supportsSimple: false,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 5,
  },
  sandbox: {
    en: "Local Access",
    zh: "运行环境",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  permissions: {
    en: "Permissions",
    zh: "权限管控",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 5,
    simpleW: 2,
    simpleH: 3,
  },
  detail: {
    en: "Open Dashboard",
    zh: "打开详细页面",
    supportsSimple: false,
    singleBtn: true,
    minW: 1,
    minH: 1,
    defW: 2,
    defH: 2,
  },
  processes: {
    en: "Processes",
    zh: "进程监控",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  workspace: {
    en: "Directories",
    zh: "工作目录",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  resources: {
    en: "Resources",
    zh: "本机资源",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  rules: {
    en: "Rules",
    zh: "已记规则",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  killswitch: {
    en: "Emergency Stop",
    zh: "安全急停",
    supportsSimple: false,
    singleBtn: true,
    minW: 1,
    minH: 1,
    defW: 1,
    defH: 2,
  },
  custom_api: {
    en: "Custom API",
    zh: "自定义接口",
    supportsSimple: true,
    singleBtn: false,
    minW: 1,
    minH: 1,
    defW: 3,
    defH: 2,
    simpleW: 2,
    simpleH: 2,
  },
  decor: {
    en: "Custom Card",
    zh: "自定义模块",
    supportsSimple: false,
    singleBtn: false,
    multi: true,
    minW: 1,
    minH: 1,
    defW: 2,
    defH: 2,
  },
};

const MODULE_TYPES = Object.keys(MODULES) as PopupModuleType[];
const GAP = 8;

function ModIcon({ type, size = 18 }: { type: PopupModuleType; size?: number }) {
  const p = { size, strokeWidth: 2 };
  if (type === "status") return <Sparkles {...p} />;
  if (type === "sandbox" || type === "permissions") return <Shield {...p} />;
  if (type === "detail") return <LayoutGrid {...p} />;
  if (type === "processes") return <Terminal {...p} />;
  if (type === "workspace") return <Folder {...p} />;
  if (type === "resources") return <Cpu {...p} />;
  if (type === "rules") return <CheckSquare {...p} />;
  if (type === "killswitch") return <Power {...p} />;
  if (type === "decor") return <PenLine {...p} />;
  return <Sparkles {...p} />;
}

function overlaps(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function resolveCollisions(
  items: PopupGridItem[],
  cols: number,
  primaryId: string | null,
): PopupGridItem[] {
  const next = items.map((it) => {
    const w = Math.max(1, Math.min(it.w, cols));
    const h = Math.max(1, Math.min(it.h, 12));
    const x = Math.max(0, Math.min(it.x, cols - w));
    const y = Math.max(0, it.y);
    return { ...it, x, y, w, h };
  });
  const primary = primaryId ? next.find((x) => x.id === primaryId) : null;
  const settled: PopupGridItem[] = primary ? [primary] : [];
  const others = next
    .filter((x) => x !== primary)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  for (const item of others) {
    let guard = 0;
    while (guard++ < 60) {
      const hit = settled.find((s) => overlaps(item, s));
      if (!hit) break;
      item.y = hit.y + hit.h;
    }
    settled.push(item);
  }
  return next;
}

function computeMergedEmptySlots(
  items: PopupGridItem[],
  cols: number,
  rows: number,
) {
  const grid = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
  for (const it of items) {
    for (let dy = 0; dy < it.h; dy++) {
      for (let dx = 0; dx < it.w; dx++) {
        if (it.y + dy < rows && it.x + dx < cols) grid[it.y + dy][it.x + dx] = true;
      }
    }
  }
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (grid[y][x]) continue;
      let w = 0;
      while (x + w < cols && !grid[y][x + w]) w++;
      let h = 1;
      outer: while (y + h < rows) {
        for (let dx = 0; dx < w; dx++) if (grid[y + h][x + dx]) break outer;
        h++;
      }
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) grid[y + dy][x + dx] = true;
      }
      rects.push({ x, y, w, h });
    }
  }
  return rects;
}

type Rect = { left: number; top: number; width: number; height: number };

function usesSimpleLayout(item: PopupGridItem, r: Rect, isExpanded: boolean) {
  if (isExpanded) return false;
  if (item.type === "sandbox") {
    return sandboxTileInteractionMode(item, r, false) === "expand-button";
  }
  const meta = MODULES[item.type];
  if (!meta.supportsSimple) return false;
  if (item.display === "simple") return true;
  if (item.type === "permissions") return r.width < 170 || r.height < 86;
  if (item.type === "resources") return r.width < 190 || r.height < 86;
  if (item.type === "workspace") return r.width < 155 || r.height < 80;
  return r.width < 145 || r.height < 80;
}

function isWholeEdgeTile(item: PopupGridItem, r: Rect) {
  const meta = MODULES[item.type];
  if (meta.singleBtn) return true;
  if (usesSimpleLayout(item, r, false)) return true;
  return false;
}

function isIconOnlyRect(item: PopupGridItem, r: Rect) {
  if (!isWholeEdgeTile(item, r)) return false;
  if (item.type === "sandbox") return false;
  return (item.w === 1 && item.h === 1) || r.width < 58 || r.height < 52;
}

function isNarrowTallRect(item: PopupGridItem, r: Rect) {
  return !isIconOnlyRect(item, r) && r.width < 120 && r.height >= 86;
}

function isRowRect(item: PopupGridItem, r: Rect) {
  return (
    !isIconOnlyRect(item, r) &&
    !isNarrowTallRect(item, r) &&
    (item.h === 1 || r.height < 90)
  );
}

export type PopupAppProps = {
  status?: Status;
  offline: string;
  origin: string;
  effectiveOrigin: string;
  activeDoc?: string;
  tabDetected: boolean;
  busy: boolean;
  t: Translate;
  lang: "zh" | "en";
  styleMode: UiStyle;
  dark: boolean;
  change: (op: string, data: object) => void;
  refresh: () => void;
  ask: (op: string, data?: object) => Promise<any>;
  openDashboard: (tab?: string, origin?: string) => void;
};

export function PopupApp({
  status,
  offline,
  origin,
  effectiveOrigin,
  activeDoc,
  tabDetected,
  busy,
  t,
  lang,
  styleMode,
  dark,
  change,
  refresh,
  ask,
  openDashboard,
}: PopupAppProps) {
  const [layout, setLayout] = useState<PopupLayoutConfig>(() =>
    defaultPopupLayout(),
  );
  const [editMode, setEditMode] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [settingsModId, setSettingsModId] = useState<string | null>(null);
  const [popupSettingsOpen, setPopupSettingsOpen] = useState(false);
  const [addSlot, setAddSlot] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [addDispPref, setAddDispPref] = useState<"simple" | "detailed">(
    "simple",
  );
  const [endpoints, setEndpoints] = useState<CustomEndpoint[]>([]);
  const [epStatus, setEpStatus] = useState<Record<string, string>>({});
  const [ghost, setGhost] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
  } | null>(null);
  const [dragState, setDragState] = useState<{
    id: string;
    mode: "drag" | "resize";
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chrome.storage.local
      .get(["popupLayout", "customEndpoints"])
      .then((res) => {
        if (res.popupLayout && Array.isArray(res.popupLayout.items)) {
          setLayout(res.popupLayout as PopupLayoutConfig);
        }
        if (Array.isArray(res.customEndpoints)) {
          setEndpoints(res.customEndpoints as CustomEndpoint[]);
        }
      })
      .catch(() => {});
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.popupLayout?.newValue?.items) {
        setLayout(changes.popupLayout.newValue as PopupLayoutConfig);
      }
      if (Array.isArray(changes.customEndpoints?.newValue)) {
        setEndpoints(changes.customEndpoints.newValue as CustomEndpoint[]);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  useEffect(() => {
    const enabled = endpoints.filter((e) => e.enabled);
    if (!enabled.length) return;
    let alive = true;
    for (const ep of enabled) {
      if (!/^https?:\/\//i.test(ep.url)) continue;
      fetch(ep.url, { cache: "no-store" })
        .then((r) => {
          if (!alive) return;
          setEpStatus((prev) => ({
            ...prev,
            [ep.id]: r.ok ? "OK" : `HTTP ${r.status}`,
          }));
        })
        .catch(() => {
          if (!alive) return;
          setEpStatus((prev) => ({ ...prev, [ep.id]: t("Offline", "离线") }));
        });
    }
    return () => {
      alive = false;
    };
  }, [endpoints]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (settingsModId) setSettingsModId(null);
      else if (popupSettingsOpen) setPopupSettingsOpen(false);
      else if (addSlot) setAddSlot(null);
      else if (expandedId) setExpandedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsModId, popupSettingsOpen, addSlot, expandedId]);

  const saveLayout = (next: PopupLayoutConfig) => {
    setLayout(next);
    void chrome.storage.local.set({ popupLayout: next }).catch(() => {});
  };

  const updateLayout = (fn: (prev: PopupLayoutConfig) => PopupLayoutConfig) => {
    setLayout((prev) => {
      const next = fn(prev);
      void chrome.storage.local.set({ popupLayout: next }).catch(() => {});
      return next;
    });
  };

  const activeOrigin = effectiveOrigin || origin;
  const grant = status?.grants.find((g) => g.origin === activeOrigin);
  const accessView = resolveLocalAccessView(status, activeOrigin, activeDoc);
  const mode = accessView.mode;
  const localAccess = accessView.effective;
  const limited = accessView.limited;
  const runningJobs = status?.jobs.filter(running) ?? [];
  const siteJobs = activeOrigin
    ? runningJobs.filter((j) => j.origin === activeOrigin)
    : runningJobs;
  const siteFiles =
    activeOrigin && status
      ? status.selections.filter((s) => s.origin === activeOrigin)
      : [];
  const savedRules = Object.entries(grant?.rules ?? {}).map(([key, r]) => ({
    key,
    ...r,
  }));
  const displayOriginText = activeOrigin
    ? status
      ? siteLabel(activeOrigin, status)
      : displaySite(activeOrigin).replace(/^https?:\/\//, "")
    : t("No active website", "当前无管理网页");

  // Grid geometry
  const canvasW = layout.width - 24;
  const cw = (canvasW - GAP * (layout.cols - 1)) / layout.cols;
  const ch = Math.max(36, Math.round(cw / layout.aspect));
  const stepX = cw + GAP;
  const stepY = ch + GAP;
  const cellRect = (x: number, y: number, w: number, h: number): Rect => ({
    left: x * stepX,
    top: y * stepY,
    width: w * cw + (w - 1) * GAP,
    height: h * ch + (h - 1) * GAP,
  });

  const maxRow = layout.items.reduce((m, it) => Math.max(m, it.y + it.h), 0);
  const totalRows = editMode ? Math.max(maxRow + 2, 5) : Math.max(maxRow, 3);
  const gridH = totalRows * ch + (totalRows - 1) * GAP;
  const availH = (bodyRef.current?.clientHeight ?? layout.height - 56) - 14;
  const expandedH = Math.max(availH, gridH);

  const expandedItem = expandedId
    ? layout.items.find((x) => x.id === expandedId) ?? null
    : null;
  const expandedOrigRect = expandedItem
    ? cellRect(expandedItem.x, expandedItem.y, expandedItem.w, expandedItem.h)
    : null;

  // Pointer drag & resize handlers
  const startDrag = (e: React.PointerEvent, item: PopupGridItem) => {
    if (!editMode || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX,
      startY = e.clientY;
    const orig = cellRect(item.x, item.y, item.w, item.h);
    let snapX = item.x,
      snapY = item.y,
      moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX,
        dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) moved = true;
      if (!moved) return;
      const curL = orig.left + dx,
        curT = orig.top + dy;
      snapX = Math.max(0, Math.min(layout.cols - item.w, Math.round(curL / stepX)));
      snapY = Math.max(0, Math.round(curT / stepY));
      setDragState({
        id: item.id,
        mode: "drag",
        left: curL,
        top: curT,
        width: orig.width,
        height: orig.height,
      });
      setGhost({
        x: snapX,
        y: snapY,
        w: item.w,
        h: item.h,
        text: `${snapX + 1}, ${snapY + 1}`,
      });
    };

    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      setDragState(null);
      setGhost(null);
      if (moved && (snapX !== item.x || snapY !== item.y)) {
        updateLayout((prev) => {
          const items = prev.items.map((x) => ({ ...x }));
          const cur = items.find((x) => x.id === item.id);
          if (!cur) return prev;
          const swap = items.find(
            (o) =>
              o.id !== cur.id &&
              o.x === snapX &&
              o.y === snapY &&
              o.w === cur.w &&
              o.h === cur.h,
          );
          if (swap) {
            swap.x = cur.x;
            swap.y = cur.y;
          }
          cur.x = snapX;
          cur.y = snapY;
          return {
            ...prev,
            activePreset: "",
            items: resolveCollisions(items, prev.cols, cur.id),
          };
        });
      }
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const startResize = (e: React.PointerEvent, item: PopupGridItem) => {
    if (!editMode || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX,
      startY = e.clientY;
    const orig = cellRect(item.x, item.y, item.w, item.h);
    let snapW = item.w,
      snapH = item.h;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX,
        dy = ev.clientY - startY;
      const rawW = Math.max(cw * 0.65, orig.width + dx);
      const rawH = Math.max(ch * 0.65, orig.height + dy);
      snapW = Math.max(
        1,
        Math.min(layout.cols - item.x, Math.round((rawW + GAP) / stepX)),
      );
      snapH = Math.max(1, Math.min(10, Math.round((rawH + GAP) / stepY)));
      setDragState({
        id: item.id,
        mode: "resize",
        left: orig.left,
        top: orig.top,
        width: rawW,
        height: rawH,
      });
      setGhost({
        x: item.x,
        y: item.y,
        w: snapW,
        h: snapH,
        text: `${snapW} × ${snapH}`,
      });
    };

    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      setDragState(null);
      setGhost(null);
      if (snapW !== item.w || snapH !== item.h) {
        updateLayout((prev) => {
          const items = prev.items.map((x) =>
            x.id === item.id ? { ...x, w: snapW, h: snapH } : x,
          );
          return {
            ...prev,
            activePreset: "",
            items: resolveCollisions(items, prev.cols, item.id),
          };
        });
      }
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const changeColumns = (newCols: number) => {
    if (newCols === layout.cols) return;
    updateLayout((prev) => {
      const ratio = newCols / prev.cols;
      const items = prev.items.map((it) => {
        const w = Math.max(1, Math.min(newCols, Math.round(it.w * ratio)));
        const x = Math.max(0, Math.min(newCols - w, Math.round(it.x * ratio)));
        return { ...it, x, w };
      });
      return {
        ...prev,
        cols: newCols,
        activePreset: "",
        items: resolveCollisions(items, newCols, null),
      };
    });
  };

  const applyPreset = (key: string) => {
    const p = POPUP_PRESETS[key];
    if (!p) return;
    setExpandedId(null);
    saveLayout({
      width: p.width,
      height: p.height,
      cols: p.cols,
      aspect: p.aspect,
      activePreset: key,
      decorSeq: layout.decorSeq,
      items: structuredClone(p.items),
    });
  };

  const addModule = (
    type: PopupModuleType,
    cx: number,
    cy: number,
    maxW?: number,
    maxH?: number,
  ) => {
    const meta = MODULES[type];
    updateLayout((prev) => {
      const id = meta.multi ? `decor_${prev.decorSeq}` : type;
      const disp = meta.supportsSimple ? addDispPref : "detailed";
      let w = disp === "simple" && meta.simpleW ? meta.simpleW : meta.defW;
      let h = disp === "simple" && meta.simpleH ? meta.simpleH : meta.defH;
      if (
        maxW != null &&
        maxH != null &&
        (meta.singleBtn || meta.multi || (meta.supportsSimple && disp === "simple"))
      ) {
        w = Math.max(1, Math.min(w, maxW));
        h = Math.max(1, Math.min(h, maxH));
      }
      w = Math.min(w, prev.cols);
      const item: PopupGridItem = {
        id,
        type,
        x: Math.min(cx, prev.cols - w),
        y: cy,
        w,
        h,
        display: disp,
        color: "auto",
        ...(type === "decor"
          ? {
              decor: {
                text: "Stay sharp.",
                sig: "— Web#",
                align: "left",
                size: "md",
                textTone: "light",
                bgImage: BG_PRESETS[0].url,
              },
            }
          : {}),
      };
      return {
        ...prev,
        activePreset: "",
        decorSeq: meta.multi ? prev.decorSeq + 1 : prev.decorSeq,
        items: resolveCollisions([...prev.items, item], prev.cols, item.id),
      };
    });
  };

  const removeModule = (id: string) => {
    if (expandedId === id) setExpandedId(null);
    if (settingsModId === id) setSettingsModId(null);
    updateLayout((prev) => ({
      ...prev,
      activePreset: "",
      items: prev.items.filter((x) => x.id !== id),
    }));
  };

  const handleEmergencyStop = async () => {
    if (!status) return;
    for (const j of siteJobs) {
      await ask("admin.stop", { params: { id: j.id, force: true } }).catch(
        () => {},
      );
    }
    await ask("disconnect").catch(() => {});
    refresh();
  };

  const renderSimpleBtn = ({
    item,
    title,
    shortTitle,
    metaText,
    badgeNum,
    r,
  }: {
    item: PopupGridItem;
    title: string;
    shortTitle: string;
    metaText?: string;
    badgeNum?: number | null;
    r: Rect;
  }) => {
    if (isIconOnlyRect(item, r)) {
      return (
        <button
          type="button"
          className="ws-edge-btn is-icon-only"
          title={title}
          onClick={() => !editMode && setExpandedId(item.id)}
        >
          <span className="ws-edge-ico-raw">
            <ModIcon type={item.type} size={25} />
          </span>
          {badgeNum != null && (
            <span className="ws-icon-only-badge">{badgeNum}</span>
          )}
        </button>
      );
    }
    if (isNarrowTallRect(item, r)) {
      const tight = r.width < 84;
      return (
        <button
          type="button"
          className="ws-edge-btn is-col-center"
          title={title}
          onClick={() => !editMode && setExpandedId(item.id)}
        >
          <span
            className="ws-simple-ico"
            style={{ width: tight ? 36 : 40, height: tight ? 36 : 40 }}
          >
            <ModIcon type={item.type} size={tight ? 20 : 22} />
          </span>
          <span
            className="ws-simple-title"
            style={{ fontSize: tight ? 12 : 12.5 }}
          >
            {shortTitle}
          </span>
        </button>
      );
    }
    if (isRowRect(item, r)) {
      return (
        <button
          type="button"
          className="ws-edge-btn is-row"
          onClick={() => !editMode && setExpandedId(item.id)}
        >
          <span className="ws-simple-ico">
            <ModIcon type={item.type} size={19} />
          </span>
          <span className="ws-min0" style={{ flex: 1 }}>
            <span className="ws-simple-title">{title}</span>
            {metaText && r.width >= 150 && (
              <span className="ws-simple-meta">{metaText}</span>
            )}
          </span>
          <span className="ws-simple-expand-ico">
            <Maximize2 size={13} />
          </span>
        </button>
      );
    }
    return (
      <button
        type="button"
        className="ws-edge-btn"
        onClick={() => !editMode && setExpandedId(item.id)}
      >
        <span className="ws-simple-top">
          <span className="ws-simple-ico">
            <ModIcon type={item.type} size={24} />
          </span>
          <span className="ws-simple-expand-ico">
            <Maximize2 size={14} />
          </span>
        </span>
        <span className="ws-min0" style={{ width: "100%" }}>
          <span className="ws-simple-title">{title}</span>
          {metaText && <span className="ws-simple-meta">{metaText}</span>}
        </span>
      </button>
    );
  };

  const renderSingleActionBtn = ({
    item,
    title,
    shortTitle,
    tinyTitle,
    trailingArrow,
    r,
    onClick,
  }: {
    item: PopupGridItem;
    title: string;
    shortTitle: string;
    tinyTitle: string;
    trailingArrow?: boolean;
    r: Rect;
    onClick: () => void;
  }) => {
    if (isIconOnlyRect(item, r)) {
      return (
        <button
          type="button"
          className="ws-edge-btn is-icon-only"
          title={title}
          onClick={() => !editMode && onClick()}
        >
          <span className="ws-edge-ico-raw">
            <ModIcon type={item.type} size={25} />
          </span>
        </button>
      );
    }
    if (isNarrowTallRect(item, r)) {
      const tight = r.width < 84;
      return (
        <button
          type="button"
          className="ws-edge-btn is-col-center"
          title={title}
          onClick={() => !editMode && onClick()}
        >
          <span
            className="ws-simple-ico"
            style={{ width: tight ? 36 : 40, height: tight ? 36 : 40 }}
          >
            <ModIcon type={item.type} size={tight ? 20 : 22} />
          </span>
          <span
            className="ws-simple-title"
            style={{ fontSize: tight ? 12 : 12.5 }}
          >
            {tight ? tinyTitle : shortTitle}
          </span>
        </button>
      );
    }
    if (isRowRect(item, r)) {
      return (
        <button
          type="button"
          className="ws-edge-btn is-row"
          onClick={() => !editMode && onClick()}
        >
          <span className="ws-simple-ico">
            <ModIcon type={item.type} size={19} />
          </span>
          <span className="ws-simple-title" style={{ flex: 1 }}>
            {shortTitle}
          </span>
          {trailingArrow && (
            <span className="ws-simple-expand-ico">
              <ArrowUpRight size={14} />
            </span>
          )}
        </button>
      );
    }
    return (
      <button
        type="button"
        className="ws-edge-btn"
        onClick={() => !editMode && onClick()}
      >
        <span className="ws-simple-top">
          <span className="ws-simple-ico">
            <ModIcon type={item.type} size={23} />
          </span>
          {trailingArrow && (
            <span className="ws-simple-expand-ico">
              <ArrowUpRight size={15} />
            </span>
          )}
        </span>
        <span className="ws-simple-title">{title}</span>
      </button>
    );
  };

  const renderModuleBody = (
    item: PopupGridItem,
    isExpanded: boolean,
    r: Rect,
  ) => {
    const useSimple = usesSimpleLayout(item, r, isExpanded);
    const collapseBtn = isExpanded ? (
      <button
        type="button"
        className="ws-pop-collapse-btn"
        aria-label={t("Collapse", "收起")}
        onClick={(e) => {
          e.stopPropagation();
          setExpandedId(null);
        }}
      >
        <Minimize2 size={19} strokeWidth={2.2} />
      </button>
    ) : null;

    if (item.type === "status") {
      const isOff = !status && !!offline;
      const isIdle = !!status && !tabDetected && !grant && !!activeOrigin;
      const kind: "ok" | "idle" | "off" = isOff
        ? "off"
        : isIdle
          ? "idle"
          : "ok";
      const title = isOff
        ? t("Runtime disconnected", "运行时未连接")
        : !status
          ? t("Checking…", "连接中…")
          : isIdle
            ? t("Standby", "待机中")
            : t("Running", "正在运行");
      const shortTitle = isOff
        ? t("Offline", "未连接")
        : isIdle
          ? t("Standby", "待机")
          : t("Running", "运行中");

      if (
        (r.width < 105 && r.height < 95) ||
        (r.height < 58 && r.width < 145)
      ) {
        return (
          <div className="ws-status-wrap is-tiny" title={title}>
            <M3StatusBadge kind={kind} styleMode={styleMode} size="xs" />
          </div>
        );
      }
      if (r.width < 110) {
        return (
          <div
            className="ws-status-wrap"
            style={{ justifyContent: "center", gap: 6 }}
          >
            <M3StatusBadge kind={kind} styleMode={styleMode} size="sm" />
            <div className="ws-status-title" style={{ fontSize: 13 }}>
              {shortTitle}
            </div>
          </div>
        );
      }
      const wide = r.width > r.height * 1.35 || r.height < 105;
      const badgeSize: "lg" | "md" | "sm" | "xs" = wide
        ? r.height < 72
          ? "xs"
          : "sm"
        : r.height >= 190 && r.width >= 150
          ? "lg"
          : r.height >= 130
            ? "md"
            : "sm";
      const titleSize = wide
        ? r.height < 72
          ? 14
          : 16
        : r.height >= 190 && r.width >= 150
          ? 20
          : r.height >= 130
            ? 17
            : 14.5;
      const showPills = wide
        ? r.width >= 260
        : r.height >= 155 && r.width >= 135;

      return (
        <div className={`ws-status-wrap ${wide ? "is-wide" : ""}`}>
          <div className="ws-status-center">
            <M3StatusBadge kind={kind} styleMode={styleMode} size={badgeSize} />
            <div className="ws-status-title" style={{ fontSize: titleSize }}>
              {title}
            </div>
          </div>
          {showPills && (
            <div className="ws-status-pills">
              {status ? (
                <>
                  <span className="ws-soft-pill ws-mono">v{status.version}</span>
                  <span className="ws-soft-pill">
                    {runningJobs.length} {t("proc", "进程")}
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  className="ws-btn primary xs"
                  onClick={refresh}
                >
                  {t("Retry", "重试")}
                </button>
              )}
            </div>
          )}
        </div>
      );
    }

    if (item.type === "sandbox") {
      const isGlob = localAccess === "global";
      const isNone = localAccess === "none";
      const interaction = sandboxTileInteractionMode(item, r, isExpanded);

      if (interaction === "expand-button") {
        const labelShort = accessView.sessionGlobal
          ? t("Global (tab)", "本页全局")
          : localAccessLabel(localAccess, t, true);
        if (r.width < 116) {
          return (
            <button
              type="button"
              className="ws-edge-btn is-col-center"
              title={t("Choose local access tier", "选择运行环境档位")}
              onClick={() => !editMode && setExpandedId(item.id)}
            >
              <span
                className={`ws-live-dot ${isGlob ? "glob" : isNone ? "off" : ""}`}
                style={{ width: 10, height: 10, boxShadow: "none" }}
              />
              <span
                className="ws-simple-title"
                style={{
                  fontSize: 12.5,
                  color: isGlob
                    ? "var(--glob)"
                    : isNone
                      ? "var(--err)"
                      : "var(--ok)",
                }}
              >
                {labelShort}
              </span>
            </button>
          );
        }
        return renderSimpleBtn({
          item,
          title: accessView.sessionGlobal ? labelShort : t("Local access", "运行环境"),
          shortTitle: labelShort,
          metaText: accessView.sessionGlobal ? labelShort : localAccessLabel(localAccess, t),
          badgeNum: null,
          r,
        });
      }

      const stack = !isExpanded && r.width < 220 && r.height >= 120;
      const compact = !isExpanded && !stack && r.height < 96;
      return (
        <>
          {isExpanded && (
            <div className="ws-tile-head">
              <span className="ws-tile-label">
                <Shield size={14} /> {t("Local access", "运行环境")}
                {accessView.sessionGlobal && (
                  <span className="ws-pill glob">
                    {t("Session global", "本次会话全局")}
                  </span>
                )}
              </span>
              {collapseBtn}
            </div>
          )}
          {!status || !activeOrigin ? (
            <div className="ws-tile-empty">
              {!status
                ? t("Runtime disconnected", "运行时未连接")
                : t("Open a website to manage access", "打开网页即可设置运行环境")}
            </div>
          ) : (
            <LocalAccessControl
              origin={activeOrigin}
              status={status}
              activeDoc={activeDoc}
              siteDisplayName={displayOriginText}
              t={t}
              busy={busy}
              change={change}
              variant="tile"
              stack={stack}
              compact={compact}
            />
          )}
        </>
      );
    }

    if (item.type === "permissions") {
      const enabledCount =
        mode === "full"
          ? 8
          : mode === "blocked"
            ? 0
            : groups.filter((g) => (grant?.policies?.[g] ?? "ask") !== "deny")
                .length;
      const blockedCount = 8 - enabledCount;
      const summaryText =
        mode === "full"
          ? t("8 Full Access", "8 始终允许")
          : mode === "blocked"
            ? t("All blocked", "已全部禁用")
            : t(
                `${enabledCount} rule · ${blockedCount} off`,
                `${enabledCount} 规则 · ${blockedCount} 禁`,
              );

      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: t("Permissions", "权限管控"),
          shortTitle: t("Perms", "权限"),
          metaText: summaryText,
          badgeNum: null,
          r,
        });
      }

      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <Shield size={14} /> {t("Permissions", "权限管控")}
            </span>
            <div className="ws-row-inline">
              {isExpanded && activeOrigin && status && (
                <SlashModePill
                  mode={mode}
                  limited={limited}
                  busy={busy}
                  t={t}
                  onChange={(next) =>
                    change("mode", { origin: activeOrigin, mode: next })
                  }
                />
              )}
              {collapseBtn || (
                <span className="ws-mono" style={{ fontSize: 11, color: "var(--tile-sub)" }}>
                  8
                </span>
              )}
            </div>
          </div>

          {!status || !activeOrigin ? (
            <div className="ws-tile-empty">
              {!status
                ? t("Runtime disconnected", "运行时未连接")
                : t("Open a website to manage permissions", "打开网页即可管理权限")}
            </div>
          ) : (
            <div className="ws-perm-scroll">
              {groups.map((group) => {
                const policy = grant?.policies?.[group] ?? "ask";
                const enabled = mode === "basic" && policy !== "deny";
                const label = categoryName(group, t);
                return (
                  <div className={`ws-pop-pm-row permission ${group}`} key={group}>
                    <summary
                      className="ws-pop-pm-name"
                      style={{ listStyle: "none" }}
                    >
                      <b>{label}</b>
                    </summary>
                    {mode === "basic" ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={label}
                        disabled={busy}
                        className="ws-switch is-sm"
                        onClick={() =>
                          change("policy", {
                            origin: activeOrigin,
                            category: group,
                            policy: enabled ? "deny" : "ask",
                          })
                        }
                      />
                    ) : (
                      <span
                        className={`ws-pill ${mode === "full" ? "pri" : "err"}`}
                        style={{ fontSize: 10.5, padding: "2px 8px" }}
                      >
                        {mode === "full"
                          ? t("Full Access", "始终允许")
                          : t("Blocked", "已禁用")}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      );
    }

    if (item.type === "detail") {
      return renderSingleActionBtn({
        item,
        title: t("Open Dashboard", "打开详细页面"),
        shortTitle: t("Dashboard", "详细页面"),
        tinyTitle: t("Detail", "详情"),
        trailingArrow: true,
        r,
        onClick: () => openDashboard("Permissions", activeOrigin),
      });
    }

    if (item.type === "processes") {
      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: t("Processes", "进程监控"),
          shortTitle: t("Procs", "进程"),
          metaText: t(
            `${runningJobs.length} running`,
            `${runningJobs.length} 运行中`,
          ),
          badgeNum: runningJobs.length > 0 ? runningJobs.length : null,
          r,
        });
      }
      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <Terminal size={14} /> {t("Processes", "进程监控")}
            </span>
            {collapseBtn || (
              <span
                className="ws-mono"
                style={{
                  fontSize: 11,
                  color: runningJobs.length ? "var(--ok)" : "var(--tile-sub)",
                  fontWeight: 700,
                }}
              >
                {runningJobs.length}
              </span>
            )}
          </div>
          <div className="ws-tile-list">
            {runningJobs.length ? (
              runningJobs.map((pr) => (
                <div className="ws-tile-row" key={pr.id}>
                  <div className="ws-row-main">
                    <span
                      className="ws-live-dot"
                      style={{ width: 7, height: 7, boxShadow: "none" }}
                    />
                    <span className="ws-row-title ws-mono">{pr.executable}</span>
                  </div>
                  <button
                    type="button"
                    className="ws-btn danger xs"
                    disabled={busy}
                    onClick={() =>
                      change("admin.stop", { params: { id: pr.id, force: false } })
                    }
                  >
                    {t("Stop", "关闭")}
                  </button>
                </div>
              ))
            ) : (
              <div className="ws-tile-empty">
                {t("No running processes", "无运行中进程")}
              </div>
            )}
          </div>
        </>
      );
    }

    if (item.type === "workspace") {
      const storageOn = accessView.storageGranted;
      const dirCount = siteFiles.length + (storageOn ? 1 : 0);
      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: t("Directories", "工作目录"),
          shortTitle: t("Dirs", "目录"),
          metaText: t(`${dirCount} active`, `${dirCount} 目录`),
          badgeNum: null,
          r,
        });
      }
      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <Folder size={14} /> {t("Directories", "工作目录")}
            </span>
            {collapseBtn || (
              <span className="ws-mono" style={{ fontSize: 11, color: "var(--tile-sub)" }}>
                {dirCount}
              </span>
            )}
          </div>
          <div className="ws-tile-list">
            {storageOn && (
              <div className="ws-tile-row">
                <span className="ws-row-title">
                  {t("Sandbox workspace", "默认沙箱目录")}
                </span>
                <span className="ws-pill ok">{t("Active", "已分配")}</span>
              </div>
            )}
            {siteFiles.map((d) => (
              <div className="ws-tile-row" key={d.id}>
                <span className="ws-row-title ws-mono" dir="ltr">
                  {d.path}
                </span>
                <button
                  type="button"
                  className="ws-btn soft xs"
                  disabled={busy}
                  onClick={() =>
                    change("release", { origin: activeOrigin, id: d.id })
                  }
                >
                  {t("Remove", "移出")}
                </button>
              </div>
            ))}
            {!dirCount && (
              <div className="ws-tile-empty">
                {t("No directories", "暂无目录")}
              </div>
            )}
          </div>
        </>
      );
    }

    if (item.type === "resources") {
      const snap = status?.snapshot;
      const cpu = snap?.cpu.usage ?? null;
      const gpu = snap?.gpu[0]?.engineUtilization ?? null;
      const ram = snap
        ? (100 * Number(snap.memory.usedBytes)) /
          Math.max(1, Number(snap.memory.totalBytes))
        : null;
      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: t("Resources", "本机资源"),
          shortTitle: t("Sys", "资源"),
          metaText:
            cpu != null
              ? `CPU ${Math.round(cpu)}%${gpu != null ? ` · GPU ${Math.round(gpu)}%` : ""}`
              : "—",
          badgeNum: null,
          r,
        });
      }
      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <Cpu size={14} /> {t("Resources", "本机资源")}
            </span>
            {collapseBtn}
          </div>
          <div className="ws-gauge-grid is-pop">
            <ArcGauge
              id="pop_cpu"
              value={cpu}
              label="CPU"
              styleMode={styleMode}
              dark={dark}
              compact
            />
            <ArcGauge
              id="pop_gpu"
              value={gpu}
              label="GPU"
              styleMode={styleMode}
              dark={dark}
              compact
            />
            <ArcGauge
              id="pop_ram"
              value={ram}
              label="RAM"
              styleMode={styleMode}
              dark={dark}
              compact
            />
          </div>
        </>
      );
    }

    if (item.type === "rules") {
      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: t("Saved rules", "已记规则"),
          shortTitle: t("Rules", "规则"),
          metaText: t(`${savedRules.length} rules`, `${savedRules.length} 条`),
          badgeNum: null,
          r,
        });
      }
      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <CheckSquare size={14} /> {t("Saved rules", "已记规则")}
            </span>
            {collapseBtn || (
              <span className="ws-mono" style={{ fontSize: 11, color: "var(--tile-sub)" }}>
                {savedRules.length}
              </span>
            )}
          </div>
          <div className="ws-tile-list">
            {savedRules.length ? (
              savedRules.map((rule) => (
                <div className="ws-tile-row" key={rule.key}>
                  <span className="ws-row-title ws-mono">
                    {categoryName(rule.category, t)} ·{" "}
                    {rule.destination ?? rule.op ?? rule.key}
                  </span>
                  {rule.category !== "localAccess" && activeOrigin && (
                    <button
                      type="button"
                      className="ws-btn soft xs"
                      disabled={busy}
                      onClick={() =>
                        change("policy", {
                          origin: activeOrigin,
                          category: rule.category,
                          policy: "ask",
                        })
                      }
                    >
                      ×
                    </button>
                  )}
                </div>
              ))
            ) : (
              <div className="ws-tile-empty">{t("No rules", "无")}</div>
            )}
          </div>
        </>
      );
    }

    if (item.type === "killswitch") {
      return renderSingleActionBtn({
        item,
        title: t("Emergency Stop", "安全急停"),
        shortTitle: t("Stop", "急停"),
        tinyTitle: t("Stop", "急停"),
        r,
        onClick: () => void handleEmergencyStop(),
      });
    }

    if (item.type === "custom_api") {
      const enabledEps = endpoints.filter((e) => e.enabled);
      if (useSimple) {
        return renderSimpleBtn({
          item,
          title: enabledEps[0]?.name || t("Custom API", "自定义接口"),
          shortTitle: "API",
          metaText: enabledEps.length
            ? `${enabledEps.length} ${t("active", "已启用")}`
            : t("None", "未配置"),
          badgeNum: null,
          r,
        });
      }
      return (
        <>
          <div className="ws-tile-head">
            <span className="ws-tile-label">
              <Sparkles size={14} /> {t("Custom API", "自定义接口")}
            </span>
            {collapseBtn}
          </div>
          <div className="ws-tile-list">
            {enabledEps.length ? (
              enabledEps.map((ep) => (
                <div className="ws-tile-row" key={ep.id}>
                  <span className="ws-row-title">{ep.name}</span>
                  <span className="ws-pill ok">{epStatus[ep.id] || "..."}</span>
                </div>
              ))
            ) : (
              <div className="ws-tile-empty">
                <button
                  type="button"
                  className="ws-btn tonal xs"
                  onClick={() => openDashboard("Customize")}
                >
                  {t("Configure", "前往配置")}
                </button>
              </div>
            )}
          </div>
        </>
      );
    }

    if (item.type === "decor") {
      const d = item.decor || {
        text: "Stay sharp.",
        sig: "",
        align: "left",
        size: "md",
        textTone: "auto",
        bgImage: "",
      };
      const hasImg = !!d.bgImage;
      const compact = r.width < 110 || r.height < 82;
      const fs = compact
        ? 11.5
        : d.size === "sm"
          ? 12.5
          : d.size === "lg"
            ? 18
            : 15;
      const color =
        d.textTone === "light"
          ? "#FFFFFF"
          : d.textTone === "dark"
            ? "#1A1A24"
            : hasImg
              ? "#FFFFFF"
              : undefined;
      return (
        <div
          className={`ws-decor-scrim ${hasImg ? "has-img" : ""} ${compact ? "is-compact" : ""}`}
          style={{
            textAlign: d.align || "left",
            alignItems:
              d.align === "center"
                ? "center"
                : d.align === "right"
                  ? "flex-end"
                  : "flex-start",
            color,
          }}
        >
          <div className="ws-decor-quote" style={{ fontSize: fs }}>
            {d.text || "Web#"}
          </div>
          {d.sig && r.height >= 72 && (
            <div className="ws-decor-sig">{d.sig}</div>
          )}
        </div>
      );
    }

    return null;
  };

  const settingsItem = settingsModId
    ? layout.items.find((x) => x.id === settingsModId) ?? null
    : null;

  const updateItem = (
    id: string,
    patch: (it: PopupGridItem) => PopupGridItem,
  ) => {
    updateLayout((prev) => ({
      ...prev,
      activePreset: "",
      items: prev.items.map((x) => (x.id === id ? patch(x) : x)),
    }));
  };

  const emptySlots =
    editMode && !expandedId
      ? computeMergedEmptySlots(layout.items, layout.cols, totalRows)
      : [];

  return (
    <main
      className="popup ws-popup-shell"
      style={{ width: layout.width, height: layout.height }}
    >
      <GlassWallpaper scoped />

      <header className="ws-pop-head">
        <div className="ws-pop-head-left">
          <BrandMark size={24} />
          <h1 className="ws-pop-brand">Web#</h1>
          <span className="ws-pop-site-pill" title={displayOriginText}>
            <span
              className={`ws-live-dot ${!status ? "off" : localAccess === "global" ? "glob" : ""}`}
              style={{ width: 7, height: 7, boxShadow: "none" }}
            />
            <span>{displayOriginText}</span>
          </span>
        </div>
        <div className="ws-pop-head-right">
          {editMode ? (
            <button
              type="button"
              className="ws-btn primary xs"
              onClick={() => setEditMode(false)}
            >
              {t("Done", "完成")}
            </button>
          ) : (
            <button
              type="button"
              className="ws-icon-btn"
              title={t("Edit layout", "编辑布局")}
              onClick={() => {
                setExpandedId(null);
                setEditMode(true);
              }}
            >
              <LayoutGrid size={14} />
            </button>
          )}
          <button
            type="button"
            className="ws-icon-btn"
            title={t("Popup settings", "弹窗设置")}
            onClick={() => setPopupSettingsOpen(true)}
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <div
        className="ws-pop-body"
        ref={bodyRef}
        onClick={(e) => {
          if (expandedId && e.target === e.currentTarget) setExpandedId(null);
        }}
      >
        <div
          className={`ws-grid-canvas ${editMode ? "is-editing" : ""}`}
          style={{ height: expandedId ? expandedH : gridH }}
          onClick={(e) => {
            if (expandedId && e.target === e.currentTarget) setExpandedId(null);
          }}
        >
          {emptySlots.map((box) => {
            const r = cellRect(box.x, box.y, box.w, box.h);
            const plusSize = Math.min(
              26,
              Math.max(16, Math.round(Math.min(r.width, r.height) * 0.28)),
            );
            return (
              <button
                key={`${box.x}_${box.y}_${box.w}_${box.h}`}
                type="button"
                className="ws-empty-slot"
                style={{
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                }}
                title={t("Add module", "添加模块")}
                onClick={() => setAddSlot(box)}
              >
                <Plus size={plusSize} strokeWidth={2.2} />
              </button>
            );
          })}

          {ghost && (
            <div
              className="ws-snap-ghost"
              style={cellRect(ghost.x, ghost.y, ghost.w, ghost.h)}
            >
              <span className="ws-snap-ghost-pill">{ghost.text}</span>
            </div>
          )}

          {layout.items.map((item) => {
            const baseR = cellRect(item.x, item.y, item.w, item.h);
            const isExp = expandedId === item.id;
            const isPushed = !!expandedId && !isExp;
            const isActiveDrag = dragState?.id === item.id;
            const r: Rect = isExp
              ? { left: 0, top: 0, width: canvasW, height: expandedH }
              : isActiveDrag
                ? {
                    left: dragState.left,
                    top: dragState.top,
                    width: dragState.width,
                    height: dragState.height,
                  }
                : baseR;

            const tiny = !isExp && isIconOnlyRect(item, r);
            const edgeBtn = !isExp && isWholeEdgeTile(item, r);
            const compactPad =
              !isExp &&
              !edgeBtn &&
              item.type === "sandbox" &&
              (r.width < 110 || r.height < 84);

            let pushX = 0,
              pushY = 0;
            if (isPushed && expandedOrigRect) {
              const ecx = expandedOrigRect.left + expandedOrigRect.width / 2;
              const ecy = expandedOrigRect.top + expandedOrigRect.height / 2;
              const dx = baseR.left + baseR.width / 2 - ecx;
              const dy = baseR.top + baseR.height / 2 - ecy;
              const dist = Math.hypot(dx, dy) || 1;
              pushX = (dx / dist) * 145;
              pushY = (dy / dist) * 145;
            }

            const isOff = !status && !!offline;
            const isIdle = !!status && !tabDetected && !grant && !!activeOrigin;
            const typeCls =
              item.type === "status"
                ? `tile-status ${isOff ? "is-off" : isIdle ? "is-idle" : ""}`
                : item.type === "detail"
                  ? "tile-detail"
                  : item.type === "killswitch"
                    ? "tile-kill"
                    : item.type === "custom_api"
                      ? "tile-custom-api"
                      : item.type === "decor"
                        ? "tile-decor"
                        : "";

            const isCustomHex = !!item.color && item.color.startsWith("#");
            const tileStyle: Record<string, string | number> = {
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
            };
            if (isPushed) {
              tileStyle["--push-x"] = `${pushX.toFixed(1)}px`;
              tileStyle["--push-y"] = `${pushY.toFixed(1)}px`;
            }
            if (isCustomHex) {
              tileStyle["--custom-bg"] = item.color;
              tileStyle["--custom-fg"] = contrastFg(item.color);
            }
            if (item.type === "decor" && item.decor?.bgImage) {
              tileStyle.backgroundImage = `url('${item.decor.bgImage.replace(/'/g, "%27")}')`;
            }

            return (
              <div
                key={item.id}
                data-tile-id={item.id}
                data-mod-type={item.type}
                data-tcolor={
                  !isCustomHex && item.color && item.color !== "auto"
                    ? item.color
                    : undefined
                }
                className={`ws-tile ${typeCls} ${tiny ? "is-tiny" : ""} ${edgeBtn ? "is-edge-btn" : ""} ${compactPad ? "is-compact-pad" : ""} ${isCustomHex ? "is-custom-hex" : ""} ${isExp ? "is-expanded" : ""} ${isPushed ? "is-pushed-out" : ""} ${isActiveDrag ? (dragState.mode === "drag" ? "is-dragging" : "is-resizing") : ""}`}
                style={tileStyle as React.CSSProperties}
                onPointerDown={(e) => startDrag(e, item)}
                onClick={(e) => {
                  if (!isExp) return;
                  if (
                    (e.target as HTMLElement).closest(
                      "button, a, input, textarea, select, .ws-pop-pm-row, .ws-tile-row, .ws-gauge-tile",
                    )
                  )
                    return;
                  setExpandedId(null);
                }}
              >
                {editMode && (
                  <>
                    <div className="ws-tile-top-tools" data-no-drag="1">
                      <button
                        type="button"
                        className="ws-tile-tool-btn"
                        title={t("Settings", "设置")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSettingsModId(item.id);
                        }}
                      >
                        <Settings size={12} />
                      </button>
                      <button
                        type="button"
                        className="ws-tile-tool-btn del"
                        title={t("Remove", "移除")}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeModule(item.id);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="ws-tile-resize-handle"
                      data-no-drag="1"
                      title={t("Resize", "缩放")}
                      onPointerDown={(e) => startResize(e, item)}
                    >
                      <MoveDiagonal2 size={12} />
                    </button>
                  </>
                )}
                <div className="ws-tile-inner">
                  {renderModuleBody(item, isExp, r)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Module Settings Modal */}
      {settingsItem && (
        <div
          className="ws-modal-backdrop open"
          onClick={(e) =>
            e.target === e.currentTarget && setSettingsModId(null)
          }
        >
          <div className="ws-modal-card">
            <div className="ws-sec-head">
              <h3>
                {lang === "zh"
                  ? MODULES[settingsItem.type].zh
                  : MODULES[settingsItem.type].en}
              </h3>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={() => setSettingsModId(null)}
              >
                <X size={14} />
              </button>
            </div>

            {MODULES[settingsItem.type].supportsSimple && (
              <div className="ws-opt-box">
                <span className="ws-opt-label">{t("Mode", "模式")}</span>
                <div className="ws-seg full">
                  <button
                    type="button"
                    aria-pressed={settingsItem.display === "simple"}
                    onClick={() => {
                      const meta = MODULES[settingsItem.type];
                      updateLayout((prev) => ({
                        ...prev,
                        activePreset: "",
                        items: resolveCollisions(
                          prev.items.map((x) =>
                            x.id === settingsItem.id
                              ? {
                                  ...x,
                                  display: "simple",
                                  w: Math.min(meta.simpleW ?? 2, prev.cols),
                                  h: meta.simpleH ?? 2,
                                }
                              : x,
                          ),
                          prev.cols,
                          settingsItem.id,
                        ),
                      }));
                    }}
                  >
                    {t("Simple", "简单模式")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={settingsItem.display !== "simple"}
                    onClick={() => {
                      const meta = MODULES[settingsItem.type];
                      updateLayout((prev) => ({
                        ...prev,
                        activePreset: "",
                        items: resolveCollisions(
                          prev.items.map((x) =>
                            x.id === settingsItem.id
                              ? {
                                  ...x,
                                  display: "detailed",
                                  w: Math.min(meta.defW, prev.cols),
                                  h: meta.defH,
                                }
                              : x,
                          ),
                          prev.cols,
                          settingsItem.id,
                        ),
                      }));
                    }}
                  >
                    {t("Detailed", "详细模式")}
                  </button>
                </div>
              </div>
            )}

            {settingsItem.type === "decor" && (
              <>
                <div className="ws-opt-box">
                  <span className="ws-opt-label">
                    {t("Quote & Signature", "文字与署名")}
                  </span>
                  <textarea
                    className="ws-field ws-textarea"
                    value={settingsItem.decor?.text ?? ""}
                    placeholder={t("Write something", "输入句子或签名")}
                    onChange={(e) =>
                      updateItem(settingsItem.id, (it) => ({
                        ...it,
                        decor: {
                          text: e.target.value,
                          sig: it.decor?.sig ?? "",
                          align: it.decor?.align ?? "left",
                          size: it.decor?.size ?? "md",
                          textTone: it.decor?.textTone ?? "auto",
                          bgImage: it.decor?.bgImage ?? "",
                        },
                      }))
                    }
                  />
                  <input
                    className="ws-field"
                    value={settingsItem.decor?.sig ?? ""}
                    placeholder={t("Signature", "署名")}
                    onChange={(e) =>
                      updateItem(settingsItem.id, (it) => ({
                        ...it,
                        decor: {
                          text: it.decor?.text ?? "",
                          sig: e.target.value,
                          align: it.decor?.align ?? "left",
                          size: it.decor?.size ?? "md",
                          textTone: it.decor?.textTone ?? "auto",
                          bgImage: it.decor?.bgImage ?? "",
                        },
                      }))
                    }
                  />
                  <div className="ws-row-inline" style={{ width: "100%" }}>
                    <div className="ws-seg full" style={{ flex: 1 }}>
                      {(
                        [
                          ["left", t("L", "左")],
                          ["center", t("C", "中")],
                          ["right", t("R", "右")],
                        ] as const
                      ).map(([al, lbl]) => (
                        <button
                          key={al}
                          type="button"
                          aria-pressed={
                            (settingsItem.decor?.align ?? "left") === al
                          }
                          onClick={() =>
                            updateItem(settingsItem.id, (it) => ({
                              ...it,
                              decor: {
                                text: it.decor?.text ?? "",
                                sig: it.decor?.sig ?? "",
                                align: al,
                                size: it.decor?.size ?? "md",
                                textTone: it.decor?.textTone ?? "auto",
                                bgImage: it.decor?.bgImage ?? "",
                              },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <div className="ws-seg full" style={{ flex: 1 }}>
                      {(
                        [
                          ["sm", t("S", "小")],
                          ["md", t("M", "中")],
                          ["lg", t("L", "大")],
                        ] as const
                      ).map(([sz, lbl]) => (
                        <button
                          key={sz}
                          type="button"
                          aria-pressed={
                            (settingsItem.decor?.size ?? "md") === sz
                          }
                          onClick={() =>
                            updateItem(settingsItem.id, (it) => ({
                              ...it,
                              decor: {
                                text: it.decor?.text ?? "",
                                sig: it.decor?.sig ?? "",
                                align: it.decor?.align ?? "left",
                                size: sz,
                                textTone: it.decor?.textTone ?? "auto",
                                bgImage: it.decor?.bgImage ?? "",
                              },
                            }))
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="ws-seg full">
                    {(
                      [
                        ["auto", t("Auto", "字色自动")],
                        ["light", t("Light", "浅白字")],
                        ["dark", t("Dark", "深黑字")],
                      ] as const
                    ).map(([tn, lbl]) => (
                      <button
                        key={tn}
                        type="button"
                        aria-pressed={
                          (settingsItem.decor?.textTone ?? "auto") === tn
                        }
                        onClick={() =>
                          updateItem(settingsItem.id, (it) => ({
                            ...it,
                            decor: {
                              text: it.decor?.text ?? "",
                              sig: it.decor?.sig ?? "",
                              align: it.decor?.align ?? "left",
                              size: it.decor?.size ?? "md",
                              textTone: tn,
                              bgImage: it.decor?.bgImage ?? "",
                            },
                          }))
                        }
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ws-opt-box">
                  <span className="ws-opt-label">
                    {t("Background image", "背景图片")}
                  </span>
                  <div className="ws-bg-thumb-grid">
                    <button
                      type="button"
                      className="ws-bg-thumb"
                      aria-pressed={!settingsItem.decor?.bgImage}
                      onClick={() =>
                        updateItem(settingsItem.id, (it) => ({
                          ...it,
                          decor: {
                            text: it.decor?.text ?? "",
                            sig: it.decor?.sig ?? "",
                            align: it.decor?.align ?? "left",
                            size: it.decor?.size ?? "md",
                            textTone:
                              it.decor?.textTone === "light"
                                ? "auto"
                                : (it.decor?.textTone ?? "auto"),
                            bgImage: "",
                          },
                        }))
                      }
                    >
                      {t("None", "无图")}
                    </button>
                    {BG_PRESETS.map((bp) => (
                      <button
                        key={bp.id}
                        type="button"
                        className="ws-bg-thumb"
                        aria-pressed={settingsItem.decor?.bgImage === bp.url}
                        style={{ backgroundImage: `url('${bp.url}')` }}
                        onClick={() =>
                          updateItem(settingsItem.id, (it) => ({
                            ...it,
                            decor: {
                              text: it.decor?.text ?? "",
                              sig: it.decor?.sig ?? "",
                              align: it.decor?.align ?? "left",
                              size: it.decor?.size ?? "md",
                              textTone: "light",
                              bgImage: bp.url,
                            },
                          }))
                        }
                      />
                    ))}
                  </div>
                  <div className="ws-row-inline" style={{ width: "100%" }}>
                    <label className="ws-btn tonal xs" style={{ cursor: "pointer" }}>
                      <ImageIcon size={13} /> {t("Image", "本地图片")}
                      <input
                        type="file"
                        accept="image/*"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          const rd = new FileReader();
                          rd.onload = () => {
                            const dataUrl = String(rd.result || "");
                            updateItem(settingsItem.id, (it) => ({
                              ...it,
                              decor: {
                                text: it.decor?.text ?? "",
                                sig: it.decor?.sig ?? "",
                                align: it.decor?.align ?? "left",
                                size: it.decor?.size ?? "md",
                                textTone: it.decor?.textTone ?? "auto",
                                bgImage: dataUrl,
                              },
                            }));
                          };
                          rd.readAsDataURL(f);
                        }}
                      />
                    </label>
                    <input
                      className="ws-field ws-field-sm"
                      style={{ flex: 1 }}
                      placeholder={t("Image URL", "图片 URL")}
                      defaultValue={
                        settingsItem.decor?.bgImage &&
                        !settingsItem.decor.bgImage.startsWith("data:")
                          ? settingsItem.decor.bgImage
                          : ""
                      }
                      onBlur={(e) =>
                        updateItem(settingsItem.id, (it) => ({
                          ...it,
                          decor: {
                            text: it.decor?.text ?? "",
                            sig: it.decor?.sig ?? "",
                            align: it.decor?.align ?? "left",
                            size: it.decor?.size ?? "md",
                            textTone: it.decor?.textTone ?? "auto",
                            bgImage: e.target.value.trim(),
                          },
                        }))
                      }
                    />
                  </div>
                </div>
              </>
            )}

            <div className="ws-opt-box">
              <span className="ws-opt-label">{t("Module color", "模块颜色")}</span>
              <div className="ws-color-row">
                {TILE_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="ws-color-chip"
                    aria-pressed={(settingsItem.color || "auto") === c.id}
                    style={{ background: c.swatch }}
                    title={lang === "zh" ? c.zh : c.en}
                    onClick={() =>
                      updateItem(settingsItem.id, (it) => {
                        const clearBuiltin =
                          it.type === "decor" &&
                          BG_PRESETS.some((bp) => bp.url === it.decor?.bgImage);
                        return {
                          ...it,
                          color: c.id,
                          ...(clearBuiltin && it.decor
                            ? {
                                decor: {
                                  ...it.decor,
                                  bgImage: "",
                                  textTone:
                                    it.decor.textTone === "light"
                                      ? "auto"
                                      : it.decor.textTone,
                                },
                              }
                            : {}),
                        };
                      })
                    }
                  />
                ))}
                <label className="ws-hex-pill" title={t("Custom", "自选")}>
                  <input
                    type="color"
                    value={
                      settingsItem.color?.startsWith("#")
                        ? settingsItem.color
                        : "#5648D8"
                    }
                    onChange={(e) =>
                      updateItem(settingsItem.id, (it) => {
                        const clearBuiltin =
                          it.type === "decor" &&
                          BG_PRESETS.some((bp) => bp.url === it.decor?.bgImage);
                        return {
                          ...it,
                          color: e.target.value,
                          ...(clearBuiltin && it.decor
                            ? {
                                decor: {
                                  ...it.decor,
                                  bgImage: "",
                                  textTone:
                                    it.decor.textTone === "light"
                                      ? "auto"
                                      : it.decor.textTone,
                                },
                              }
                            : {}),
                        };
                      })
                    }
                  />
                  <span className="ws-mono" style={{ fontSize: 11 }}>
                    {settingsItem.color?.startsWith("#")
                      ? settingsItem.color.toUpperCase()
                      : t("Custom", "自选")}
                  </span>
                </label>
              </div>
            </div>

            <div className="ws-modal-actions">
              <button
                type="button"
                className="ws-btn danger sm"
                onClick={() => removeModule(settingsItem.id)}
              >
                {t("Remove", "移除")}
              </button>
              <button
                type="button"
                className="ws-btn primary sm"
                onClick={() => setSettingsModId(null)}
              >
                {t("Done", "完成")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Popup Settings Modal */}
      {popupSettingsOpen && (
        <div
          className="ws-modal-backdrop open"
          onClick={(e) =>
            e.target === e.currentTarget && setPopupSettingsOpen(false)
          }
        >
          <div className="ws-modal-card">
            <div className="ws-sec-head">
              <h3>{t("Popup settings", "弹窗设置")}</h3>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={() => setPopupSettingsOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="ws-opt-box">
              <span className="ws-opt-label">{t("Preset", "布局预设")}</span>
              <div className="ws-seg full">
                {Object.entries(POPUP_PRESETS).map(([k, p]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={layout.activePreset === k}
                    onClick={() => applyPreset(k)}
                  >
                    {lang === "zh" ? p.zh : p.en}
                  </button>
                ))}
              </div>
            </div>

            <div className="ws-opt-box">
              <div className="ws-sec-head">
                <span className="ws-opt-label">{t("Width", "宽度")}</span>
                <span className="ws-mono" style={{ fontSize: 11.5 }}>
                  {layout.width}px
                </span>
              </div>
              <input
                type="range"
                min={360}
                max={640}
                step={2}
                value={layout.width}
                onChange={(e) =>
                  updateLayout((prev) => ({
                    ...prev,
                    width: Number(e.target.value),
                  }))
                }
              />
              <div className="ws-sec-head">
                <span className="ws-opt-label">{t("Height", "高度")}</span>
                <span className="ws-mono" style={{ fontSize: 11.5 }}>
                  {layout.height}px
                </span>
              </div>
              <input
                type="range"
                min={320}
                max={590}
                step={2}
                value={layout.height}
                onChange={(e) =>
                  updateLayout((prev) => ({
                    ...prev,
                    height: Number(e.target.value),
                  }))
                }
              />
            </div>

            <div className="ws-opt-box">
              <span className="ws-opt-label">{t("Columns", "横向列数")}</span>
              <div className="ws-seg full">
                {[4, 5, 6, 7, 8].map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={layout.cols === c}
                    onClick={() => changeColumns(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="ws-sec-head" style={{ marginTop: 4 }}>
                <span className="ws-opt-label">
                  {t("Cell ratio", "格子长高比")}
                </span>
                <span className="ws-mono" style={{ fontSize: 11.5 }}>
                  {layout.aspect.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.7}
                max={2.1}
                step={0.05}
                value={layout.aspect}
                onChange={(e) =>
                  updateLayout((prev) => ({
                    ...prev,
                    activePreset: "",
                    aspect: Number(e.target.value),
                  }))
                }
              />
            </div>

            <div className="ws-modal-actions">
              <button
                type="button"
                className="ws-btn soft sm"
                onClick={() => openDashboard("Customize")}
              >
                {t("Appearance", "外观设置")}
              </button>
              <button
                type="button"
                className="ws-btn primary sm"
                onClick={() => setPopupSettingsOpen(false)}
              >
                {t("Done", "完成")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Module Picker Modal */}
      {addSlot && (
        <div
          className="ws-modal-backdrop open"
          onClick={(e) => e.target === e.currentTarget && setAddSlot(null)}
        >
          <div className="ws-modal-card">
            <div className="ws-sec-head">
              <h3>{t("Add module", "添加模块")}</h3>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={() => setAddSlot(null)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="ws-seg full">
              <button
                type="button"
                aria-pressed={addDispPref === "simple"}
                onClick={() => setAddDispPref("simple")}
              >
                {t("Simple", "简单模式")}
              </button>
              <button
                type="button"
                aria-pressed={addDispPref === "detailed"}
                onClick={() => setAddDispPref("detailed")}
              >
                {t("Detailed", "详细模式")}
              </button>
            </div>
            <div className="ws-picker-grid">
              {MODULE_TYPES.map((type) => {
                const meta = MODULES[type];
                const exists =
                  !meta.multi && layout.items.some((x) => x.type === type);
                return (
                  <button
                    key={type}
                    type="button"
                    className="ws-picker-card"
                    disabled={exists}
                    onClick={() => {
                      addModule(type, addSlot.x, addSlot.y, addSlot.w, addSlot.h);
                      setAddSlot(null);
                    }}
                  >
                    <span className="ws-row-inline ws-min0">
                      <span className="ws-picker-ico">
                        <ModIcon type={type} size={15} />
                      </span>
                      <span className="ws-picker-title">
                        {lang === "zh" ? meta.zh : meta.en}
                      </span>
                    </span>
                    {exists ? (
                      <span className="ws-pill">{t("Added", "已加")}</span>
                    ) : (
                      <Plus size={14} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
