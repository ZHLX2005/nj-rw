/**
 * nj-rw · 数据校验器（CLI check 的核心实现）
 *
 * 只做只读检查，不修改任何数据。返回结构化 issues，供 `nj-rw check` 输出与外部 Agent 消费。
 * 规则来源：GUIDE.md 与 lib/data.js / components/ReviewApp.jsx / components/CompareScene.jsx 的实际行为。
 */
import { readFile, stat, readdir } from "node:fs/promises";
import { join } from "node:path";

export const NS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
/** 条目 / 图片文件 id：图片路由只接受 [a-zA-Z0-9_-]，统一强制同一规则。 */
export const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
/** needs 文件 id：允许点号，供回复按 needs/<id>.json 查找。 */
export const NEED_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/;

export const STATUS_ALIASES = new Set([
  "done", "yes", "full", "implemented", "supported",
  "partial", "part", "limited",
  "none", "no", "missing", "absent",
  "na", "n/a",
  "unknown", "unseen",
]);

const KIND_SET = new Set(["feature", "fix", "polish", "redesign"]);
const PRIORITY_SET = new Set(["P0", "P1", "P2"]);
const EFFORT_SET = new Set(["S", "M", "L"]);
const BAD_IMAGE_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|rar|7z|gz|tar|mp[34]|mov|avi|woff2?|ttf|otf|eot|exe|dll|so|dylib)$/i;

export function isValidNs(ns) {
  return typeof ns === "string" && NS_RE.test(ns) && !ns.includes("..");
}

/** 与 lib/model.js 的 normalizeLines 同语义（1-based，闭区间）。 */
export function normalizeLines(input) {
  if (input == null) return null;
  let start;
  let end;
  if (Array.isArray(input)) {
    start = Number(input[0]);
    end = Number(input[1] ?? input[0]);
  } else if (typeof input === "object") {
    start = Number(input.start ?? input.from ?? input.line);
    end = Number(input.end ?? input.to ?? input.line ?? input.start ?? input.from);
  } else {
    const m = String(input).match(/^(\d+)(?:\s*[-–—:]\s*(\d+))?$/);
    if (m) {
      start = Number(m[1]);
      end = Number(m[2] ?? m[1]);
    } else {
      start = Number(input);
      end = start;
    }
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0) return null;
  if (end < start) [start, end] = [end, start];
  return [Math.max(1, Math.round(start)), Math.max(1, Math.round(end))];
}

function linesFromMark(mark) {
  if (!mark || typeof mark !== "object") return { provided: false, lines: null };
  const raw =
    mark.lines !== undefined
      ? mark.lines
      : mark.line !== undefined
        ? mark.line
        : mark.startLine !== undefined
          ? { start: mark.startLine, end: mark.endLine ?? mark.startLine }
          : mark.endLine !== undefined
            ? { start: 1, end: mark.endLine }
            : undefined;
  if (raw === undefined) return { provided: false, lines: null };
  return { provided: true, lines: normalizeLines(raw) };
}

async function readText(file) {
  try {
    return { ok: true, exists: true, text: await readFile(file, "utf8") };
  } catch (err) {
    return { ok: false, exists: err?.code !== "ENOENT", error: String(err?.message ?? err) };
  }
}

async function readJson(file) {
  const r = await readText(file);
  if (!r.exists) return { ok: false, missing: true };
  if (!r.ok) return { ok: false, missing: false, error: r.error };
  try {
    return { ok: true, value: JSON.parse(r.text) };
  } catch (err) {
    return { ok: false, missing: false, error: String(err?.message ?? err) };
  }
}

