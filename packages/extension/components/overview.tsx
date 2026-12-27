import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Columns2,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Plus,
  RotateCcw,
  Square,
} from "lucide-react";
import type { Translate } from "../categories";

const widgets = {
  status: ["Runtime", "运行时"],
  resources: ["Resources", "本机资源"],
  sites: ["Sites", "网站状态"],
  activity: ["Activity", "最近操作"],
  processes: ["Processes", "进程"],
  workspace: ["Workspace", "工作区"],
} as const;
type Widget = keyof typeof widgets;
type Slot = { id: Widget; wide: boolean };
const defaults: Slot[] = [
  { id: "status", wide: false },
  { id: "resources", wide: false },
  { id: "sites", wide: false },
  { id: "activity", wide: false },
];
function readLayout(value: unknown): Slot[] {
  if (!Array.isArray(value)) return defaults;
  const result: Slot[] = [];
  for (const slot of value) {
    if (
      slot &&
      Object.hasOwn(widgets, slot.id) &&
      !result.some((x) => x.id === slot.id)
    )
      result.push({ id: slot.id, wide: slot.wide === true });
  }
  return result.length ? result : defaults;
}

export function OverviewBoard({
  t,
  modules,
  refresh,
  notice,
}: {
  t: Translate;
  modules: Record<Widget, ReactNode>;
  refresh: ReactNode;
  notice: ReactNode;
}) {
  const [slots, setSlots] = useState(defaults);
  const [editing, edit] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [dragging, drag] = useState<Widget>();
  const [target, highlight] = useState<Widget>();
  useEffect(() => {
    let active = true;
    const changed = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "local" && changes.overviewLayout) {
        active = false;
        setSlots(readLayout(changes.overviewLayout.newValue));
        setReady(true);
      }
    };
    chrome.storage.onChanged.addListener(changed);
    void chrome.storage.local
      .get("overviewLayout")
      .then(({ overviewLayout }) => {
        if (active) {
          setSlots(readLayout(overviewLayout));
          setReady(true);
        }
      })
      .catch(() => setError(true));
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);
  function save(next: Slot[]) {
    setError(false);
    setSlots(next);
    void chrome.storage.local
      .set({ overviewLayout: next })
      .catch(() => setError(true));
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= slots.length || from === to) return;
    const next = slots.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  }
  return (
    <div className="ws-page-wrap">
      <div className="ws-page-head">
        <h1 className="ws-page-title">{t("Overview", "概览")}</h1>
        <div className="ws-page-actions">
          {editing ? (
            <button className="ws-btn ghost sm" onClick={() => save(defaults)}>
              <RotateCcw size={14} />
              {t("Reset layout", "恢复布局")}
            </button>
          ) : (
            refresh
          )}
          <button
            className={`ws-btn ${editing ? "primary" : "tonal"} sm`}
            disabled={!ready}
            onClick={() => edit(!editing)}
          >
            {editing ? <Check size={15} /> : <LayoutGrid size={15} />}
            {editing ? t("Done", "完成") : t("Edit layout", "编辑布局")}
          </button>
        </div>
      </div>
      {notice}
      {error && (
        <div role="alert">
          {t("Layout storage unavailable", "无法读写布局设置")}
        </div>
      )}
      {editing && (
        <div className="ws-row-inline ws-wrap">
          <span className="ws-muted-sm">
            {t("Drag to reorder", "拖动模块调整顺序")}
          </span>
          {(Object.keys(widgets) as Widget[])
            .filter((id) => !slots.some((x) => x.id === id))
            .map((id) => (
              <button
                key={id}
                className="ws-btn soft sm"
                onClick={() => save([...slots, { id, wide: false }])}
              >
                <Plus size={14} />
                {t(widgets[id][0], widgets[id][1])}
              </button>
            ))}
        </div>
      )}
      <div className="ws-overview-grid">
        {slots.map(({ id, wide }, i) => (
          <section
            className="ws-tile ws-overview-tile"
            data-widget={id}
            data-wide={wide}
            key={id}
            data-target={target === id && dragging !== id}
            aria-label={t(widgets[id][0], widgets[id][1])}
            draggable={editing}
            onDragStart={(e) => {
              drag(id);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", id);
            }}
            onDragOver={(e) => {
              if (dragging) {
                e.preventDefault();
                highlight(id);
              }
            }}
            onDragEnd={() => {
              drag(undefined);
              highlight(undefined);
            }}
            onDrop={(e) => {
              e.preventDefault();
              move(
                slots.findIndex((x) => x.id === dragging),
                i,
              );
              drag(undefined);
              highlight(undefined);
            }}
          >
            {editing && (
              <div className="ws-widget-tools">
                <GripVertical size={16} />
                <b>{t(widgets[id][0], widgets[id][1])}</b>
                <button
                  className="ws-icon-btn"
                  title={t("Move earlier", "前移")}
                  disabled={!i}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowLeft size={15} />
                </button>
                <button
                  className="ws-icon-btn"
                  title={t("Move later", "后移")}
                  disabled={i === slots.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowRight size={15} />
                </button>
                <button
                  className="ws-icon-btn"
                  title={
                    wide ? t("Half width", "半宽") : t("Full width", "整行")
                  }
                  onClick={() =>
                    save(
                      slots.map((s) =>
                        s.id === id ? { ...s, wide: !wide } : s,
                      ),
                    )
                  }
                >
                  {wide ? <Columns2 size={15} /> : <Square size={15} />}
                </button>
                <button
                  className="ws-icon-btn"
                  title={t("Hide module", "隐藏模块")}
                  disabled={slots.length === 1}
                  onClick={() => save(slots.filter((s) => s.id !== id))}
                >
                  <EyeOff size={15} />
                </button>
              </div>
            )}
            <div className="ws-widget-content" inert={editing}>
              {modules[id]}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
