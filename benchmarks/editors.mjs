import { build } from "vite";
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cpus, release } from "node:os";
import assert from "node:assert/strict";
const dir = resolve("dist/editor-bench");
mkdirSync(dir, { recursive: true });
const adapters = {
  Positron: `import {codeState} from "../../examples/studio/editor.ts";
 import {EditorView} from "@codemirror/view";
 import {SearchCursor} from "@codemirror/search";
 let v;
 window.api={
 open(doc){v=new EditorView({parent:document.querySelector("main"),state:codeState("fixture.js",doc,()=>{})})},
 edit(i){v.dispatch({changes:{from:v.state.doc.line(i+1).from,insert:" "}})},
 find(){return Array.from(new SearchCursor(v.state.doc,"reading")).length},
 text(){return v.state.doc.toString()},close(){v.destroy()}
 }`,
  Monaco: `import * as m from "monaco-editor/esm/vs/editor/editor.api.js";
 import {language,conf} from "monaco-editor/esm/vs/basic-languages/javascript/javascript.js";
 m.languages.register({id:'javascript'});m.languages.setMonarchTokensProvider("javascript",language);m.languages.setLanguageConfiguration("javascript",conf);
 let v;
 window.api={
 open(doc){v=m.editor.create(document.querySelector("main"),{value:doc,language:"javascript",theme:"vs-dark",fontSize:15,lineHeight:25,minimap:{enabled:false}})},
 edit(i){v.executeEdits("test",[{range:new m.Range(i+1,1,i+1,1),text:" "}])},
 find(){return v.getModel().findMatches("reading",false,false,true,null,false,100000).length},
 text(){return v.getValue()},close(){const model=v.getModel();v.dispose();model.dispose()}
 }`,
};
for (const [name, js] of Object.entries(adapters)) {
  const entry = resolve(dir, name + ".mjs");
  writeFileSync(entry, js);
  await build({
    configFile: false,
    logLevel: "error",
    build: {
      outDir: dir,
      emptyOutDir: false,
      lib: {
        entry,
        name,
        formats: ["iife"],
        fileName: () => name + ".js",
        cssFileName: name,
      },
    },
  });
}
const browser = await chromium.launch({ channel: "chromium" });
const results = {
  cpu: cpus()[0].model,
  os: "Windows " + release(),
  browser: browser.version(),
  date: new Date().toISOString(),
  samples: [],
};
try {
  const pages = {};
  for (const name of Object.keys(adapters)) {
    const page = (pages[name] = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    }));
    await page.setContent(
      "<style>body{margin:0}main{height:800px;width:1280px}</style><main></main>",
    );
    if (name === "Monaco")
      await page.addStyleTag({ path: resolve(dir, name + ".css") });
    await page.addScriptTag({ path: resolve(dir, name + ".js") });
  }
  for (const lines of [1000, 20000, 100000]) {
    for (let pass = -1; pass < 9; pass++) {
      for (const name of pass % 2
        ? ["Monaco", "Positron"]
        : ["Positron", "Monaco"]) {
        const p = pages[name];
        await p.bringToFront();
        const data = await p.evaluate(async (lines) => {
          const text = Array.from(
            { length: lines },
            (_, i) => "const reading" + i + " = " + i + " * 1.25;",
          ).join("\n");
          const a = window.api,
            now = () => performance.now(),
            frame = () =>
              new Promise((r) =>
                requestAnimationFrame(() => requestAnimationFrame(r)),
              );
          await frame();
          let start = now();
          a.open(text);
          const open = now() - start;
          await frame();
          const paint = now() - start;
          start = now();
          for (let i = 0; i < 100; i++) a.edit(i);
          const edit = now() - start;
          await frame();
          start = now();
          const n = a.find(),
            search = now() - start;
          const ok =
            a.text() ===
            text
              .split("\n")
              .map((x, i) => (i < 100 ? " " + x : x))
              .join("\n");
          a.close();
          document.querySelector("main").replaceChildren();
          return { open, paint, edit, search, n, ok };
        }, lines);
        assert(data.ok);
        assert.equal(data.n, lines);
        if (pass >= 0) results.samples.push({ name, pass, lines, ...data });
      }
    }
    console.log("PASS", lines);
  }
  const med = (name, lines, k) =>
    results.samples
      .filter((r) => r.name === name && r.lines === lines)
      .map((r) => r[k])
      .sort((a, b) => a - b)[4];
  const rows = [
    ["open", "创建编辑器"],
    ["paint", "打开至双帧"],
    ["edit", "连续插入 100 次"],
    ["search", "全文查找"],
  ]
    .map(
      ([k, title]) =>
        "<article><h2>" +
        title +
        "</h2>" +
        [1000, 20000, 100000]
          .map((lines) => {
            const vals = ["Positron", "Monaco"].map((n) => med(n, lines, k));
            return (
              "<section><label>" +
              lines.toLocaleString("en-US") +
              " 行</label><div>" +
              vals
                .map(
                  (v, i) =>
                    '<p><i class="c' +
                    i +
                    '" style="width:' +
                    Math.max(0.5, (100 * v) / Math.max(...vals)) +
                    '%"></i><b>' +
                    v.toFixed(1) +
                    "</b></p>",
                )
                .join("") +
              "</div></section>"
            );
          })
          .join("") +
        "</article>",
    )
    .join("");
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>Positron Code · 编辑核心实测</title><style>*{box-sizing:border-box}body{font:16px "Segoe UI","Microsoft Yahei";background:#f3f5f8;color:#152031;margin:0;padding:48px 60px}header{display:flex;align-items:center;gap:24px}h1{flex:1;font-size:32px;letter-spacing:-.7px;margin:8px 0}small,label,footer{color:#596778}span{display:flex;align-items:center;gap:8px}span i{width:13px}main{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:26px 0}article{background:white;border:1px solid #e6ebf2;border-radius:18px;padding:22px 28px}section{display:grid;grid-template-columns:108px 1fr;align-items:center;margin:14px 62px 2px 0}h2{font-size:19px;margin:0}p{margin:5px 0;display:flex;gap:10px;align-items:center}i{height:12px;border-radius:4px;flex-shrink:0}.c0{background:#3565dc}.c1{background:#10a88f}b{font:600 14px 'Segoe UI';font-variant-numeric:tabular-nums}footer{font-size:14px;line-height:1.8}</style><header><h1>代码编辑核心 · 性能对比</h1><span><i class="c0"></i>Positron Code / CodeMirror 6</span><span><i class="c1"></i>Monaco 0.52.2</span></header><small>JavaScript  ·  9 轮中位数  ·  毫秒，越低越好  ·  每组行数独立缩放</small><main>${rows}</main><footer>${results.cpu}　/　Chromium ${results.browser}　/　1280 × 800<br>脚本已加载，预热 1 轮。双帧指创建开始至第二次动画帧回调。仅比较网页编辑核心，不含桌面启动、扩展和磁盘 I/O。</footer>`;
  const page = await browser.newPage({
    viewport: { width: 1320, height: 800 },
    deviceScaleFactor: 1.5,
  });
  await page.setContent(html);
  writeFileSync(
    "reports/editors.json",
    JSON.stringify(results, null, 2) + "\n",
  );
  await page.screenshot({ path: "reports/editors.png", fullPage: true });
} finally {
  await browser.close();
}
