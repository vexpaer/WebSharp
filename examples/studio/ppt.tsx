import { useState, useEffect, useRef, type PointerEvent } from "react";
import {
  Type,
  Square,
  Circle,
  ImagePlus,
  ChevronUp,
  ChevronDown,
  Plus,
  Copy,
  Trash2,
  Play,
  ArrowUpToLine,
  ArrowDownToLine,
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  X,
  ChevronRight,
  ChevronLeft,
  StickyNote,
  Save,
  Check,
  AlertCircle,
} from "lucide-react";
import {
  mount,
  Header,
  History,
  Icon,
  Files,
  Export,
  useProject,
  useApp,
  choose,
  dataURL,
  editing,
  uid,
} from "./common";
import { useLang } from "./i18n";
import {
  starter,
  slide,
  shape,
  exportDeck,
  importDeck,
  type Item,
  type Slide,
} from "./deck";
import "./ppt.css";
import { useDeckSave, pptName, type Target } from "./saveDeck";

function block(it: Item): React.CSSProperties {
  return {
    width: it.w,
    height: it.h,
    top: it.y,
    left: it.x,
    transform: "rotate(" + it.rotate + "deg)",
    background:
      it.kind === "rect" || it.kind === "ellipse" ? it.color : undefined,
    borderRadius: it.kind === "ellipse" ? "50%" : undefined,
    fontSize: it.size,
    fontWeight: it.bold ? 700 : 400,
    fontStyle: it.italic ? "italic" : "normal",
    color: it.color,
    textAlign: it.align,
  };
}
function content(it: Item) {
  return it.kind === "image" ? (
    <img draggable={false} src={it.value} />
  ) : it.kind === "text" ? (
    <span>{it.value}</span>
  ) : null;
}
function Canvas({
  page,
  children,
  zoom = 1,
}: {
  page: Slide;
  children?: React.ReactNode;
  zoom?: number;
}) {
  const el = useRef<HTMLDivElement>(null),
    [scale, fit] = useState(0.5);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      fit(e.contentRect.width / 1280),
    );
    observer.observe(el.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="slideFrame" ref={el}>
      <div
        className="slideSurface"
        style={{
          background: page.bg,
          transform: "scale(" + scale * zoom + ")",
        }}
      >
        {children ??
          page.items.map((it) => (
            <div key={it.id} className="object" style={block(it)}>
              {content(it)}
            </div>
          ))}
      </div>
    </div>
  );
}

