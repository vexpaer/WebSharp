import { useRef, useState } from "react";
import { download, errorText, useApp } from "./common";
import { L, useLang } from "./i18n";
import { exportDeck, type Deck } from "./deck";

const types = [
  {
    description: "PowerPoint Presentation",
    accept: {
      "application/vnd.openxmlformats-officedocument.presentationml.presentation":
        [".pptx"],
    },
  },
];
const picker = window as Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: typeof types;
    excludeAcceptAllOption: boolean;
  }) => Promise<FileSystemFileHandle>;
  showOpenFilePicker?: (options: {
    types: typeof types;
  }) => Promise<FileSystemFileHandle[]>;
};

export function pptName(title: string) {
  const base = title
    .trim()
    .replace(/\.pptx$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/, "");
  return (base || L("未命名演示", "Untitled Deck")) + ".pptx";
}

export type Target =
  | {
      handle: FileSystemFileHandle;
      modified: number;
    }
  | { path: string; modified?: string };
type Open = (file: File, target: Target) => Promise<void>;

export function useDeckSave(deck: Deck) {
  const { notice, rt } = useApp();
  const { t } = useLang();
  const target = useRef<Target | null>(null),
    busy = useRef(false);
  const [saved, mark] = useState<Deck | null>(null);
  const [state, setState] = useState<"saving" | "error" | "idle">("idle");
  const [downloaded, sent] = useState<Deck | null>(null);
  function bind(data?: Deck, source?: Target) {
    if (busy.current) {
      notice(
        L(
          "正在保存，请稍后再切换文稿",
          "Saving in progress; wait before switching decks",
        ),
      );
      return false;
    }
    target.current = source ?? null;
    mark(data ?? null);
    sent(null);
    setState("idle");
    return true;
  }
  async function save(as = false) {
    if (busy.current) return;
    const previous = target.current;
    if (!as && previous && deck === saved) {
      notice(L("文件已是最新版本", "File is already up to date"));
      return;
    }
    busy.current = true;
    setState("saving");
    try {
      const destination = as ? null : previous;
      const conflict = L(
        "磁盘文件已变更，请用 Ctrl+Shift+S 另存副本",
        "File changed on disk; use Ctrl+Shift+S to Save As",
      );
      if (destination && "path" in destination) {
        if (!rt)
          throw Error(
            L("请重新连接 Web#，或另存副本", "Reconnect Web# or Save As"),
          );
        const ref = { path: destination.path };
        const blob = await exportDeck(deck);
        if ((await rt.fs.stat(ref)).modifiedAt !== destination.modified)
          throw Error(conflict);
        await blob.stream().pipeTo(await rt.fs.write(ref, { mode: "replace" }));
        target.current = {
          ...ref,
          modified: (await rt.fs.stat(ref)).modifiedAt,
        };
      } else {
        let handle = destination?.handle;
        if (!handle) {
          if (!picker.showSaveFilePicker) {
            download(await exportDeck(deck), pptName(deck.title));
            sent(deck);
            setState("idle");
            notice(
              L(
                "已请求下载 PPTX，请在浏览器下载列表确认",
                "PPTX download requested; check your browser downloads",
              ),
            );
            return;
          }
          handle = await picker.showSaveFilePicker({
            suggestedName: pptName(deck.title),
            types,
            excludeAcceptAllOption: true,
          });
          if (!/\.pptx$/i.test(handle.name))
            throw Error(L("请选择 .pptx 文件", "Please choose a .pptx file"));
        }
        const permission = (
          handle as FileSystemFileHandle & {
            requestPermission?: (o: {
              mode: "readwrite";
            }) => Promise<PermissionState>;
          }
        ).requestPermission;
        if (
          permission &&
          (await permission.call(handle, { mode: "readwrite" })) !== "granted"
        )
          throw Error(
            L(
              "没有文件写入权限，请允许写入或另存副本",
              "Write permission denied; grant access or Save As",
            ),
          );
        const blob = await exportDeck(deck);
        if (
          destination &&
          (await handle.getFile()).lastModified !== destination.modified
        )
          throw Error(conflict);
        const stream = await handle.createWritable();
        try {
          await stream.write(blob);
          await stream.close();
        } catch (e) {
          await stream.abort().catch(() => {});
          throw e;
        }
        const file = await handle.getFile();
        target.current = { handle, modified: file.lastModified };
      }
      mark(deck);
      sent(null);
      setState("idle");
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError")
        setState("idle");
      else {
        setState("error");
        notice(L("保存失败 · ", "Save failed · ") + errorText(e));
      }
    } finally {
      busy.current = false;
    }
  }
  const statusKey =
    state === "saving"
      ? "saving"
      : state === "error"
        ? "error"
        : saved === deck
          ? "saved"
          : downloaded === deck
            ? "downloaded"
            : saved
              ? "modified"
              : "unsaved";
  const status =
    statusKey === "saving"
      ? t("保存中…", "Saving…")
      : statusKey === "error"
        ? t("保存失败", "Save Failed")
        : statusKey === "saved"
          ? t("已保存", "Saved")
          : statusKey === "downloaded"
            ? t("已请求下载", "Download Requested")
            : statusKey === "modified"
              ? t("有更改", "Modified")
              : t("未保存", "Unsaved");
  return {
    save,
    bind,
    status,
    statusKey,
    filename:
      target.current &&
      ("path" in target.current
        ? target.current.path
        : target.current.handle.name),
    pickNative: rt
      ? async (open: Open) => {
          const { path } = await rt.fs.select({
            kind: "file",
            access: "readwrite",
          });
          if (!path || !/\.pptx$/i.test(path))
            throw Error(
              L("请选择 PPTX 演示文稿", "Please select a PPTX presentation"),
            );
          const { modifiedAt } = await rt.fs.stat({ path });
          const blob = await new Response(await rt.fs.read({ path })).blob();
          await open(new File([blob], path.split(/[\\/]/).pop()!), {
            path,
            modified: modifiedAt,
          });
        }
      : undefined,
    pick: picker.showOpenFilePicker
      ? async (open: Open) => {
          try {
            const [handle] = await picker.showOpenFilePicker!({ types });
            if (handle) {
              const file = await handle.getFile();
              await open(file, { handle, modified: file.lastModified });
            }
          } catch (e) {
            if (!(e instanceof DOMException && e.name === "AbortError"))
              throw e;
          }
        }
      : undefined,
  };
}
