import { useState, useEffect, useRef, useMemo } from "react";
import {
  MousePointer2,
  MousePointerClick,
  PenTool,
  Pencil,
  Square,
  Circle,
  Pentagon,
  Minus,
  Type,
  Pipette,
  Hand,
  Sun,
  Moon,
  Grid3X3,
  Magnet,
  Layers,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Copy,
  Trash2,
  Plus,
  ArrowUpToLine,
  ArrowDownToLine,
  FlipHorizontal2,
  FlipVertical2,
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  Group,
  Ungroup,
  Sparkles,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ArrowLeftRight,
  SlidersHorizontal,
  Spline,
} from "lucide-react";
import {
  mount,
  Header,
  History,
  Files,
  Export,
  Icon,
  useApp,
  useProject,
  editing,
  uid,
} from "./common";
import { L, useLang } from "./i18n";
import "./illustrator.css";

type ToolId =
  | "select"
  | "direct"
  | "pen"
  | "pencil"
  | "rect"
  | "ellipse"
  | "polygon"
  | "line"
  | "text"
  | "eyedropper"
  | "hand";

type FillType = "solid" | "linear" | "radial" | "none";

export interface PathNode {
  x: number;
  y: number;
  inX?: number;
  inY?: number;
  outX?: number;
  outY?: number;
  smooth?: boolean;
}

export interface VectorLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  color: string;
}

export interface VectorShape {
  id: string;
  kind: "rect" | "ellipse" | "polygon" | "line" | "path" | "text";
  name: string;
  layerId: string;
  groupId?: string;
  visible: boolean;
  locked: boolean;
  // Bounds / geometry
  x: number;
  y: number;
  w: number;
  h: number;
  rx?: number;
  sides?: number;
  star?: boolean;
  innerRatio?: number;
  x2?: number;
  y2?: number;
  arrowEnd?: boolean;
  nodes?: PathNode[];
  closed?: boolean;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  textAlign?: "start" | "middle" | "end";
  letterSpacing?: number;
  // Appearance
  fillType: FillType;
  fill: string;
  gradientEnd: string;
  gradientAngle: number;
  stroke: string;
  strokeWidth: number;
  strokeDash: string;
  strokeCap: "round" | "butt" | "square";
  opacity: number;
  rotation: number;
  blendMode: string;
}

export interface VectorDoc {
  title: string;
  artboard: {
    width: number;
    height: number;
    bg: string;
    transparent: boolean;
    showGrid: boolean;
    gridSize: number;
    snap: boolean;
  };
  layers: VectorLayer[];
  shapes: VectorShape[];
}

const SWATCHES = [
  "#ff9a00",
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#22c55e",
  "#14b8a6",
  "#06b6d4",
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#ec4899",
  "#ffffff",
  "#cbd5e1",
  "#475569",
  "#0f172a",
];

function polygonPoints(
  x: number,
  y: number,
  w: number,
  h: number,
  sides = 5,
  star = false,
  innerRatio = 0.45,
): { x: number; y: number }[] {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = Math.max(1, Math.abs(w) / 2);
  const ry = Math.max(1, Math.abs(h) / 2);
  const count = star ? sides * 2 : sides;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / count;
    const r = star && i % 2 === 1 ? innerRatio : 1;
    pts.push({
      x: cx + Math.cos(angle) * rx * r,
      y: cy + Math.sin(angle) * ry * r,
    });
  }
  return pts;
}

function nodesToPathD(nodes: PathNode[], closed = false): string {
  if (!nodes.length) return "";
  const fmt = (n: number) => Math.round(n * 100) / 100;
  let d = `M ${fmt(nodes[0].x)} ${fmt(nodes[0].y)}`;
  for (let i = 1; i < nodes.length; i++) {
    const prev = nodes[i - 1];
    const cur = nodes[i];
    if (
      prev.outX !== undefined ||
      prev.outY !== undefined ||
      cur.inX !== undefined ||
      cur.inY !== undefined
    ) {
      const c1x = prev.outX ?? prev.x;
      const c1y = prev.outY ?? prev.y;
      const c2x = cur.inX ?? cur.x;
      const c2y = cur.inY ?? cur.y;
      d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(cur.x)} ${fmt(cur.y)}`;
    } else {
      d += ` L ${fmt(cur.x)} ${fmt(cur.y)}`;
    }
  }
  if (closed && nodes.length > 2) {
    const prev = nodes[nodes.length - 1];
    const cur = nodes[0];
    if (
      prev.outX !== undefined ||
      prev.outY !== undefined ||
      cur.inX !== undefined ||
      cur.inY !== undefined
    ) {
      const c1x = prev.outX ?? prev.x;
      const c1y = prev.outY ?? prev.y;
      const c2x = cur.inX ?? cur.x;
      const c2y = cur.inY ?? cur.y;
      d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(cur.x)} ${fmt(cur.y)} Z`;
    } else {
      d += " Z";
    }
  }
  return d;
}

function shapeBounds(s: VectorShape): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  if (s.kind === "line") {
    const x2 = s.x2 ?? s.x + s.w;
    const y2 = s.y2 ?? s.y + s.h;
    return {
      x: Math.min(s.x, x2),
      y: Math.min(s.y, y2),
      w: Math.max(2, Math.abs(x2 - s.x)),
      h: Math.max(2, Math.abs(y2 - s.y)),
    };
  }
  if (s.kind === "path" && s.nodes?.length) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of s.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x);
      maxY = Math.max(maxY, n.y);
    }
    return {
      x: minX,
      y: minY,
      w: Math.max(4, maxX - minX),
      h: Math.max(4, maxY - minY),
    };
  }
  if (s.kind === "text") {
    const fs = s.fontSize || 36;
    const estW = Math.max(40, (s.text || "Text").length * fs * 0.62);
    return { x: s.x, y: s.y - fs * 0.85, w: Math.max(s.w || 0, estW), h: fs * 1.25 };
  }
  return { x: s.x, y: s.y, w: Math.max(2, s.w), h: Math.max(2, s.h) };
}

function moveShape(s: VectorShape, dx: number, dy: number): VectorShape {
  if (s.kind === "line") {
    return {
      ...s,
      x: s.x + dx,
      y: s.y + dy,
      x2: (s.x2 ?? s.x + s.w) + dx,
      y2: (s.y2 ?? s.y + s.h) + dy,
    };
  }
  if (s.kind === "path" && s.nodes) {
    return {
      ...s,
      x: s.x + dx,
      y: s.y + dy,
      nodes: s.nodes.map((n) => ({
        ...n,
        x: n.x + dx,
        y: n.y + dy,
        ...(n.inX !== undefined ? { inX: n.inX + dx } : {}),
        ...(n.inY !== undefined ? { inY: n.inY + dy } : {}),
        ...(n.outX !== undefined ? { outX: n.outX + dx } : {}),
        ...(n.outY !== undefined ? { outY: n.outY + dy } : {}),
      })),
    };
  }
  return { ...s, x: s.x + dx, y: s.y + dy };
}

function scaleShapeToBounds(
  s: VectorShape,
  from: { x: number; y: number; w: number; h: number },
  to: { x: number; y: number; w: number; h: number },
): VectorShape {
  const sx = to.w / Math.max(1, from.w);
  const sy = to.h / Math.max(1, from.h);
  const mapX = (px: number) => to.x + (px - from.x) * sx;
  const mapY = (py: number) => to.y + (py - from.y) * sy;

  if (s.kind === "line") {
    return {
      ...s,
      x: mapX(s.x),
      y: mapY(s.y),
      x2: mapX(s.x2 ?? s.x + s.w),
      y2: mapY(s.y2 ?? s.y + s.h),
      w: to.w,
      h: to.h,
    };
  }
  if (s.kind === "path" && s.nodes) {
    return {
      ...s,
      x: to.x,
      y: to.y,
      w: to.w,
      h: to.h,
      nodes: s.nodes.map((n) => ({
        ...n,
        x: mapX(n.x),
        y: mapY(n.y),
        ...(n.inX !== undefined ? { inX: mapX(n.inX) } : {}),
        ...(n.inY !== undefined ? { inY: mapY(n.inY) } : {}),
        ...(n.outX !== undefined ? { outX: mapX(n.outX) } : {}),
        ...(n.outY !== undefined ? { outY: mapY(n.outY) } : {}),
      })),
    };
  }
  if (s.kind === "text") {
    const nextFs = Math.max(8, Math.round((s.fontSize || 36) * sy));
    return { ...s, x: to.x, y: to.y + nextFs * 0.85, w: to.w, h: to.h, fontSize: nextFs };
  }
  return { ...s, x: to.x, y: to.y, w: to.w, h: to.h };
}

function convertToPath(s: VectorShape): VectorShape {
  if (s.kind === "path") return s;
  let nodes: PathNode[] = [];
  let closed = true;
  if (s.kind === "rect") {
    nodes = [
      { x: s.x, y: s.y },
      { x: s.x + s.w, y: s.y },
      { x: s.x + s.w, y: s.y + s.h },
      { x: s.x, y: s.y + s.h },
    ];
  } else if (s.kind === "ellipse") {
    const cx = s.x + s.w / 2,
      cy = s.y + s.h / 2,
      rx = s.w / 2,
      ry = s.h / 2,
      k = 0.55228475;
    nodes = [
      { x: cx, y: cy - ry, inX: cx - rx * k, inY: cy - ry, outX: cx + rx * k, outY: cy - ry, smooth: true },
      { x: cx + rx, y: cy, inX: cx + rx, inY: cy - ry * k, outX: cx + rx, outY: cy + ry * k, smooth: true },
      { x: cx, y: cy + ry, inX: cx + rx * k, inY: cy + ry, outX: cx - rx * k, outY: cy + ry, smooth: true },
      { x: cx - rx, y: cy, inX: cx - rx, inY: cy + ry * k, outX: cx - rx, outY: cy - ry * k, smooth: true },
    ];
  } else if (s.kind === "polygon") {
    nodes = polygonPoints(s.x, s.y, s.w, s.h, s.sides, s.star, s.innerRatio).map(
      (p) => ({ x: p.x, y: p.y }),
    );
  } else if (s.kind === "line") {
    closed = false;
    nodes = [
      { x: s.x, y: s.y },
      { x: s.x2 ?? s.x + s.w, y: s.y2 ?? s.y + s.h },
    ];
  } else {
    return s;
  }
  return {
    ...s,
    kind: "path",
    name: s.name + " (Path)",
    nodes,
    closed,
  };
}

function simplifyFreehand(pts: { x: number; y: number }[], minDist = 8): PathNode[] {
  if (pts.length <= 2) return pts.map((p) => ({ x: p.x, y: p.y }));
  const filtered = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = filtered[filtered.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) >= minDist) {
      filtered.push(pts[i]);
    }
  }
  if (filtered[filtered.length - 1] !== pts[pts.length - 1]) {
    filtered.push(pts[pts.length - 1]);
  }
  // Convert polyline to smooth cubic Bezier handles via Catmull-Rom tangent approximation
  return filtered.map((p, i) => {
    const prev = filtered[Math.max(0, i - 1)];
    const next = filtered[Math.min(filtered.length - 1, i + 1)];
    const tx = (next.x - prev.x) * 0.2;
    const ty = (next.y - prev.y) * 0.2;
    return {
      x: p.x,
      y: p.y,
      inX: i > 0 ? p.x - tx : undefined,
      inY: i > 0 ? p.y - ty : undefined,
      outX: i < filtered.length - 1 ? p.x + tx : undefined,
      outY: i < filtered.length - 1 ? p.y + ty : undefined,
      smooth: true,
    };
  });
}

function emptyDoc(): VectorDoc {
  const layerId = uid();
  return {
    title: L("未命名矢量稿", "Untitled Artwork"),
    artboard: {
      width: 1200,
      height: 800,
      bg: "#ffffff",
      transparent: false,
      showGrid: true,
      gridSize: 40,
      snap: false,
    },
    layers: [
      { id: layerId, name: L("图层 1", "Layer 1"), visible: true, locked: false, color: "#ff9a00" },
    ],
    shapes: [],
  };
}

