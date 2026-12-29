import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { getDataDir, getStorageInfo, isSafeNs, safeJoin } from "./paths.js";
import { idNum, naturalCompare, normalizeMark, normalizeLines } from "./model.js";
import { readdirRuntime, readFileRuntime, statRuntime } from "./runtime-fs.js";

const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|rar|7z|gz|tar|mp[34]|mov|avi|woff2?|ttf|otf|eot|exe|dll|so|dylib)$/i;
const LANG_MAP = {
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  ts: "ts",
  tsx: "tsx",
  json: "json",
  css: "css",
  scss: "scss",
  html: "html",
  vue: "vue",
  svelte: "svelte",
  md: "md",
  py: "py",
  go: "go",
  rs: "rs",
  java: "java",
  kt: "kt",
  swift: "swift",
  sh: "sh",
  yml: "yml",
  yaml: "yaml",
  sql: "sql",
};

const readJson = async (file, fallback = null) => {
  try {
    return JSON.parse(await readFileRuntime(file, "utf8"));
  } catch {
    return fallback;
  }
};

const basenameNoExt = (p) => {
  const name = String(p).split("/").pop() ?? "";
  return name.replace(/\.[^.]+$/, "");
};

const extOf = (p) => {
  const m = String(p).match(/\.([a-zA-Z0-9]+)$/);
  return m ? m[1].toLowerCase() : "";
};

export function languageOf(file) {
  return LANG_MAP[extOf(file)] ?? extOf(file);
}

/** data/ 下的 namespace 目录（每个目录代表一轮评审）。 */
export async function listNamespaces(dataDir = getDataDir()) {
  const entries = await readdirRuntime(dataDir, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const d of entries) {
    if (!d.isDirectory() || !isSafeNs(d.name)) continue;
    const dir = join(dataDir, d.name);
    const [files, meta, st] = await Promise.all([
      readdirRuntime(dir).catch(() => []),
      readJson(join(dir, "meta.json"), {}),
      statRuntime(dir).catch(() => null),
    ]);
    const hasData =
      files.includes("shots.json") ||
      files.includes("needs") ||
      files.includes("shots") ||
      files.includes("masked") ||
      files.includes("code") ||
      files.includes("compare");
    if (!hasData) continue;
    out.push({
      id: d.name,
      title: typeof meta?.title === "string" ? meta.title : "",
      createdAt: typeof meta?.createdAt === "string" ? meta.createdAt : null,
      _mtime: st?.mtimeMs ?? 0,
    });
  }
  out.sort((a, b) => naturalCompare(a.id, b.id));
  return out;
}

/** 取默认 namespace：最近创建的一轮（没有 meta.createdAt 时退回目录 mtime）。 */
async function defaultNamespace(all) {
  if (!all.length) return "";
  const score = (n) => {
    const t = n.createdAt ? Date.parse(n.createdAt) : NaN;
    return Number.isFinite(t) ? t : n._mtime;
  };
  const latest = [...all].sort((a, b) => score(b) - score(a) || naturalCompare(b.id, a.id))[0];
  return latest.id;
}

async function readEntryIndex(nsPath) {
  const parsed = await readJson(join(nsPath, "shots.json"), null);
  if (!parsed) return [];
  const arr = Array.isArray(parsed) ? parsed : parsed.shots ?? parsed.entries ?? parsed.materials ?? [];
  return Array.isArray(arr) ? arr.filter((x) => x && typeof x === "object") : [];
}

async function readReport(nsPath) {
  return readJson(join(nsPath, "masked", "report.json"), null);
}

/** 递归收集 data/<ns>/code 下的文本文件。 */
async function walkCodeFiles(dir, base = dir, out = []) {
  const entries = await readdirRuntime(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      await walkCodeFiles(full, base, out);
      continue;
    }
    if (!e.isFile()) continue;
    if (SKIP_EXT.test(e.name)) continue;
    const st = await statRuntime(full).catch(() => null);
    if (!st || st.size > 400_000) continue;
    out.push({ full, rel: full.slice(base.length + 1).split(sep).join("/") });
  }
  return out;
}

