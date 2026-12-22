import pptxgen from "pptxgenjs";
import JSZip from "jszip";
import { uid } from "./common";
import { L } from "./i18n";
import { scene } from "./scenes";
export type Item = {
  id: string;
  kind: "text" | "rect" | "ellipse" | "image";
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  size: number;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  value: string;
  rotate: number;
};
export type Slide = { id: string; bg: string; items: Item[]; notes: string };
export type Deck = { title: string; slides: Slide[] };
export function shape(
  kind: Item["kind"],
  x: number,
  y: number,
  w: number,
  h: number,
  color = "#132d40",
  value = "",
  size = 34,
  bold = false,
): Item {
  return {
    id: uid(),
    kind,
    x,
    y,
    w,
    h,
    color,
    value,
    size,
    bold,
    rotate: 0,
    italic: false,
    align: "left",
  };
}
export const slide = (bg = "#ffffff", items: Item[] = []): Slide => ({
  id: uid(),
  bg,
  items,
  notes: "",
});
export function starter(): Deck {
  const img = (i: number, x = 0, y = 0, w = 1280, h = 720) =>
    shape("image", x, y, w, h, "#ffffff", scene(i));
  const txt = (
    text: string,
    x: number,
    y: number,
    w: number,
    size: number,
    c = "#ffffff",
    b = false,
  ) => shape("text", x, y, w, Math.round(size * 1.7), c, text, size, b);
  return {
    title: L("去看海的路上", "Journey to the Coast"),
    slides: [
      slide("#233044", [
        img(0),
        txt(L("去看海的路上", "Journey to the Coast"), 86, 114, 940, 90, "#ffffff", true),
        txt("A JOURNEY TO THE COAST", 94, 258, 660, 26),
        txt(L("十月  /  东岸手记", "October  /  East Shore Notes"), 94, 596, 860, 23),
      ]),
      slide("#f7f5ef", [
        img(1, 650, 0, 630, 720),
        txt(L("海岸与风", "Coast & Wind"), 76, 206, 520, 68, "#183941", true),
        shape(
          "text",
          78,
          342,
          500,
          200,
          "#37575b",
          L(
            "每一段海岸都有自己的节奏。\n当潮水退去，岩石、沙纹和风的方向，\n都比地图上的线条更清楚。",
            "Every coastline keeps its own rhythm.\nWhen the tide recedes, rocks, ripples, and wind\nspeak clearer than lines on any map.",
          ),
          27,
        ),
      ]),
      slide("#19363d", [
        txt(L("从清晨到日落", "From Dawn to Dusk"), 72, 70, 1040, 56, "#ffffff", true),
        ...[L("薄雾", "Mist"), L("暮色", "Dusk"), L("月升", "Moonrise")].flatMap((a, i) => [
          img([1, 0, 2][i], 74 + i * 388, 220, 356, 274),
          txt(a, 76 + i * 388, 524, 340, 32),
        ]),
      ]),
      slide("#182242", [
        img(2),
        txt(L("下一站，沿岸向北。", "Next stop, north along the shore."), 80, 130, 1150, 69, "#ffffff", true),
      ]),
    ],
  };
}
export async function exportDeck(deck: Deck) {
  const ppt = new pptxgen();
  ppt.layout = "LAYOUT_WIDE";
  ppt.title = deck.title;
  ppt.author = "Web#";
  for (const page of deck.slides) {
    const s = ppt.addSlide();
    s.background = { color: page.bg.slice(1) };
    s.addNotes(page.notes);
    for (const it of page.items) {
      const o = {
        x: it.x / 96,
        y: it.y / 96,
        w: it.w / 96,
        h: it.h / 96,
        rotate: it.rotate,
      };
      const color = it.color.slice(1);
      if (it.kind === "text")
        s.addText(it.value, {
          ...o,
          fontFace: "Microsoft YaHei",
          fontSize: it.size * 0.75,
          bold: it.bold,
          italic: it.italic,
          align: it.align,
          valign: "middle",
          margin: 0,
          color,
          paraSpaceAfter: 0,
          breakLine: false,
        });
      else if (it.kind === "image") {
        const image = new Image();
        image.src = it.value;
        await image.decode();
        const c = document.createElement("canvas");
        c.width = it.w * 1.5;
        c.height = it.h * 1.5;
        const z = Math.max(c.width / image.width, c.height / image.height);
        c.getContext("2d")!.drawImage(
          image,
          (c.width - image.width * z) / 2,
          (c.height - image.height * z) / 2,
          image.width * z,
          image.height * z,
        );
        s.addImage({ ...o, data: c.toDataURL("image/png") });
      } else
        s.addShape(
          it.kind === "ellipse" ? ppt.ShapeType.ellipse : ppt.ShapeType.rect,
          { ...o, line: { transparency: 100 }, fill: { color } },
        );
    }
  }
  return (await ppt.write({ outputType: "blob" })) as Blob;
}
export async function importDeck(file: File): Promise<Deck> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  async function xml(path: string) {
    return new DOMParser().parseFromString(
      (await zip.file(path)?.async("string")) || "<root/>",
      "application/xml",
    );
  }
  const all = (n: Document | Element, k: string) =>
    Array.from(n.getElementsByTagNameNS("*", k));
  const one = (n: Document | Element, k: string) => all(n, k)[0];
  const attr = (e: Element | undefined, k: string, f = "") =>
    e?.getAttribute(k) || f;
  const readColor = (e: Element | undefined, f: string) => {
    const v = e && attr(one(e, "srgbClr"), "val");
    return v && /^[a-f0-9]{6}$/i.test(v) ? "#" + v : f;
  };
  const pres = await xml("ppt/presentation.xml"),
    sz = one(pres, "sldSz");
  const sx = 1280 / Number(attr(sz, "cx", "12192000")),
    sy = 720 / Number(attr(sz, "cy", "6858000"));
  const slides: Slide[] = [];
  const paths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const path of paths) {
    const doc = await xml(path),
      page = slide(readColor(one(doc, "bg"), "#ffffff")),
      name = path.split("/").pop();
    const relationships = all(
      await xml("ppt/slides/_rels/" + name + ".rels"),
      "Relationship",
    );
    const rel = (id: string) =>
      attr(
        relationships.find((r) => attr(r, "Id") === id),
        "Target",
      );
    const tree = one(doc, "spTree");
    if (!tree) continue;
    for (const el of tree.children) {
      if (!["pic", "sp"].includes(el.localName)) continue;
      const tr = one(el, "xfrm");
      if (!tr) continue;
      const start = one(tr, "off"),
        extent = one(tr, "ext");
      const value = all(el, "p")
        .map((p) =>
          all(p, "t")
            .map((t) => t.textContent)
            .join(""),
        )
        .join("\n")
        .trim();
      const style = one(el, "rPr"),
        alignment = attr(one(el, "pPr"), "algn");
      const it = shape(
        el.localName === "pic"
          ? "image"
          : value
            ? "text"
            : attr(one(el, "prstGeom"), "prst") === "ellipse"
              ? "ellipse"
              : "rect",
        +attr(start, "x") * sx,
        +attr(start, "y") * sy,
        +attr(extent, "cx") * sx,
        +attr(extent, "cy") * sy,
        readColor(
          value ? style : one(el, "spPr"),
          value ? "#242424" : "#8aa4b8",
        ),
        value,
        +attr(style, "sz", "2400") / 75,
        attr(style, "b") === "1",
      );
      it.rotate = +attr(tr, "rot") / 60000;
      it.italic = attr(style, "i") === "1";
      it.align =
        alignment === "ctr" ? "center" : alignment === "r" ? "right" : "left";
      if (it.kind === "image") {
        const target = rel(attr(one(el, "blip"), "r:embed")).replace(
          /^\.\.\//,
          "ppt/",
        );
        const ext = target.split(".").pop()?.toLowerCase();
        if (
          !ext ||
          !["png", "jpg", "jpeg", "gif", "webp"].includes(ext) ||
          !zip.file(target)
        )
          continue;
        it.value =
          "data:image/" +
          (ext === "jpg" ? "jpeg" : ext) +
          ";base64," +
          (await zip.file(target)!.async("base64"));
      }
      if (it.w > 0 && it.h > 0) page.items.push(it);
    }
    const notes = relationships.find((x) =>
      attr(x, "Type").endsWith("/notesSlide"),
    );
    if (notes) {
      const note = await xml(attr(notes, "Target").replace(/^\.\.\//, "ppt/"));
      page.notes = all(note, "sp")
        .filter((el) => attr(one(el, "ph"), "type") === "body")
        .flatMap((el) => all(el, "t").map((t) => t.textContent))
        .join("\n");
    }
    slides.push(page);
  }
  if (!slides.length)
    throw Error(L("未找到可编辑的幻灯片", "No editable slides found"));
  return { title: file.name.replace(/\.pptx$/i, ""), slides };
}
