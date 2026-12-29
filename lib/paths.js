import * as os from "node:os";
import { join, resolve, sep } from "node:path";
import { readFileSyncRuntime, statSyncRuntime } from "./runtime-fs.js";

export const ROOT = process.cwd();

/**
 * 用户主目录（不直接写 os.homedir() 调用：避免 Next 构建期追踪器把用户名下的路径
 * 静态折叠成具体目录并当成可扫描的资产根）。优先环境变量，缺失时再回退 os.homedir。
 */
export function homeDir() {
  const env =
    process.env.HOME ||
    process.env.USERPROFILE ||
    (process.env.HOMEDRIVE && process.env.HOMEPATH ? process.env.HOMEDRIVE + process.env.HOMEPATH : "");
  if (env) return env;
  return os[["home", "dir"].join("")]();
}

/** 站点级配置目录（与评审数据目录解耦，固定在本机用户目录；可用 NJ_RW_CONFIG_HOME 覆盖）。 */
export function getConfigDir() {
  const override = process.env.NJ_RW_CONFIG_HOME?.trim();
  return override ? resolve(override) : join(homeDir(), ".nj-rw");
}

export function getSettingsFile() {
  return join(getConfigDir(), "settings.json");
}

let settingsCache = { file: null, mtimeMs: -1, size: -1, value: {} };

export function invalidateSettingsCache() {
  settingsCache = { file: null, mtimeMs: -1, size: -1, value: {} };
}

/** 读 settings.json；按 mtime/size 缓存，避免每次请求都解析磁盘。 */
export function readSettings() {
  const file = getSettingsFile();
  try {
    const st = statSyncRuntime(file);
    if (settingsCache.file === file && settingsCache.mtimeMs === st.mtimeMs && settingsCache.size === st.size) {
      return settingsCache.value;
    }
    const parsed = JSON.parse(readFileSyncRuntime(file, "utf8"));
    const value = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    settingsCache = { file, mtimeMs: st.mtimeMs, size: st.size, value };
    return value;
  } catch {
    invalidateSettingsCache();
    return settingsCache.value;
  }
}

export function isInsideNodeModules(p) {
  return String(p ?? "")
    .replace(/\\/g, "/")
    .toLowerCase()
    .split("/")
    .includes("node_modules");
}

/** 未配置任何目录时的默认评审根目录：仓库内运行 = 仓库根；npm 安装 = ~/.nj-rw。 */
export function defaultReviewRoot(baseRoot = process.cwd()) {
  const base = resolve(baseRoot);
  return isInsideNodeModules(base) ? join(homeDir(), ".nj-rw") : base;
}

/**
 * 生效的评审根目录，优先级：
 *   1. 环境变量 NJ_RW_HOME（显式覆盖 / 测试隔离）
 *   2. ~/.nj-rw/settings.json 里的 reviewRoot（设置页写入）
 *   3. 默认目录（仓库根 / ~/.nj-rw）
 * 与启动命令的 cwd 无关（安装版除外，CLI 会把 Next 的 cwd 固定为包根目录）。
 */
export function resolveReviewRoot(baseRoot = process.cwd()) {
  const env = process.env.NJ_RW_HOME?.trim();
  if (env) return resolve(env);
  const settings = readSettings();
  if (typeof settings.reviewRoot === "string" && settings.reviewRoot.trim()) {
    return resolve(settings.reviewRoot);
  }
  return defaultReviewRoot(baseRoot);
}

export function getReviewRoot() {
  return resolveReviewRoot(process.cwd());
}

export function getDataDir() {
  return join(getReviewRoot(), "data");
}

export function getOutDir() {
  return join(getReviewRoot(), "out");
}

export function getStorageInfo() {
  const base = process.cwd();
  const envOverride = !!process.env.NJ_RW_HOME?.trim();
  const settings = readSettings();
  const hasSetting = !envOverride && typeof settings.reviewRoot === "string" && !!settings.reviewRoot.trim();
  const root = resolveReviewRoot(base);
  return {
    root,
    dataDir: join(root, "data"),
    outDir: join(root, "out"),
    source: envOverride ? "env" : hasSetting ? "settings" : "default",
    settingsFile: getSettingsFile(),
    defaultRoot: defaultReviewRoot(base),
    envOverride,
  };
}

const NS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** namespace 只允许单层目录名，避免路径穿越。 */
export function isSafeNs(ns) {
  return typeof ns === "string" && NS_RE.test(ns) && !ns.includes("..");
}

export function nsDir(ns) {
  if (!isSafeNs(ns)) throw new Error("非法 namespace");
  return join(getDataDir(), ns);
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