async function exists(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

function pngSize(buf) {
  if (!buf || buf.length < 24) return { ok: false, error: "PNG 文件过短" };
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) return { ok: false, error: "不是合法 PNG（签名不匹配）" };
  }
  if (buf.toString("ascii", 12, 16) !== "IHDR") return { ok: false, error: "PNG 缺少 IHDR" };
  return { ok: true, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

async function readPng(file) {
  try {
    const buf = await readFile(file);
    return pngSize(buf);
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/** 检查一个 compare 数据对象（完整 features，而不是拆分后的子集）。返回 issues 数组。 */
export function validateCompareData(cmp, where = "compare") {
  const out = [];
  const add = (level, code, loc, message) => out.push({ level, code, where: loc, message });
  if (!cmp || typeof cmp !== "object" || Array.isArray(cmp)) {
    add("error", "COMPARE_SHAPE", where, "对比数据必须是一个 JSON 对象");
    return out;
  }
  const features = Array.isArray(cmp.features) ? cmp.features : null;
  if (!features || !features.length) {
    add("error", "COMPARE_FEATURES_EMPTY", where, "features 必须是数组且至少包含 1 个功能点");
  }
  const repos = Array.isArray(cmp.repos) ? cmp.repos : [];
  const repoIds = [];
  const repoSeen = new Set();
  repos.forEach((r, i) => {
    const loc = `${where} repos[${i}]`;
    if (!r || typeof r !== "object") {
      add("error", "COMPARE_REPO_SHAPE", loc, "repos[i] 必须是对象");
      return;
    }
    const id = String(r.id ?? r.name ?? "").trim();
    if (!id) {
      add("error", "COMPARE_REPO_ID_MISSING", loc, "repos[i] 缺少 id（或 name）");
      return;
    }
    if (repoSeen.has(id)) add("error", "COMPARE_REPO_DUPLICATE", loc, `重复的仓库 id：${id}`);
    repoSeen.add(id);
    repoIds.push(id);
  });
  if (repos.length && !repoIds.length) {
    add("error", "COMPARE_REPOS_INVALID", where, "repos 非空但没有一个可用的仓库 id");
  }

  const statusKey = (raw) => {
    const text = String(raw ?? "").trim();
    if (!text) return { key: "missing", known: false };
    const mapped = text.toLowerCase();
    return STATUS_ALIASES.has(mapped) ? { key: mapped, known: true } : { key: "unknown", known: false };
  };
  const validateCell = (cell, loc, { side, featureId } = {}) => {
    if (!cell || typeof cell !== "object" || Array.isArray(cell)) {
      add("warn", "COMPARE_CELL_MISSING", loc, `${featureId ?? ""} 缺少 ${side} 状态对象`);
      return;
    }
    const st = statusKey(cell.status);
    if (st.key === "missing") add("warn", "COMPARE_STATUS_MISSING", loc, `${featureId ?? ""} 的 ${side}.status 为空`);
    else if (!st.known) add("warn", "COMPARE_STATUS_UNKNOWN", loc, `${featureId ?? ""} 的 ${side}.status 不是标准值：${cell.status}`);
    if (!cell.detail || !String(cell.detail).trim()) {
      add("warn", "COMPARE_DETAIL_MISSING", loc, `${featureId ?? ""} 的 ${side}.detail 为空`);
    }
    const ev = cell.evidence ?? cell.source;
    const evOk = Array.isArray(ev) ? ev.some((x) => String(x ?? "").trim()) : !!String(ev ?? "").trim();
    if (!evOk && ["done", "yes", "full", "implemented", "supported", "partial", "part", "limited"].includes(st.key)) {
      add("warn", "COMPARE_EVIDENCE_MISSING", loc, `${featureId ?? ""} 的 ${side} 声称已实现/部分实现，但没有 evidence`);
    }
  };

  if (features) {
    const seenIds = new Map();
    const firstFeature = features.find((f) => f && typeof f === "object");
    const firstRight = firstFeature?.right;
    features.forEach((f, i) => {
      const loc = `${where} features[${i}]${f && f.id ? `(${f.id})` : ""}`;
      if (!f || typeof f !== "object" || Array.isArray(f)) {
        add("error", "COMPARE_FEATURE_SHAPE", loc, "feature 必须是对象");
        return;
      }
      const fid = typeof f.id === "string" ? f.id.trim() : "";
      if (!fid) add("error", "COMPARE_FEATURE_ID_MISSING", loc, "feature 缺少 id");
      else {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(fid)) {
          add("warn", "COMPARE_FEATURE_ID_CHARS", loc, `feature id 建议只使用字母数字 . _ -：${fid}`);
        }
        if (seenIds.has(fid)) add("error", "COMPARE_FEATURE_ID_DUPLICATE", loc, `feature id 重复：${fid}（首次出现在 features[${seenIds.get(fid)}]）`);
        else seenIds.set(fid, i);
      }
      if (!f.group || !String(f.group).trim()) add("warn", "COMPARE_GROUP_MISSING", loc, `${fid || "feature"} 缺少 group（会落到「未分组」）`);
      if (!f.name || !String(f.name).trim()) add("warn", "COMPARE_NAME_MISSING", loc, `${fid || "feature"} 缺少 name`);
      if (!f.question || !String(f.question).trim()) add("warn", "COMPARE_QUESTION_MISSING", loc, `${fid || "feature"} 缺少 question`);
      if (!f.takeaway || !String(f.takeaway).trim()) add("warn", "COMPARE_TAKEAWAY_MISSING", loc, `${fid || "feature"} 缺少 takeaway`);

      validateCell(f.left, `${loc}.left`, { side: "left", featureId: fid });
      const right = f.right;
      if (right == null) {
        add("warn", "COMPARE_RIGHT_MISSING", `${loc}.right`, `${fid || "feature"} 缺少 right`);
      } else if (Array.isArray(right)) {
        const matched = new Set();
        right.forEach((cell, ri) => {
          const rloc = `${loc}.right[${ri}]`;
          if (!cell || typeof cell !== "object") {
            add("warn", "COMPARE_RIGHT_CELL_SHAPE", rloc, "right 数组项必须是对象");
            return;
          }
          const rid = String(cell.repo ?? cell.id ?? cell.name ?? "").trim();
          if (repoSeen.size && rid && !repoSeen.has(rid)) add("warn", "COMPARE_RIGHT_UNKNOWN_REPO", rloc, `right 引用了未声明的仓库：${rid}`);
          if (rid) matched.add(rid);
          validateCell(cell, rloc, { side: `right[${rid || ri}]`, featureId: fid });
        });
        for (const rid of repoIds) {
          if (!matched.has(rid)) add("warn", "COMPARE_RIGHT_MISSING", `${loc}.right`, `${fid || "feature"} 缺少仓库 ${rid} 的对照结果`);
        }
      } else if (typeof right === "object") {
        const cellObj = "status" in right || "detail" in right;
        if (cellObj) {
          if (repoSeen.size > 1) {
            add("error", "COMPARE_RIGHT_SHAPE", `${loc}.right`, `${fid || "feature"} 声明了 ${repoIds.length} 个仓库，但 right 是单仓库对象；应按仓库 id 映射`);
          }
          validateCell(right, `${loc}.right`, { side: "right", featureId: fid });
        } else {
          const keys = Object.keys(right);
          for (const rid of keys) {
            if (repoSeen.size && !repoSeen.has(rid)) add("warn", "COMPARE_RIGHT_UNKNOWN_REPO", `${loc}.right.${rid}`, `right 引用了未声明的仓库：${rid}`);
            validateCell(right[rid], `${loc}.right.${rid}`, { side: `right.${rid}`, featureId: fid });
          }
          for (const rid of repoIds) {
            if (!(rid in right)) add("warn", "COMPARE_RIGHT_MISSING", `${loc}.right`, `${fid || "feature"} 缺少仓库 ${rid} 的对照结果`);
          }
        }
      } else {
        add("warn", "COMPARE_RIGHT_SHAPE", `${loc}.right`, "right 必须是对象或数组");
      }
    });
    // 仅当未声明 repos 且 right 为普通 map 时，校验所有 feature 使用同一组键（否则会推导错参考仓库列表）
    if (!repos.length && firstRight && typeof firstRight === "object" && !Array.isArray(firstRight) && !("status" in firstRight || "detail" in firstRight)) {
      const base = Object.keys(firstRight).sort().join("\u0001");
      features.forEach((f, i) => {
        const r = f?.right;
        if (r && typeof r === "object" && !Array.isArray(r) && !("status" in r || "detail" in r)) {
          const k = Object.keys(r).sort().join("\u0001");
          if (k !== base) add("warn", "COMPARE_REPO_KEYS_DIFF", `${where} features[${i}].right`, "未声明 repos 且各 feature.right 的仓库键不一致，界面只能从首条 feature 推导仓库列表");
        }
      });
    }
  }
  return out;
}

/** 校验一个 namespace；`data` 必须是已通过 lib/data.js 的 loadReviewData(ns) 载入的结果。 */
export async function validateNamespace({ root, ns, data }) {
  const issues = [];
  const add = (level, code, where, message) => issues.push({ level, code, where, message });
  const nsPath = join(root, "data", ns);

  if (!isValidNs(ns)) {
    add("error", "NS_INVALID", "data/", `非法 namespace：${ns}`);
    return summarize(ns, issues, {});
  }
  const st = await stat(nsPath).catch(() => null);
  if (!st?.isDirectory()) {
    add("error", "NS_MISSING", `data/${ns}`, "namespace 目录不存在；先运行 nj-rw init " + ns);
    return summarize(ns, issues, {});
  }

  // ---------- meta.json ----------
  const metaRes = await readJson(join(nsPath, "meta.json"));
  if (!metaRes.missing) {
    if (!metaRes.ok) add("error", "META_PARSE", `data/${ns}/meta.json`, `JSON 解析失败：${metaRes.error}`);
    else if (!metaRes.value || typeof metaRes.value !== "object" || Array.isArray(metaRes.value)) {
      add("warn", "META_SHAPE", `data/${ns}/meta.json`, "meta.json 应为对象；title/createdAt 会被忽略");
    } else {
      if (metaRes.value.title != null && typeof metaRes.value.title !== "string") add("warn", "META_TITLE", `data/${ns}/meta.json`, "title 应为字符串");
      if (metaRes.value.createdAt != null && Number.isNaN(Date.parse(metaRes.value.createdAt))) {
        add("warn", "META_CREATEDAT", `data/${ns}/meta.json`, "createdAt 不是可解析的时间，默认排序会退回目录 mtime");
      }
    }
  } else {
    add("warn", "META_MISSING", `data/${ns}`, "没有 meta.json；该轮没有标题，默认排序按目录 mtime");
  }

  // ---------- shots.json 原始登记表 ----------
  const shotsRaw = await readJson(join(nsPath, "shots.json"));
  let rawEntries = [];
  if (shotsRaw.missing) {
    add("warn", "SHOTS_MISSING", `data/${ns}`, "没有 shots.json；当前条目全部来自自动发现，顺序与标题不稳定");
  } else if (!shotsRaw.ok) {
    add("error", "SHOTS_PARSE", `data/${ns}/shots.json`, `JSON 解析失败，服务端会当作没有登记表：${shotsRaw.error}`);
  } else {
    const pv = shotsRaw.value;
    const arr = Array.isArray(pv) ? pv : pv && typeof pv === "object" ? (pv.shots ?? pv.entries ?? pv.materials) : null;
    if (!Array.isArray(arr)) {
      add("error", "SHOTS_SHAPE", `data/${ns}/shots.json`, "应为 { shots: [...] } 或数组");
    } else {
      if (!Array.isArray(pv) && !Array.isArray(pv.shots) && (pv.entries || pv.materials)) {
        add("warn", "SHOTS_LEGACY_KEY", `data/${ns}/shots.json`, "使用了 entries/materials 旧键名；建议统一为 shots");
      }
      rawEntries = arr;
      const seen = new Map();
      arr.forEach((e, i) => {
        const loc = `data/${ns}/shots.json[${i}]`;
        if (!e || typeof e !== "object" || Array.isArray(e)) {
          add("error", "ENTRY_RAW_SHAPE", loc, "条目必须是对象");
          return;
        }
        const id = typeof e.id === "string" ? e.id.trim() : "";
        if (!id) add("warn", "ENTRY_RAW_ID_MISSING", loc, "条目缺少 id；服务端会按位置回退为 entry-N，不适合需要引用的评审");
        else if (seen.has(id)) add("error", "ENTRY_DUPLICATE_ID", loc, `shots.json 里 id 重复：${id}（首次出现在 [${seen.get(id)}]），服务端会把后一个改名，need 引用会错位`);
        else seen.set(id, i);
      });
    }
  }

  // ---------- 有效条目（来自 loadReviewData） ----------
  const shots = Array.isArray(data?.shots) ? data.shots : [];
  const shotById = new Map(shots.map((s) => [s.id, s]));
  const needs = Array.isArray(data?.needs) ? data.needs : [];
  const needsByEntry = new Map();
  for (const n of needs) {
    if (!n.shot) continue;
    const arr = needsByEntry.get(n.shot) ?? [];
    arr.push(n);
    needsByEntry.set(n.shot, arr);
  }
  const rawIds = new Set(rawEntries.map((e) => (e && typeof e.id === "string" ? e.id.trim() : "")).filter(Boolean));
  const rawKindById = new Map();
  for (const e of rawEntries) if (e && typeof e === "object") rawKindById.set(String(e.id ?? ""), e.kind ?? "image");
  const entryFeatures = new Map();

  // ---------- masked/report.json ----------
  const reportRes = await readJson(join(nsPath, "masked", "report.json"));
  let report = null;
  if (reportRes.missing) {
    // 没有任何涉及图片的检查时不必报；逐图片条目判断
  } else if (!reportRes.ok) {
    add("error", "REPORT_PARSE", `data/${ns}/masked/report.json`, `JSON 解析失败：${reportRes.error}`);
  } else if (!reportRes.value || typeof reportRes.value !== "object" || Array.isArray(reportRes.value)) {
    add("error", "REPORT_SHAPE", `data/${ns}/masked/report.json`, "report.json 必须是对象");
  } else {
    report = reportRes.value;
    if (!report.viewport || !Number.isFinite(Number(report.viewport.w)) || !Number.isFinite(Number(report.viewport.h))) {
      add("warn", "REPORT_VIEWPORT_MISSING", `data/${ns}/masked/report.json`, "缺少 viewport.w / viewport.h");
    }
    if (!report.shots || typeof report.shots !== "object" || Array.isArray(report.shots)) {
      add("error", "REPORT_SHOTS_MISSING", `data/${ns}/masked/report.json`, "缺少 shots 对象（按条目 id 索引）");
      report = { ...report, shots: {} };
    }
  }

  // compare 原始文件（每个文件只校验一次，避免模块拆分后重复告警）
  const compareFilesSeen = new Set();
  const compareValidFeatureIds = new Map(); // compareFile -> Set(feature ids)

  for (const s of shots) {
    const loc = `data/${ns} · 条目 ${s.id}`;
    if (!ID_RE.test(String(s.id ?? ""))) {
      add("error", "ENTRY_ID_CHARS", loc, "条目 id 只能包含字母、数字、下划线和连字符，且以字母数字开头（图片路由不接受其他字符）");
    }
    if (!rawIds.has(s.id) && (s.kind === "image" || s.id.startsWith("code-") || s.id.startsWith("compare-"))) {
      add("warn", "ENTRY_AUTO", loc, "条目来自自动发现（不在 shots.json）；建议登记以固定顺序、标题与区域");
    }

    if (s.kind === "image") {
      const entryNeeds = needsByEntry.get(s.id) ?? [];
      const needIds = new Set(entryNeeds.map((n) => n.id));
      const shotFile = join(nsPath, "shots", `${s.id}.png`);
      const maskedFile = join(nsPath, "masked", `${s.id}.png`);
      let shotDims = null;
      let maskDims = null;
      if (s.hasShot) {
        shotDims = await readPng(shotFile);
        if (!shotDims.ok) add("error", "PNG_INVALID", `data/${ns}/shots/${s.id}.png`, `PNG 无法解析：${shotDims.error}`);
      }
      if (s.hasMasked) {
        maskDims = await readPng(maskedFile);
        if (!maskDims.ok) add("error", "PNG_INVALID", `data/${ns}/masked/${s.id}.png`, `PNG 无法解析：${maskDims.error}`);
      }
      if (!s.hasShot && !s.hasMasked) {
        add("error", "IMAGE_NO_FILE", loc, "图片条目既没有 shots/<id>.png 也没有 masked/<id>.png");
      } else if (!s.hasShot) {
        add("warn", "IMAGE_NO_ORIGINAL", loc, "只有蒙版图，没有原图 shots/<id>.png；无法切到原图/对照视图");
      } else if (!s.hasMasked && entryNeeds.length) {
        add("warn", "IMAGE_NO_MASK", loc, `有 ${entryNeeds.length} 条 AI 评审，但没有蒙版图 masked/<id>.png；图上不会出现蓝框与角标`);
      }
      if (shotDims?.ok && maskDims?.ok && (shotDims.w !== maskDims.w || shotDims.h !== maskDims.h)) {
        add("warn", "IMAGE_PAIR_SIZE_DIFF", loc, `原图 ${shotDims.w}x${shotDims.h} 与蒙版图 ${maskDims.w}x${maskDims.h} 尺寸不一致，对照滑杆会对不齐`);
      }
      for (const [label, dims] of [["原图", shotDims], ["蒙版图", maskDims]]) {
        if (dims?.ok && (dims.w !== 1600 || dims.h !== 1000)) {
          add("warn", "IMAGE_NONSTANDARD_SIZE", loc, `${label}尺寸 ${dims.w}x${dims.h}，与约定 1600x1000 不一致`);
        }
      }

      const rep = report?.shots && typeof report.shots === "object" ? report.shots[s.id] : null;
      if (s.hasMasked) {
        if (!report) {
          add(entryNeeds.length ? "error" : "warn", "REPORT_MISSING", `data/${ns}/masked/report.json`, "存在蒙版图但没有可用的 report.json；图上高亮无法定位");
        } else if (!rep || typeof rep !== "object" || Array.isArray(rep)) {
          add(entryNeeds.length ? "error" : "warn", "REPORT_SHOT_MISSING", `data/${ns}/masked/report.json`, `report.shots 缺少条目 ${s.id} 的映射`);
        } else {
          const vw = Number(rep.vw ?? report.viewport?.w);
          const vh = Number(rep.vh ?? report.viewport?.h);
          if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
            add("error", "REPORT_SHOT_DIM", `data/${ns}/masked/report.json · ${s.id}`, "rep.vw / rep.vh 非法");
          }
          if (report.viewport && Number.isFinite(Number(rep.vw)) && Number(rep.vw) !== Number(report.viewport.w)) {
            add("warn", "REPORT_VIEWPORT_DIFF", `data/${ns}/masked/report.json · ${s.id}`, `rep.vw=${rep.vw} 与 report.viewport.w=${report.viewport.w} 不一致`);
          }
          const declaredW = Number.isFinite(Number(rep.imgW)) ? Number(rep.imgW) : vw;
          const declaredH = Number.isFinite(Number(rep.imgH)) ? Number(rep.imgH) : vh;
          if (maskDims?.ok) {
            if (rep.imgW != null && (Number(rep.imgW) !== maskDims.w || Number(rep.imgH) !== maskDims.h)) {
              add("error", "REPORT_SIZE_MISMATCH", `data/${ns}/masked/report.json · ${s.id}`, `report 声明 imgW/imgH=${rep.imgW}x${rep.imgH}，实际蒙版图 ${maskDims.w}x${maskDims.h}，蓝框位置会偏`);
            } else if (rep.imgW == null && (declaredW !== maskDims.w || declaredH !== maskDims.h)) {
              add("error", "REPORT_SIZE_MISMATCH", `data/${ns}/masked/report.json · ${s.id}`, `report 未写 imgW/imgH 且 vw/vh=${vw}x${vh} 与实际蒙版图 ${maskDims.w}x${maskDims.h} 不一致`);
            }
          }
          const items = Array.isArray(rep.items) ? rep.items : null;
          if (!items) {
            add(entryNeeds.length ? "error" : "warn", "REPORT_ITEMS_MISSING", `data/${ns}/masked/report.json · ${s.id}`, "rep.items 必须是数组");
          } else {
            const itemMap = new Map();
            items.forEach((it, idx) => {
              const iloc = `data/${ns}/masked/report.json · ${s.id} items[${idx}]`;
              if (!it || typeof it !== "object") {
                add("error", "REPORT_ITEM_SHAPE", iloc, "items[i] 必须是对象");
                return;
              }
              const iid = String(it.id ?? "");
              if (!iid) add("warn", "REPORT_ITEM_ID_MISSING", iloc, "item 缺少 id");
              else if (itemMap.has(iid)) add("warn", "REPORT_ITEM_DUPLICATE", iloc, `item id 重复：${iid}`);
              else itemMap.set(iid, it);
              if (!Array.isArray(it.rects)) {
                add("warn", "REPORT_RECTS_SHAPE", iloc, "rects 应为数组");
              } else {
                it.rects.forEach((r, ri) => {
                  const ok = r && typeof r === "object" && ["x", "y", "w", "h"].every((k) => Number.isFinite(Number(r[k]))) && Number(r.w) > 0 && Number(r.h) > 0;
                  if (!ok) add("error", "REPORT_RECT_INVALID", `${iloc}.rects[${ri}]`, "rect 需要有限的 x/y/w/h 且 w/h > 0");
                });
              }
              if (it.missed != null && !Number.isFinite(Number(it.missed))) add("warn", "REPORT_MISSED_INVALID", iloc, "missed 应为数字");
            });
            const entryNeedIds = new Set(entryNeeds.map((n) => n.id));
            for (const n of entryNeeds) {
              const it = itemMap.get(n.id);
              const marksCount = Array.isArray(n.marks) ? n.marks.length : 0;
              if (!it) {
                if (marksCount > 0) add("error", "REPORT_NEED_MISSING", `data/${ns}/masked/report.json · ${s.id}`, `need ${n.id} 有 ${marksCount} 个图上标注，但 report 里没有它的 rect 映射（页面会提示需重拍）`);
                continue;
              }
              if (it.n != null && Number(it.n) !== Number(n.n)) add("warn", "REPORT_N_MISMATCH", `data/${ns}/masked/report.json · ${s.id}`, `need ${n.id} 的序号 n=${n.n}，report 写的是 ${it.n}`);
              const rects = Array.isArray(it.rects) ? it.rects : [];
              const missed = Number(it.missed ?? 0);
              if (marksCount > 0 && rects.length === 0) {
                add("warn", "REPORT_NEED_EMPTY", `data/${ns}/masked/report.json · ${s.id}`, `need ${n.id} 的 marks 没有命中任何 DOM 元素（missed=${missed}），需检查选择器/文本`);
              } else if (missed > 0) {
                add("warn", "REPORT_NEED_MISSED", `data/${ns}/masked/report.json · ${s.id}`, `need ${n.id} 有 ${missed} 个标注未命中`);
              }
            }
            for (const iid of itemMap.keys()) {
              if (!entryNeedIds.has(iid)) add("warn", "REPORT_STALE_ITEM", `data/${ns}/masked/report.json · ${s.id}`, `report 中的 ${iid} 没有对应的 need（可能是旧截图残留）`);
            }
          }
        }
      } else if (report?.shots?.[s.id]) {
        add("warn", "REPORT_WITHOUT_MASKED", `data/${ns}/masked/report.json`, `report 有 ${s.id}，但没有 masked/${s.id}.png`);
      }
      continue;
    }

    if (s.kind === "code") {
      if (s.codeError) {
        add("error", "CODE_FILE_MISSING", loc, s.codeError);
      } else if (!s.code || !String(s.code).trim()) {
        add("error", "CODE_EMPTY", loc, "代码内容为空");
      }
      const rawKind = rawKindById.get(s.id);
      if (rawKind && rawKind !== "code" && rawKind !== "snippet") {
        add("warn", "ENTRY_KIND_MISMATCH", loc, `shots.json 登记 kind=${rawKind}，但实际被解析为代码条目`);
      }
      continue;
    }

    if (s.kind === "compare") {
      if (s.compareError) {
        add("error", "COMPARE_ERROR", loc, s.compareError);
      }
      const cmp = s.compare;
      const featureIds = new Set();
      if (cmp && Array.isArray(cmp.features)) {
        for (const f of cmp.features) if (f && typeof f.id === "string") featureIds.add(f.id.trim());
      }
      entryFeatures.set(s.id, featureIds);
      const fileKey = s.compareFile ? String(s.compareFile).replace(/\\/g, "/") : "";
      if (fileKey) {
        if (!compareFilesSeen.has(fileKey)) {
          compareFilesSeen.add(fileKey);
          const fileRes = await readJson(join(nsPath, fileKey));
          const fileLoc = `data/${ns}/${fileKey}`;
          if (!fileRes.ok) {
            if (!fileRes.missing) add("error", "COMPARE_PARSE", fileLoc, `JSON 解析失败：${fileRes.error}`);
          } else {
            const fileIssues = validateCompareData(fileRes.value, fileLoc);
            for (const it of fileIssues) issues.push(it);
            const ids = new Set();
            if (fileRes.value && Array.isArray(fileRes.value.features)) {
              for (const f of fileRes.value.features) if (f && typeof f.id === "string") ids.add(f.id.trim());
            }
            compareValidFeatureIds.set(fileKey, ids);
          }
        }
      } else if (cmp) {
        // 内联 compare：只在 overview/single 条目校验一次
        if (s.compareView !== "module") {
          const fileIssues = validateCompareData(cmp, `${loc}.compare`);
          for (const it of fileIssues) issues.push(it);
        }
      }
      continue;
    }

    add("warn", "ENTRY_UNKNOWN_KIND", loc, `未知条目类型：${s.kind}`);
  }

  // ---------- needs/*.json ----------
  const needFiles = (await readdir(join(nsPath, "needs")).catch(() => [])).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort();
  const rawNeeds = [];
  const needFileIds = new Set(needFiles.map((f) => f.replace(/\.json$/, "")));
  const needIds = new Set();
  for (const file of needFiles) {
    const stem = file.replace(/\.json$/, "");
    const loc = `data/${ns}/needs/${file}`;
    const res = await readJson(join(nsPath, "needs", file));
    if (!res.ok) {
      add("error", "NEED_PARSE", loc, `JSON 解析失败：${res.error}`);
      continue;
    }
    const n = res.value;
    if (!n || typeof n !== "object" || Array.isArray(n)) {
      add("error", "NEED_SHAPE", loc, "need 必须是 JSON 对象");
      continue;
    }
    rawNeeds.push({ file, stem, n });
    const id = typeof n.id === "string" ? n.id.trim() : "";
    if (!id) add("error", "NEED_ID_MISSING", loc, "缺少 id（且无法与 needs/<id>.json 对齐）");
    else {
      if (!NEED_ID_RE.test(id)) add("error", "NEED_ID_CHARS", loc, `id 含非法字符（回复依赖 needs/<id>.json）：${id}`);
      if (id !== stem) add("error", "NEED_FILE_ID_MISMATCH", loc, `文件名为 ${stem}.json，但 id=${id}；回复接口按 id 找 needs/<id>.json，会报「被回复的评论不存在」`);
      if (needIds.has(id)) add("error", "NEED_DUPLICATE_ID", loc, `need id 重复：${id}`);
      needIds.add(id);
    }
    const shot = String(n.shot ?? n.entry ?? n.material ?? "").trim();
    const entry = shot ? shotById.get(shot) : null;
    if (!shot) add("error", "NEED_SHOT_MISSING", loc, "缺少 shot（条目 id）");
    else if (!entry) add("error", "NEED_UNKNOWN_SHOT", loc, `shot=${shot} 不对应任何有效条目（对比模块条目 id 形如 ROOT__G01）`);

    for (const [key, code] of [["title", "NEED_TITLE_MISSING"], ["problem", "NEED_PROBLEM_MISSING"], ["proposal", "NEED_PROPOSAL_MISSING"]]) {
      if (!n[key] || !String(n[key]).trim()) add("error", code, loc, `缺少必填文本字段 ${key}`);
    }
    if (!n.why || !String(n.why).trim()) add("warn", "NEED_WHY_MISSING", loc, "缺少 why（评审理由）");
    if (!n.area || !String(n.area).trim()) add("warn", "NEED_AREA_MISSING", loc, "缺少 area");
    if (n.kind != null && !KIND_SET.has(n.kind)) add("warn", "NEED_KIND_INVALID", loc, `kind 应为 feature|fix|polish|redesign，当前：${n.kind}`);
    if (n.kind == null) add("warn", "NEED_KIND_MISSING", loc, "缺少 kind（feature|fix|polish|redesign）");
    if (n.priority != null && !PRIORITY_SET.has(n.priority)) add("warn", "NEED_PRIORITY_INVALID", loc, `priority 应为 P0|P1|P2，当前：${n.priority}`);
    if (n.priority == null) add("warn", "NEED_PRIORITY_MISSING", loc, "缺少 priority（P0|P1|P2）");
    if (n.effort != null && !EFFORT_SET.has(n.effort)) add("warn", "NEED_EFFORT_INVALID", loc, `effort 应为 S|M|L，当前：${n.effort}`);
    if (n.effort == null) add("warn", "NEED_EFFORT_MISSING", loc, "缺少 effort（S|M|L）");

    if (n.featureId != null && String(n.featureId).trim()) {
      const fid = String(n.featureId).trim();
      if (!entry) {
        // shot 已经报错
      } else if (entry.kind !== "compare") {
        add("warn", "NEED_FEATURE_ON_NON_COMPARE", loc, `featureId=${fid} 只会对 compare 条目生效，当前条目是 ${entry.kind}`);
      } else {
        const ids = entryFeatures.get(entry.id) ?? new Set();
        if (!ids.has(fid)) add("error", "NEED_UNKNOWN_FEATURE", loc, `featureId=${fid} 不在条目 ${entry.id} 的 features 中（可选：${[...ids].join(", ") || "无"}）`);
      }
    }
    if (n.featureGroup != null) add("warn", "NEED_FEATUREGROUP_IGNORED", loc, "不需要手写 featureGroup；导出时由所在模块条目自动带上");

    if (n.marks != null && !Array.isArray(n.marks)) {
      add("error", "NEED_MARKS_SHAPE", loc, "marks 必须是数组");
    } else if (entry) {
      const marks = Array.isArray(n.marks) ? n.marks : [];
      if (entry.kind === "compare" && marks.length) {
        add("warn", "NEED_MARKS_ON_COMPARE", loc, "compare 条目当前不使用 marks；功能点级评论请使用 featureId，不要依赖 marks");
      }
      marks.forEach((m, mi) => {
        const mloc = `${loc} marks[${mi}]`;
        if (!m || typeof m !== "object" || Array.isArray(m)) {
          add("error", "MARK_SHAPE", mloc, "mark 必须是对象");
          return;
        }
        if (!m.label || !String(m.label).trim()) add("warn", "MARK_LABEL_MISSING", mloc, "mark 缺少 label");
        if (entry.kind === "image") {
          if (!m.sel && m.text == null) add("warn", "MARK_TARGET_MISSING", mloc, "图片 mark 需要 sel 或 text 才能被 DOM 蒙版定位");
          if (!m.sel && m.text != null && !String(m.text).trim()) add("warn", "MARK_TEXT_EMPTY", mloc, "text 为空字符串，无法命中");
          if (m.all != null && typeof m.all !== "boolean") add("warn", "MARK_ALL_TYPE", mloc, "all 应为布尔值");
          if (m.nth != null && !Number.isFinite(Number(m.nth))) add("warn", "MARK_NTH_TYPE", mloc, "nth 应为数字（支持负索引）");
          const numeric = ["dx", "dy", "dw", "dh", "pad"];
          for (const k of numeric) if (m[k] != null && !Number.isFinite(Number(m[k]))) add("warn", "MARK_ADJUST_TYPE", mloc, `${k} 应为数字`);
        } else if (entry.kind === "code") {
          const { provided, lines } = linesFromMark(m);
          if (!provided) return; // 不写行号 = 针对整段代码，合法
          if (!lines) {
            add("error", "MARK_LINES_INVALID", mloc, "行号格式非法，应为 [start, end] / {start,end} / 单行号（1-based）");
          } else if (s_line_overflow(lines, entry.lineCount)) {
            add("error", "CODE_LINE_OUT_OF_RANGE", mloc, `行范围 L${lines[0]}–${lines[1]} 超出代码长度（共 ${entry.lineCount} 行）`);
          }
        }
      });
    }
  }

  // ---------- comments.json ----------
  const commentsRes = await readJson(join(nsPath, "comments.json"));
  let comments = [];
  if (!commentsRes.missing) {
    if (!commentsRes.ok) add("error", "COMMENTS_PARSE", `data/${ns}/comments.json`, `JSON 解析失败：${commentsRes.error}`);
    else {
      const pv = commentsRes.value;
      if (Array.isArray(pv)) {
        add("warn", "COMMENTS_SHAPE", `data/${ns}/comments.json`, "顶层是数组；服务端可读，但建议统一为 { comments: [...] }");
        comments = pv;
      } else if (pv && typeof pv === "object" && Array.isArray(pv.comments)) {
        comments = pv.comments;
      } else {
        add("error", "COMMENTS_SHAPE", `data/${ns}/comments.json`, "应为 { comments: [...] }");
      }
    }
  }
  const commentIds = new Set();
  const topIds = new Map();
  const replyIds = new Set();
  comments.forEach((c, i) => {
    if (c && typeof c === "object" && !c.parentId && c.id != null) topIds.set(String(c.id), c);
    if (c && typeof c === "object" && c.parentId && c.id != null) replyIds.add(String(c.id));
  });
  comments.forEach((c, i) => {
    const loc = `data/${ns}/comments.json[${i}]${c?.id ? `(${c.id})` : ""}`;
    if (!c || typeof c !== "object" || Array.isArray(c)) {
      add("error", "COMMENT_SHAPE", loc, "评论必须是对象");
      return;
    }
    const id = String(c.id ?? "").trim();
    if (!id) add("error", "COMMENT_ID_MISSING", loc, "缺少 id");
    else if (commentIds.has(id)) add("error", "COMMENT_ID_DUPLICATE", loc, `评论 id 重复：${id}`);
    else commentIds.add(id);
    const entryId = String(c.entry ?? c.shot ?? "").trim();
    const entry = entryId ? shotById.get(entryId) : null;
    if (!entryId) add("error", "COMMENT_ENTRY_MISSING", loc, "缺少 entry");
    else if (!entry) add("error", "COMMENT_UNKNOWN_ENTRY", loc, `entry=${entryId} 不对应任何有效条目`);
    const body = String(c.body ?? c.text ?? "").trim();
    if (!body) add("error", "COMMENT_BODY_MISSING", loc, "评论正文为空，会被服务端过滤");
    else if (body.length > 8000) add("error", "COMMENT_TOO_LONG", loc, "评论正文超过 8000 字");
    const parentId = c.parentId != null ? String(c.parentId) : "";
    if (parentId) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(parentId)) add("error", "COMMENT_PARENT_INVALID", loc, `parentId 非法：${parentId}`);
      if (replyIds.has(parentId)) add("error", "REPLY_TO_REPLY", loc, "不支持回复的回复（只允许一层）");
      else if (!topIds.has(parentId) && !needFileIds.has(parentId)) {
        add("error", "COMMENT_PARENT_MISSING", loc, `parentId=${parentId} 既不是顶层评论，也不是 needs/<id>.json`);
      }
      if (id && !id.startsWith("R-")) add("warn", "REPLY_ID_PREFIX", loc, "回复 id 约定以 R- 开头");
    } else if (id && !id.startsWith("U-")) {
      add("warn", "COMMENT_ID_PREFIX", loc, "直接评论 id 约定以 U- 开头");
    }
    const parent = parentId ? topIds.get(parentId) : null;
    if (parent && String(parent.entry ?? parent.shot ?? "") !== entryId) {
      add("warn", "COMMENT_REPLY_ENTRY_DIFF", loc, `回复的 entry 与父评论不一致（父=${parent.entry ?? parent.shot}）`);
    }
    if (parentId && parent && parent.featureId && c.featureId !== parent.featureId) {
      add("warn", "COMMENT_FEATURE_MISMATCH", loc, `回复应沿用父评论的 featureId=${parent.featureId}`);
    }
    if (c.featureId != null && String(c.featureId).trim()) {
      const fid = String(c.featureId).trim();
      if (entry && entry.kind !== "compare") {
        add("warn", "COMMENT_FEATURE_IGNORED", loc, `featureId=${fid} 只对 compare 条目生效，当前条目是 ${entry.kind}`);
      } else if (entry && entry.kind === "compare") {
        const ids = entryFeatures.get(entry.id) ?? new Set();
        if (!ids.has(fid)) add("error", "COMMENT_UNKNOWN_FEATURE", loc, `featureId=${fid} 不在条目 ${entry.id} 的 features 中（可选：${[...ids].join(", ") || "无"}）`);
      }
    }
    const rawLines = c.lines ?? c.line;
    const lines = normalizeLines(rawLines);
    if (rawLines != null && !lines) add("error", "COMMENT_LINES_INVALID", loc, "lines 格式非法，应为 [start, end] / {start,end} / 单行号");
    else if (lines) {
      if (entry && entry.kind === "code") {
        if (s_line_overflow(lines, entry.lineCount)) add("error", "COMMENT_LINE_OUT_OF_RANGE", loc, `行范围 L${lines[0]}–${lines[1]} 超出代码长度（共 ${entry.lineCount} 行）`);
      } else if (entry) {
        add("warn", "COMMENT_LINES_IGNORED", loc, "lines 只对代码条目生效，当前条目不是代码");
      }
    }
  });

  // ---------- state.json ----------
  const stateRes = await readJson(join(nsPath, "state.json"));
  if (!stateRes.missing) {
    if (!stateRes.ok) add("error", "STATE_PARSE", `data/${ns}/state.json`, `JSON 解析失败：${stateRes.error}`);
    else if (!stateRes.value || typeof stateRes.value !== "object" || Array.isArray(stateRes.value)) {
      add("error", "STATE_SHAPE", `data/${ns}/state.json`, "state.json 必须是对象");
    } else if (stateRes.value.statuses != null && (typeof stateRes.value.statuses !== "object" || Array.isArray(stateRes.value.statuses))) {
      add("error", "STATE_STATUSES_SHAPE", `data/${ns}/state.json`, "statuses 必须是对象");
    } else {
      for (const [id, v] of Object.entries(stateRes.value.statuses ?? {})) {
        if (v !== "todo") add("warn", "STATE_VALUE_INVALID", `data/${ns}/state.json · ${id}`, `状态值只能是 "todo"，当前为 ${JSON.stringify(v)}（服务端会忽略）`);
        if (replyIds.has(id)) add("error", "STATE_ON_REPLY", `data/${ns}/state.json · ${id}`, "回复不能被标记；需要处理应标在父评论上");
        else if (!needIds.has(id) && !topIds.has(id)) add("warn", "STATE_STALE", `data/${ns}/state.json · ${id}`, "标记指向不存在的 need 或顶层评论（可能是旧评论残留）");
      }
    }
  }

  return summarize(ns, issues, {
    entries: shots.length,
    image: shots.filter((s) => s.kind === "image").length,
    code: shots.filter((s) => s.kind === "code").length,
    compare: shots.filter((s) => s.kind === "compare").length,
    compareModules: shots.filter((s) => s.kind === "compare" && s.compareView === "module").length,
    needs: rawNeeds.length,
    comments: comments.filter((c) => c && typeof c === "object" && !c.parentId).length,
    replies: comments.filter((c) => c && typeof c === "object" && c.parentId).length,
    todo: Object.values(data?.statuses ?? {}).filter((v) => v === "todo").length,
  });
}

function s_line_overflow(lines, lineCount) {
  return Number.isFinite(Number(lineCount)) && Number(lineCount) > 0 && lines[1] > Number(lineCount);
}

function summarize(ns, issues, counts) {
  const errors = issues.filter((i) => i.level === "error");
  const warnings = issues.filter((i) => i.level === "warn");
  return {
    ns,
    ok: errors.length === 0,
    counts: { ...counts, errors: errors.length, warnings: warnings.length },
    errors,
    warnings,
  };
}