/** 收集 data/<ns>/compare 下的功能对比 JSON 文件（每个文件一条“左右功能清单对比”材料）。 */
async function walkCompareFiles(dir, base = dir, out = []) {
  const entries = await readdirRuntime(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      await walkCompareFiles(full, base, out);
      continue;
    }
    if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
    const st = await statRuntime(full).catch(() => null);
    if (!st || st.size > 2_000_000) continue;
    out.push({ full, rel: full.slice(base.length + 1).split(sep).join("/") });
  }
  return out;
}

const COMPARE_KINDS = new Set(["compare", "comparison", "feature-compare", "feature_compare"]);

function normCompareFileRef(file) {
  return String(file ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/^compare\//, "");
}

/** 读功能对比数据：支持 meta.compare 内联，或 meta.file（相对 ns 目录 / 相对 compare 目录）。 */
async function resolveCompare(meta, nsPath) {
  let raw = meta.compare && typeof meta.compare === "object" && !Array.isArray(meta.compare) ? meta.compare : null;
  let file = typeof meta.file === "string" ? meta.file.replace(/\\/g, "/") : "";
  if (!raw && file) {
    const ref = file.replace(/^\.?\//, "");
    const candidates = ref.startsWith("compare/")
      ? [safeJoin(nsPath, ref)]
      : [safeJoin(nsPath, "compare", ref), safeJoin(nsPath, ref)];
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(await readFileRuntime(candidate, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          raw = parsed;
          if (!ref.startsWith("compare/")) file = `compare/${ref}`;
          break;
        }
      } catch {}
    }
  }
  if (!raw) {
    return {
      compare: null,
      file,
      error: `未找到功能对比数据文件：${file || "(未填写 file / compare)"}`,
    };
  }
  const features = Array.isArray(raw.features) ? raw.features.filter((f) => f && typeof f === "object") : [];
  return {
    compare: { ...raw, features },
    file: file || meta.file || "",
    error: features.length ? null : "功能对比数据里没有 features 数组（或为空）",
  };
}

function normFileRef(file) {
  return String(file ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/^code\//, "");
}

/** 读代码文本：支持 meta.code 内联，或 meta.file（相对 ns 目录 / 相对 code 目录）。 */
async function resolveCode(meta, nsPath) {
  let code = typeof meta.code === "string" ? meta.code : "";
  let file = typeof meta.file === "string" ? meta.file.replace(/\\/g, "/") : "";
  if (!code && file) {
    const raw = file.replace(/^\.?\//, "");
    const candidates = raw.startsWith("code/")
      ? [safeJoin(nsPath, raw)]
      : [safeJoin(nsPath, "code", raw), safeJoin(nsPath, raw)];
    for (const candidate of candidates) {
      try {
        code = await readFileRuntime(candidate, "utf8");
        if (!raw.startsWith("code/")) file = `code/${raw}`;
        break;
      } catch {}
    }
  }
  const normalized = code.replace(/\r\n/g, "\n");
  return {
    code: normalized,
    file,
    language: meta.language ?? languageOf(file || meta.title || ""),
    lineCount: normalized ? normalized.split("\n").length : 0,
    codeError: normalized ? null : `未找到代码文件：${file || "(未填写 file / code)"}`,
  };
}

/** 读一个 AI 评审条目（需求 JSON）。 */
async function readNeed(needsDir, file) {
  const full = join(needsDir, file);
  let mtime = 0;
  try {
    mtime = (await statRuntime(full)).mtimeMs;
  } catch {}
  try {
    const need = JSON.parse(await readFileRuntime(full, "utf8"));
    return {
      ...need,
      shot: String(need.shot ?? need.entry ?? need.material ?? ""),
      marks: Array.isArray(need.marks) ? need.marks.map(normalizeMark) : [],
      lines: normalizeLines(need.lines ?? need.line) ?? undefined,
      source: "ai",
      _file: file,
      _mtime: mtime,
      _error: null,
    };
  } catch (err) {
    return {
      id: file.replace(/\.json$/, ""),
      shot: "",
      title: `（${file} 解析失败）`,
      problem: String(err?.message ?? err),
      marks: [],
      source: "ai",
      _file: file,
      _mtime: mtime,
      _error: String(err?.message ?? err),
    };
  }
}

/** 读用户直接评论。 */
async function readComments(nsPath) {
  const parsed = await readJson(join(nsPath, "comments.json"), null);
  const arr = Array.isArray(parsed) ? parsed : parsed?.comments ?? [];
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((c) => c && typeof c === "object")
    .map((c, i) => {
      const lines = normalizeLines(c.lines ?? c.line);
      const parentId = c.parentId ?? c.replyTo ?? null;
      return {
        id: String(c.id ?? `U-${i + 1}`),
        entry: String(c.entry ?? c.shot ?? ""),
        featureId: c.featureId != null ? String(c.featureId) : null,
        body: String(c.body ?? c.text ?? ""),
        lines: lines ?? undefined,
        parentId: parentId ? String(parentId) : null,
        marks: Array.isArray(c.marks) ? c.marks.map(normalizeMark) : [],
        createdAt: c.createdAt ?? null,
        source: parentId ? "reply" : "user",
      };
    })
    .filter((c) => c.entry && (c.body || c.marks.length));
}

async function readStatuses(nsPath) {
  const parsed = await readJson(join(nsPath, "state.json"), null);
  const src = parsed?.statuses;
  const out = {};
  if (src && typeof src === "object" && !Array.isArray(src)) {
    for (const [id, v] of Object.entries(src)) if (v === "todo") out[id] = "todo";
  }
  return out;
}

const pngIds = (files) =>
  files.filter((f) => f.endsWith(".png")).map((f) => f.replace(/\.png$/, ""));

function buildReport(rep, report) {
  if (!rep) return null;
  let rects = null;
  if (Array.isArray(rep.items)) {
    rects = {};
    for (const it of rep.items) {
      rects[it.id] = { n: it.n, rects: it.rects ?? [], missed: it.missed ?? 0 };
    }
  }
  return {
    vw: rep.vw ?? report?.viewport?.w ?? 1600,
    vh: rep.vh ?? report?.viewport?.h ?? 1000,
    imgW: rep.imgW,
    imgH: rep.imgH,
    boxes: rep.boxes ?? 0,
    missed: Array.isArray(rep.missed) ? rep.missed.length : rep.missed ?? 0,
    rects,
  };
}

function emptyData(ns, namespaces) {
  return {
    ns: ns ?? "",
    namespaces,
    generatedAt: new Date().toISOString(),
    reportAt: null,
    shots: [],
    needs: [],
    comments: [],
    statuses: {},
    storage: getStorageInfo(),
  };
}

/** 递归生成目录快照（相对路径 + size + mtime），用于缓存命中与 ETag。只 stat，不读文件内容。 */
async function snapshotDir(dir, rel = "", out = []) {
  const entries = await readdirRuntime(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    const key = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      await snapshotDir(full, key, out);
    } else if (e.isFile()) {
      const st = await statRuntime(full).catch(() => null);
      if (st) out.push(`${key}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    }
  }
  return out;
}

// ns -> { fingerprint, data }；目录没变时直接复用已加载的数据（避免每次轮询都读全部代码 / JSON / 图片列表）
const reviewCache = new Map();
const MAX_CACHE_ENTRIES = 16;

function etagOf(parts) {
  return `"${createHash("sha1").update(parts.join("\n")).digest("base64url")}"`;
}

async function fingerprintDir(dir) {
  const parts = await snapshotDir(dir);
  return createHash("sha1").update(parts.join("|")).digest("hex");
}

/** 构建完整评审数据（不含缓存逻辑）；同目录不同 namespace 并行读文件，保持条目顺序与 id 稳定。 */
async function buildReviewData(requestedNs) {
  const dataDir = getDataDir();
  const all = await listNamespaces(dataDir);
  const namespaces = all.map(({ id, title, createdAt }) => ({ id, title, createdAt }));
  let ns = "";
  if (requestedNs && namespaces.some((n) => n.id === requestedNs)) ns = requestedNs;
  else ns = await defaultNamespace(all);
  if (!ns) return emptyData("", namespaces);

  const nsPath = join(dataDir, ns);
  let needFiles = [];
  let shotFiles = [];
  let maskedFiles = [];
  let index = [];
  let report = null;
  let comments = [];
  let statuses = {};
  let needs = [];
  try {
    [needFiles, shotFiles, maskedFiles, index, report, comments, statuses] = await Promise.all([
      readdirRuntime(join(nsPath, "needs")).catch(() => []),
      readdirRuntime(join(nsPath, "shots")).catch(() => []),
      readdirRuntime(join(nsPath, "masked")).catch(() => []),
      readEntryIndex(nsPath),
      readReport(nsPath),
      readComments(nsPath),
      readStatuses(nsPath),
    ]);
    needs = await Promise.all(
      needFiles
        .filter((f) => f.endsWith(".json"))
        .map((f) => readNeed(join(nsPath, "needs"), f))
    );
  } catch {
    return emptyData(ns, namespaces);
  }

  // 序号 n：同一个条目内按编号数字升序 → 1,2,3…（与蒙版截图脚本 / 图上角标一致）
  const sortedNeeds = [...needs].sort(
    (a, b) => idNum(a.id) - idNum(b.id) || naturalCompare(a.id, b.id)
  );
  const perEntry = new Map();
  for (const need of sortedNeeds) {
    const arr = perEntry.get(need.shot) ?? [];
    arr.push(need);
    perEntry.set(need.shot, arr);
  }
  for (const arr of perEntry.values()) arr.forEach((need, i) => (need.n = i + 1));

  const shotSet = new Set(pngIds(shotFiles));
  const maskedSet = new Set(pngIds(maskedFiles));
  const repShots = report?.shots ?? {};
  const reportAt = report?.generatedAt ?? null;

  // 代码文件：先扫 code/，shots.json 里已引用的不重复登记；没登记的自动成为条目。
  const codeFiles = await walkCodeFiles(join(nsPath, "code"));
  const codeByRel = new Map(codeFiles.map((f) => [f.rel, f]));
  const referencedCode = new Set(
    index
      .filter(
        (m) =>
          !COMPARE_KINDS.has(m.kind) &&
          (m.kind === "code" || m.kind === "snippet" || m.file || typeof m.code === "string")
      )
      .map((m) => normFileRef(m.file))
      .filter(Boolean)
  );

  // 功能对比文件：同样先扫 compare/，未在 shots.json 登记的自动成为“功能对比”条目。
  const compareFiles = await walkCompareFiles(join(nsPath, "compare"));
  const referencedCompare = new Set(
    index
      .filter(
        (m) =>
          COMPARE_KINDS.has(m.kind) ||
          (m.compare && typeof m.compare === "object" && !Array.isArray(m.compare))
      )
      .map((m) => normCompareFileRef(m.file))
      .filter(Boolean)
  );

  const idSeen = new Set();
  const entrySeeds = [];
  for (let i = 0; i < index.length; i++) {
    const meta = index[i];
    let id = String(meta.id ?? `entry-${i + 1}`);
    if (idSeen.has(id)) id = `${id}-${i + 1}`;
    idSeen.add(id);
    entrySeeds.push({ id, meta, auto: false });
  }

  // 未登记的功能对比文件 → 自动条目（按路径排序）
  for (const f of [...compareFiles].sort((a, b) => naturalCompare(a.rel, b.rel))) {
    if (referencedCompare.has(f.rel)) continue;
    const base = `compare-${f.rel.replace(/\.json$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
    let id = base;
    let k = 2;
    while (idSeen.has(id)) id = `${base}-${k++}`;
    idSeen.add(id);
    entrySeeds.push({
      id,
      auto: true,
      meta: {
        kind: "compare",
        file: `compare/${f.rel}`,
        area: "功能对比",
        note: "",
      },
    });
  }

  // 未登记的代码文件 → 自动条目（按路径排序）
  for (const f of [...codeFiles].sort((a, b) => naturalCompare(a.rel, b.rel))) {
    if (referencedCode.has(f.rel)) continue;
    let base = `code-${f.rel.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
    let id = base;
    let k = 2;
    while (idSeen.has(id)) id = `${id}-${k++}`;
    idSeen.add(id);
    entrySeeds.push({
      id,
      auto: true,
      meta: {
        kind: "code",
        file: `code/${f.rel}`,
        title: `关键代码 · ${f.rel}`,
        area: "代码",
        note: "",
      },
    });
  }

  // 没有登记但已有 png 的截图 → 自动条目（按名字排）
  const imageIds = [...new Set([...pngIds(shotFiles), ...pngIds(maskedFiles)])].sort(naturalCompare);
  for (const id of imageIds) {
    if (idSeen.has(id)) continue;
    idSeen.add(id);
    entrySeeds.push({ id, auto: true, meta: { id } });
  }

  const usedShotIds = new Set();
  const claimShotId = (base) => {
    let id = base;
    let k = 2;
    while (usedShotIds.has(id)) id = `${base}-${k++}`;
    usedShotIds.add(id);
    return id;
  };

  // 先并行读取所有条目的代码 / 功能对比文件，再按 entrySeeds 顺序同步生成条目（保证 id 与顺序稳定）
  const classifySeed = (meta, id) => {
    if (
      COMPARE_KINDS.has(meta.kind) ||
      (!shotSet.has(id) &&
        !maskedSet.has(id) &&
        meta.compare &&
        typeof meta.compare === "object" &&
        !Array.isArray(meta.compare))
    ) {
      return "compare";
    }
    if (
      meta.kind === "code" ||
      meta.kind === "snippet" ||
      (!shotSet.has(id) && !maskedSet.has(id) && (meta.file || typeof meta.code === "string"))
    ) {
      return "code";
    }
    return "image";
  };
  const resolvedSeeds = await Promise.all(
    entrySeeds.map(async (seed) => {
      const type = classifySeed(seed.meta, seed.id);
      if (type === "compare") return { type, info: await resolveCompare(seed.meta, nsPath) };
      if (type === "code") return { type, info: await resolveCode(seed.meta, nsPath) };
      return { type, info: null };
    })
  );

  const shots = [];
  for (let si = 0; si < entrySeeds.length; si++) {
    const { id, meta } = entrySeeds[si];
    const { type, info } = resolvedSeeds[si];
    if (type === "compare") {
      const c = info.compare ?? {};
      const features = Array.isArray(c.features) ? c.features : [];
      const splitFlag = meta.split;
      // 一个功能模块（features[].group）= 一个独立条目；默认对多分组对比材料按模块拆分。
      // 设 split:"none"/false 或 single:true 可关闭；overview:true 可额外保留总览条目。
      const moduleGroups = [];
      for (const f of features) {
        const g = String(f.group ?? "未分组");
        let bucket = moduleGroups.find((x) => x.group === g);
        if (!bucket) {
          bucket = { group: g, features: [] };
          moduleGroups.push(bucket);
        }
        bucket.features.push(f);
      }
      const wantsSplit =
        features.length > 0 &&
        splitFlag !== "none" &&
        splitFlag !== false &&
        meta.single !== true &&
        (splitFlag === "group" || splitFlag === true || moduleGroups.length > 1);
      const rootId = id;
      const featureTotal = features.length;

      if (!wantsSplit || meta.overview === true) {
        const overviewId = claimShotId(id);
        shots.push({
          id: overviewId,
          kind: "compare",
          compareView: wantsSplit ? "overview" : "single",
          compareRootId: rootId,
          compareParentId: null,
          featureTotal,
          moduleTotal: moduleGroups.length,
          title: meta.title ?? c.title ?? overviewId,
          note: meta.note ?? c.note ?? "",
          area: meta.area ?? c.area ?? "功能对比",
          compare: info.compare,
          compareFile: info.file,
          compareError: info.error,
          hasShot: false,
          hasMasked: false,
          hasCode: false,
          report: null,
        });
      }

      if (wantsSplit) {
        for (let gi = 0; gi < moduleGroups.length; gi++) {
          const mg = moduleGroups[gi];
          const gid = `G${String(gi + 1).padStart(2, "0")}`;
          const childId = claimShotId(`${id}__${gid}`);
          shots.push({
            id: childId,
            kind: "compare",
            compareView: "module",
            compareRootId: rootId,
            compareParentId: id,
            moduleGroup: mg.group,
            moduleIndex: gi + 1,
            moduleTotal: moduleGroups.length,
            featureTotal: mg.features.length,
            railGroup: "",
            title: mg.group,
            note: `${mg.features.length} 项功能 · 按功能点分别评论`,
            area: "功能调研 · 功能模块",
            compare: { ...c, features: mg.features },
            compareFile: info.file,
            compareError: info.error,
            hasShot: false,
            hasMasked: false,
            hasCode: false,
            report: null,
          });
        }
      }
      continue;
    }

    if (type === "code") {
      shots.push({
        id: claimShotId(id),
        kind: "code",
        title: meta.title ?? id,
        note: meta.note ?? "",
        area: meta.area ?? "代码",
        file: info.file,
        language: info.language,
        code: info.code,
        lineCount: info.lineCount,
        codeError: info.codeError,
        hasShot: false,
        hasMasked: false,
        hasCode: true,
        report: null,
      });
      continue;
    }

    const rep = repShots[id] ?? null;
    shots.push({
      id: claimShotId(id),
      kind: "image",
      title: meta.title ?? id,
      note: meta.note ?? "",
      area: meta.area ?? "",
      hasShot: shotSet.has(id),
      hasMasked: maskedSet.has(id),
      hasCode: false,
      report: buildReport(rep, report),
    });
  }

  return {
    ns,
    namespaces,
    generatedAt: new Date().toISOString(),
    reportAt,
    shots,
    needs,
    comments,
    statuses,
    storage: getStorageInfo(),
  };
}

/**
 * 自动发现入口（带缓存 + ETag）：
 * - 目录快照没变时直接命中 memory cache，不读代码/JSON 内容
 * - 客户端带 If-None-Match 且 ETag 一致时返回 notModified，路由回 304
 */
export async function loadReviewDataState(requestedNs, { etag = null } = {}) {
  const dataDir = getDataDir();
  const all = await listNamespaces(dataDir);
  const namespaces = all.map(({ id, title, createdAt }) => ({ id, title, createdAt }));
  let ns = "";
  if (requestedNs && namespaces.some((n) => n.id === requestedNs)) ns = requestedNs;
  else ns = await defaultNamespace(all);

  if (!ns) {
    const data = emptyData("", namespaces);
    const tag = etagOf([dataDir, "", "", JSON.stringify(namespaces)]);
    return etag && etag === tag
      ? { data: null, etag: tag, notModified: true, cacheHit: true }
      : { data, etag: tag, notModified: false, cacheHit: false };
  }

  const nsPath = join(dataDir, ns);
  const fingerprint = await fingerprintDir(nsPath);
  const nsKey = JSON.stringify(namespaces);
  const tag = etagOf([dataDir, ns, fingerprint, nsKey]);

  if (etag && etag === tag) {
    return { data: null, etag: tag, notModified: true, cacheHit: true };
  }

  const key = `${dataDir}\0${ns}`;
  const cached = reviewCache.get(key);
  if (cached && cached.fingerprint === fingerprint) {
    // namespace 列表或存储来源可能变化（新增轮次 / 改设置），复用主体数据但刷新这两项
    const data = { ...cached.data, namespaces, storage: getStorageInfo() };
    cached.data = data;
    return { data, etag: tag, notModified: false, cacheHit: true };
  }

  const data = await buildReviewData(ns);
  if (reviewCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = reviewCache.keys().next().value;
    if (oldest !== undefined) reviewCache.delete(oldest);
  }
  reviewCache.set(key, { fingerprint, data });
  return { data, etag: tag, notModified: false, cacheHit: false };
}

/** 兼容旧调用：只取数据。 */
export async function loadReviewData(requestedNs) {
  const state = await loadReviewDataState(requestedNs);
  return state.data;
}