function Slides() {
  const h = useProject("studio.ppt.1", starter),
    { run } = useApp(),
    { t } = useLang(),
    d = h.data;
  const disk = useDeckSave(d);
  async function openDeck(f: File, target?: Target) {
    const deck = await importDeck(f);
    if (
      confirm(
        target
          ? t(
              "打开此演示并替换当前内容？Ctrl+S 会直接写回原件，未支持的动画、图表和版式可能丢失。保留原件请用 Ctrl+Shift+S 另存为。",
              "Open this presentation and replace current content? Ctrl+S writes back to the original file; unsupported animations or charts may be lost. Use Ctrl+Shift+S to Save As.",
            )
          : t(
              "导入常用文本、形状和图片，替换当前演示？",
              "Import text, shapes, and images and replace the current presentation?",
            ),
      ) &&
      disk.bind(deck, target)
    ) {
      h.replace(deck);
      go(0);
    }
  }
  const [idx, navigate] = useState(0),
    [selected, select] = useState(""),
    [text, edit] = useState(""),
    [present, play] = useState(false),
    [notes, note] = useState(true),
    [side, panel] = useState(innerWidth > 900);
  const index = Math.min(idx, d.slides.length - 1),
    page = d.slides[index],
    item = page.items.find((it) => it.id === selected);
  function go(n: number) {
    navigate(Math.max(0, Math.min(n, d.slides.length - 1)));
    select("");
    edit("");
  }
  function update(p: Partial<Slide>, remember = true) {
    h.change(
      (deck) => ({
        ...deck,
        slides: deck.slides.map((s, i) => (i === index ? { ...s, ...p } : s)),
      }),
      remember,
    );
  }
  function patch(id: string, attrs: Partial<Item>, remember = true) {
    h.change(
      (deck) => ({
        ...deck,
        slides: deck.slides.map((s, i) =>
          i === index
            ? {
                ...s,
                items: s.items.map((x) =>
                  x.id === id ? { ...x, ...attrs } : x,
                ),
              }
            : s,
        ),
      }),
      remember,
    );
  }
  function add(it: Item) {
    update({ items: [...page.items, it] });
    select(it.id);
    panel(innerWidth > 760);
  }
  function duplicate() {
    if (item) add({ ...item, id: uid(), x: item.x + 18, y: item.y + 18 });
  }
  function remove() {
    update({ items: page.items.filter((x) => x !== item) });
    select("");
  }
  function insert(s: Slide) {
    const slides = [...d.slides];
    slides.splice(index + 1, 0, s);
    h.change({ ...d, slides });
    navigate(index + 1);
    select("");
  }
  function move(n: number) {
    if (n < 0 || n >= d.slides.length) return;
    const slides = [...d.slides];
    slides.splice(index, 1);
    slides.splice(n, 0, page);
    h.change({ ...d, slides });
    go(n);
  }
  function reset() {
    if (confirm(t("替换当前演示文稿？", "Replace current presentation?")) && disk.bind()) {
      h.replace({ title: t("未命名演示", "Untitled Deck"), slides: [slide()] });
      go(0);
    }
  }
  function stop() {
    play(false);
    if (document.fullscreenElement) void document.exitFullscreen();
  }
  function drag(e: PointerEvent, it: Item, resize = false) {
    if (e.button !== 0 || text === it.id) return;
    e.preventDefault();
    e.stopPropagation();
    select(it.id);
    edit("");
    const scale =
      e.currentTarget.closest(".slideSurface")!.getBoundingClientRect().width /
      1280;
    let first = true;
    function motion(event: globalThis.PointerEvent) {
      const dx = Math.round((event.clientX - e.clientX) / scale),
        dy = Math.round((event.clientY - e.clientY) / scale);
      if (first && Math.abs(dx) + Math.abs(dy) < 3) return;
      patch(
        it.id,
        resize
          ? { w: Math.max(20, it.w + dx), h: Math.max(20, it.h + dy) }
          : {
              x: Math.min(1260, Math.max(-it.w + 20, it.x + dx)),
              y: Math.min(700, Math.max(-it.h + 20, it.y + dy)),
            },
        first,
      );
      first = false;
    }
    const done = () => {
      window.removeEventListener("pointermove", motion);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
    };
    window.addEventListener("pointermove", motion);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "s"
      ) {
        e.preventDefault();
        if (h.ready && !e.repeat) void disk.save(e.shiftKey);
        return;
      }
      if (editing(e)) return;
      if (e.key === "Escape") {
        if (present) stop();
        else select("");
        return;
      }
      if (present || !item) {
        if (["ArrowRight", "ArrowDown", " "].includes(e.key)) go(index + 1);
        if (["ArrowLeft", "ArrowUp"].includes(e.key)) go(index - 1);
        return;
      }
      if (["Delete", "Backspace"].includes(e.key)) remove();
      if (e.key === "d" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        duplicate();
      }
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        patch(item.id, {
          x:
            item.x +
            step * (+(e.key === "ArrowRight") - +(e.key === "ArrowLeft")),
          y:
            item.y + step * (+(e.key === "ArrowDown") - +(e.key === "ArrowUp")),
        });
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  if (!h.ready) return null;
  if (present)
    return (
      <div className="show" onClick={() => go(index + 1)}>
        <Canvas page={page} />
        <div className="line" onClick={(e) => e.stopPropagation()}>
          <Icon label={t("上一页", "Previous Slide")} onClick={() => go(index - 1)}>
            <ChevronLeft />
          </Icon>
          {index + 1} / {d.slides.length}
          <Icon label={t("下一页", "Next Slide")} onClick={() => go(index + 1)}>
            <ChevronRight />
          </Icon>
          <Icon label={t("退出放映", "Exit Slideshow")} onClick={stop}>
            <X />
          </Icon>
        </div>
      </div>
    );
  return (
    <div className="shell">
      <Header
        title={d.title}
        rename={(title) => h.change({ ...d, title }, false)}
        leading={
          <>
            <Files
              accept=".pptx"
              reset={reset}
              open={openDeck}
              pick={disk.pick ? () => disk.pick!(openDeck) : undefined}
              pickNative={
                disk.pickNative ? () => disk.pickNative!(openDeck) : undefined
              }
              extra={
                <>
                  <button onClick={() => void disk.save()}>
                    {t("保存", "Save")} <small>Ctrl+S</small>
                  </button>
                  <button onClick={() => void disk.save(true)}>
                    {t("另存为…", "Save As…")} <small>Ctrl+Shift+S</small>
                  </button>
                  <button
                    onClick={() => {
                      if (
                        !confirm(
                          t(
                            "用示例替换当前演示文稿？",
                            "Replace current presentation with sample?",
                          ),
                        ) ||
                        !disk.bind()
                      )
                        return;
                      h.replace(starter());
                      go(0);
                    }}
                  >
                    {t("载入示例", "Load Sample")}
                  </button>
                </>
              }
            />
            <History history={h} />
            <button
              className="pptSave"
              title={`${t("保存到本地", "Save to disk")} · Ctrl+S · ${disk.filename ?? pptName(d.title)}`}
              onClick={() => void disk.save()}
              data-status={disk.status}
              aria-label={t("保存演示文稿", "Save presentation")}
            >
              {disk.statusKey === "saved" ? (
                <Check />
              ) : disk.statusKey === "error" ? (
                <AlertCircle />
              ) : (
                <Save />
              )}
              <span role="status">{disk.status}</span>
            </button>
          </>
        }
      >
        <button
          onClick={() => {
            play(true);
            void document.documentElement.requestFullscreen().catch(() => {});
          }}
        >
          <Play />
          {t("放映", "Present")}
        </button>
        <Export items={{ [pptName(d.title)]: () => exportDeck(d) }} />
      </Header>
      <div className="toolbar">
        <button onClick={() => insert(slide(page.bg))}>
          <Plus />
          {t("新幻灯片", "New Slide")}
        </button>
        <Icon
          label={t("复制幻灯片", "Duplicate Slide")}
          onClick={() =>
            insert({
              ...page,
              id: uid(),
              items: page.items.map((it) => ({ ...it, id: uid() })),
            })
          }
        >
          <Copy />
        </Icon>
        <Icon
          label={t("删除幻灯片", "Delete Slide")}
          disabled={d.slides.length === 1}
          onClick={() => {
            h.change({ ...d, slides: d.slides.filter((x) => x !== page) });
            go(index - 1);
          }}
        >
          <Trash2 />
        </Icon>
        <div className="divider" />
        <button
          onClick={() => {
            const txt = shape(
              "text",
              350,
              300,
              580,
              110,
              "#222222",
              t("双击编辑文字", "Double-click to edit"),
              48,
              true,
            );
            add(txt);
            edit(txt.id);
          }}
        >
          <Type />
          {t("文本", "Text")}
        </button>
        <button
          onClick={() => add(shape("rect", 400, 210, 400, 270, "#d68356"))}
        >
          <Square />
          {t("矩形", "Rectangle")}
        </button>
        <button
          onClick={() => add(shape("ellipse", 486, 210, 300, 300, "#8cbab0"))}
        >
          <Circle />
          {t("圆形", "Ellipse")}
        </button>
        <button
          onClick={() =>
            run(async () => {
              const [f] = await choose("image/png,image/jpeg,image/webp");
              if (f)
                add(
                  shape(
                    "image",
                    320,
                    180,
                    640,
                    360,
                    "#ffffff",
                    await dataURL(f),
                  ),
                );
            })
          }
        >
          <ImagePlus />
          {t("图片", "Image")}
        </button>
        <div className="fill" />
        <button aria-pressed={side} onClick={() => panel(!side)}>
          {t("格式", "Format")}
        </button>
      </div>
      <div className="deckWork fill">
        <aside className="pane slides">
          {d.slides.map((s, i) => (
            <button
              key={s.id}
              draggable
              onDragStart={(e) => {
                go(i);
                e.dataTransfer.setData("text/plain", String(i));
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                move(i);
              }}
              className={i === index ? "chosen" : ""}
              onClick={() => go(i)}
              aria-label={t("幻灯片 ", "Slide ") + (i + 1)}
            >
              <small>{i + 1}</small>
              <Canvas page={s} />
            </button>
          ))}
          <div className="line">
            <Icon
              label={t("上移页面", "Move Slide Up")}
              disabled={!index}
              onClick={() => move(index - 1)}
            >
              <ChevronUp />
            </Icon>
            <Icon
              label={t("下移页面", "Move Slide Down")}
              disabled={index === d.slides.length - 1}
              onClick={() => move(index + 1)}
            >
              <ChevronDown />
            </Icon>
          </div>
        </aside>
        <section className="central fill">
          <div
            className="board fill"
            onPointerDown={() => {
              select("");
              edit("");
            }}
          >
            <Canvas page={page}>
              {page.items.map((it) => (
                <div
                  key={it.id}
                  style={block(it)}
                  className={
                    "object editable " + (it === item ? "selectedObj" : "")
                  }
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    drag(e, it);
                  }}
                  onDoubleClick={() => {
                    if (it.kind === "text") edit(it.id);
                  }}
                >
                  {text === it.id ? (
                    <textarea
                      autoFocus
                      onFocus={(e) => e.target.select()}
                      value={it.value}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") edit("");
                      }}
                      onChange={(e) => patch(it.id, { value: e.target.value })}
                      onBlur={() => edit("")}
                    />
                  ) : (
                    content(it)
                  )}
                  {it === item && (
                    <i
                      className="resize"
                      onPointerDown={(e) => drag(e, it, true)}
                    />
                  )}
                </div>
              ))}
            </Canvas>
          </div>
          {notes && (
            <textarea
              className="notes"
              placeholder={t("添加演讲者备注…", "Add speaker notes…")}
              value={page.notes}
              onChange={(e) => update({ notes: e.target.value })}
            />
          )}
        </section>
        {side && (
          <aside className="pane right stack inspector">
            <div className="line">
              <h3>
                {item
                  ? t("对象格式", "Object Format")
                  : t("幻灯片格式", "Slide Format")}
              </h3>
              <div className="fill" />
              <Icon
                label={t("关闭格式", "Close Format")}
                onClick={() => panel(false)}
              >
                <X />
              </Icon>
            </div>
            <label className="line">
              {t("背景色", "Background")}
              <span className="fill" />
              <input
                type="color"
                value={page.bg}
                onChange={(e) => update({ bg: e.target.value })}
              />
            </label>
            {item ? (
              <>
                {item.kind !== "image" && (
                  <label className="line">
                    {t("颜色", "Color")}
                    <span className="fill" />
                    <input
                      type="color"
                      value={item.color}
                      onChange={(e) =>
                        patch(item.id, { color: e.target.value })
                      }
                    />
                  </label>
                )}
                {item.kind === "text" && (
                  <>
                    <textarea
                      aria-label={t("文字内容", "Text content")}
                      value={item.value}
                      onChange={(e) =>
                        patch(item.id, { value: e.target.value })
                      }
                    />
                    <div className="line">
                      <input
                        type="number"
                        aria-label={t("字号", "Font size")}
                        min={6}
                        max={300}
                        value={item.size}
                        onChange={(e) =>
                          patch(item.id, { size: Math.max(1, +e.target.value) })
                        }
                      />
                      <Icon
                        label={t("粗体", "Bold")}
                        active={item.bold}
                        onClick={() => patch(item.id, { bold: !item.bold })}
                      >
                        <Bold />
                      </Icon>
                      <Icon
                        label={t("斜体", "Italic")}
                        active={item.italic}
                        onClick={() => patch(item.id, { italic: !item.italic })}
                      >
                        <Italic />
                      </Icon>
                    </div>
                    <div className="line">
                      {[AlignLeft, AlignCenter, AlignRight].map((G, i) => (
                        <Icon
                          label={
                            [
                              t("左对齐", "Align Left"),
                              t("居中", "Align Center"),
                              t("右对齐", "Align Right"),
                            ][i]
                          }
                          key={i}
                          onClick={() =>
                            patch(item.id, {
                              align: (["left", "center", "right"] as const)[i],
                            })
                          }
                        >
                          <G />
                        </Icon>
                      ))}
                    </div>
                  </>
                )}
                <div className="coords">
                  {(["x", "y", "w", "h", "rotate"] as const).map((k, i) => (
                    <label key={k}>
                      {
                        [
                          t("水平位置", "X"),
                          t("垂直位置", "Y"),
                          t("宽度", "Width"),
                          t("高度", "Height"),
                          t("旋转角度", "Rotation"),
                        ][i]
                      }
                      <input
                        type="number"
                        value={Math.round(item[k])}
                        onChange={(e) =>
                          patch(item.id, {
                            [k]: Math.max(
                              k === "w" || k === "h" ? 1 : -4096,
                              Math.min(4096, +e.target.value),
                            ),
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <div className="line">
                  <Icon
                    label={t("置于顶层", "Bring to Front")}
                    onClick={() =>
                      update({
                        items: [...page.items.filter((x) => x !== item), item],
                      })
                    }
                  >
                    <ArrowUpToLine />
                  </Icon>
                  <Icon
                    label={t("置于底层", "Send to Back")}
                    onClick={() =>
                      update({
                        items: [item, ...page.items.filter((x) => x !== item)],
                      })
                    }
                  >
                    <ArrowDownToLine />
                  </Icon>
                  <Icon label={t("复制对象", "Duplicate")} onClick={duplicate}>
                    <Copy />
                  </Icon>
                  <Icon label={t("删除对象", "Delete")} onClick={remove}>
                    <Trash2 />
                  </Icon>
                </div>
              </>
            ) : (
              <>
                <h3>{t("版式", "Layout")}</h3>
                {[
                  t("空白", "Blank"),
                  t("标题与正文", "Title & Body"),
                  t("左右分栏", "Two Columns"),
                ].map((v, i) => (
                  <button
                    className="layoutOption"
                    key={i}
                    onClick={() => {
                      if (
                        page.items.length &&
                        !confirm(
                          t("替换本页内容？", "Replace this slide's content?"),
                        )
                      )
                        return;
                      const items = i
                        ? [
                            shape(
                              "text",
                              78,
                              90,
                              1050,
                              120,
                              "#1e3845",
                              t("演示标题", "Slide Title"),
                              66,
                              true,
                            ),
                            shape(
                              "text",
                              80,
                              250,
                              i === 1 ? 1120 : 500,
                              300,
                              "#294a5c",
                              t("双击编辑内容", "Double-click to edit"),
                              34,
                            ),
                          ]
                        : [];
                      if (i === 2)
                        items.push(
                          shape("rect", 650, 200, 560, 420, "#c9d9dd"),
                        );
                      update({ bg: "#ffffff", items });
                    }}
                  >
                    {v}
                  </button>
                ))}
                <small>
                  {t(
                    "单击选择对象，拖动调整位置。双击文本即可编辑。",
                    "Click to select, drag to move. Double-click text to edit.",
                  )}
                </small>
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="foot">
        {t(
          `第 ${index + 1} 页，共 ${d.slides.length} 页`,
          `Slide ${index + 1} of ${d.slides.length}`,
        )}
        <span className="fill" />
        {h.statusKey === "saved"
          ? t("草稿已自动保存", "Draft auto-saved")
          : h.statusKey === "saving"
            ? t("正在保存草稿…", "Saving draft…")
            : h.status}
        <button onClick={() => note(!notes)}>
          <StickyNote />
          {t("备注", "Notes")}
        </button>
      </footer>
    </div>
  );
}
mount("ppt", Slides);