function sampleDoc(): VectorDoc {
  const bgLayer = uid();
  const artLayer = uid();
  const typeLayer = uid();
  return {
    title: L("日出几何海报", "Sunrise Vector Poster"),
    artboard: {
      width: 1200,
      height: 800,
      bg: "#0f172a",
      transparent: false,
      showGrid: false,
      gridSize: 40,
      snap: false,
    },
    layers: [
      { id: bgLayer, name: L("背景层", "Background"), visible: true, locked: false, color: "#3b82f6" },
      { id: artLayer, name: L("插画图形", "Illustration"), visible: true, locked: false, color: "#ff9a00" },
      { id: typeLayer, name: L("文字排版", "Typography"), visible: true, locked: false, color: "#22c55e" },
    ],
    shapes: [
      {
        id: uid(),
        kind: "rect",
        name: L("天空渐变", "Sky Gradient"),
        layerId: bgLayer,
        visible: true,
        locked: false,
        x: 60,
        y: 60,
        w: 1080,
        h: 680,
        rx: 28,
        fillType: "linear",
        fill: "#1e1b4b",
        gradientEnd: "#ea580c",
        gradientAngle: 145,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 1,
        rotation: 0,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "ellipse",
        name: L("太阳光晕", "Sun Glow"),
        layerId: artLayer,
        visible: true,
        locked: false,
        x: 430,
        y: 130,
        w: 340,
        h: 340,
        fillType: "radial",
        fill: "#fde047",
        gradientEnd: "#f97316",
        gradientAngle: 0,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 0.94,
        rotation: 0,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "path",
        name: L("远山曲线", "Distant Ridge"),
        layerId: artLayer,
        visible: true,
        locked: false,
        x: 60,
        y: 380,
        w: 1080,
        h: 360,
        closed: true,
        nodes: [
          { x: 60, y: 560 },
          { x: 340, y: 390, inX: 220, inY: 430, outX: 460, outY: 350, smooth: true },
          { x: 740, y: 490, inX: 600, inY: 520, outX: 880, outY: 460, smooth: true },
          { x: 1140, y: 410 },
          { x: 1140, y: 740 },
          { x: 60, y: 740 },
        ],
        fillType: "linear",
        fill: "#312e81",
        gradientEnd: "#1e1b4b",
        gradientAngle: 90,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 0.9,
        rotation: 0,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "path",
        name: L("前景波浪", "Foreground Wave"),
        layerId: artLayer,
        visible: true,
        locked: false,
        x: 60,
        y: 500,
        w: 1080,
        h: 240,
        closed: true,
        nodes: [
          { x: 60, y: 610 },
          { x: 410, y: 520, inX: 250, inY: 510, outX: 570, outY: 530, smooth: true },
          { x: 860, y: 630, inX: 720, inY: 660, outX: 1000, outY: 600, smooth: true },
          { x: 1140, y: 540 },
          { x: 1140, y: 740 },
          { x: 60, y: 740 },
        ],
        fillType: "solid",
        fill: "#0f172a",
        gradientEnd: "#0f172a",
        gradientAngle: 0,
        stroke: "#ff9a00",
        strokeWidth: 2,
        strokeDash: "",
        strokeCap: "round",
        opacity: 0.96,
        rotation: 0,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "polygon",
        name: L("装饰星芒", "Accent Star"),
        layerId: artLayer,
        visible: true,
        locked: false,
        x: 960,
        y: 120,
        w: 76,
        h: 76,
        sides: 4,
        star: true,
        innerRatio: 0.28,
        fillType: "solid",
        fill: "#fef08a",
        gradientEnd: "#ffffff",
        gradientAngle: 0,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 0.92,
        rotation: 12,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "text",
        name: L("主标题", "Headline"),
        layerId: typeLayer,
        visible: true,
        locked: false,
        x: 118,
        y: 668,
        w: 580,
        h: 70,
        text: "WEB# VECTOR STUDIO",
        fontSize: 48,
        fontFamily: "system-ui, sans-serif",
        fontWeight: 700,
        textAlign: "start",
        letterSpacing: 4,
        fillType: "solid",
        fill: "#f8fafc",
        gradientEnd: "#ffffff",
        gradientAngle: 0,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 1,
        rotation: 0,
        blendMode: "normal",
      },
      {
        id: uid(),
        kind: "text",
        name: L("副标题", "Subhead"),
        layerId: typeLayer,
        visible: true,
        locked: false,
        x: 122,
        y: 706,
        w: 520,
        h: 32,
        text: L(
          "按 P 使用钢笔绘制贝塞尔曲线 · 按 A 直接编辑锚点手柄",
          "Press P for Bezier Pen · Press A to edit anchor points & handles",
        ),
        fontSize: 17,
        fontFamily: "system-ui, sans-serif",
        fontWeight: 400,
        textAlign: "start",
        letterSpacing: 1,
        fillType: "solid",
        fill: "#cbd5e1",
        gradientEnd: "#ffffff",
        gradientAngle: 0,
        stroke: "none",
        strokeWidth: 0,
        strokeDash: "",
        strokeCap: "round",
        opacity: 0.9,
        rotation: 0,
        blendMode: "normal",
      },
    ],
  };
}

