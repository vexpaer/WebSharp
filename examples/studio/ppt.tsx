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
    d = h.data;
  const disk = useDeckSave(d);
  async function openDeck(f: File, target?: Target) {
    const deck = await importDeck(f);
    if (
      confirm(
        target
          ? "打开此演示并替换当前内容？Ctrl+S 会直接写回原件，未支持的动画、图表和版式可能丢失。保留原件请用 Ctrl+Shift+S 另存为。"
          : "导入常用文本、形状和图片，替换当前演示？",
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
    if (confirm("替换当前演示文稿？") && disk.bind()) {
      h.replace({ title: "未命名演示", slides: [slide()] });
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
          <Icon label="上一页" onClick={() => go(index - 1)}>
            <ChevronLeft />
          </Icon>
          {index + 1} / {d.slides.length}
          <Icon label="下一页" onClick={() => go(index + 1)}>
            <ChevronRight />
          </Icon>
          <Icon label="退出放映" onClick={stop}>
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
                    保存 <small>Ctrl+S</small>
                  </button>
                  <button onClick={() => void disk.save(true)}>
                    另存为… <small>Ctrl+Shift+S</small>
                  </button>
                  <button
                    onClick={() => {
                      if (!confirm("用示例替换当前演示文稿？") || !disk.bind())
                        return;
                      h.replace(starter());
                      go(0);
                    }}
                  >
                    载入示例
                  </button>
                </>
              }
            />
            <History history={h} />
            <button
              className="pptSave"
              title={`保存到本地 · Ctrl+S · ${disk.filename ?? pptName(d.title)}`}
              onClick={() => void disk.save()}
              data-status={disk.status}
              aria-label="保存演示文稿"
            >
              {disk.status === "已保存" ? (
                <Check />
              ) : disk.status === "保存失败" ? (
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
          放映
        </button>
        <Export items={{ [pptName(d.title)]: () => exportDeck(d) }} />
      </Header>
      <div className="toolbar">
        <button onClick={() => insert(slide(page.bg))}>
          <Plus />
          新幻灯片
        </button>
        <Icon
          label="复制幻灯片"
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
          label="删除幻灯片"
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
            const t = shape(
              "text",
              350,
              300,
              580,
              110,
              "#222222",
              "双击编辑文字",
              48,
              true,
            );
            add(t);
            edit(t.id);
          }}
        >
          <Type />
          文本
        </button>
        <button
          onClick={() => add(shape("rect", 400, 210, 400, 270, "#d68356"))}
        >
          <Square />
          矩形
        </button>
        <button
          onClick={() => add(shape("ellipse", 486, 210, 300, 300, "#8cbab0"))}
        >
          <Circle />
          圆形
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
          图片
        </button>
        <div className="fill" />
        <button aria-pressed={side} onClick={() => panel(!side)}>
          格式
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
              aria-label={"幻灯片 " + (i + 1)}
            >
              <small>{i + 1}</small>
              <Canvas page={s} />
            </button>
          ))}
          <div className="line">
            <Icon
              label="上移页面"
              disabled={!index}
              onClick={() => move(index - 1)}
            >
              <ChevronUp />
            </Icon>
            <Icon
              label="下移页面"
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
              placeholder="添加演讲者备注…"
              value={page.notes}
              onChange={(e) => update({ notes: e.target.value })}
            />
          )}
        </section>
        {side && (
          <aside className="pane right stack inspector">
            <div className="line">
              <h3>{item ? "对象格式" : "幻灯片格式"}</h3>
              <div className="fill" />
              <Icon label="关闭格式" onClick={() => panel(false)}>
                <X />
              </Icon>
            </div>
            <label className="line">
              背景色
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
                    颜色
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
                      aria-label="文字内容"
                      value={item.value}
                      onChange={(e) =>
                        patch(item.id, { value: e.target.value })
                      }
                    />
                    <div className="line">
                      <input
                        type="number"
                        aria-label="字号"
                        min={6}
                        max={300}
                        value={item.size}
                        onChange={(e) =>
                          patch(item.id, { size: Math.max(1, +e.target.value) })
                        }
                      />
                      <Icon
                        label="粗体"
                        active={item.bold}
                        onClick={() => patch(item.id, { bold: !item.bold })}
                      >
                        <Bold />
                      </Icon>
                      <Icon
                        label="斜体"
                        active={item.italic}
                        onClick={() => patch(item.id, { italic: !item.italic })}
                      >
                        <Italic />
                      </Icon>
                    </div>
                    <div className="line">
                      {[AlignLeft, AlignCenter, AlignRight].map((G, i) => (
                        <Icon
                          label={["左对齐", "居中", "右对齐"][i]}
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
                      {["水平位置", "垂直位置", "宽度", "高度", "旋转角度"][i]}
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
                    label="置于顶层"
                    onClick={() =>
                      update({
                        items: [...page.items.filter((x) => x !== item), item],
                      })
                    }
                  >
                    <ArrowUpToLine />
                  </Icon>
                  <Icon
                    label="置于底层"
                    onClick={() =>
                      update({
                        items: [item, ...page.items.filter((x) => x !== item)],
                      })
                    }
                  >
                    <ArrowDownToLine />
                  </Icon>
                  <Icon label="复制对象" onClick={duplicate}>
                    <Copy />
                  </Icon>
                  <Icon label="删除对象" onClick={remove}>
                    <Trash2 />
                  </Icon>
                </div>
              </>
            ) : (
              <>
                <h3>版式</h3>
                {["空白", "标题与正文", "左右分栏"].map((v, i) => (
                  <button
                    className="layoutOption"
                    key={i}
                    onClick={() => {
                      if (page.items.length && !confirm("替换本页内容？"))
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
                              "演示标题",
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
                              "双击编辑内容",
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
                <small>单击选择对象，拖动调整位置。双击文本即可编辑。</small>
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="foot">
        第 {index + 1} 页，共 {d.slides.length} 页<span className="fill" />
        {h.status === "已存于此设备"
          ? "草稿已自动保存"
          : h.status === "保存中…"
            ? "正在保存草稿…"
            : h.status}
        <button onClick={() => note(!notes)}>
          <StickyNote />
          备注
        </button>
      </footer>
    </div>
  );
}
mount("ppt", Slides);
