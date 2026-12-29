import { join, resolve, sep } from "node:path";

export const ROOT = process.cwd();
// 仓库内直接运行时数据放在仓库根目录；npm 全局安装时 CLI 会设置 NJ_RW_HOME 指向 ~/.nj-rw
export const STORAGE_DIR = process.env.NJ_RW_HOME ? resolve(process.env.NJ_RW_HOME) : ROOT;
export const DATA_DIR = join(STORAGE_DIR, "data");
export const OUT_DIR = join(STORAGE_DIR, "out");

const NS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** namespace 只允许单层目录名，避免路径穿越。 */
export function isSafeNs(ns) {
  return typeof ns === "string" && NS_RE.test(ns) && !ns.includes("..");
}

export function nsDir(ns) {
  if (!isSafeNs(ns)) throw new Error("非法 namespace");
  return join(DATA_DIR, ns);
}

/** 在 base 目录内安全拼接相对路径。 */
export function safeJoin(base, ...parts) {
  const root = resolve(base);
  const full = resolve(root, ...parts);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error("路径越界");
  }
  return full;
}