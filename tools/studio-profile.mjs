import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

// Unpacked extensions can keep running the previous worker across launches.
// Invalidate only the dedicated Studio browser's worker cache. Its IndexedDB,
// local storage and extension identity must survive an update.
export function studioProfile(extension, root = process.cwd()) {
  const profile = resolve(realpathSync(root), "target/studio-profile");
  const cache = join(profile, "Default", "Service Worker");
  const stamp = join(profile, "positron-worker.sha256");
  const digest = createHash("sha256")
    .update(readFileSync(join(extension, "worker.js")))
    .digest("hex");
  mkdirSync(profile, { recursive: true });
  if (realpathSync(profile) !== profile)
    throw Error("测试配置目录不能指向其他位置。");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === digest)
    return profile;
  if (existsSync(cache)) {
    if (realpathSync(cache) !== cache)
      throw Error("测试浏览器缓存不能指向其他位置。");
    // Windows refuses to rename the directory while Chromium holds it open.
    // Never start recursively removing files from a live browser's cache.
    const stale = join(profile, "worker-cache-" + randomUUID());
    try {
      renameSync(cache, stale);
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      throw Error(
        "测试浏览器缓存正在使用或不可写。请先保存工作，在原启动器按 Q 退出后重试。",
      );
    }
    if (realpathSync(stale) !== stale) throw Error("测试缓存路径异常。");
    rmSync(stale, { recursive: true, maxRetries: 3 });
  }
  writeFileSync(stamp, digest);
  return profile;
}
