import { basicSetup } from "codemirror";
import { EditorState, Compartment, Text } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { rust } from "@codemirror/lang-rust";
import { oneDark } from "@codemirror/theme-one-dark";
export function language(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (["tsx", "ts", "js", "jsx", "mjs", "cjs"].includes(ext))
    return {
      name: ext.startsWith("t") ? "TypeScript" : "JavaScript",
      plugin: javascript({
        typescript: ext.startsWith("t"),
        jsx: ext.endsWith("x"),
      }),
    };
  return (
    (
      {
        py: { name: "Python", plugin: python() },
        rs: { name: "Rust", plugin: rust() },
        html: { name: "HTML", plugin: html() },
        css: { name: "CSS", plugin: css() },
        json: { name: "JSON", plugin: json() },
      } as Record<string, { name: string; plugin: any }>
    )[ext] || { name: "Plain Text", plugin: [] }
  );
}
const look = new Compartment();
export function appearance(dark: boolean, wrap: boolean, size: number) {
  return [
    dark ? oneDark : [],
    wrap ? EditorView.lineWrapping : [],
    EditorView.theme({
      "&": {
        height: "100%",
        fontSize: size + "px",
        background: dark ? "#191c22" : "#fff",
      },
      ".cm-scroller": {
        fontFamily: "'Cascadia Code',Consolas,monospace",
        lineHeight: "1.65",
        overflow: "auto",
      },
      ".cm-content": { padding: "14px 0 55vh" },
      ".cm-line": { padding: "0 16px" },
      ".cm-gutters": {
        border: "none",
        background: dark ? "#191c22" : "#fff",
        color: dark ? "#737e92" : "#9299a5",
      },
      ".cm-lineNumbers .cm-gutterElement": {
        minWidth: "44px",
        paddingRight: "10px",
      },
      ".cm-activeLine,.cm-activeLineGutter": {
        background: dark ? "#232832" : "#f3f6fb",
      },
      "&.cm-focused": { outline: "none" },
    }),
  ];
}
export function codeState(
  name: string,
  doc: string | Text,
  onUpdate: (update: ViewUpdate) => void,
  dark = true,
  wrap = false,
  size = 15,
) {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      keymap.of([indentWithTab]),
      indentUnit.of("  "),
      language(name).plugin,
      look.of(appearance(dark, wrap, size)),
      EditorView.updateListener.of(onUpdate),
    ],
  });
}
export function restyle(
  view: EditorView,
  dark: boolean,
  wrap: boolean,
  size: number,
) {
  view.dispatch({ effects: look.reconfigure(appearance(dark, wrap, size)) });
}
