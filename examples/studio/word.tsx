import { useEffect, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Underline from "@tiptap/extension-underline";
import TextAlign from "@tiptap/extension-text-align";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import {
  Bold,
  Italic,
  Underline as Under,
  Strikethrough,
  List,
  ListOrdered,
  AlignLeft,
  AlignRight,
  AlignCenter,
  ImagePlus,
  Table2,
  Link2,
  Printer,
  Search,
  PanelLeft,
  Undo2,
  Redo2,
  Plus,
  Minus,
  Quote,
  Trash2,
  X,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  mount,
  Icon,
  Files,
  Header,
  Export,
  choose,
  useProject,
  useApp,
  dataURL,
} from "./common";
import { readDoc, writeDoc } from "./docx";
import "./word.css";
const Typography = TextStyle.extend({
  addAttributes() {
    return {
      fontFamily: {
        default: null,
        parseHTML: (el) => el.style.fontFamily || null,
        renderHTML: (a) =>
          a.fontFamily ? { style: "font-family: " + a.fontFamily } : {},
      },
      fontSize: {
        default: null,
        parseHTML: (el) => el.style.fontSize || null,
        renderHTML: (a) =>
          a.fontSize ? { style: "font-size: " + a.fontSize } : {},
      },
    };
  },
});
const sample = () => ({
  title: "海岸观察笔记",
  html: "<h1>潮水退去以后</h1><p><em>海岸观察笔记　·　十月，东岸</em></p><p>天还没亮，潮水已经退到了防波堤的尽头。沿着湿润的沙滩往北走，脚下偶尔传来空心的轻响。那是昨夜留在沙面上的一层薄壳，还来不及被风吹散。</p><h2>潮间带的清晨</h2><p>我们把第一根标尺插在岩石旁。一个小时里，水线缓慢移动了三次。退潮时露出的浅水洼里，细小的虾群在海藻的阴影下聚拢。只要稍微蹲低一点，就能看见它们透明的触须。</p><blockquote><p>同一片海滩，每天只有几分钟看起来像昨天。</p></blockquote><h2>下一次出发</h2><ul><li><p>在同一块礁石旁记录水线和风向。</p></li><li><p>沿北侧步道拍摄固定机位的照片。</p></li><li><p>带上细头铅笔和防水记录纸。</p></li></ul><p></p>",
});
function Word() {
  const project = useProject("studio.word.1", sample);
  return project.ready ? <Writer project={project} /> : null;
}
function Writer({
  project: p,
}: {
  project: ReturnType<typeof useProject<ReturnType<typeof sample>>>;
}) {
  const { run, notice } = useApp();
  const [scale, zoom] = useState(100),
    [outline, toggle] = useState(innerWidth > 930),
    [find, search] = useState(false),
    [term, query] = useState(""),
    [replacement, replace] = useState(""),
    [index, focus] = useState(0);
  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      Typography,
      Color,
      Link.configure({ openOnClick: false, autolink: false }),
      Image.configure({ allowBase64: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
    ],
    content: p.data.html,
    onUpdate: ({ editor }) =>
      p.change((d) => ({ ...d, html: editor.getHTML() }), false),
    editorProps: { attributes: { "aria-label": "正文", spellcheck: "false" } },
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "f") {
          e.preventDefault();
          search(true);
        }
        if (e.key === "s") {
          e.preventDefault();
          notice("自动保存已开启，可从导出菜单下载文稿");
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!editor) return null;
  const ed = editor,
    chain = () => ed.chain().focus(),
    { title, html } = p.data;
  function load(title: string, html: string) {
    ed.commands.setContent(html);
    p.change({ title, html: ed.getHTML() }, false);
  }
  const headings: { text: string; level: number; pos: number }[] = [],
    hits: { from: number; to: number }[] = [];
  ed.state.doc.descendants((n, pos) => {
    if (n.type.name === "heading")
      headings.push({ text: n.textContent, level: n.attrs.level, pos });
    if (term && n.isText) {
      let at = 0;
      while ((at = n.text!.indexOf(term, at)) !== -1) {
        hits.push({ from: pos + at, to: pos + at + term.length });
        at += term.length;
      }
    }
  });
  function go(i: number) {
    if (!hits.length) return;
    const j = (i + hits.length) % hits.length;
    focus(j);
    chain().setTextSelection(hits[j]).scrollIntoView().run();
  }
  const btn = (
    label: string,
    G: typeof Bold,
    action: () => unknown,
    mark?: string,
  ) => (
    <Icon
      label={label}
      active={mark ? ed.isActive(mark) : undefined}
      onClick={action}
    >
      <G />
    </Icon>
  );
  const count = ed.getText().replace(/\s/g, "").length;
  return (
    <div className="shell">
      <Header
        title={title}
        rename={(title) => p.change((d) => ({ ...d, title }), false)}
        leading={
          <>
            <Files
              reset={() => {
                if (confirm("新建文稿会替换当前草稿，是否继续？"))
                  load("未命名文稿", "<p></p>");
              }}
              accept=".docx,.txt,.html,.htm"
              open={async (f) => {
                const html = await readDoc(f);
                if (confirm("打开文件并替换当前草稿？"))
                  load(f.name.replace(/\.[^.]+$/, ""), html);
              }}
              extra={
                <button onClick={() => load(sample().title, sample().html)}>
                  载入示例
                </button>
              }
            />
            <div className="history line">
              {btn("撤销", Undo2, () => chain().undo().run())}
              {btn("重做", Redo2, () => chain().redo().run())}
            </div>
          </>
        }
      >
        {btn("查找和替换", Search, () => search(!find))}
        {btn("打印或存为 PDF", Printer, () => window.print())}
        <Export
          items={{
            [title + ".docx"]: () => writeDoc(ed.getHTML(), title),
            [title + ".html"]: async () =>
              new Blob(
                [
                  '<!doctype html><meta charset="utf-8"><article>',
                  html,
                  "</article>",
                ],
                { type: "text/html" },
              ),
            [title + ".txt"]: async () =>
              new Blob([ed.getText()], { type: "text/plain" }),
          }}
        />
      </Header>
      <div
        className="toolbar"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) e.preventDefault();
        }}
      >
        {btn("文档大纲", PanelLeft, () => toggle(!outline))}
        <div className="divider" />
        <select
          aria-label="段落样式"
          value={ed.getAttributes("heading").level || 0}
          onChange={(e) => {
            const level = Number(e.target.value) as 1 | 2 | 3;
            if (level) chain().setHeading({ level }).run();
            else chain().setParagraph().run();
          }}
        >
          {["正文", "标题 1", "标题 2", "标题 3"].map((s, i) => (
            <option key={s} value={i}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label="字体"
          value={ed.getAttributes("textStyle").fontFamily || ""}
          onChange={(e) =>
            chain().setMark("textStyle", { fontFamily: e.target.value }).run()
          }
        >
          <option value="">系统字体</option>
          <option value="Microsoft YaHei">微软雅黑</option>
          <option value="SimSun">宋体</option>
          <option value="KaiTi">楷体</option>
          <option value="Georgia">Georgia</option>
          <option value="Arial">Arial</option>
          <option value="Consolas">Consolas</option>
        </select>
        <select
          aria-label="字号"
          value={ed.getAttributes("textStyle").fontSize || ""}
          onChange={(e) =>
            chain().setMark("textStyle", { fontSize: e.target.value }).run()
          }
        >
          <option value="">字号</option>
          {[9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 56, 72].map(
            (size) => (
              <option key={size} value={size + "pt"}>
                {size}
              </option>
            ),
          )}
        </select>
        <div className="divider" />
        {btn("粗体", Bold, () => chain().toggleBold().run(), "bold")}
        {btn("斜体", Italic, () => chain().toggleItalic().run(), "italic")}
        {btn(
          "下划线",
          Under,
          () => chain().toggleUnderline().run(),
          "underline",
        )}
        {btn(
          "删除线",
          Strikethrough,
          () => chain().toggleStrike().run(),
          "strike",
        )}
        <input
          type="color"
          title="文字颜色"
          value={ed.getAttributes("textStyle").color || "#202126"}
          onChange={(e) => chain().setColor(e.target.value).run()}
        />
        <div className="divider" />
        {btn("左对齐", AlignLeft, () => chain().setTextAlign("left").run())}
        {btn("居中", AlignCenter, () => chain().setTextAlign("center").run())}
        {btn("右对齐", AlignRight, () => chain().setTextAlign("right").run())}
        <div className="divider" />
        {btn(
          "项目符号",
          List,
          () => chain().toggleBulletList().run(),
          "bulletList",
        )}
        {btn(
          "编号",
          ListOrdered,
          () => chain().toggleOrderedList().run(),
          "orderedList",
        )}
        {btn(
          "引用",
          Quote,
          () => chain().toggleBlockquote().run(),
          "blockquote",
        )}
        <div className="divider" />
        {btn(
          "插入链接",
          Link2,
          () => {
            const href = prompt(
              "输入 HTTPS 链接，留空移除",
              ed.getAttributes("link").href || "https://",
            );
            if (href === "") chain().unsetLink().run();
            else if (href && /^https?:\/\//.test(href))
              chain().extendMarkRange("link").setLink({ href }).run();
          },
          "link",
        )}
        {btn("插入图片", ImagePlus, () =>
          run(async () => {
            const [f] = await choose("image/jpeg,image/png,image/webp");
            if (f)
              chain()
                .setImage({ src: await dataURL(f) })
                .run();
          }),
        )}
        {btn("插入表格", Table2, () =>
          chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
        )}
        {ed.isActive("table") && (
          <>
            <button onClick={() => chain().addRowAfter().run()}>加行</button>
            <button onClick={() => chain().addColumnAfter().run()}>加列</button>
            <button onClick={() => chain().deleteRow().run()}>删行</button>
            <button onClick={() => chain().deleteColumn().run()}>删列</button>
            {btn("删除表格", Trash2, () => chain().deleteTable().run())}
          </>
        )}
      </div>
      {find && (
        <div className="toolbar search">
          <input
            autoFocus
            placeholder="查找"
            value={term}
            onChange={(e) => {
              query(e.target.value);
              focus(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") go(index);
              if (e.key === "Escape") search(false);
            }}
          />
          <small>{hits.length} 项</small>
          {btn("上一个", ChevronUp, () => go(index - 1))}
          {btn("下一个", ChevronDown, () => go(index + 1))}
          <input
            placeholder="替换为"
            value={replacement}
            onChange={(e) => replace(e.target.value)}
          />
          <button
            disabled={!hits.length}
            onClick={() => {
              const tr = ed.state.tr;
              for (const h of [...hits].reverse())
                tr.insertText(replacement, h.from, h.to);
              ed.view.dispatch(tr);
              focus(0);
            }}
          >
            全部替换
          </button>
          {btn("关闭查找", X, () => search(false))}
        </div>
      )}
      <div className="desk fill">
        {outline && (
          <aside className="pane">
            <h3>文档大纲</h3>
            {headings.map((h) => (
              <button
                key={h.pos}
                style={{ paddingLeft: 10 + 14 * (h.level - 1) }}
                onClick={() =>
                  chain()
                    .setTextSelection(h.pos + 1)
                    .scrollIntoView()
                    .run()
                }
              >
                {h.text}
              </button>
            ))}
            {!headings.length && <small>添加标题后会显示在这里</small>}
          </aside>
        )}
        <div className="paperScroll scroll fill">
          <div className="paper" style={{ zoom: scale / 100 }}>
            <EditorContent editor={ed} />
          </div>
        </div>
      </div>
      <footer className="foot">
        <span>{count} 字符</span>
        <span>·</span>
        {p.status}
        <div className="fill" />
        {btn("缩小", Minus, () => zoom(Math.max(40, scale - 10)))}
        <input
          type="range"
          aria-label="缩放"
          min="40"
          max="180"
          value={scale}
          onChange={(e) => zoom(+e.target.value)}
        />
        {btn("放大", Plus, () => zoom(Math.min(180, scale + 10)))}
        <button onClick={() => zoom(100)}>{scale}%</button>
      </footer>
    </div>
  );
}
mount("word", Word);