function buildStandaloneSvg(doc: VectorDoc): string {
  const { width, height, bg, transparent } = doc.artboard;
  const visibleLayers = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  const defs: string[] = [];
  const body: string[] = [];

  if (!transparent) {
    body.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`);
  }

  for (const s of doc.shapes) {
    if (!s.visible || !visibleLayers.has(s.layerId)) continue;
    let fillAttr = "none";
    if (s.fillType === "solid") {
      fillAttr = s.fill;
    } else if (s.fillType === "linear") {
      const gid = "lg_" + s.id.replace(/[^a-z0-9]/gi, "");
      const rad = ((s.gradientAngle || 0) * Math.PI) / 180;
      const x1 = (50 - Math.cos(rad) * 50).toFixed(1);
      const y1 = (50 - Math.sin(rad) * 50).toFixed(1);
      const x2 = (50 + Math.cos(rad) * 50).toFixed(1);
      const y2 = (50 + Math.sin(rad) * 50).toFixed(1);
      defs.push(
        `<linearGradient id="${gid}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%"><stop offset="0%" stop-color="${s.fill}" /><stop offset="100%" stop-color="${s.gradientEnd}" /></linearGradient>`,
      );
      fillAttr = `url(#${gid})`;
    } else if (s.fillType === "radial") {
      const gid = "rg_" + s.id.replace(/[^a-z0-9]/gi, "");
      defs.push(
        `<radialGradient id="${gid}" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="${s.fill}" /><stop offset="100%" stop-color="${s.gradientEnd}" /></radialGradient>`,
      );
      fillAttr = `url(#${gid})`;
    }

    const b = shapeBounds(s);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const tf = s.rotation ? ` transform="rotate(${s.rotation} ${cx} ${cy})"` : "";
    const strokeAttr =
      s.stroke && s.stroke !== "none" && s.strokeWidth > 0
        ? ` stroke="${s.stroke}" stroke-width="${s.strokeWidth}" stroke-linecap="${s.strokeCap}"${s.strokeDash ? ` stroke-dasharray="${s.strokeDash}"` : ""}`
        : "";
    const common = `fill="${fillAttr}"${strokeAttr} opacity="${s.opacity}"${s.blendMode !== "normal" ? ` style="mix-blend-mode:${s.blendMode}"` : ""}${tf}`;

    if (s.kind === "rect") {
      body.push(`<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${s.rx || 0}" ${common} />`);
    } else if (s.kind === "ellipse") {
      body.push(`<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${s.w / 2}" ry="${s.h / 2}" ${common} />`);
    } else if (s.kind === "polygon") {
      const pts = polygonPoints(s.x, s.y, s.w, s.h, s.sides, s.star, s.innerRatio)
        .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(" ");
      body.push(`<polygon points="${pts}" ${common} />`);
    } else if (s.kind === "line") {
      const x2 = s.x2 ?? s.x + s.w;
      const y2 = s.y2 ?? s.y + s.h;
      body.push(`<line x1="${s.x}" y1="${s.y}" x2="${x2}" y2="${y2}" ${common} />`);
    } else if (s.kind === "path" && s.nodes?.length) {
      body.push(`<path d="${nodesToPathD(s.nodes, s.closed)}" ${common} />`);
    } else if (s.kind === "text") {
      const esc = (s.text || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      body.push(
        `<text x="${s.x}" y="${s.y}" font-size="${s.fontSize || 36}" font-family="${s.fontFamily || "sans-serif"}" font-weight="${s.fontWeight || 500}" text-anchor="${s.textAlign || "start"}" letter-spacing="${s.letterSpacing || 0}" ${common}>${esc}</text>`,
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">\n${defs.length ? `  <defs>\n    ${defs.join("\n    ")}\n  </defs>\n` : ""}  ${body.join("\n  ")}\n</svg>\n`;
}

async function exportPngBlob(doc: VectorDoc, scale = 2): Promise<Blob> {
  const svgStr = buildStandaloneSvg(doc);
  const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((ok, no) => {
      img.onload = () => ok();
      img.onerror = () => no(Error("Failed to render SVG"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(doc.artboard.width * scale);
    canvas.height = Math.round(doc.artboard.height * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((ok, no) =>
      canvas.toBlob((b) => (b ? ok(b) : no(Error("PNG export failed"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

function importSvgText(text: string, fallbackTitle: string): VectorDoc {
  const parser = new DOMParser();
  const dom = parser.parseFromString(text, "image/svg+xml");
  const svg = dom.querySelector("svg");
  if (!svg) throw Error(L("无效的 SVG 文件", "Invalid SVG file"));
  const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const width =
    (vb.length === 4 && vb[2] > 0 ? vb[2] : Number(svg.getAttribute("width"))) ||
    1200;
  const height =
    (vb.length === 4 && vb[3] > 0 ? vb[3] : Number(svg.getAttribute("height"))) ||
    800;

  const layerId = uid();
  const shapes: VectorShape[] = [];
  const baseStyle = (el: Element): Pick<VectorShape, "fillType" | "fill" | "gradientEnd" | "gradientAngle" | "stroke" | "strokeWidth" | "strokeDash" | "strokeCap" | "opacity" | "rotation" | "blendMode"> => {
    const f = el.getAttribute("fill") || "#3b82f6";
    const st = el.getAttribute("stroke") || "none";
    const sw = Number(el.getAttribute("stroke-width")) || (st !== "none" ? 2 : 0);
    return {
      fillType: f === "none" ? "none" : "solid",
      fill: f.startsWith("url(") ? "#3b82f6" : f === "none" ? "#3b82f6" : f,
      gradientEnd: "#8b5cf6",
      gradientAngle: 0,
      stroke: st,
      strokeWidth: sw,
      strokeDash: el.getAttribute("stroke-dasharray") || "",
      strokeCap: "round",
      opacity: Number(el.getAttribute("opacity") ?? 1),
      rotation: 0,
      blendMode: "normal",
    };
  };

  for (const el of Array.from(svg.querySelectorAll("rect,circle,ellipse,line,polygon,polyline,text"))) {
    const tag = el.tagName.toLowerCase();
    const st = baseStyle(el);
    if (tag === "rect") {
      shapes.push({
        id: uid(),
        kind: "rect",
        name: "Rect",
        layerId,
        visible: true,
        locked: false,
        x: Number(el.getAttribute("x") || 0),
        y: Number(el.getAttribute("y") || 0),
        w: Number(el.getAttribute("width") || 100),
        h: Number(el.getAttribute("height") || 100),
        rx: Number(el.getAttribute("rx") || 0),
        ...st,
      });
    } else if (tag === "circle") {
      const cx = Number(el.getAttribute("cx") || 50);
      const cy = Number(el.getAttribute("cy") || 50);
      const r = Number(el.getAttribute("r") || 40);
      shapes.push({
        id: uid(),
        kind: "ellipse",
        name: "Circle",
        layerId,
        visible: true,
        locked: false,
        x: cx - r,
        y: cy - r,
        w: r * 2,
        h: r * 2,
        ...st,
      });
    } else if (tag === "ellipse") {
      const cx = Number(el.getAttribute("cx") || 50);
      const cy = Number(el.getAttribute("cy") || 50);
      const rx = Number(el.getAttribute("rx") || 50);
      const ry = Number(el.getAttribute("ry") || 30);
      shapes.push({
        id: uid(),
        kind: "ellipse",
        name: "Ellipse",
        layerId,
        visible: true,
        locked: false,
        x: cx - rx,
        y: cy - ry,
        w: rx * 2,
        h: ry * 2,
        ...st,
      });
    } else if (tag === "line") {
      const x1 = Number(el.getAttribute("x1") || 0);
      const y1 = Number(el.getAttribute("y1") || 0);
      const x2 = Number(el.getAttribute("x2") || 100);
      const y2 = Number(el.getAttribute("y2") || 100);
      shapes.push({
        id: uid(),
        kind: "line",
        name: "Line",
        layerId,
        visible: true,
        locked: false,
        x: x1,
        y: y1,
        x2,
        y2,
        w: Math.abs(x2 - x1),
        h: Math.abs(y2 - y1),
        ...st,
      });
    } else if (tag === "polygon" || tag === "polyline") {
      const nums = (el.getAttribute("points") || "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      const nodes: PathNode[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        nodes.push({ x: nums[i], y: nums[i + 1] });
      }
      if (nodes.length >= 2) {
        shapes.push({
          id: uid(),
          kind: "path",
          name: tag === "polygon" ? "Polygon" : "Polyline",
          layerId,
          visible: true,
          locked: false,
          x: nodes[0].x,
          y: nodes[0].y,
          w: 100,
          h: 100,
          nodes,
          closed: tag === "polygon",
          ...st,
        });
      }
    } else if (tag === "text") {
      shapes.push({
        id: uid(),
        kind: "text",
        name: "Text",
        layerId,
        visible: true,
        locked: false,
        x: Number(el.getAttribute("x") || 40),
        y: Number(el.getAttribute("y") || 60),
        w: 240,
        h: 40,
        text: el.textContent || "Text",
        fontSize: Number(el.getAttribute("font-size") || 32),
        fontFamily: el.getAttribute("font-family") || "sans-serif",
        fontWeight: Number(el.getAttribute("font-weight") || 500),
        textAlign: "start",
        ...st,
      });
    }
  }

  return {
    title: fallbackTitle,
    artboard: {
      width,
      height,
      bg: "#ffffff",
      transparent: false,
      showGrid: false,
      gridSize: 40,
      snap: false,
    },
    layers: [{ id: layerId, name: "SVG Layer", visible: true, locked: false, color: "#ff9a00" }],
    shapes,
  };
}

function Illustrator() {
  const h = useProject("studio.illustrator.1", sampleDoc);
  const { notice } = useApp();
  const { t } = useLang();
  const doc = h.data;

  const [light, setLight] = useState(
    () => localStorage.getItem("illustrator.theme") === "light",
  );
  const [tool, setTool] = useState<ToolId>("select");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeLayerId, setActiveLayerId] = useState("");
  const [inspTab, setInspTab] = useState<"props" | "layers" | "artboard">("props");
  const [zoom, setZoom] = useState(0.68);
  const [pan, setPan] = useState({ x: 80, y: 42 });
  const [activeFill, setActiveFill] = useState("#ff9a00");
  const [activeStroke, setActiveStroke] = useState("#ffffff");
  const [activeStrokeW, setActiveStrokeW] = useState(2);
  const [cursorPos, setCursorPos] = useState({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);

  // Pen tool live draft state
  const [penNodes, setPenNodes] = useState<PathNode[]>([]);
  const [penPreview, setPenPreview] = useState<{ x: number; y: number } | null>(null);
  const [penDraggingHandle, setPenDraggingHandle] = useState(false);

  // Freehand pencil draft
  const [pencilPts, setPencilPts] = useState<{ x: number; y: number }[]>([]);

  // Marquee selection box
  const [marquee, setMarquee] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const activeLayer =
    doc.layers.find((l) => l.id === activeLayerId) || doc.layers[0];

  useEffect(() => {
    document.body.classList.toggle("aiLight", light);
    localStorage.setItem("illustrator.theme", light ? "light" : "dark");
  }, [light]);

  const selectedShapes = useMemo(
    () => doc.shapes.filter((s) => selectedIds.includes(s.id)),
    [doc.shapes, selectedIds],
  );
  const primary = selectedShapes.length === 1 ? selectedShapes[0] : null;

  const snapVal = (v: number) =>
    doc.artboard.snap
      ? Math.round(v / doc.artboard.gridSize) * doc.artboard.gridSize
      : Math.round(v * 10) / 10;

  function clientToWorld(clientX: number, clientY: number) {
    const rect = stageRef.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  }

  function fitArtboard() {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 48;
    const z = Math.max(
      0.15,
      Math.min(
        2,
        Math.min(
          (rect.width - pad * 2) / doc.artboard.width,
          (rect.height - pad * 2) / doc.artboard.height,
        ),
      ),
    );
    setZoom(Math.round(z * 100) / 100);
    setPan({
      x: Math.round((rect.width - doc.artboard.width * z) / 2),
      y: Math.round((rect.height - doc.artboard.height * z) / 2),
    });
  }

  useEffect(() => {
    if (h.ready) requestAnimationFrame(fitArtboard);
  }, [h.ready]);

  function updateShapes(
    updater: (shapes: VectorShape[]) => VectorShape[],
    remember = true,
  ) {
    h.change((d) => ({ ...d, shapes: updater(d.shapes) }), remember);
  }

  function patchSelected(patch: Partial<VectorShape>, remember = true) {
    if (!selectedIds.length) return;
    updateShapes(
      (arr) =>
        arr.map((s) => (selectedIds.includes(s.id) ? { ...s, ...patch } : s)),
      remember,
    );
  }

  function finishPenPath(closed = false) {
    if (penNodes.length >= 2) {
      const nodes = penNodes;
      const b = shapeBounds({
        id: "",
        kind: "path",
        name: "",
        layerId: "",
        visible: true,
        locked: false,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        nodes,
        closed,
        fillType: closed ? "solid" : "none",
        fill: activeFill,
        gradientEnd: "#6366f1",
        gradientAngle: 45,
        stroke: activeStroke,
        strokeWidth: activeStrokeW,
        strokeDash: "",
        strokeCap: "round",
        opacity: 1,
        rotation: 0,
        blendMode: "normal",
      });
      const created: VectorShape = {
        id: uid(),
        kind: "path",
        name: t("钢笔路径", "Pen Path"),
        layerId: activeLayer.id,
        visible: true,
        locked: false,
        ...b,
        nodes,
        closed,
        fillType: closed ? "solid" : "none",
        fill: activeFill,
        gradientEnd: "#6366f1",
        gradientAngle: 45,
        stroke: activeStroke,
        strokeWidth: activeStrokeW,
        strokeDash: "",
        strokeCap: "round",
        opacity: 1,
        rotation: 0,
        blendMode: "normal",
      };
      updateShapes((arr) => [...arr, created]);
      setSelectedIds([created.id]);
    }
    setPenNodes([]);
    setPenPreview(null);
    setPenDraggingHandle(false);
  }

  function duplicateSelected() {
    if (!selectedShapes.length) return;
    const copies = selectedShapes.map((s) =>
      moveShape({ ...s, id: uid(), name: s.name + " copy" }, 24, 24),
    );
    updateShapes((arr) => [...arr, ...copies]);
    setSelectedIds(copies.map((c) => c.id));
  }

  function deleteSelected() {
    if (!selectedIds.length) return;
    updateShapes((arr) => arr.filter((s) => !selectedIds.includes(s.id)));
    setSelectedIds([]);
  }

  function reorder(dir: "front" | "back") {
    if (!selectedIds.length) return;
    updateShapes((arr) => {
      const sel = arr.filter((s) => selectedIds.includes(s.id));
      const rest = arr.filter((s) => !selectedIds.includes(s.id));
      return dir === "front" ? [...rest, ...sel] : [...sel, ...rest];
    });
  }

  function groupSelected() {
    if (selectedIds.length < 2) return;
    const gid = uid();
    patchSelected({ groupId: gid });
    notice(t("已编组对象", "Grouped selected objects"));
  }

  function ungroupSelected() {
    if (!selectedIds.length) return;
    patchSelected({ groupId: undefined });
    notice(t("已取消编组", "Ungrouped objects"));
  }

  function alignSelected(
    mode: "left" | "centerX" | "right" | "top" | "centerY" | "bottom",
  ) {
    if (!selectedShapes.length) return;
    const boundsList = selectedShapes.map((s) => ({ s, b: shapeBounds(s) }));
    const ref =
      selectedShapes.length === 1
        ? { x: 0, y: 0, w: doc.artboard.width, h: doc.artboard.height }
        : {
            x: Math.min(...boundsList.map((i) => i.b.x)),
            y: Math.min(...boundsList.map((i) => i.b.y)),
            w:
              Math.max(...boundsList.map((i) => i.b.x + i.b.w)) -
              Math.min(...boundsList.map((i) => i.b.x)),
            h:
              Math.max(...boundsList.map((i) => i.b.y + i.b.h)) -
              Math.min(...boundsList.map((i) => i.b.y)),
          };
    updateShapes((arr) =>
      arr.map((s) => {
        if (!selectedIds.includes(s.id)) return s;
        const b = shapeBounds(s);
        let dx = 0,
          dy = 0;
        if (mode === "left") dx = ref.x - b.x;
        else if (mode === "centerX") dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
        else if (mode === "right") dx = ref.x + ref.w - (b.x + b.w);
        else if (mode === "top") dy = ref.y - b.y;
        else if (mode === "centerY") dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
        else if (mode === "bottom") dy = ref.y + ref.h - (b.y + b.h);
        return moveShape(s, dx, dy);
      }),
    );
  }

  function flipSelected(axis: "h" | "v") {
    if (!selectedShapes.length) return;
    updateShapes((arr) =>
      arr.map((s) => {
        if (!selectedIds.includes(s.id)) return s;
        const b = shapeBounds(s);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        if (s.kind === "path" && s.nodes) {
          const fx = (v: number) => (axis === "h" ? 2 * cx - v : v);
          const fy = (v: number) => (axis === "v" ? 2 * cy - v : v);
          return {
            ...s,
            nodes: s.nodes.map((n) => ({
              ...n,
              x: fx(n.x),
              y: fy(n.y),
              ...(n.inX !== undefined ? { inX: fx(n.inX) } : {}),
              ...(n.inY !== undefined ? { inY: fy(n.inY) } : {}),
              ...(n.outX !== undefined ? { outX: fx(n.outX) } : {}),
              ...(n.outY !== undefined ? { outY: fy(n.outY) } : {}),
            })),
          };
        }
        return { ...s, rotation: (-s.rotation + 360) % 360 };
      }),
    );
  }

  // Keyboard shortcuts
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (editing(e)) return;
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        if (penNodes.length) finishPenPath(false);
        else setSelectedIds([]);
        return;
      }
      if (e.key === "Enter" && penNodes.length) {
        e.preventDefault();
        finishPenPath(false);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (k === "d") {
          e.preventDefault();
          duplicateSelected();
        } else if (k === "g") {
          e.preventDefault();
          if (e.shiftKey) ungroupSelected();
          else groupSelected();
        } else if (k === "a") {
          e.preventDefault();
          setSelectedIds(
            doc.shapes.filter((s) => s.visible && !s.locked).map((s) => s.id),
          );
        } else if (k === "0") {
          e.preventDefault();
          fitArtboard();
        } else if (k === "1") {
          e.preventDefault();
          setZoom(1);
        }
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        deleteSelected();
        return;
      }
      if (e.key.startsWith("Arrow") && selectedIds.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx =
          e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
        const dy =
          e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0;
        updateShapes((arr) =>
          arr.map((s) => (selectedIds.includes(s.id) ? moveShape(s, dx, dy) : s)),
        );
        return;
      }
      const toolShortcuts: Record<string, ToolId> = {
        v: "select",
        a: "direct",
        p: "pen",
        n: "pencil",
        m: "rect",
        l: "ellipse",
        s: "polygon",
        "\\": "line",
        t: "text",
        i: "eyedropper",
        h: "hand",
      };
      if (toolShortcuts[k]) {
        if (penNodes.length && toolShortcuts[k] !== "pen") finishPenPath(false);
        setTool(toolShortcuts[k]);
      } else if (e.shiftKey && k === "x") {
        const tmp = activeFill;
        setActiveFill(activeStroke === "none" ? "#ffffff" : activeStroke);
        setActiveStroke(tmp);
        if (selectedIds.length && primary) {
          patchSelected({
            fill: primary.stroke === "none" ? "#ffffff" : primary.stroke,
            fillType: primary.stroke === "none" ? "none" : "solid",
            stroke: primary.fillType === "none" ? "none" : primary.fill,
            strokeWidth: Math.max(2, primary.strokeWidth || 2),
          });
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  function startPan(e: React.PointerEvent) {
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...pan };
    const move = (ev: PointerEvent) => {
      setPan({ x: orig.x + (ev.clientX - startX), y: orig.y + (ev.clientY - startY) });
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
  }

  function onStagePointerDown(e: React.PointerEvent) {
    if (e.button === 1 || spaceDown || tool === "hand") {
      e.preventDefault();
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    const pt = clientToWorld(e.clientX, e.clientY);
    const sx = snapVal(pt.x);
    const sy = snapVal(pt.y);

    // Pen Tool: place cubic Bezier anchor & drag tangent handles
    if (tool === "pen") {
      if (
        penNodes.length >= 3 &&
        Math.hypot(pt.x - penNodes[0].x, pt.y - penNodes[0].y) < 12 / zoom
      ) {
        finishPenPath(true);
        return;
      }
      const newNode: PathNode = { x: sx, y: sy };
      const nextNodes = [...penNodes, newNode];
      setPenNodes(nextNodes);
      setPenDraggingHandle(true);
      const idx = nextNodes.length - 1;
      const move = (ev: PointerEvent) => {
        const cur = clientToWorld(ev.clientX, ev.clientY);
        const dx = cur.x - sx;
        const dy = cur.y - sy;
        if (Math.hypot(dx, dy) > 3 / zoom) {
          setPenNodes((prev) =>
            prev.map((n, i) =>
              i === idx
                ? {
                    ...n,
                    outX: cur.x,
                    outY: cur.y,
                    inX: sx - dx,
                    inY: sy - dy,
                    smooth: true,
                  }
                : n,
            ),
          );
        }
      };
      const done = () => {
        setPenDraggingHandle(false);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", done);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", done);
      return;
    }

    // Pencil Tool: freehand vector drawing
    if (tool === "pencil") {
      const pts = [{ x: pt.x, y: pt.y }];
      setPencilPts(pts);
      const move = (ev: PointerEvent) => {
        const cur = clientToWorld(ev.clientX, ev.clientY);
        pts.push({ x: cur.x, y: cur.y });
        setPencilPts([...pts]);
      };
      const done = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", done);
        if (pts.length >= 2) {
          const nodes = simplifyFreehand(pts, 10 / zoom);
          const created: VectorShape = {
            id: uid(),
            kind: "path",
            name: t("铅笔路径", "Pencil Stroke"),
            layerId: activeLayer.id,
            visible: true,
            locked: false,
            x: pts[0].x,
            y: pts[0].y,
            w: 100,
            h: 100,
            nodes,
            closed: false,
            fillType: "none",
            fill: activeFill,
            gradientEnd: "#6366f1",
            gradientAngle: 0,
            stroke: activeStroke === "none" ? activeFill : activeStroke,
            strokeWidth: Math.max(2, activeStrokeW),
            strokeDash: "",
            strokeCap: "round",
            opacity: 1,
            rotation: 0,
            blendMode: "normal",
          };
          updateShapes((arr) => [...arr, created]);
          setSelectedIds([created.id]);
        }
        setPencilPts([]);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", done);
      return;
    }

    // Text Tool
    if (tool === "text") {
      const txt = prompt(t("输入文字内容", "Enter text"), "Web# Vector");
      if (txt && txt.trim()) {
        const created: VectorShape = {
          id: uid(),
          kind: "text",
          name: txt.trim().slice(0, 18),
          layerId: activeLayer.id,
          visible: true,
          locked: false,
          x: sx,
          y: sy,
          w: 220,
          h: 48,
          text: txt,
          fontSize: 40,
          fontFamily: "system-ui, sans-serif",
          fontWeight: 600,
          textAlign: "start",
          letterSpacing: 0,
          fillType: "solid",
          fill: activeFill,
          gradientEnd: "#8b5cf6",
          gradientAngle: 0,
          stroke: "none",
          strokeWidth: 0,
          strokeDash: "",
          strokeCap: "round",
          opacity: 1,
          rotation: 0,
          blendMode: "normal",
        };
        updateShapes((arr) => [...arr, created]);
        setSelectedIds([created.id]);
        setTool("select");
      }
      return;
    }

    // Shape Creation Tools (Rect / Ellipse / Polygon / Line)
    if (["rect", "ellipse", "polygon", "line"].includes(tool)) {
      const newId = uid();
      const base: VectorShape = {
        id: newId,
        kind: tool as "rect" | "ellipse" | "polygon" | "line",
        name:
          tool === "rect"
            ? t("矩形", "Rectangle")
            : tool === "ellipse"
              ? t("椭圆", "Ellipse")
              : tool === "polygon"
                ? t("多边形", "Polygon")
                : t("直线", "Line"),
        layerId: activeLayer.id,
        visible: true,
        locked: false,
        x: sx,
        y: sy,
        w: 2,
        h: 2,
        rx: 0,
        sides: 6,
        star: false,
        innerRatio: 0.45,
        x2: sx + 2,
        y2: sy + 2,
        fillType: tool === "line" ? "none" : "solid",
        fill: activeFill,
        gradientEnd: "#6366f1",
        gradientAngle: 45,
        stroke: tool === "line" ? (activeStroke === "none" ? activeFill : activeStroke) : activeStroke,
        strokeWidth: tool === "line" ? Math.max(3, activeStrokeW) : activeStrokeW,
        strokeDash: "",
        strokeCap: "round",
        opacity: 1,
        rotation: 0,
        blendMode: "normal",
      };
      updateShapes((arr) => [...arr, base], true);
      setSelectedIds([newId]);
      const move = (ev: PointerEvent) => {
        const cur = clientToWorld(ev.clientX, ev.clientY);
        const cx = snapVal(cur.x);
        const cy = snapVal(cur.y);
        let dx = cx - sx;
        let dy = cy - sy;
        if (ev.shiftKey && tool !== "line") {
          const s = Math.max(Math.abs(dx), Math.abs(dy));
          dx = Math.sign(dx || 1) * s;
          dy = Math.sign(dy || 1) * s;
        }
        updateShapes(
          (arr) =>
            arr.map((s) =>
              s.id !== newId
                ? s
                : tool === "line"
                  ? { ...s, x2: cx, y2: cy, w: Math.abs(dx), h: Math.abs(dy) }
                  : {
                      ...s,
                      x: dx < 0 ? sx + dx : sx,
                      y: dy < 0 ? sy + dy : sy,
                      w: Math.max(2, Math.abs(dx)),
                      h: Math.max(2, Math.abs(dy)),
                    },
            ),
          false,
        );
      };
      const done = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", done);
        setTool("select");
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", done);
      return;
    }

    // Marquee selection on empty canvas
    if (tool === "select" || tool === "direct") {
      if (!e.shiftKey) setSelectedIds([]);
      const startX = pt.x;
      const startY = pt.y;
      const move = (ev: PointerEvent) => {
        const cur = clientToWorld(ev.clientX, ev.clientY);
        const box = {
          x: Math.min(startX, cur.x),
          y: Math.min(startY, cur.y),
          w: Math.abs(cur.x - startX),
          h: Math.abs(cur.y - startY),
        };
        setMarquee(box);
      };
      const done = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", done);
        const cur = clientToWorld(ev.clientX, ev.clientY);
        const box = {
          x: Math.min(startX, cur.x),
          y: Math.min(startY, cur.y),
          w: Math.abs(cur.x - startX),
          h: Math.abs(cur.y - startY),
        };
        setMarquee(null);
        if (box.w > 4 || box.h > 4) {
          const vis = new Set(doc.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
          const hits = doc.shapes
            .filter((s) => {
              if (!s.visible || s.locked || !vis.has(s.layerId)) return false;
              const b = shapeBounds(s);
              return (
                b.x < box.x + box.w &&
                b.x + b.w > box.x &&
                b.y < box.y + box.h &&
                b.y + b.h > box.y
              );
            })
            .map((s) => s.id);
          setSelectedIds(hits);
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", done);
    }
  }

  function onShapePointerDown(e: React.PointerEvent, s: VectorShape) {
    if (spaceDown || tool === "hand" || tool === "pen" || tool === "pencil") return;
    if (tool === "eyedropper") {
      e.stopPropagation();
      if (s.fillType !== "none") setActiveFill(s.fill);
      if (s.stroke && s.stroke !== "none") setActiveStroke(s.stroke);
      if (selectedIds.length && !selectedIds.includes(s.id)) {
        patchSelected({
          fillType: s.fillType,
          fill: s.fill,
          gradientEnd: s.gradientEnd,
          gradientAngle: s.gradientAngle,
          stroke: s.stroke,
          strokeWidth: s.strokeWidth,
        });
      }
      notice(t("已吸取样式", "Sampled style"));
      return;
    }
    if (tool !== "select" && tool !== "direct") return;
    const layer = doc.layers.find((l) => l.id === s.layerId);
    if (s.locked || layer?.locked) return;
    e.stopPropagation();

    const groupMembers = s.groupId
      ? doc.shapes.filter((x) => x.groupId === s.groupId).map((x) => x.id)
      : [s.id];

    let nextSel: string[];
    if (e.shiftKey) {
      nextSel = selectedIds.includes(s.id)
        ? selectedIds.filter((id) => !groupMembers.includes(id))
        : Array.from(new Set([...selectedIds, ...groupMembers]));
    } else if (selectedIds.includes(s.id)) {
      nextSel = selectedIds;
    } else {
      nextSel = groupMembers;
    }
    setSelectedIds(nextSel);
    setActiveLayerId(s.layerId);

    if (tool === "direct") return;

    const startPt = clientToWorld(e.clientX, e.clientY);
    const snapshot = doc.shapes;
    let first = true;
    const move = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      const dx = snapVal(cur.x - startPt.x);
      const dy = snapVal(cur.y - startPt.y);
      if (first && Math.abs(dx) + Math.abs(dy) < 1.5) return;
      updateShapes(
        () =>
          snapshot.map((sh) =>
            nextSel.includes(sh.id) ? moveShape(sh, dx, dy) : sh,
          ),
        first,
      );
      first = false;
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
  }

  function startResizeHandle(
    e: React.PointerEvent,
    s: VectorShape,
    handle: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w",
  ) {
    e.stopPropagation();
    const startPt = clientToWorld(e.clientX, e.clientY);
    const origB = shapeBounds(s);
    const origShape = s;
    let first = true;
    const move = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      const dx = cur.x - startPt.x;
      const dy = cur.y - startPt.y;
      let { x, y, w, h } = origB;
      if (handle.includes("e")) w = Math.max(8, origB.w + dx);
      if (handle.includes("s")) h = Math.max(8, origB.h + dy);
      if (handle.includes("w")) {
        const nw = Math.max(8, origB.w - dx);
        x = origB.x + (origB.w - nw);
        w = nw;
      }
      if (handle.includes("n")) {
        const nh = Math.max(8, origB.h - dy);
        y = origB.y + (origB.h - nh);
        h = nh;
      }
      if (ev.shiftKey && handle.length === 2) {
        const ratio = origB.w / Math.max(1, origB.h);
        h = w / ratio;
      }
      updateShapes(
        (arr) =>
          arr.map((sh) =>
            sh.id === origShape.id
              ? scaleShapeToBounds(origShape, origB, { x, y, w, h })
              : sh,
          ),
        first,
      );
      first = false;
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
  }

  function startRotateHandle(e: React.PointerEvent, s: VectorShape) {
    e.stopPropagation();
    const b = shapeBounds(s);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    let first = true;
    const move = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      let deg = Math.round((Math.atan2(cur.y - cy, cur.x - cx) * 180) / Math.PI + 90);
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      updateShapes(
        (arr) =>
          arr.map((sh) => (sh.id === s.id ? { ...sh, rotation: (deg + 360) % 360 } : sh)),
        first,
      );
      first = false;
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
  }

  function dragPathNode(
    e: React.PointerEvent,
    s: VectorShape,
    nodeIdx: number,
    part: "anchor" | "in" | "out",
  ) {
    e.stopPropagation();
    const startPt = clientToWorld(e.clientX, e.clientY);
    const origNodes = s.nodes || [];
    const origNode = origNodes[nodeIdx];
    let first = true;
    const move = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      const nx = snapVal(cur.x);
      const ny = snapVal(cur.y);
      const dx = nx - startPt.x;
      const dy = ny - startPt.y;
      updateShapes(
        (arr) =>
          arr.map((sh) => {
            if (sh.id !== s.id || !sh.nodes) return sh;
            const nextNodes = origNodes.map((n, i) => {
              if (i !== nodeIdx) return n;
              if (part === "anchor") {
                return {
                  ...n,
                  x: origNode.x + dx,
                  y: origNode.y + dy,
                  ...(origNode.inX !== undefined ? { inX: origNode.inX + dx } : {}),
                  ...(origNode.inY !== undefined ? { inY: origNode.inY + dy } : {}),
                  ...(origNode.outX !== undefined ? { outX: origNode.outX + dx } : {}),
                  ...(origNode.outY !== undefined ? { outY: origNode.outY + dy } : {}),
                };
              }
              if (part === "in") {
                return {
                  ...n,
                  inX: nx,
                  inY: ny,
                  ...(n.smooth && !ev.altKey
                    ? { outX: 2 * n.x - nx, outY: 2 * n.y - ny }
                    : {}),
                };
              }
              return {
                ...n,
                outX: nx,
                outY: ny,
                ...(n.smooth && !ev.altKey
                  ? { inX: 2 * n.x - nx, inY: 2 * n.y - ny }
                  : {}),
              };
            });
            return { ...sh, nodes: nextNodes };
          }),
        first,
      );
      first = false;
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
  }

  const tools: { id: ToolId; key: string; label: string; Glyph: typeof MousePointer2 }[] = [
    { id: "select", key: "V", label: t("选择工具 (V)", "Selection Tool (V)"), Glyph: MousePointer2 },
    { id: "direct", key: "A", label: t("直接选择 / 锚点 (A)", "Direct Selection / Anchor (A)"), Glyph: MousePointerClick },
    { id: "pen", key: "P", label: t("钢笔工具 (P)", "Bezier Pen Tool (P)"), Glyph: PenTool },
    { id: "pencil", key: "N", label: t("铅笔手绘 (N)", "Pencil Freehand (N)"), Glyph: Pencil },
    { id: "rect", key: "M", label: t("矩形工具 (M)", "Rectangle Tool (M)"), Glyph: Square },
    { id: "ellipse", key: "L", label: t("椭圆工具 (L)", "Ellipse Tool (L)"), Glyph: Circle },
    { id: "polygon", key: "S", label: t("多边形 / 星形 (S)", "Polygon & Star (S)"), Glyph: Pentagon },
    { id: "line", key: "\\", label: t("直线段 (\\)", "Line Segment (\\)"), Glyph: Minus },
    { id: "text", key: "T", label: t("文字工具 (T)", "Type Tool (T)"), Glyph: Type },
    { id: "eyedropper", key: "I", label: t("吸管工具 (I)", "Eyedropper (I)"), Glyph: Pipette },
    { id: "hand", key: "H", label: t("抓手平移 (H / Space)", "Hand / Pan (H / Space)"), Glyph: Hand },
  ];

  const visibleLayerSet = useMemo(
    () => new Set(doc.layers.filter((l) => l.visible).map((l) => l.id)),
    [doc.layers],
  );

  // Rulers tick generation
  const tickStep = zoom < 0.35 ? 200 : zoom < 0.75 ? 100 : 50;
  const xTicks: number[] = [];
  for (let v = -400; v <= doc.artboard.width + 600; v += tickStep) xTicks.push(v);
  const yTicks: number[] = [];
  for (let v = -400; v <= doc.artboard.height + 600; v += tickStep) yTicks.push(v);

  if (!h.ready) return null;

  return (
    <div className="shell">
      <Header
        title={doc.title}
        rename={(title) => h.change({ ...doc, title }, false)}
        leading={
          <>
            <Files
              accept=".svg,.json,.wai.json"
              reset={() => {
                if (
                  confirm(
                    t(
                      "新建空白画板会替换当前矢量稿，是否继续？",
                      "Create a blank artboard and replace current artwork?",
                    ),
                  )
                ) {
                  h.replace(emptyDoc());
                  setSelectedIds([]);
                }
              }}
              open={async (file) => {
                const txt = await file.text();
                if (file.name.endsWith(".svg")) {
                  h.replace(importSvgText(txt, file.name.replace(/\.svg$/i, "")));
                } else {
                  const parsed = JSON.parse(txt) as VectorDoc;
                  if (!parsed?.artboard || !Array.isArray(parsed.shapes))
                    throw Error(t("无效的矢量工程文件", "Invalid vector project file"));
                  h.replace(parsed);
                }
                setSelectedIds([]);
                notice(t("已打开 ", "Opened ") + file.name);
              }}
              extra={
                <button
                  onClick={() => {
                    h.replace(sampleDoc());
                    setSelectedIds([]);
                  }}
                >
                  {t("载入示例插画", "Load Sample Artwork")}
                </button>
              }
            />
            <History history={h} />
          </>
        }
      >
        <Icon
          label={light ? t("切换深色工作区", "Dark Workspace") : t("切换浅色工作区", "Light Workspace")}
          onClick={() => setLight((v) => !v)}
        >
          {light ? <Moon /> : <Sun />}
        </Icon>
        <Export
          items={{
            [doc.title + ".svg"]: async () =>
              new Blob([buildStandaloneSvg(doc)], {
                type: "image/svg+xml;charset=utf-8",
              }),
            [doc.title + ".png"]: () => exportPngBlob(doc, 2),
            [doc.title + ".wai.json"]: async () =>
              new Blob([JSON.stringify(doc, null, 2)], {
                type: "application/json",
              }),
          }}
        />
      </Header>

      {/* Top Context Action Bar (Align, Arrange, Path Ops, Grid) */}
      <div className="aiSubBar">
        <Icon
          label={t("左对齐", "Align Left")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("left")}
        >
          <AlignStartVertical />
        </Icon>
        <Icon
          label={t("水平居中", "Align Center H")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("centerX")}
        >
          <AlignCenterVertical />
        </Icon>
        <Icon
          label={t("右对齐", "Align Right")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("right")}
        >
          <AlignEndVertical />
        </Icon>
        <Icon
          label={t("顶对齐", "Align Top")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("top")}
        >
          <AlignStartHorizontal />
        </Icon>
        <Icon
          label={t("垂直居中", "Align Center V")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("centerY")}
        >
          <AlignCenterHorizontal />
        </Icon>
        <Icon
          label={t("底对齐", "Align Bottom")}
          disabled={!selectedIds.length}
          onClick={() => alignSelected("bottom")}
        >
          <AlignEndHorizontal />
        </Icon>
        <div className="divider" />
        <Icon
          label={t("置于顶层", "Bring to Front")}
          disabled={!selectedIds.length}
          onClick={() => reorder("front")}
        >
          <ArrowUpToLine />
        </Icon>
        <Icon
          label={t("置于底层", "Send to Back")}
          disabled={!selectedIds.length}
          onClick={() => reorder("back")}
        >
          <ArrowDownToLine />
        </Icon>
        <Icon
          label={t("水平翻转", "Flip Horizontal")}
          disabled={!selectedIds.length}
          onClick={() => flipSelected("h")}
        >
          <FlipHorizontal2 />
        </Icon>
        <Icon
          label={t("垂直翻转", "Flip Vertical")}
          disabled={!selectedIds.length}
          onClick={() => flipSelected("v")}
        >
          <FlipVertical2 />
        </Icon>
        <div className="divider" />
        <Icon
          label={t("编组 (Ctrl+G)", "Group (Ctrl+G)")}
          disabled={selectedIds.length < 2}
          onClick={groupSelected}
        >
          <Group />
        </Icon>
        <Icon
          label={t("取消编组 (Ctrl+Shift+G)", "Ungroup (Ctrl+Shift+G)")}
          disabled={!selectedShapes.some((s) => s.groupId)}
          onClick={ungroupSelected}
        >
          <Ungroup />
        </Icon>
        <button
          type="button"
          disabled={!primary || primary.kind === "path" || primary.kind === "text"}
          onClick={() => {
            if (!primary) return;
            updateShapes((arr) =>
              arr.map((s) => (s.id === primary.id ? convertToPath(s) : s)),
            );
            setTool("direct");
            notice(t("已转为贝塞尔路径，可拖动锚点编辑", "Converted to editable Bezier path"));
          }}
        >
          <Spline />
          <span>{t("转为路径", "Convert to Path")}</span>
        </button>
        <Icon
          label={t("复制 (Ctrl+D)", "Duplicate (Ctrl+D)")}
          disabled={!selectedIds.length}
          onClick={duplicateSelected}
        >
          <Copy />
        </Icon>
        <Icon
          label={t("删除 (Del)", "Delete (Del)")}
          disabled={!selectedIds.length}
          onClick={deleteSelected}
        >
          <Trash2 />
        </Icon>
        <span className="fill" />
        <button
          type="button"
          aria-pressed={doc.artboard.showGrid}
          onClick={() =>
            h.change({
              ...doc,
              artboard: { ...doc.artboard, showGrid: !doc.artboard.showGrid },
            })
          }
        >
          <Grid3X3 />
          <span>{t("网格", "Grid")}</span>
        </button>
        <button
          type="button"
          aria-pressed={doc.artboard.snap}
          onClick={() =>
            h.change({
              ...doc,
              artboard: { ...doc.artboard, snap: !doc.artboard.snap },
            })
          }
        >
          <Magnet />
          <span>{t("吸附", "Snap")}</span>
        </button>
      </div>

      <div className="aiDesk fill">
        {/* Left Illustrator Tool Rail */}
        <aside className="aiToolRail" aria-label={t("工具栏", "Tools")}>
          {tools.map(({ id, key, label, Glyph }, idx) => (
            <div key={id}>
              {(idx === 4 || idx === 8 || idx === 9) && (
                <div className="aiToolSep" />
              )}
              <button
                type="button"
                className={"aiToolBtn" + (tool === id ? " active" : "")}
                title={label}
                aria-label={label}
                aria-pressed={tool === id}
                onClick={() => {
                  if (penNodes.length && id !== "pen") finishPenPath(false);
                  setTool(id);
                }}
              >
                <Glyph />
                <span className="aiToolKey">{key}</span>
              </button>
            </div>
          ))}

          {/* Classic Fill / Stroke Swatch Stack */}
          <div className="aiSwatchWidget">
            <div className="aiSwatchStack">
              <button
                type="button"
                className="aiFillBox"
                style={{ background: primary?.fill ?? activeFill }}
                title={t("当前填充色", "Active Fill Color")}
                onClick={() => setInspTab("props")}
              />
              <button
                type="button"
                className="aiStrokeBox"
                style={{
                  borderColor:
                    (primary?.stroke && primary.stroke !== "none"
                      ? primary.stroke
                      : activeStroke) || "#ffffff",
                }}
                title={t("当前描边色", "Active Stroke Color")}
                onClick={() => setInspTab("props")}
              />
            </div>
            <button
              type="button"
              className="aiSwapBtn"
              title={t("互换填充与描边 (Shift+X)", "Swap Fill & Stroke (Shift+X)")}
              onClick={() => {
                const f = primary?.fill ?? activeFill;
                const st = primary?.stroke ?? activeStroke;
                setActiveFill(st === "none" ? "#ffffff" : st);
                setActiveStroke(f);
                if (primary) {
                  patchSelected({
                    fill: st === "none" ? "#ffffff" : st,
                    fillType: st === "none" ? "none" : "solid",
                    stroke: primary.fillType === "none" ? "none" : f,
                    strokeWidth: Math.max(2, primary.strokeWidth || 2),
                  });
                }
              }}
            >
              <ArrowLeftRight />
            </button>
          </div>
        </aside>

        {/* Center Artboard Canvas with Live Rulers */}
        <div className="aiViewportWrap fill">
          <div className="aiRulerCorner">px</div>
          <div className="aiRulerX">
            {xTicks.map((v) => (
              <span
                key={v}
                className="aiRulerTickX"
                style={{ left: `${pan.x + v * zoom}px` }}
              >
                {v}
              </span>
            ))}
          </div>
          <div className="aiRulerY">
            {yTicks.map((v) => (
              <span
                key={v}
                className="aiRulerTickY"
                style={{ top: `${pan.y + v * zoom}px` }}
              >
                {v}
              </span>
            ))}
          </div>

          <div
            ref={stageRef}
            className="aiStage"
            style={{
              cursor:
                spaceDown || tool === "hand"
                  ? "grab"
                  : ["pen", "pencil", "rect", "ellipse", "polygon", "line"].includes(
                        tool,
                      )
                    ? "crosshair"
                    : tool === "text"
                      ? "text"
                      : "default",
            }}
            onPointerDown={onStagePointerDown}
            onPointerMove={(e) => {
              const pt = clientToWorld(e.clientX, e.clientY);
              setCursorPos({ x: Math.round(pt.x), y: Math.round(pt.y) });
              if (tool === "pen" && penNodes.length && !penDraggingHandle) {
                setPenPreview({ x: snapVal(pt.x), y: snapVal(pt.y) });
              }
            }}
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const rect = stageRef.current!.getBoundingClientRect();
                const mx = e.clientX - rect.left;
                const my = e.clientY - rect.top;
                const factor = e.deltaY < 0 ? 1.12 : 0.89;
                const nextZoom = Math.max(0.1, Math.min(8, zoom * factor));
                setPan({
                  x: mx - ((mx - pan.x) * nextZoom) / zoom,
                  y: my - ((my - pan.y) * nextZoom) / zoom,
                });
                setZoom(Math.round(nextZoom * 1000) / 1000);
              } else {
                setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
              }
            }}
          >
            <svg className="aiSvgHost">
              <defs>
                <pattern
                  id="aiChecker"
                  width="16"
                  height="16"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="16" height="16" fill="#e2e8f0" />
                  <rect width="8" height="8" fill="#cbd5e1" />
                  <rect x="8" y="8" width="8" height="8" fill="#cbd5e1" />
                </pattern>
                <pattern
                  id="aiGrid"
                  width={doc.artboard.gridSize}
                  height={doc.artboard.gridSize}
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d={`M ${doc.artboard.gridSize} 0 L 0 0 0 ${doc.artboard.gridSize}`}
                    fill="none"
                    stroke="rgba(148,163,184,0.28)"
                    strokeWidth={1 / zoom}
                  />
                </pattern>
                {doc.shapes.map((s) => {
                  if (s.fillType === "linear") {
                    const rad = ((s.gradientAngle || 0) * Math.PI) / 180;
                    const x1 = (50 - Math.cos(rad) * 50).toFixed(1);
                    const y1 = (50 - Math.sin(rad) * 50).toFixed(1);
                    const x2 = (50 + Math.cos(rad) * 50).toFixed(1);
                    const y2 = (50 + Math.sin(rad) * 50).toFixed(1);
                    return (
                      <linearGradient
                        key={s.id}
                        id={"grad-" + s.id}
                        x1={`${x1}%`}
                        y1={`${y1}%`}
                        x2={`${x2}%`}
                        y2={`${y2}%`}
                      >
                        <stop offset="0%" stopColor={s.fill} />
                        <stop offset="100%" stopColor={s.gradientEnd} />
                      </linearGradient>
                    );
                  }
                  if (s.fillType === "radial") {
                    return (
                      <radialGradient
                        key={s.id}
                        id={"grad-" + s.id}
                        cx="50%"
                        cy="50%"
                        r="55%"
                      >
                        <stop offset="0%" stopColor={s.fill} />
                        <stop offset="100%" stopColor={s.gradientEnd} />
                      </radialGradient>
                    );
                  }
                  return null;
                })}
              </defs>

              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* Artboard Drop Shadow & Background */}
                <rect
                  x={0}
                  y={0}
                  width={doc.artboard.width}
                  height={doc.artboard.height}
                  fill={doc.artboard.transparent ? "url(#aiChecker)" : doc.artboard.bg}
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth={1 / zoom}
                />

                {/* Vector Shapes */}
                {doc.shapes.map((s) => {
                  if (!s.visible || !visibleLayerSet.has(s.layerId)) return null;
                  const fillVal =
                    s.fillType === "none"
                      ? "none"
                      : s.fillType === "solid"
                        ? s.fill
                        : `url(#grad-${s.id})`;
                  const b = shapeBounds(s);
                  const cx = b.x + b.w / 2;
                  const cy = b.y + b.h / 2;
                  const commonProps = {
                    fill: fillVal,
                    stroke: s.strokeWidth > 0 ? s.stroke : "none",
                    strokeWidth: s.strokeWidth,
                    strokeDasharray: s.strokeDash || undefined,
                    strokeLinecap: s.strokeCap,
                    opacity: s.opacity,
                    transform: s.rotation
                      ? `rotate(${s.rotation} ${cx} ${cy})`
                      : undefined,
                    style: {
                      mixBlendMode: s.blendMode as any,
                      cursor:
                        tool === "select" || tool === "direct"
                          ? "move"
                          : undefined,
                    },
                    onPointerDown: (e: React.PointerEvent) =>
                      onShapePointerDown(e, s),
                    onDoubleClick: (e: React.MouseEvent) => {
                      if (s.kind === "text") {
                        e.stopPropagation();
                        const next = prompt(t("编辑文字", "Edit text"), s.text || "");
                        if (next !== null)
                          updateShapes((arr) =>
                            arr.map((sh) =>
                              sh.id === s.id ? { ...sh, text: next } : sh,
                            ),
                          );
                      }
                    },
                  };

                  if (s.kind === "rect") {
                    return (
                      <rect
                        key={s.id}
                        x={s.x}
                        y={s.y}
                        width={s.w}
                        height={s.h}
                        rx={s.rx || 0}
                        {...commonProps}
                      />
                    );
                  }
                  if (s.kind === "ellipse") {
                    return (
                      <ellipse
                        key={s.id}
                        cx={s.x + s.w / 2}
                        cy={s.y + s.h / 2}
                        rx={s.w / 2}
                        ry={s.h / 2}
                        {...commonProps}
                      />
                    );
                  }
                  if (s.kind === "polygon") {
                    const pts = polygonPoints(
                      s.x,
                      s.y,
                      s.w,
                      s.h,
                      s.sides,
                      s.star,
                      s.innerRatio,
                    )
                      .map((p) => `${p.x},${p.y}`)
                      .join(" ");
                    return <polygon key={s.id} points={pts} {...commonProps} />;
                  }
                  if (s.kind === "line") {
                    return (
                      <line
                        key={s.id}
                        x1={s.x}
                        y1={s.y}
                        x2={s.x2 ?? s.x + s.w}
                        y2={s.y2 ?? s.y + s.h}
                        {...commonProps}
                      />
                    );
                  }
                  if (s.kind === "path" && s.nodes?.length) {
                    return (
                      <path
                        key={s.id}
                        d={nodesToPathD(s.nodes, s.closed)}
                        {...commonProps}
                      />
                    );
                  }
                  if (s.kind === "text") {
                    return (
                      <text
                        key={s.id}
                        x={s.x}
                        y={s.y}
                        fontSize={s.fontSize || 36}
                        fontFamily={s.fontFamily || "sans-serif"}
                        fontWeight={s.fontWeight || 500}
                        textAnchor={s.textAlign || "start"}
                        letterSpacing={s.letterSpacing || 0}
                        {...commonProps}
                      >
                        {s.text}
                      </text>
                    );
                  }
                  return null;
                })}

                {/* Grid Overlay */}
                {doc.artboard.showGrid && (
                  <rect
                    x={0}
                    y={0}
                    width={doc.artboard.width}
                    height={doc.artboard.height}
                    fill="url(#aiGrid)"
                    pointerEvents="none"
                  />
                )}

                {/* Selection Bounding Box & 8 Resize + Rotation Handles */}
                {tool === "select" &&
                  selectedShapes.map((s) => {
                    const b = shapeBounds(s);
                    const hs = 8 / zoom;
                    const handles: {
                      id: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
                      x: number;
                      y: number;
                      cur: string;
                    }[] = [
                      { id: "nw", x: b.x, y: b.y, cur: "nwse-resize" },
                      { id: "n", x: b.x + b.w / 2, y: b.y, cur: "ns-resize" },
                      { id: "ne", x: b.x + b.w, y: b.y, cur: "nesw-resize" },
                      { id: "e", x: b.x + b.w, y: b.y + b.h / 2, cur: "ew-resize" },
                      { id: "se", x: b.x + b.w, y: b.y + b.h, cur: "nwse-resize" },
                      { id: "s", x: b.x + b.w / 2, y: b.y + b.h, cur: "ns-resize" },
                      { id: "sw", x: b.x, y: b.y + b.h, cur: "nesw-resize" },
                      { id: "w", x: b.x, y: b.y + b.h / 2, cur: "ew-resize" },
                    ];
                    const cx = b.x + b.w / 2;
                    const cy = b.y + b.h / 2;
                    return (
                      <g
                        key={"sel-" + s.id}
                        transform={s.rotation ? `rotate(${s.rotation} ${cx} ${cy})` : undefined}
                      >
                        <rect
                          x={b.x}
                          y={b.y}
                          width={b.w}
                          height={b.h}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth={1.5 / zoom}
                          pointerEvents="none"
                        />
                        {selectedShapes.length === 1 && (
                          <>
                            <line
                              x1={cx}
                              y1={b.y}
                              x2={cx}
                              y2={b.y - 24 / zoom}
                              stroke="#38bdf8"
                              strokeWidth={1.2 / zoom}
                            />
                            <circle
                              cx={cx}
                              cy={b.y - 24 / zoom}
                              r={5 / zoom}
                              fill="#ffffff"
                              stroke="#38bdf8"
                              strokeWidth={1.5 / zoom}
                              style={{ cursor: "grab" }}
                              onPointerDown={(e) => startRotateHandle(e, s)}
                            />
                            {handles.map((hd) => (
                              <rect
                                key={hd.id}
                                x={hd.x - hs / 2}
                                y={hd.y - hs / 2}
                                width={hs}
                                height={hs}
                                fill="#ffffff"
                                stroke="#38bdf8"
                                strokeWidth={1.5 / zoom}
                                style={{ cursor: hd.cur }}
                                onPointerDown={(e) => startResizeHandle(e, s, hd.id)}
                              />
                            ))}
                          </>
                        )}
                      </g>
                    );
                  })}

                {/* Direct Selection Tool (A): Anchor Points & Cubic Bezier Tangent Handles */}
                {tool === "direct" &&
                  primary &&
                  primary.kind === "path" &&
                  primary.nodes && (
                    <g>
                      <path
                        d={nodesToPathD(primary.nodes, primary.closed)}
                        fill="none"
                        stroke="#38bdf8"
                        strokeWidth={1.2 / zoom}
                        pointerEvents="none"
                      />
                      {primary.nodes.map((n, idx) => (
                        <g key={idx}>
                          {n.inX !== undefined && n.inY !== undefined && (
                            <>
                              <line
                                x1={n.x}
                                y1={n.y}
                                x2={n.inX}
                                y2={n.inY}
                                stroke="#f97316"
                                strokeWidth={1 / zoom}
                              />
                              <circle
                                cx={n.inX}
                                cy={n.inY}
                                r={4.5 / zoom}
                                fill="#f97316"
                                stroke="#fff"
                                strokeWidth={1 / zoom}
                                style={{ cursor: "pointer" }}
                                onPointerDown={(e) =>
                                  dragPathNode(e, primary, idx, "in")
                                }
                              />
                            </>
                          )}
                          {n.outX !== undefined && n.outY !== undefined && (
                            <>
                              <line
                                x1={n.x}
                                y1={n.y}
                                x2={n.outX}
                                y2={n.outY}
                                stroke="#f97316"
                                strokeWidth={1 / zoom}
                              />
                              <circle
                                cx={n.outX}
                                cy={n.outY}
                                r={4.5 / zoom}
                                fill="#f97316"
                                stroke="#fff"
                                strokeWidth={1 / zoom}
                                style={{ cursor: "pointer" }}
                                onPointerDown={(e) =>
                                  dragPathNode(e, primary, idx, "out")
                                }
                              />
                            </>
                          )}
                          <rect
                            x={n.x - 4.5 / zoom}
                            y={n.y - 4.5 / zoom}
                            width={9 / zoom}
                            height={9 / zoom}
                            fill="#ffffff"
                            stroke="#38bdf8"
                            strokeWidth={1.6 / zoom}
                            style={{ cursor: "move" }}
                            onPointerDown={(e) =>
                              dragPathNode(e, primary, idx, "anchor")
                            }
                          />
                        </g>
                      ))}
                    </g>
                  )}

                {/* Pen Tool Live Preview */}
                {penNodes.length > 0 && (
                  <g pointerEvents="none">
                    <path
                      d={nodesToPathD(
                        penPreview ? [...penNodes, { x: penPreview.x, y: penPreview.y }] : penNodes,
                        false,
                      )}
                      fill="none"
                      stroke="#ff9a00"
                      strokeWidth={2 / zoom}
                      strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                    />
                    {penNodes.map((n, i) => (
                      <g key={i}>
                        {n.outX !== undefined && n.outY !== undefined && (
                          <line
                            x1={n.inX ?? n.x}
                            y1={n.inY ?? n.y}
                            x2={n.outX}
                            y2={n.outY}
                            stroke="#38bdf8"
                            strokeWidth={1 / zoom}
                          />
                        )}
                        <circle
                          cx={n.x}
                          cy={n.y}
                          r={(i === 0 ? 6 : 4.5) / zoom}
                          fill={i === 0 ? "#ff9a00" : "#ffffff"}
                          stroke="#38bdf8"
                          strokeWidth={1.5 / zoom}
                        />
                      </g>
                    ))}
                  </g>
                )}

                {/* Pencil Live Freehand Preview */}
                {pencilPts.length > 1 && (
                  <polyline
                    points={pencilPts.map((p) => `${p.x},${p.y}`).join(" ")}
                    fill="none"
                    stroke="#ff9a00"
                    strokeWidth={2 / zoom}
                    pointerEvents="none"
                  />
                )}

                {/* Marquee Box */}
                {marquee && (
                  <rect
                    x={marquee.x}
                    y={marquee.y}
                    width={marquee.w}
                    height={marquee.h}
                    fill="rgba(56,189,248,0.12)"
                    stroke="#38bdf8"
                    strokeWidth={1 / zoom}
                    strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                    pointerEvents="none"
                  />
                )}
              </g>
            </svg>

            {penNodes.length > 0 && (
              <div className="aiPenHint">
                <span>
                  {t(
                    `钢笔绘制中（${penNodes.length} 个锚点）：拖动拉出手柄，点击起点闭合，Enter 完成`,
                    `Pen active (${penNodes.length} pts): drag for Bezier curves, click start to close, Enter to finish`,
                  )}
                </span>
                <button
                  type="button"
                  className="primary"
                  style={{ minHeight: 24, padding: "2px 10px", fontSize: 12 }}
                  onClick={() => finishPenPath(false)}
                >
                  {t("完成路径", "Finish")}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Inspector: Properties / Layers / Artboard */}
        <aside className="aiInspector">
          <div className="aiInspTabs" role="tablist">
            <button
              type="button"
              className={inspTab === "props" ? "active" : ""}
              onClick={() => setInspTab("props")}
            >
              <SlidersHorizontal />
              <span>{t("属性", "Properties")}</span>
            </button>
            <button
              type="button"
              className={inspTab === "layers" ? "active" : ""}
              onClick={() => setInspTab("layers")}
            >
              <Layers />
              <span>{t("图层", "Layers")}</span>
            </button>
            <button
              type="button"
              className={inspTab === "artboard" ? "active" : ""}
              onClick={() => setInspTab("artboard")}
            >
              <Sparkles />
              <span>{t("画板", "Artboard")}</span>
            </button>
          </div>

          <div className="aiInspBody scroll fill">
            {inspTab === "props" && (
              <>
                {primary ? (
                  <>
                    <div className="aiCard">
                      <div className="aiCardTitle">
                        <span>{t("变换", "Transform")}</span>
                        <span>{primary.kind.toUpperCase()}</span>
                      </div>
                      <label>
                        {t("对象名称", "Name")}
                        <input
                          type="text"
                          value={primary.name}
                          onChange={(e) =>
                            patchSelected({ name: e.target.value }, false)
                          }
                        />
                      </label>
                      {(() => {
                        const b = shapeBounds(primary);
                        return (
                          <div className="aiGrid2">
                            <label>
                              X
                              <input
                                type="number"
                                value={Math.round(b.x)}
                                onChange={(e) =>
                                  updateShapes((arr) =>
                                    arr.map((s) =>
                                      s.id === primary.id
                                        ? moveShape(s, +e.target.value - b.x, 0)
                                        : s,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              Y
                              <input
                                type="number"
                                value={Math.round(b.y)}
                                onChange={(e) =>
                                  updateShapes((arr) =>
                                    arr.map((s) =>
                                      s.id === primary.id
                                        ? moveShape(s, 0, +e.target.value - b.y)
                                        : s,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              W
                              <input
                                type="number"
                                min={1}
                                value={Math.round(b.w)}
                                onChange={(e) =>
                                  updateShapes((arr) =>
                                    arr.map((s) =>
                                      s.id === primary.id
                                        ? scaleShapeToBounds(s, b, {
                                            ...b,
                                            w: Math.max(1, +e.target.value),
                                          })
                                        : s,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              H
                              <input
                                type="number"
                                min={1}
                                value={Math.round(b.h)}
                                onChange={(e) =>
                                  updateShapes((arr) =>
                                    arr.map((s) =>
                                      s.id === primary.id
                                        ? scaleShapeToBounds(s, b, {
                                            ...b,
                                            h: Math.max(1, +e.target.value),
                                          })
                                        : s,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              {t("旋转 (°)", "Rotate (°)")}
                              <input
                                type="number"
                                value={Math.round(primary.rotation)}
                                onChange={(e) =>
                                  patchSelected({ rotation: +e.target.value })
                                }
                              />
                            </label>
                            <label>
                              {t("不透明度 %", "Opacity %")}
                              <input
                                type="number"
                                min={0}
                                max={100}
                                value={Math.round(primary.opacity * 100)}
                                onChange={(e) =>
                                  patchSelected({
                                    opacity: Math.max(
                                      0,
                                      Math.min(1, +e.target.value / 100),
                                    ),
                                  })
                                }
                              />
                            </label>
                          </div>
                        );
                      })()}
                      {primary.kind === "rect" && (
                        <label>
                          {t("圆角半径", "Corner Radius")} ({primary.rx || 0}px)
                          <input
                            type="range"
                            min={0}
                            max={Math.min(primary.w, primary.h) / 2}
                            value={primary.rx || 0}
                            onChange={(e) =>
                              patchSelected({ rx: +e.target.value })
                            }
                          />
                        </label>
                      )}
                      {primary.kind === "polygon" && (
                        <>
                          <div className="aiGrid2">
                            <label>
                              {t("边/角数", "Sides")}
                              <input
                                type="number"
                                min={3}
                                max={24}
                                value={primary.sides || 6}
                                onChange={(e) =>
                                  patchSelected({
                                    sides: Math.max(
                                      3,
                                      Math.min(24, +e.target.value),
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="line" style={{ alignSelf: "end" }}>
                              <input
                                type="checkbox"
                                checked={Boolean(primary.star)}
                                onChange={(e) =>
                                  patchSelected({ star: e.target.checked })
                                }
                              />
                              <span>{t("星形", "Star")}</span>
                            </label>
                          </div>
                          {primary.star && (
                            <label>
                              {t("内径比例", "Inner Radius")}
                              <input
                                type="range"
                                min={0.15}
                                max={0.85}
                                step={0.02}
                                value={primary.innerRatio || 0.45}
                                onChange={(e) =>
                                  patchSelected({ innerRatio: +e.target.value })
                                }
                              />
                            </label>
                          )}
                        </>
                      )}
                      {primary.kind === "path" && (
                        <div className="line">
                          <button
                            type="button"
                            className="fill"
                            onClick={() =>
                              patchSelected({ closed: !primary.closed })
                            }
                          >
                            {primary.closed
                              ? t("打开路径", "Open Path")
                              : t("闭合路径", "Close Path")}
                          </button>
                          <button
                            type="button"
                            className="fill"
                            onClick={() => setTool("direct")}
                          >
                            {t("编辑锚点 (A)", "Edit Nodes (A)")}
                          </button>
                        </div>
                      )}
                    </div>

                    {primary.kind === "text" && (
                      <div className="aiCard">
                        <div className="aiCardTitle">
                          <span>{t("文字排版", "Typography")}</span>
                        </div>
                        <textarea
                          rows={2}
                          value={primary.text || ""}
                          onChange={(e) =>
                            patchSelected({ text: e.target.value }, false)
                          }
                        />
                        <div className="aiGrid2">
                          <label>
                            {t("字号", "Size")}
                            <input
                              type="number"
                              min={8}
                              max={320}
                              value={primary.fontSize || 36}
                              onChange={(e) =>
                                patchSelected({ fontSize: Math.max(8, +e.target.value) })
                              }
                            />
                          </label>
                          <label>
                            {t("字距", "Tracking")}
                            <input
                              type="number"
                              min={-10}
                              max={60}
                              value={primary.letterSpacing || 0}
                              onChange={(e) =>
                                patchSelected({ letterSpacing: +e.target.value })
                              }
                            />
                          </label>
                        </div>
                        <select
                          value={primary.fontFamily || "system-ui, sans-serif"}
                          onChange={(e) =>
                            patchSelected({ fontFamily: e.target.value })
                          }
                        >
                          <option value="system-ui, sans-serif">System Sans</option>
                          <option value="Georgia, serif">Georgia Serif</option>
                          <option value="'SFMono-Regular', Consolas, monospace">
                            Monospace
                          </option>
                          <option value="'Microsoft YaHei', sans-serif">
                            Microsoft YaHei
                          </option>
                        </select>
                      </div>
                    )}

                    <div className="aiCard">
                      <div className="aiCardTitle">
                        <span>{t("外观 · 填充与描边", "Appearance")}</span>
                      </div>
                      <div className="aiSeg">
                        {(
                          [
                            ["solid", t("纯色", "Solid")],
                            ["linear", t("线性", "Linear")],
                            ["radial", t("径向", "Radial")],
                            ["none", t("无", "None")],
                          ] as [FillType, string][]
                        ).map(([k, lbl]) => (
                          <button
                            key={k}
                            type="button"
                            className={primary.fillType === k ? "active" : ""}
                            onClick={() => patchSelected({ fillType: k })}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      {primary.fillType !== "none" && (
                        <div className="line">
                          <input
                            type="color"
                            value={primary.fill}
                            onChange={(e) => {
                              setActiveFill(e.target.value);
                              patchSelected({ fill: e.target.value });
                            }}
                          />
                          {(primary.fillType === "linear" ||
                            primary.fillType === "radial") && (
                            <input
                              type="color"
                              value={primary.gradientEnd}
                              onChange={(e) =>
                                patchSelected({ gradientEnd: e.target.value })
                              }
                            />
                          )}
                          {primary.fillType === "linear" && (
                            <input
                              type="number"
                              title={t("渐变角度", "Gradient angle")}
                              value={primary.gradientAngle}
                              onChange={(e) =>
                                patchSelected({ gradientAngle: +e.target.value })
                              }
                              style={{ width: 64 }}
                            />
                          )}
                        </div>
                      )}

                      <div className="line">
                        <span style={{ fontSize: 11.5, color: "var(--mute)" }}>
                          {t("描边", "Stroke")}
                        </span>
                        <input
                          type="color"
                          value={
                            primary.stroke === "none" ? "#ffffff" : primary.stroke
                          }
                          onChange={(e) => {
                            setActiveStroke(e.target.value);
                            patchSelected({
                              stroke: e.target.value,
                              strokeWidth: Math.max(1, primary.strokeWidth),
                            });
                          }}
                        />
                        <input
                          type="number"
                          min={0}
                          max={64}
                          value={primary.strokeWidth}
                          onChange={(e) => {
                            const w = Math.max(0, +e.target.value);
                            setActiveStrokeW(w);
                            patchSelected({
                              strokeWidth: w,
                              stroke:
                                w === 0
                                  ? "none"
                                  : primary.stroke === "none"
                                    ? activeStroke
                                    : primary.stroke,
                            });
                          }}
                          style={{ width: 62 }}
                        />
                        <select
                          value={primary.strokeDash}
                          onChange={(e) =>
                            patchSelected({ strokeDash: e.target.value })
                          }
                        >
                          <option value="">{t("实线", "Solid")}</option>
                          <option value="10 6">{t("虚线", "Dashed")}</option>
                          <option value="2 6">{t("点线", "Dotted")}</option>
                          <option value="14 6 3 6">{t("点划线", "Dash-Dot")}</option>
                        </select>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="aiCard">
                    <div className="aiCardTitle">
                      <span>{t("快速开始", "Quick Guide")}</span>
                    </div>
                    <small>
                      {selectedIds.length > 1
                        ? t(
                            `已选中 ${selectedIds.length} 个对象，可使用顶栏对齐、编组或批量删除。`,
                            `${selectedIds.length} objects selected. Use the top bar to align, group, or transform.`,
                          )
                        : t(
                            "点击画布上的矢量图形查看属性，或从左侧选择钢笔 (P)、铅笔 (N)、矩形 (M)、椭圆 (L)、多边形 (S)、文字 (T) 绘制。",
                            "Click any vector object to edit properties, or pick Pen (P), Pencil (N), Rectangle (M), Ellipse (L), Polygon (S), or Type (T).",
                          )}
                    </small>
                  </div>
                )}

                <div className="aiCard">
                  <div className="aiCardTitle">
                    <span>{t("色板", "Swatches")}</span>
                  </div>
                  <div className="aiSwatches">
                    {SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className="aiSwatchDot"
                        style={{ background: hex }}
                        title={hex}
                        onClick={() => {
                          setActiveFill(hex);
                          if (selectedIds.length) {
                            patchSelected({ fill: hex, fillType: "solid" });
                          }
                        }}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}

            {inspTab === "layers" && (
              <>
                <div className="line">
                  <span className="muted fill">
                    {t(
                      `${doc.layers.length} 个图层 · ${doc.shapes.length} 个对象`,
                      `${doc.layers.length} layers · ${doc.shapes.length} objects`,
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const nl: VectorLayer = {
                        id: uid(),
                        name: t(
                          `图层 ${doc.layers.length + 1}`,
                          `Layer ${doc.layers.length + 1}`,
                        ),
                        visible: true,
                        locked: false,
                        color: SWATCHES[doc.layers.length % SWATCHES.length],
                      };
                      h.change({ ...doc, layers: [...doc.layers, nl] });
                      setActiveLayerId(nl.id);
                    }}
                  >
                    <Plus />
                    {t("新建图层", "New Layer")}
                  </button>
                </div>

                {[...doc.layers].reverse().map((layer) => {
                  const layerShapes = [...doc.shapes]
                    .filter((s) => s.layerId === layer.id)
                    .reverse();
                  return (
                    <div key={layer.id} className="aiLayerGroup">
                      <div className="aiLayerHead">
                        <span
                          className="aiLayerDot"
                          style={{ background: layer.color }}
                        />
                        <button
                          type="button"
                          className="aiLayerNameBtn"
                          style={{
                            color:
                              activeLayer.id === layer.id
                                ? "var(--accent)"
                                : "var(--text)",
                          }}
                          onClick={() => setActiveLayerId(layer.id)}
                        >
                          {layer.name} ({layerShapes.length})
                        </button>
                        <Icon
                          label={layer.visible ? t("隐藏", "Hide") : t("显示", "Show")}
                          onClick={() =>
                            h.change({
                              ...doc,
                              layers: doc.layers.map((l) =>
                                l.id === layer.id ? { ...l, visible: !l.visible } : l,
                              ),
                            })
                          }
                        >
                          {layer.visible ? <Eye /> : <EyeOff />}
                        </Icon>
                        <Icon
                          label={layer.locked ? t("解锁", "Unlock") : t("锁定", "Lock")}
                          onClick={() =>
                            h.change({
                              ...doc,
                              layers: doc.layers.map((l) =>
                                l.id === layer.id ? { ...l, locked: !l.locked } : l,
                              ),
                            })
                          }
                        >
                          {layer.locked ? <Lock /> : <Unlock />}
                        </Icon>
                      </div>
                      <div className="aiLayerItems">
                        {layerShapes.map((s) => (
                          <div
                            key={s.id}
                            className={
                              "aiLayerRow" +
                              (selectedIds.includes(s.id) ? " selected" : "")
                            }
                          >
                            <button
                              type="button"
                              className="aiLayerNameBtn"
                              onClick={() => setSelectedIds([s.id])}
                            >
                              {s.name}
                            </button>
                            <Icon
                              label={s.visible ? t("隐藏", "Hide") : t("显示", "Show")}
                              onClick={() =>
                                updateShapes((arr) =>
                                  arr.map((x) =>
                                    x.id === s.id
                                      ? { ...x, visible: !x.visible }
                                      : x,
                                  ),
                                )
                              }
                            >
                              {s.visible ? <Eye /> : <EyeOff />}
                            </Icon>
                            <Icon
                              label={s.locked ? t("解锁", "Unlock") : t("锁定", "Lock")}
                              onClick={() =>
                                updateShapes((arr) =>
                                  arr.map((x) =>
                                    x.id === s.id ? { ...x, locked: !x.locked } : x,
                                  ),
                                )
                              }
                            >
                              {s.locked ? <Lock /> : <Unlock />}
                            </Icon>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </>
            )}

            {inspTab === "artboard" && (
              <div className="aiCard">
                <div className="aiCardTitle">
                  <span>{t("画板尺寸与网格", "Artboard & Grid")}</span>
                </div>
                <div className="aiGrid2">
                  <label>
                    {t("宽度 (px)", "Width (px)")}
                    <input
                      type="number"
                      min={64}
                      max={8192}
                      value={doc.artboard.width}
                      onChange={(e) =>
                        h.change({
                          ...doc,
                          artboard: {
                            ...doc.artboard,
                            width: Math.max(64, +e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    {t("高度 (px)", "Height (px)")}
                    <input
                      type="number"
                      min={64}
                      max={8192}
                      value={doc.artboard.height}
                      onChange={(e) =>
                        h.change({
                          ...doc,
                          artboard: {
                            ...doc.artboard,
                            height: Math.max(64, +e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                </div>
                <div className="aiGrid2">
                  {[
                    ["1200×800", 1200, 800],
                    ["1920×1080", 1920, 1080],
                    ["1080×1080", 1080, 1080],
                    ["A4 (794×1123)", 794, 1123],
                  ].map(([lbl, w, hh]) => (
                    <button
                      key={lbl as string}
                      type="button"
                      onClick={() =>
                        h.change({
                          ...doc,
                          artboard: {
                            ...doc.artboard,
                            width: w as number,
                            height: hh as number,
                          },
                        })
                      }
                    >
                      {lbl as string}
                    </button>
                  ))}
                </div>
                <label className="line">
                  {t("画板背景色", "Artboard Background")}
                  <span className="fill" />
                  <input
                    type="color"
                    value={doc.artboard.bg}
                    onChange={(e) =>
                      h.change({
                        ...doc,
                        artboard: { ...doc.artboard, bg: e.target.value },
                      })
                    }
                  />
                </label>
                <label className="line">
                  <input
                    type="checkbox"
                    checked={doc.artboard.transparent}
                    onChange={(e) =>
                      h.change({
                        ...doc,
                        artboard: {
                          ...doc.artboard,
                          transparent: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>{t("透明背景（棋盘格）", "Transparent Background")}</span>
                </label>
                <label>
                  {t("网格间距 (px)", "Grid Spacing (px)")}
                  <input
                    type="number"
                    min={8}
                    max={200}
                    value={doc.artboard.gridSize}
                    onChange={(e) =>
                      h.change({
                        ...doc,
                        artboard: {
                          ...doc.artboard,
                          gridSize: Math.max(8, +e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
            )}
          </div>
        </aside>
      </div>

      <footer className="foot">
        <span>
          {doc.artboard.width} × {doc.artboard.height} px
        </span>
        <span>·</span>
        <span className="mono">
          X: {cursorPos.x}  Y: {cursorPos.y}
        </span>
        <span>·</span>
        <span>{h.status}</span>
        <span className="fill" />
        <Icon
          label={t("缩小", "Zoom Out")}
          onClick={() => setZoom((z) => Math.max(0.1, Math.round((z / 1.2) * 100) / 100))}
        >
          <ZoomOut />
        </Icon>
        <button type="button" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <Icon
          label={t("放大", "Zoom In")}
          onClick={() => setZoom((z) => Math.min(8, Math.round(z * 1.2 * 100) / 100))}
        >
          <ZoomIn />
        </Icon>
        <Icon label={t("适合窗口 (Ctrl+0)", "Fit Artboard (Ctrl+0)")} onClick={fitArtboard}>
          <Maximize2 />
        </Icon>
      </footer>
    </div>
  );
}

mount("illustrator", Illustrator);
