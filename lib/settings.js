import { constants as FS } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  accessRuntime,
  mkdirRuntime,
  readdirRuntime,
  rmRuntime,
  statRuntime,
  writeFileRuntime,
} from "./runtime-fs.js";
import {
  defaultReviewRoot,
  getSettingsFile,
  getStorageInfo,
  homeDir,
  invalidateSettingsCache,
  isSafeNs,
  readSettings,
  resolveReviewRoot,
} from "./paths.js";

const MAX_RECENT = 8;

function stripQuotes(s) {
  let v = String(s ?? "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

/** 规范化用户输入路径：支持 ~ 展开；必须是绝对路径。 */
export function normalizeReviewPath(input) {
  let raw = stripQuotes(input);
  if (!raw) throw new Error("请填写评审根目录（绝对路径）");
  if (raw === "~") raw = homeDir();
  else if (/^~[\\/]/.test(raw)) raw = join(homeDir(), raw.slice(2));
  if (!isAbsolute(raw)) {
    throw new Error(`评审根目录必须是绝对路径（例如 D:\\reviews\\my-project）：${raw}`);
  }
  return resolve(raw);
}

function eqPath(a, b) {
  const norm = (p) => resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

async function dirStatus(root) {
  const dataDir = join(root, "data");
  const outDir = join(root, "out");
  const st = await statRuntime(root).catch(() => null);
  const exists = !!st?.isDirectory();
  if (st && !st.isDirectory()) return { ok: false, exists: true, isFile: true, writable: false, dataDir, outDir, namespaces: [] };
  let writable = false;
  if (exists) {
    try {
      await accessRuntime(root, FS.W_OK);
      // Node 的 access() 在 Windows 上不总可靠：实际写一个探针文件确认
      const probe = join(root, `.nj-rw-write-test-${process.pid}-${Date.now()}`);
      await writeFileRuntime(probe, "ok", "utf8");
      await rmRuntime(probe, { force: true });
      writable = true;
    } catch {
      writable = false;
    }
  }
  let namespaces = [];
  if (exists) {
    // 走 runtime-fs：用户输入可能是任意绝对路径（或 ~ 展开到主目录），不能交给 Next 构建期静态追踪
    const entries = await readdirRuntime(dataDir, { withFileTypes: true }).catch(() => []);
    for (const d of entries) {
      if (d.isDirectory() && isSafeNs(d.name)) namespaces.push(d.name);
    }
    namespaces.sort();
  }
  return { ok: exists ? writable : false, exists, isFile: false, writable, dataDir, outDir, namespaces };
}

/** 只读预检：不创建目录、不修改设置；用于设置页「校验」按钮。 */
export async function probeReviewRoot(input, { baseRoot = process.cwd() } = {}) {
  let path;
  try {
    path = normalizeReviewPath(input);
  } catch (err) {
    return { ok: false, path: String(input ?? ""), error: String(err?.message ?? err) };
  }
  const st = await dirStatus(path);
  if (st.isFile) {
    return { ok: false, path, ...st, error: "该路径是文件，不是目录" };
  }
  if (!st.exists) {
    // 尚未创建：找到最近的已存在父目录，检查能否在其下创建
    let parent = resolve(path, "..");
    let parentOk = false;
    let parentNote = "";
    for (let i = 0; i < 64; i++) {
      const pst = await statRuntime(parent).catch(() => null);
      if (pst?.isDirectory()) {
        try {
          await accessRuntime(parent, FS.W_OK);
          parentOk = true;
        } catch {
          parentNote = `父目录不可写：${parent}`;
        }
        break;
      }
      const next = resolve(parent, "..");
      if (next === parent) break;
      parent = next;
    }
    return {
      ok: parentOk,
      path,
      exists: false,
      writable: parentOk,
      willCreate: true,
      dataDir: st.dataDir,
      outDir: st.outDir,
      namespaces: [],
      error: parentOk ? null : parentNote || "无法在目标路径创建目录（磁盘或权限不可用）",
      note: parentOk ? "目录尚不存在，保存时会自动创建 data/ 与 out/" : null,
      default: eqPath(path, defaultReviewRoot(baseRoot)),
      isCurrent: eqPath(path, resolveReviewRoot(baseRoot)),
    };
  }
  if (!st.writable) {
    return { ok: false, path, ...st, error: "目录不可写，请检查权限", default: eqPath(path, defaultReviewRoot(baseRoot)), isCurrent: eqPath(path, resolveReviewRoot(baseRoot)) };
  }
  return { ok: true, path, ...st, error: null, default: eqPath(path, defaultReviewRoot(baseRoot)), isCurrent: eqPath(path, resolveReviewRoot(baseRoot)) };
}

async function writeSettingsFile(next) {
  const file = getSettingsFile();
  await mkdirRuntime(join(file, ".."), { recursive: true });
  await writeFileRuntime(file, JSON.stringify(next, null, 2) + "\n", "utf8");
  invalidateSettingsCache();
}

function cleanRecent(list, root) {
  const out = [root];
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== "string" || !item.trim()) continue;
    let p;
    try {
      p = normalizeReviewPath(item);
    } catch {
      continue;
    }
    if (out.some((x) => eqPath(x, p))) continue;
    out.push(p);
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

/** 校验并保存 reviewRoot；目录不存在时自动创建，并生成 data/、out/。 */
export async function saveReviewRoot(input, { baseRoot = process.cwd() } = {}) {
  const root = normalizeReviewPath(input);
  const st = await statRuntime(root).catch(() => null);
  if (st && !st.isDirectory()) throw new Error(`该路径是文件，不是目录：${root}`);
  if (!st) await mkdirRuntime(root, { recursive: true });
  await mkdirRuntime(join(root, "data"), { recursive: true });
  await mkdirRuntime(join(root, "out"), { recursive: true });
  const probed = await probeReviewRoot(root, { baseRoot });
  if (!probed.ok) throw new Error(probed.error || "目录不可写");
  const prev = readSettings();
  await writeSettingsFile({
    ...prev,
    reviewRoot: root,
    recentRoots: cleanRecent([...(Array.isArray(prev.recentRoots) ? prev.recentRoots : []), root], root),
    updatedAt: new Date().toISOString(),
  });
  return getSettingsInfo({ baseRoot });
}

/** 清除自定义目录，回到默认评审根目录；保留最近目录列表。 */
export async function resetReviewRoot({ baseRoot = process.cwd() } = {}) {
  const prev = readSettings();
  const next = { ...prev, updatedAt: new Date().toISOString() };
  delete next.reviewRoot;
  if (!Array.isArray(next.recentRoots)) next.recentRoots = [];
  await writeSettingsFile(next);
  return getSettingsInfo({ baseRoot });
}

export async function getSettingsInfo({ baseRoot = process.cwd(), probe } = {}) {
  const base = resolve(baseRoot);
  const info = getStorageInfo();
  const settings = readSettings();
  const customRoot = typeof settings.reviewRoot === "string" ? settings.reviewRoot : "";
  const effectiveRoot = resolveReviewRoot(base);
  const current = await dirStatus(effectiveRoot);
  const payload = {
    configFile: getSettingsFile(),
    createdAt: settings.createdAt ?? null,
    updatedAt: settings.updatedAt ?? null,
    source: info.source, // default | settings | env
    envOverride: info.envOverride,
    defaultRoot: defaultReviewRoot(base),
    customRoot,
    effectiveRoot,
    dataDir: info.dataDir,
    outDir: info.outDir,
    rootStatus: {
      exists: current.exists,
      writable: current.writable,
      isFile: !!current.isFile,
      namespaces: current.namespaces,
    },
    recentRoots: cleanRecent(settings.recentRoots ?? [], effectiveRoot).filter((x) => !eqPath(x, effectiveRoot)).slice(0, MAX_RECENT - 1),
  };
  if (probe !== undefined) payload.probe = await probeReviewRoot(probe, { baseRoot });
  return payload;
}