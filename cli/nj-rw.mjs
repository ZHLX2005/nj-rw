#!/usr/bin/env node
/**
 * nj-rw CLI · Next.js Review 评审台的完整规范操作入口
 *
 * 设计目标：把「评审规则 + 数据契约 + 校验 + 写评论/标待办/导出」全部收进 CLI，
 * 其他 Agent 只需要 `nj-rw guide` 读取上下文，再用本 CLI 操作 data/<ns>/，不用反复复制提示词。
 *
 * 依赖：仅 Node.js 内置模块（>= 20），不依赖 Next.js 运行，也不需要先 pnpm install。
 */
import { readFileSync } from "node:fs";
import { readFile, writeFile, mkdir, copyFile, stat, readdir, rm, chmod } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve, basename, isAbsolute, sep, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ID_RE,
  NEED_ID_RE,
  isValidNs,
  normalizeLines,
  validateCompareData,
  validateNamespace,
} from "./validate.mjs";
import { PROMPT_ROLES, buildConsumerPrompt, buildProducerPrompt } from "./prompts.mjs";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const PKG_DIR = dirname(dirname(SCRIPT_FILE));
const INVOKE_CWD = process.cwd();
const MAX_CODE_BYTES = 400_000;
const MAX_COMPARE_BYTES = 2_000_000;

class CliError extends Error {}
const die = (message) => {
  throw new CliError(message);
};
const out = (...args) => console.log(...args);

function printHelp() {
  out(`nj-rw CLI · Next.js Review 评审台

用法：
  nj-rw [--root <nj-rw 目录>] <命令> [参数] [选项]
  node <nj-rw>/cli/nj-rw.mjs <命令> ...

上下文：
  nj-rw guide                 打印完整评审规范、数据契约与检查规则（GUIDE.md）
  nj-rw where [--json]        查看数据存储位置（数据根目录、各轮目录、导出目录、CLI 路径）
  nj-rw prompt [role] [--ns <ns>] [--project <dir>] [--json]
                              输出可直接给其他 Agent 的完整提示词（内置真实路径与规则）
                              role：producer（生产评审数据，默认）| consumer（消费导出并修复项目）| all | list
  nj-rw --help                打印本帮助

一轮评审（namespace）：
  nj-rw init <ns> [--title <标题>]
  nj-rw list [ns] [--json]    查看轮次、条目、need、评论、待办摘要

添加材料（源文件路径相对你执行命令时的目录）：
  nj-rw add image   <ns> <id> [--title ...] [--area ...] [--note ...] [--shot <png>] [--masked <png>]
  nj-rw add code    <ns> <id> <file> [--title ...] [--area ...] [--note ...] [--language ts] [--as <相对 code/ 的路径>]
  nj-rw add compare <ns> <id> <file.json> [--title ...] [--area ...] [--note ...] [--split group|none] [--overview]
  nj-rw add need    <ns> <need.json...|-> [--replace]
  以上 add 均支持 --replace 覆盖同 id 条目/同 id need（谨慎使用）。

校验：
  nj-rw check [ns] [--json] [--strict]
    省略 ns 检查全部 namespace；--strict 把 warning 也视为失败。

评审交互：
  nj-rw comment <ns> --entry <条目id> --body <文本> [--body-file <文件|->] [--feature F11] [--lines 35-39] [--todo]
  nj-rw reply <ns> <父评论id> --body <文本> [--body-file <文件|->] [--todo]
  nj-rw rm-comment <ns> <评论id>
  nj-rw comments <ns> [--json]
  nj-rw todo <ns> <need或顶层评论id> [on|off]
  nj-rw export <ns> [--force] [--json]

运行评审台：
  nj-rw web [--port 4400] [--prod] [--no-open]
                              一键启动评审台并自动打开浏览器（默认 next dev，始终使用最新源码）
  nj-rw serve [--port 4400] [--prod] [--open]
                              只启动评审台，不自动开浏览器
  （默认 http://127.0.0.1:4400/）

本机快捷命令（开发版 shim）：
  nj-rw shim status [--json]  查看 nj-rw 快捷命令是否已注册、指向哪个仓库
  nj-rw shim install          在 ~/.local/bin 写入 nj-rw 启动脚本并确保该目录在用户 PATH
  nj-rw shim uninstall        移除快捷命令（不动数据）

全局选项：
  --root <dir>    指定 nj-rw 仓库根目录（默认：本 CLI 所在的仓库；也可用环境变量 NJ_RW_ROOT）
  --json          机器可读输出（check / list / comments / export）

规则要点（完整内容以 nj-rw guide 为准）：
  - 工具本身不内置被评审项目；所有评审数据都在 data/<ns>/，新增目录即新一轮。
  - 一个功能模块（compare.features[].group）= 一个独立条目，默认自动拆为 ROOT__G01、ROOT__G02...
  - AI 评审是 needs/*.json，id 必须与文件名一致；shot 必须指向有效条目 id；comments 用 U-/R-，只允许一层回复。
  - 任何写入后运行 nj-rw check，errors=0 才导出；导出写到 out/<ns>/selection-latest.json。

示例：
  node cli/nj-rw.mjs guide
  node cli/nj-rw.mjs init proj-a-r1 --title "proj-a 第 1 轮评审"
  node cli/nj-rw.mjs add code proj-a-r1 C01 src/main.ts --title "启动流程"
  node cli/nj-rw.mjs check proj-a-r1
  node cli/nj-rw.mjs export proj-a-r1`);
}

/* ---------------- 参数解析 ---------------- */

function parseOpts(args, { bools = [], strings = [] } = {}) {
  const opts = {};
  const pos = [];
  const bset = new Set([...bools, "help"]);
  const sset = new Set(["root", ...strings]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a === "-h") {
      opts.help = true;
      continue;
    }
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    let name = a.slice(2);
    let val;
    const eq = name.indexOf("=");
    if (eq >= 0) {
      val = name.slice(eq + 1);
      name = name.slice(0, eq);
    }
    if (bset.has(name)) {
      if (val === undefined) opts[name] = true;
      else if (val === "true" || val === "1") opts[name] = true;
      else if (val === "false" || val === "0") opts[name] = false;
      else die(`选项 --${name} 是布尔开关，不接受值「${val}」`);
    } else if (sset.has(name)) {
      if (val === undefined) {
        val = args[++i];
        if (val === undefined) die(`选项 --${name} 缺少值`);
      }
      opts[name] = val;
    } else {
      die(`未知选项 --${name}；查看帮助：nj-rw --help`);
    }
  }
  return { opts, pos };
}

function resolveRoot(opts, leadingRoot) {
  const raw = opts.root ?? leadingRoot ?? process.env.NJ_RW_ROOT ?? PKG_DIR;
  return resolve(isAbsolute(raw) ? raw : join(INVOKE_CWD, raw));
}

function configDir() {
  const override = process.env.NJ_RW_CONFIG_HOME?.trim();
  return override ? resolve(override) : join(homedir(), ".nj-rw");
}

function settingsFile() {
  return join(configDir(), "settings.json");
}

function readCliSettings() {
  try {
    const parsed = JSON.parse(readFileSync(settingsFile(), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function reviewStorageInfo(root) {
  if (process.env.NJ_RW_HOME?.trim()) {
    return { root: resolve(process.env.NJ_RW_HOME.trim()), source: "env" };
  }
  const settings = readCliSettings();
  if (typeof settings.reviewRoot === "string" && settings.reviewRoot.trim() && isAbsolute(settings.reviewRoot.trim())) {
    return { root: resolve(settings.reviewRoot.trim()), source: "settings" };
  }
  const normalized = root.replace(/\\/g, "/").toLowerCase();
  if (normalized.split("/").includes("node_modules")) return { root: join(homedir(), ".nj-rw"), source: "default" };
  return { root, source: "default" };
}

/**
 * 评审数据/导出的根目录（与 lib/paths.js 保持同一优先级）：
 *   1. NJ_RW_HOME 环境变量
 *   2. ~/.nj-rw/settings.json 的 reviewRoot（Web 设置页写入）
 *   3. 默认：仓库内开发 = 仓库根；npm 安装（包位于 node_modules 下）= ~/.nj-rw
 */
function storageHome(root) {
  return reviewStorageInfo(root).root;
}

/** 用户传入的源文件路径：相对执行命令时的 cwd，而不是切换后的项目根。 */
function fromInvokeCwd(p) {
  return resolve(isAbsolute(p) ? p : join(INVOKE_CWD, p));
}

async function assertPkgRoot(root) {
  const st = await stat(join(root, "lib", "data.js")).catch(() => null);
  if (!st?.isFile()) die(`--root 不是有效的 nj-rw 仓库（找不到 lib/data.js）：${root}`);
}

let libCache = null;
async function loadLib(root) {
  if (libCache?.root === root) return libCache;
  await assertPkgRoot(root);
  process.chdir(root);
  // 不把 storageHome 写进 NJ_RW_HOME：让 lib/paths.js 每次读取 settings.json，Web 设置页保存后即时生效
  const dataMod = await import(pathToFileURL(join(root, "lib", "data.js")).href);
  const storeMod = await import(pathToFileURL(join(root, "lib", "store.js")).href);
  libCache = {
    root,
    loadReviewData: dataMod.loadReviewData,
    addComment: storeMod.addComment,
    deleteComment: storeMod.deleteComment,
    setTodo: storeMod.setTodo,
  };
  return libCache;
}

/* ---------------- 文件读写小工具 ---------------- */

async function existsFile(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function readJsonFile(p) {
  const text = await readFile(p, "utf8");
  return JSON.parse(text);
}

async function writeJsonFile(p, value) {
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function safeRel(input, label = "相对路径") {
  const raw = String(input ?? "").replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!raw) die(`${label}不能为空`);
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) die(`${label}不能是绝对路径：${input}`);
  if (raw.split("/").some((part) => part === ".." || part === "." || part === "")) {
    die(`${label}含非法片段：${input}`);
  }
  return raw;
}

function requireNs(ns) {
  if (!ns) die("缺少 namespace（一轮评审的目录名）");
  if (!isValidNs(ns)) die(`非法 namespace「${ns}」：只能使用字母、数字、点、下划线、连字符，最长 64，且不能包含 ..`);
}

function requireId(id, label = "id") {
  if (!id) die(`缺少${label}`);
  if (!ID_RE.test(id)) die(`非法${label}「${id}」：只能使用字母、数字、下划线、连字符，且以字母数字开头，最长 80`);
}

async function requireNsExists(lib, ns) {
  requireNs(ns);
  const all = await lib.loadReviewData("");
  if (!all.namespaces.some((n) => n.id === ns)) {
    die(`namespace 不存在：${ns}；先运行 nj-rw init ${ns} --title "..."`);
  }
}

async function readShotsForWrite(nsPath) {
  const file = join(nsPath, "shots.json");
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { shots: [] };
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    die(`data/.../shots.json 不是合法 JSON，先修复再写入：${err.message}`);
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? (parsed.shots ?? parsed.entries ?? parsed.materials)
      : null;
  if (!Array.isArray(arr)) die("shots.json 应为 { shots: [...] } 或数组");
  return { shots: arr };
}

async function upsertEntry(nsPath, entry, replace) {
  const doc = await readShotsForWrite(nsPath);
  const idx = doc.shots.findIndex((e) => e && String(e.id ?? "") === entry.id);
  if (idx >= 0 && !replace) {
    die(`条目 id 已存在：${entry.id}；如确实要更新请加 --replace`);
  }
  if (idx >= 0) doc.shots[idx] = entry;
  else doc.shots.push(entry);
  await writeJsonFile(join(nsPath, "shots.json"), { shots: doc.shots });
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function assertPngFile(file, label) {
  const buf = await readFile(file);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 24 || sig.some((b, i) => buf[i] !== b) || buf.toString("ascii", 12, 16) !== "IHDR") {
    die(`${label}不是合法 PNG：${file}`);
  }
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), bytes: buf.length };
}

async function readBody(opts, label = "正文") {
  if (opts.body != null && opts["body-file"] != null) die("--body 与 --body-file 只能二选一");
  if (opts.body != null) {
    const text = String(opts.body).trim();
    if (!text) die(`${label}不能为空`);
    return text;
  }
  if (opts["body-file"] != null) {
    const p = opts["body-file"] === "-" ? null : fromInvokeCwd(opts["body-file"]);
    const text = (p ? await readFile(p, "utf8") : await readStdinText()).trim();
    if (!text) die(`${label}文件内容为空`);
    return text;
  }
  die(`缺少 --body 或 --body-file`);
}

/* ---------------- 命令：guide ---------------- */

async function cmdGuide(args) {
  const { opts } = parseOpts(args, { bools: ["path"] });
  if (opts.help) return printHelp();
  const guideFile = join(PKG_DIR, "GUIDE.md");
  if (opts.path) {
    out(guideFile);
    return 0;
  }
  const text = await readFile(guideFile, "utf8").catch(() => null);
  if (!text) die(`找不到 GUIDE.md：${guideFile}`);
  out(text.replace(/\s+$/, ""));
  return 0;
}

/* ---------------- 命令：where ---------------- */

async function cmdWhere(args, leadingRoot) {
  const { opts } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw where [--json]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const store = reviewStorageInfo(root);
  const dataDir = join(store.root, "data");
  const outDir = join(store.root, "out");
  const guideFile = join(root, "GUIDE.md");
  const all = await lib.loadReviewData("");
  const namespaces = [];
  for (const n of all.namespaces) {
    const data = await lib.loadReviewData(n.id);
    const c = buildSummary(data).counts;
    namespaces.push({
      id: n.id,
      title: n.title || "",
      createdAt: n.createdAt || null,
      path: join(dataDir, n.id),
      outPath: join(outDir, n.id),
      counts: c,
    });
  }
  const info = {
    root,
    cli: SCRIPT_FILE,
    guide: guideFile,
    reviewRoot: store.root,
    storageSource: store.source, // env | settings | default
    settingsFile: settingsFile(),
    dataDir,
    outDir,
    defaultNs: all.ns || null,
    namespaces,
  };
  if (opts.json) {
    out(JSON.stringify(info, null, 2));
    return 0;
  }
  out(`nj-rw 根目录：${info.root}`);
  out(`CLI：${info.cli}`);
  out(`规范文件：${info.guide}`);
  out(`评审根目录：${info.reviewRoot}（来源：${store.source === "env" ? "NJ_RW_HOME 环境变量" : store.source === "settings" ? `settings.json` : "默认"}）`);
  out(`设置文件：${info.settingsFile}（可在 Web 设置页 /settings 修改；优先级 NJ_RW_HOME > settings.json > 默认）`);
  out(`data 目录（自动发现）：${info.dataDir}`);
  out(`  结构：data/<namespace>/{meta.json, shots.json, shots/, masked/, code/, compare/, needs/, comments.json, state.json}`);
  out(`out 目录（导出产物）：${info.outDir}`);
  out(`  每个 namespace：out/<namespace>/selection-<时间>.json 与 selection-latest.json`);
  if (!namespaces.length) {
    out("当前没有任何 namespace；运行 nj-rw init <ns> --title \"...\" 新建一轮。");
  } else {
    out(`当前 namespace（${namespaces.length}，默认打开 ${info.defaultNs}）：`);
    for (const n of namespaces) {
      const c = n.counts;
      out(`  ${n.id}  ${n.title ? `— ${n.title}  ` : ""}`);
      out(`    路径：${n.path}`);
      out(`    条目 ${c.entries} · need ${c.needs} · 评论 ${c.comments}（回复 ${c.replies}） · 待办 ${c.todo} · 导出：${n.outPath}`);
    }
  }
  return 0;
}

/* ---------------- 命令：prompt ---------------- */

function suggestNs(project, root) {
  const base = basename(project).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "") || "review";
  const clamp = base.slice(0, 40);
  return `${clamp}-r1`;
}

async function findLatestExportedNs(root) {
  const base = join(storageHome(root), "out");
  const dirs = await readdir(base, { withFileTypes: true }).catch(() => []);
  let best = null;
  for (const d of dirs) {
    if (!d.isDirectory() || !isValidNs(d.name)) continue;
    const f = join(base, d.name, "selection-latest.json");
    const st = await stat(f).catch(() => null);
    if (st?.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { ns: d.name, mtimeMs: st.mtimeMs };
  }
  return best?.ns ?? null;
}

async function cmdPrompt(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"], strings: ["ns", "project"] });
  if (opts.help) {
    out("nj-rw prompt [producer|consumer|all|list] [--ns <ns>] [--project <dir>] [--json]");
    return 0;
  }
  const role = (pos[0] || "producer").toLowerCase();
  if (pos.length > 1) die("prompt 最多接受一个位置参数：producer|consumer|all|list");
  if (role === "list") {
    if (opts.json) {
      out(JSON.stringify({ roles: PROMPT_ROLES }, null, 2));
      return 0;
    }
    out("可用的内置提示词：");
    for (const r of PROMPT_ROLES) {
      out(`  ${r.role.padEnd(8)} ${r.title} — ${r.use}`);
      out(`           用法：${r.command}`);
    }
    out("\n提示：加 --ns <ns> --project <目录> 会把本机真实路径写进提示词。");
    return 0;
  }
  if (!["producer", "consumer", "all"].includes(role)) {
    die(`未知 role：${role}（可选 producer|consumer|all|list）`);
  }
  const root = resolveRoot(opts, leadingRoot);
  await assertPkgRoot(root);
  const cli = SCRIPT_FILE;
  const dataDir = join(storageHome(root), "data");
  const outDir = join(storageHome(root), "out");
  const project = fromInvokeCwd(opts.project ?? ".");
  const statProject = await stat(project).catch(() => null);
  if (!statProject?.isDirectory()) die(`--project 目录不存在：${project}`);
  let ns = opts.ns ? String(opts.ns).trim() : "";
  if (ns) requireNs(ns);
  const suggestedNs = suggestNs(project, root);
  const latestOutNs = role === "consumer" || role === "all" ? await findLatestExportedNs(root) : null;
  const consumerNs = ns || latestOutNs || null;
  const producerNs = ns || null;

  const baseCtx = { root, cli, dataDir, outDir, project };
  const entries = [];
  if (role === "producer" || role === "all") {
    entries.push({
      role: "producer",
      text: buildProducerPrompt({ ...baseCtx, ns: producerNs, suggestedNs }),
    });
  }
  if (role === "consumer" || role === "all") {
    let note = "";
    if (!consumerNs) note = `尚未在 out/ 下找到任何 selection-latest.json；请先导出（nj-rw export <ns> 或评审台「导出需要处理」），再用实际 ns 运行本命令。`;
    entries.push({
      role: "consumer",
      text: buildConsumerPrompt({ ...baseCtx, ns: consumerNs, note }),
    });
  }
  const meta = {
    role,
    root,
    cli,
    guide: join(root, "GUIDE.md"),
    dataDir,
    outDir,
    project,
    ns: role === "consumer" ? consumerNs : role === "producer" ? producerNs || suggestedNs : (consumerNs || producerNs || suggestedNs),
    nsIsSuggestion: role !== "consumer" && !ns,
    suggestedNs,
    latestOutNs,
    prompts: entries,
  };
  if (opts.json) {
    out(JSON.stringify(meta, null, 2));
    return 0;
  }
  if (role === "all") {
    out(entries.map((e) => e.text).join("\n\n==================== 角色分隔 ====================\n\n"));
    return 0;
  }
  out(entries[0].text);
  return 0;
}

/* ---------------- 命令：init ---------------- */

async function cmdInit(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { strings: ["title", "created-at"] });
  if (opts.help) return printHelp();
  const root = resolveRoot(opts, leadingRoot);
  await assertPkgRoot(root);
  const [ns] = pos;
  if (pos.length > 1) die("init 只需要一个 namespace 参数");
  requireNs(ns);
  const nsPath = join(storageHome(root), "data", ns);
  const isNew = !(await stat(nsPath).catch(() => null));
  for (const dir of ["", "needs", "shots", "masked", "code", "compare"]) {
    await mkdir(join(nsPath, dir), { recursive: true });
  }
  const metaFile = join(nsPath, "meta.json");
  const prevMeta = await readJsonFile(metaFile).catch(() => ({}));
  const meta = { ...prevMeta };
  if (opts.title != null) meta.title = String(opts.title);
  else if (!meta.title) meta.title = ns;
  if (!meta.createdAt) {
    if (opts["created-at"]) {
      if (Number.isNaN(Date.parse(opts["created-at"]))) die("--created-at 不是合法时间字符串");
      meta.createdAt = opts["created-at"];
    } else {
      meta.createdAt = new Date().toISOString();
    }
  }
  await writeJsonFile(metaFile, meta);
  if (!(await existsFile(join(nsPath, "shots.json")))) await writeJsonFile(join(nsPath, "shots.json"), { shots: [] });
  if (!(await existsFile(join(nsPath, "comments.json")))) await writeJsonFile(join(nsPath, "comments.json"), { comments: [] });
  if (!(await existsFile(join(nsPath, "state.json")))) await writeJsonFile(join(nsPath, "state.json"), { updatedAt: null, statuses: {} });
  out(`${isNew ? "已创建" : "已存在，已补齐骨架"}：data/${ns}/`);
  out(`  meta.title = ${meta.title}`);
  out("  目录：shots/ masked/ code/ compare/ needs/");
  out(`下一步：nj-rw add image|code|compare|need ${ns} ...，完成后 nj-rw check ${ns}`);
  return 0;
}

/* ---------------- 命令：add ---------------- */

async function cmdAdd(args, leadingRoot) {
  const [sub, ...rest] = args;
  if (!sub || sub === "--help" || sub === "-h") {
    out("用法：nj-rw add image|code|compare|need <ns> ...（详见 nj-rw --help）");
    return sub ? 0 : 1;
  }
  if (sub === "image") return cmdAddImage(rest, leadingRoot);
  if (sub === "code") return cmdAddCode(rest, leadingRoot);
  if (sub === "compare") return cmdAddCompare(rest, leadingRoot);
  if (sub === "need") return cmdAddNeed(rest, leadingRoot);
  die(`未知 add 子命令：${sub}（可选 image|code|compare|need）`);
}

async function cmdAddImage(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, {
    bools: ["replace"],
    strings: ["title", "area", "note", "shot", "masked"],
  });
  if (opts.help) {
    out("nj-rw add image <ns> <id> [--title ...] [--area ...] [--note ...] [--shot <png>] [--masked <png>] [--replace]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const [ns, id] = pos;
  if (pos.length > 2) die("add image 只接受 <ns> <id> 两个位置参数");
  requireNs(ns);
  requireId(id, "条目 id");
  const nsPath = join(storageHome(root), "data", ns);
  if (!(await stat(nsPath).catch(() => null))) die(`namespace 不存在：${ns}；先运行 nj-rw init ${ns}`);
  const doc = await readShotsForWrite(nsPath);
  const existing = doc.shots.find((e) => e && String(e.id ?? "") === id);
  if (existing && !opts.replace) die(`条目 id 已存在：${id}；如确实要更新请加 --replace`);

  if (opts.shot != null) {
    const src = fromInvokeCwd(opts.shot);
    await assertPngFile(src, "原图");
    await mkdir(join(nsPath, "shots"), { recursive: true });
    await copyFile(src, join(nsPath, "shots", `${id}.png`));
  }
  if (opts.masked != null) {
    const src = fromInvokeCwd(opts.masked);
    await assertPngFile(src, "蒙版图");
    await mkdir(join(nsPath, "masked"), { recursive: true });
    await copyFile(src, join(nsPath, "masked", `${id}.png`));
  }
  const hasShot = await existsFile(join(nsPath, "shots", `${id}.png`));
  const hasMasked = await existsFile(join(nsPath, "masked", `${id}.png`));
  if (!hasShot && !hasMasked) {
    die(`条目 ${id} 既没有 --shot 也没有 --masked，且目录里不存在同名 png；至少提供一张图`);
  }
  const entry = {
    id,
    area: opts.area ?? existing?.area ?? "",
    title: opts.title ?? existing?.title ?? id,
    note: opts.note ?? existing?.note ?? "",
  };
  await upsertEntry(nsPath, entry, !!opts.replace);
  out(`已登记图片条目 ${id}`);
  out(`  原图：${hasShot ? `data/${ns}/shots/${id}.png` : "无"} · 蒙版：${hasMasked ? `data/${ns}/masked/${id}.png` : "无"}`);
  if (!hasMasked) out("  提示：没有蒙版图时，AI 评审不会显示 DOM 蓝框；需要标注请补 --masked 与 masked/report.json");
  return 0;
}

async function cmdAddCode(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, {
    bools: ["replace"],
    strings: ["title", "area", "note", "language", "as"],
  });
  if (opts.help) {
    out("nj-rw add code <ns> <id> <file> [--title ...] [--area ...] [--note ...] [--language ts] [--as <相对 code/ 的路径>] [--replace]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const [ns, id, file] = pos;
  if (pos.length !== 3) die("add code 需要三个位置参数：<ns> <id> <file>");
  requireNs(ns);
  requireId(id, "条目 id");
  const nsPath = join(storageHome(root), "data", ns);
  if (!(await stat(nsPath).catch(() => null))) die(`namespace 不存在：${ns}；先运行 nj-rw init ${ns}`);
  const src = fromInvokeCwd(file);
  const st = await stat(src).catch(() => null);
  if (!st?.isFile()) die(`代码文件不存在：${file}`);
  if (st.size > MAX_CODE_BYTES) die(`代码文件 ${st.size} 字节，超过 400000 字节上限（服务端会自动忽略）`);
  if (/\.(png|jpe?g|gif|webp|ico|pdf|zip|rar|7z|gz|tar|mp[34]|mov|avi|woff2?|ttf|otf|eot|exe|dll|so|dylib)$/i.test(src)) {
    die("代码条目不能是二进制/图片/压缩包等文件");
  }
  const doc = await readShotsForWrite(nsPath);
  const existing = doc.shots.find((e) => e && String(e.id ?? "") === id);
  if (existing && !opts.replace) die(`条目 id 已存在：${id}；如确实要更新请加 --replace`);
  const rel = safeRel(opts.as ?? basename(src), "--as");
  const dest = join(nsPath, "code", rel);
  const sameFile = resolve(src) === resolve(dest);
  if (!sameFile && (await existsFile(dest)) && !opts.replace) {
    die(`目标代码文件已存在：data/${ns}/code/${rel}；换一个 --as 或加 --replace`);
  }
  await mkdir(dirname(dest), { recursive: true });
  if (!sameFile) await copyFile(src, dest);
  const entry = {
    id,
    kind: "code",
    area: opts.area ?? existing?.area ?? "代码",
    title: opts.title ?? existing?.title ?? `关键代码 · ${rel}`,
    note: opts.note ?? existing?.note ?? "",
    file: `code/${rel.replace(/\\/g, "/")}`,
  };
  if (opts.language ?? existing?.language) entry.language = opts.language ?? existing.language;
  await upsertEntry(nsPath, entry, !!opts.replace);
  out(`已登记代码条目 ${id}：data/${ns}/code/${rel}（${st.size} 字节）`);
  return 0;
}

async function cmdAddCompare(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, {
    bools: ["replace", "overview"],
    strings: ["title", "area", "note", "split", "as"],
  });
  if (opts.help) {
    out("nj-rw add compare <ns> <id> <file.json> [--title ...] [--area ...] [--note ...] [--split group|none] [--overview] [--replace]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const [ns, id, file] = pos;
  if (pos.length !== 3) die("add compare 需要三个位置参数：<ns> <id> <file.json>");
  requireNs(ns);
  requireId(id, "条目 id");
  const nsPath = join(storageHome(root), "data", ns);
  if (!(await stat(nsPath).catch(() => null))) die(`namespace 不存在：${ns}；先运行 nj-rw init ${ns}`);
  const src = fromInvokeCwd(file);
  const st = await stat(src).catch(() => null);
  if (!st?.isFile()) die(`对比 JSON 不存在：${file}`);
  if (st.size > MAX_COMPARE_BYTES) die(`对比 JSON ${st.size} 字节，超过 2000000 字节上限（服务端会自动忽略）`);
  let cmp;
  try {
    cmp = await readJsonFile(src);
  } catch (err) {
    die(`对比 JSON 解析失败：${err.message}`);
  }
  const cmpIssues = validateCompareData(cmp, basename(file));
  const cmpErrors = cmpIssues.filter((i) => i.level === "error");
  if (cmpErrors.length) {
    die(`对比 JSON 校验未通过：\n${cmpErrors.slice(0, 8).map((i) => `  - [${i.code}] ${i.where}：${i.message}`).join("\n")}`);
  }
  const doc = await readShotsForWrite(nsPath);
  const existing = doc.shots.find((e) => e && String(e.id ?? "") === id);
  if (existing && !opts.replace) die(`条目 id 已存在：${id}；如确实要更新请加 --replace`);
  const split = opts.split ?? "group";
  if (!["group", "none"].includes(split)) die("--split 只能是 group 或 none");
  const rel = safeRel(opts.as ?? basename(src), "--as");
  const dest = join(nsPath, "compare", rel);
  const sameFile = resolve(src) === resolve(dest);
  if (!sameFile && (await existsFile(dest)) && !opts.replace) {
    die(`目标对比文件已存在：data/${ns}/compare/${rel}；换一个 --as 或加 --replace`);
  }
  await mkdir(dirname(dest), { recursive: true });
  if (!sameFile) await copyFile(src, dest);
  const entry = {
    id,
    kind: "compare",
    area: opts.area ?? existing?.area ?? "功能对比",
    title: opts.title ?? existing?.title ?? cmp.title ?? id,
    note: opts.note ?? existing?.note ?? "",
    file: `compare/${rel.replace(/\\/g, "/")}`,
    split,
  };
  if (opts.overview) entry.overview = true;
  await upsertEntry(nsPath, entry, !!opts.replace);
  const groups = new Map();
  for (const f of Array.isArray(cmp.features) ? cmp.features : []) {
    const g = String(f?.group ?? "未分组");
    groups.set(g, (groups.get(g) || 0) + 1);
  }
  out(`已登记功能对比条目 ${id}：data/${ns}/compare/${rel}`);
  out(`  features=${Array.isArray(cmp.features) ? cmp.features.length : 0}，分组=${groups.size}（${[...groups.entries()].map(([g, c]) => `${g}:${c}`).join(" / ")}）`);
  if (split === "group" && groups.size) out(`  条目 id 将拆分为：${id}__G01 … ${id}__G${String(groups.size).padStart(2, "0")}`);
  if (cmpIssues.some((i) => i.level === "warn")) {
    out(`  提示：对比数据有 ${cmpIssues.filter((i) => i.level === "warn").length} 条非阻塞告警，运行 nj-rw check ${ns} 查看`);
  }
  return 0;
}

function precheckNeed(n, data, where) {
  const errs = [];
  const shot = String(n.shot ?? n.entry ?? n.material ?? "").trim();
  const entry = shot ? data.shots.find((s) => s.id === shot) : null;
  if (!shot) errs.push("缺少 shot（条目 id）");
  else if (!entry) errs.push(`shot=${shot} 不对应任何有效条目`);
  for (const key of ["title", "problem", "proposal"]) {
    if (!n[key] || !String(n[key]).trim()) errs.push(`缺少必填文本字段 ${key}`);
  }
  if (n.marks != null && !Array.isArray(n.marks)) errs.push("marks 必须是数组");
  if (entry) {
    if (n.featureId != null && String(n.featureId).trim() && entry.kind === "compare") {
      const fid = String(n.featureId).trim();
      const ids = new Set((entry.compare?.features ?? []).map((f) => f?.id).filter(Boolean));
      if (!ids.has(fid)) errs.push(`featureId=${fid} 不在条目 ${entry.id} 的 features 中（可选：${[...ids].join(", ") || "无"}）`);
    }
    for (const [i, m] of (Array.isArray(n.marks) ? n.marks : []).entries()) {
      if (!m || typeof m !== "object" || Array.isArray(m)) {
        errs.push(`marks[${i}] 必须是对象`);
        continue;
      }
      if (entry.kind === "code") {
        const raw = m.lines ?? m.line ?? (m.startLine != null ? { start: m.startLine, end: m.endLine ?? m.startLine } : null);
        if (raw != null) {
          const lines = normalizeLines(raw);
          if (!lines) errs.push(`marks[${i}] 行号格式非法`);
          else if (entry.lineCount && lines[1] > entry.lineCount) errs.push(`marks[${i}] 行范围 L${lines[0]}–${lines[1]} 超出代码长度 ${entry.lineCount}`);
        }
      }
    }
  }
  return errs;
}

async function cmdAddNeed(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["replace"] });
  if (opts.help) {
    out("nj-rw add need <ns> <need.json...|-> [--replace]   （- 表示从 stdin 读取 JSON 对象或数组）");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const [ns, ...files] = pos;
  requireNs(ns);
  if (!files.length) die("add need 需要至少一个 JSON 文件路径（或 - 读 stdin）");
  const lib = await loadLib(root);
  await requireNsExists(lib, ns);
  const nsPath = join(storageHome(root), "data", ns);
  const needsDir = join(nsPath, "needs");
  await mkdir(needsDir, { recursive: true });
  const data = await lib.loadReviewData(ns);

  const inputs = [];
  for (const f of files) {
    let text;
    if (f === "-") text = await readStdinText();
    else text = await readFile(fromInvokeCwd(f), "utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      die(`need JSON 解析失败（${f}）：${err.message}`);
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) inputs.push({ raw: item, source: f });
    } else {
      inputs.push({ raw: parsed, source: f });
    }
  }
  if (!inputs.length) die("没有可导入的 need（输入为空数组？）");

  // 全部先预检，再写入，避免半途失败留下脏数据
  const prepared = [];
  const batchIds = new Set();
  for (const { raw, source } of inputs) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) die(`need 必须是 JSON 对象（来自 ${source}）`);
    const n = { ...raw };
    const srcStem = source !== "-" ? basename(source).replace(/\.json$/i, "") : "";
    const id = String(n.id ?? srcStem).trim();
    if (!id) die(`need 缺少 id（或文件名不是 <id>.json）：${source}`);
    if (!NEED_ID_RE.test(id)) die(`need id 非法：${id}`);
    if (batchIds.has(id)) die(`本次输入里 need id 重复：${id}`);
    batchIds.add(id);
    n.id = id;
    const where = `need ${id}（${source}）`;
    const errs = precheckNeed(n, data, where);
    if (errs.length) die(`${where} 预检未通过：\n${errs.map((e) => "  - " + e).join("\n")}`);
    const dest = join(needsDir, `${id}.json`);
    if ((await existsFile(dest)) && !opts.replace) die(`needs/${id}.json 已存在；如确实要覆盖请加 --replace`);
    prepared.push({ id, n, dest });
  }
  for (const p of prepared) {
    await writeJsonFile(p.dest, p.n);
    out(`已写入 data/${ns}/needs/${p.id}.json（${p.n.shot}${p.n.featureId ? ` · ${p.n.featureId}` : ""}）`);
  }
  const fresh = await lib.loadReviewData(ns);
  const result = await validateNamespace({ root: storageHome(root), ns, data: fresh });
  out(`校验：errors=${result.counts.errors} warnings=${result.counts.warnings}`);
  if (result.errors.length) {
    out("仍有错误（可能来自已有数据），运行 nj-rw check " + ns + " 查看：");
    for (const e of result.errors.slice(0, 8)) out(`  ERROR [${e.code}] ${e.where}：${e.message}`);
    return 1;
  }
  return 0;
}

/* ---------------- 命令：check ---------------- */

function printCheckHuman(result, strict) {
  const pass = result.ok && !(strict && result.warnings.length);
  const c = result.counts;
  out(`${pass ? "PASS" : "FAIL"}  ${result.ns} · 条目 ${c.entries ?? 0}（图片 ${c.image ?? 0} / 代码 ${c.code ?? 0} / 对比 ${c.compare ?? 0}，模块 ${c.compareModules ?? 0}） · need ${c.needs ?? 0} · 评论 ${c.comments ?? 0}（回复 ${c.replies ?? 0}） · 待办 ${c.todo ?? 0}`);
  for (const e of result.errors) out(`  ERROR [${e.code}] ${e.where}\n        ${e.message}`);
  for (const w of result.warnings) out(`  WARN  [${w.code}] ${w.where}\n        ${w.message}`);
}

async function cmdCheck(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json", "strict", "all"] });
  if (opts.help) {
    out("nj-rw check [ns] [--json] [--strict]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const first = await lib.loadReviewData("");
  const namespaces = first.namespaces.map((n) => n.id);
  if (!namespaces.length) die("data/ 下没有任何 namespace；先运行 nj-rw init <ns> --title \"...\"");
  let targets;
  if (pos[0]) {
    requireNs(pos[0]);
    if (!namespaces.includes(pos[0])) die(`namespace 不存在：${pos[0]}（现有：${namespaces.join(", ")}）`);
    if (pos.length > 1) die("check 只接受一个 namespace 参数");
    targets = [pos[0]];
  } else if (opts.all || !pos[0]) {
    targets = namespaces;
  }
  const results = [];
  for (const ns of targets) {
    const data = await lib.loadReviewData(ns);
    results.push(await validateNamespace({ root: storageHome(root), ns, data }));
  }
  let failed = false;
  if (opts.json) {
    out(JSON.stringify({ ok: results.every((r) => r.ok && !(opts.strict && r.warnings.length)), strict: !!opts.strict, results }, null, 2));
    failed = results.some((r) => !r.ok || (opts.strict && r.warnings.length));
  } else {
    for (const r of results) {
      printCheckHuman(r, !!opts.strict);
      if (!r.ok || (opts.strict && r.warnings.length)) failed = true;
    }
    const e = results.reduce((a, r) => a + r.errors.length, 0);
    const w = results.reduce((a, r) => a + r.warnings.length, 0);
    out(`\n共检查 ${results.length} 个 namespace：errors=${e} warnings=${w}${opts.strict ? `（strict：warning 也失败）` : ""}`);
  }
  return failed ? 1 : 0;
}

/* ---------------- 命令：list / comments ---------------- */

function entryStats(data) {
  const needsBy = new Map();
  const commentsBy = new Map();
  for (const n of data.needs) {
    needsBy.set(n.shot, (needsBy.get(n.shot) || 0) + 1);
  }
  for (const c of data.comments) {
    if (!c.parentId) commentsBy.set(c.entry, (commentsBy.get(c.entry) || 0) + 1);
  }
  return {
    needs: (id) => needsBy.get(id) || 0,
    comments: (id) => commentsBy.get(id) || 0,
  };
}

function todoCount(data) {
  return Object.values(data.statuses || {}).filter((v) => v === "todo").length;
}

function buildSummary(data) {
  const st = entryStats(data);
  const entries = data.shots.map((s) => {
    const item = {
      id: s.id,
      kind: s.kind,
      title: s.title,
      area: s.area || "",
      needs: st.needs(s.id),
      comments: st.comments(s.id),
    };
    if (s.kind === "image") {
      item.hasShot = !!s.hasShot;
      item.hasMasked = !!s.hasMasked;
    }
    if (s.kind === "code") {
      item.file = s.file;
      item.lineCount = s.lineCount;
    }
    if (s.kind === "compare") {
      item.compareView = s.compareView;
      item.moduleGroup = s.moduleGroup ?? null;
      item.features = s.compare?.features?.length ?? 0;
      item.compareFile = s.compareFile || "";
    }
    return item;
  });
  const topComments = data.comments.filter((c) => !c.parentId).length;
  return {
    ns: data.ns,
    namespaces: data.namespaces,
    counts: {
      entries: data.shots.length,
      image: data.shots.filter((s) => s.kind === "image").length,
      code: data.shots.filter((s) => s.kind === "code").length,
      compare: data.shots.filter((s) => s.kind === "compare").length,
      compareModules: data.shots.filter((s) => s.kind === "compare" && s.compareView === "module").length,
      needs: data.needs.length,
      comments: topComments,
      replies: data.comments.length - topComments,
      todo: todoCount(data),
    },
    entries,
  };
}

async function cmdList(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw list [ns] [--json]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const all = await lib.loadReviewData("");
  if (!all.namespaces.length) die("data/ 下没有任何 namespace；先运行 nj-rw init <ns> --title \"...\"");
  let ns = pos[0] || all.ns;
  if (pos.length > 1) die("list 只接受一个 namespace 参数");
  if (ns && !all.namespaces.some((n) => n.id === ns)) die(`namespace 不存在：${ns}`);
  const data = await lib.loadReviewData(ns);
  const summary = buildSummary(data);
  if (opts.json) {
    out(JSON.stringify(summary, null, 2));
    return 0;
  }
  out(`namespaces：${all.namespaces.map((n) => `${n.id}${n.title ? `（${n.title}）` : ""}`).join(" · ")}`);
  const c = summary.counts;
  out(`\n当前：${summary.ns} — ${all.namespaces.find((n) => n.id === summary.ns)?.title || ""}`);
  out(`条目 ${c.entries}（图片 ${c.image} / 代码 ${c.code} / 对比 ${c.compare}，模块 ${c.compareModules}） · need ${c.needs} · 评论 ${c.comments}（回复 ${c.replies}） · 需要处理 ${c.todo}`);
  for (const e of summary.entries) {
    const tag = e.kind === "code" ? "code" : e.kind === "compare" ? `cmp${e.moduleGroup ? `:${e.moduleGroup}` : ""}` : "image";
    out(`  ${String(e.id).padEnd(34)} [${tag}] need=${e.needs} 评论=${e.comments}  ${e.title ?? ""}`);
  }
  return 0;
}

async function cmdComments(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw comments <ns> [--json]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns] = pos;
  requireNs(ns);
  await requireNsExists(lib, ns);
  const data = await lib.loadReviewData(ns);
  if (opts.json) {
    out(JSON.stringify({ ns, comments: data.comments, statuses: data.statuses, needs: data.needs.map((n) => ({ id: n.id, shot: n.shot, featureId: n.featureId ?? null, title: n.title, n: n.n })) }, null, 2));
    return 0;
  }
  const top = data.comments.filter((c) => !c.parentId);
  const replies = data.comments.filter((c) => c.parentId);
  out(`${ns} · 直接评论 ${top.length} · 回复 ${replies.length} · AI need ${data.needs.length} · 需要处理 ${todoCount(data)}`);
  for (const n of data.needs) {
    out(`  ${data.statuses[n.id] === "todo" ? "[TODO]" : "[    ]"} ${n.id} → ${n.shot}${n.featureId ? ` · ${n.featureId}` : ""}  ${n.title ?? ""}`);
  }
  for (const c of top) {
    const lines = c.lines ? ` L${c.lines[0]}–${c.lines[1]}` : "";
    out(`  ${data.statuses[c.id] === "todo" ? "[TODO]" : "[    ]"} ${c.id} → ${c.entry}${c.featureId ? ` · ${c.featureId}` : ""}${lines}  ${String(c.body).replace(/\s+/g, " ").slice(0, 90)}`);
    for (const r of replies.filter((x) => x.parentId === c.id)) {
      out(`        ↳ ${r.id}  ${String(r.body).replace(/\s+/g, " ").slice(0, 90)}`);
    }
  }
  return 0;
}

/* ---------------- 命令：comment / reply / rm-comment / todo ---------------- */

async function cmdComment(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, {
    bools: ["todo", "json"],
    strings: ["entry", "body", "body-file", "feature", "lines"],
  });
  if (opts.help) {
    out("nj-rw comment <ns> --entry <条目id> --body <文本> [--body-file <文件|->] [--feature F11] [--lines 35-39] [--todo]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns] = pos;
  if (pos.length > 1) die("comment 只接受一个位置参数 <ns>；评论对象用 --entry 指定");
  requireNs(ns);
  await requireNsExists(lib, ns);
  const entryId = opts.entry;
  if (!entryId) die("缺少 --entry <条目 id>");
  const data = await lib.loadReviewData(ns);
  const entry = data.shots.find((s) => s.id === entryId);
  if (!entry) die(`条目不存在：${entryId}`);
  const body = await readBody(opts, "评论正文");
  let featureId = opts.feature != null ? String(opts.feature).trim() : "";
  if (featureId) {
    if (entry.kind !== "compare") die(`--feature 只能用于 compare 条目；${entryId} 是 ${entry.kind}`);
    const ids = new Set((entry.compare?.features ?? []).map((f) => f?.id).filter(Boolean));
    if (!ids.has(featureId)) die(`featureId=${featureId} 不在条目 ${entryId} 的 features 中（可选：${[...ids].join(", ") || "无"}）`);
  }
  let lines;
  if (opts.lines != null) {
    lines = normalizeLines(opts.lines);
    if (!lines) die(`--lines 格式非法：${opts.lines}（示例：35 或 35-39）`);
    if (entry.kind !== "code") die(`--lines 只能用于 code 条目；${entryId} 是 ${entry.kind}`);
    if (lines[1] > entry.lineCount) die(`行范围 L${lines[0]}–${lines[1]} 超出代码长度 ${entry.lineCount}`);
  }
  const { comment, statuses } = await lib.addComment(ns, {
    entry: entryId,
    featureId: featureId || undefined,
    body,
    lines,
    todo: !!opts.todo,
  });
  if (opts.json) {
    out(JSON.stringify({ ok: true, comment, statuses }, null, 2));
    return 0;
  }
  out(`已添加评论 ${comment.id} → ${entryId}${featureId ? ` · ${featureId}` : ""}${lines ? ` · L${lines[0]}–L${lines[1]}` : ""}${opts.todo ? "（已标记需要处理）" : ""}`);
  return 0;
}

async function cmdReply(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, {
    bools: ["todo", "json"],
    strings: ["body", "body-file"],
  });
  if (opts.help) {
    out("nj-rw reply <ns> <父评论id> --body <文本> [--body-file <文件|->] [--todo]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns, parentId] = pos;
  if (pos.length !== 2) die("reply 需要两个位置参数：<ns> <父评论id>");
  requireNs(ns);
  await requireNsExists(lib, ns);
  if (!parentId) die("缺少父评论 id");
  const data = await lib.loadReviewData(ns);
  const top = data.comments.find((c) => c.id === parentId && !c.parentId);
  const need = data.needs.find((n) => n.id === parentId);
  if (!top && !need) {
    if (data.comments.some((c) => c.id === parentId && c.parentId)) die("暂不支持回复的回复（只允许一层）");
    die(`被回复的评论不存在：${parentId}`);
  }
  const entry = top?.entry ?? need?.shot;
  const featureId = top?.featureId ?? need?.featureId ?? undefined;
  const body = await readBody(opts, "回复正文");
  const { comment, statuses } = await lib.addComment(ns, {
    entry,
    featureId: featureId ? String(featureId) : undefined,
    body,
    parentId,
    todo: !!opts.todo,
  });
  if (opts.json) {
    out(JSON.stringify({ ok: true, comment, statuses }, null, 2));
    return 0;
  }
  out(`已回复 ${parentId}：${comment.id}${opts.todo ? "（父评论已标记需要处理）" : ""}`);
  return 0;
}

async function cmdRmComment(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw rm-comment <ns> <评论id>");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns, id] = pos;
  if (pos.length !== 2) die("rm-comment 需要两个位置参数：<ns> <评论id>");
  requireNs(ns);
  await requireNsExists(lib, ns);
  const data = await lib.loadReviewData(ns);
  const c = data.comments.find((x) => x.id === id);
  if (!c) die(`AI need 不在 comments.json 里（如需删除请直接移除 data/${ns}/needs/${id}.json），或评论不存在：${id}`);
  const result = await lib.deleteComment(ns, id);
  if (opts.json) {
    out(JSON.stringify({ ok: true, ...result }, null, 2));
    return 0;
  }
  out(`已删除评论 ${id}（连带回复 ${result.removedReplies ?? 0} 条）；剩余顶层与回复共 ${result.remaining.length} 条`);
  return 0;
}

async function cmdTodo(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw todo <ns> <need或顶层评论id> [on|off]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns, id, flag] = pos;
  if (pos.length < 2 || pos.length > 3) die("todo 用法：nj-rw todo <ns> <id> [on|off]");
  requireNs(ns);
  await requireNsExists(lib, ns);
  const data = await lib.loadReviewData(ns);
  const need = data.needs.find((n) => n.id === id);
  const top = data.comments.find((c) => c.id === id && !c.parentId);
  if (!need && !top) {
    if (data.comments.some((c) => c.id === id && c.parentId)) die("回复不能直接标记；需要处理应标在父评论上（回复时加 --todo 即可）");
    die(`找不到 need 或顶层评论：${id}`);
  }
  let on = true;
  if (flag != null) {
    const v = String(flag).toLowerCase();
    if (["on", "true", "1", "yes"].includes(v)) on = true;
    else if (["off", "false", "0", "no"].includes(v)) on = false;
    else die("todo 的第三个参数只能是 on 或 off");
  }
  const statuses = await lib.setTodo(ns, id, on);
  const count = Object.values(statuses).filter((v) => v === "todo").length;
  if (opts.json) {
    out(JSON.stringify({ ok: true, id, todo: on, statuses }, null, 2));
    return 0;
  }
  out(`${on ? "已标记需要处理" : "已取消需要处理"}：${id}（当前共 ${count} 条待办）`);
  return 0;
}

/* ---------------- 命令：export ---------------- */

function lineRangeText(start, end) {
  return start === end ? `L${start}` : `L${start}–${end}`;
}

function markTarget(m) {
  if (!m) return "";
  const parts = [];
  if (m.lines) parts.push(lineRangeText(m.lines[0], m.lines[1]));
  if (m.sel) parts.push(`sel ${m.sel}`);
  else if (m.text) parts.push(`text “${m.text}”${m.exact ? "（精确）" : ""}`);
  if (m.scope) parts.push(`scope ${m.scope}`);
  if (m.closest) parts.push(`↑ ${m.closest}`);
  if (m.nth != null) parts.push(`#${m.nth}`);
  if (m.all) parts.push("all");
  if (!parts.length && m.note) parts.push(String(m.note));
  return parts.join(" · ") || "—";
}

/** 与 components/ReviewApp.jsx 的 doExport 保持同一份 payload 结构。 */
function buildSelectionItems(data) {
  const repliesByParent = new Map();
  for (const c of data.comments) {
    if (!c.parentId) continue;
    const arr = repliesByParent.get(c.parentId) ?? [];
    arr.push(c);
    repliesByParent.set(c.parentId, arr);
  }
  const repliesOf = (id) =>
    (repliesByParent.get(id) ?? []).map((r) => ({ id: r.id, body: r.body, createdAt: r.createdAt ?? null }));
  const statuses = data.statuses ?? {};
  const items = [];
  for (const s of data.shots) {
    const entryComments = data.comments
      .filter((c) => !c.parentId && c.entry === s.id && statuses[c.id] === "todo")
      .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    const featureGroupMeta = (entry) =>
      entry.kind === "compare" ? { featureGroup: entry.moduleGroup ?? entry.featureGroup ?? null } : {};
    for (const c of entryComments) {
      items.push({
        source: "user",
        id: c.id,
        entry: s.id,
        shot: s.id,
        shotTitle: s.title,
        shotKind: s.kind,
        featureId: s.kind === "compare" ? c.featureId ?? null : null,
        ...featureGroupMeta(s),
        kind: "comment",
        title: "直接评论",
        body: c.body,
        text: c.body,
        lines: c.lines ?? null,
        createdAt: c.createdAt ?? null,
        status: "todo",
        replies: repliesOf(c.id),
        marks: (c.marks ?? []).map((m) => ({
          label: m.label ?? "",
          lines: m.lines ?? null,
          target: markTarget(m),
        })),
      });
    }
    const entryNeeds = data.needs
      .filter((n) => n.shot === s.id && statuses[n.id] === "todo")
      .sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
    for (const n of entryNeeds) {
      items.push({
        source: "ai",
        id: n.id,
        n: n.n,
        entry: s.id,
        shot: n.shot,
        shotTitle: s.title,
        shotKind: s.kind,
        featureId: s.kind === "compare" ? n.featureId ?? null : null,
        ...featureGroupMeta(s),
        area: n.area ?? s.area ?? "",
        kind: n.kind ?? "",
        priority: n.priority ?? "",
        effort: n.effort ?? "",
        title: n.title ?? "",
        problem: n.problem ?? "",
        proposal: n.proposal ?? "",
        why: n.why ?? "",
        note: "",
        status: "todo",
        replies: repliesOf(n.id),
        marks: (n.marks ?? []).map((m) => ({
          label: m.label ?? "",
          lines: m.lines ?? null,
          target: markTarget(m),
        })),
      });
    }
  }
  return items;
}

async function cmdExport(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["force", "json"] });
  if (opts.help) {
    out("nj-rw export <ns> [--force] [--json]");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  const lib = await loadLib(root);
  const [ns] = pos;
  if (pos.length !== 1) die("export 需要一个位置参数 <ns>");
  requireNs(ns);
  await requireNsExists(lib, ns);
  const data = await lib.loadReviewData(ns);
  const checked = await validateNamespace({ root: storageHome(root), ns, data });
  if (checked.errors.length && !opts.force) {
    out("数据校验未通过，已拒绝导出（修复后重试，或确认后加 --force）：");
    for (const e of checked.errors.slice(0, 12)) out(`  ERROR [${e.code}] ${e.where}：${e.message}`);
    return 1;
  }
  const items = buildSelectionItems(data);
  if (!items.length) die(`没有标记「需要处理」的条目：${ns}；先用 nj-rw todo 或界面标记`);
  const dir = join(storageHome(root), "out", ns);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const payload = {
    exportedAt: new Date().toISOString(),
    app: "nj-rw",
    ns,
    total: items.length,
    items,
  };
  const text = JSON.stringify(payload, null, 2);
  const file = `out/${ns}/selection-${stamp}.json`;
  await writeFile(join(dir, `selection-${stamp}.json`), text, "utf8");
  await writeFile(join(dir, "selection-latest.json"), text, "utf8");
  if (opts.json) {
    out(JSON.stringify({ ok: true, ns, file, latest: `out/${ns}/selection-latest.json`, payload }, null, 2));
    return 0;
  }
  const ai = items.filter((i) => i.source === "ai").length;
  out(`已导出 ${items.length} 条需要处理（AI ${ai} / 直接评论 ${items.length - ai}）`);
  out(`  ${file}`);
  out(`  out/${ns}/selection-latest.json`);
  return 0;
}

/* ---------------- 命令：web / serve / shim ---------------- */

function openInBrowser(url) {
  try {
    if (process.platform === "win32") {
      const p = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
      p.on("error", () => {});
      p.unref();
    } else if (process.platform === "darwin") {
      const p = spawn("open", [url], { detached: true, stdio: "ignore" });
      p.on("error", () => {});
      p.unref();
    } else {
      const p = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      p.on("error", () => {});
      p.unref();
    }
  } catch {
    // 打开浏览器失败不影响服务启动
  }
}

async function cmdServe(args, leadingRoot, { defaultOpen = false } = {}) {
  const { opts } = parseOpts(args, { bools: ["prod", "open", "no-open"], strings: ["port"] });
  if (opts.help) {
    out("nj-rw web [--port 4400] [--prod] [--no-open]   （启动并自动打开浏览器）");
    out("nj-rw serve [--port 4400] [--prod] [--open]     （只启动服务）");
    return 0;
  }
  const root = resolveRoot(opts, leadingRoot);
  await assertPkgRoot(root);
  const port = opts.port ? Number(opts.port) : 4400;
  if (!Number.isInteger(port) || port < 1 || port > 65535) die("--port 必须是 1-65535 的整数");
  // 用当前 Node 直接执行 Next 的 JS 入口，避免经 .cmd / shell 转手时路径含空格被截断
  const bin = join(root, "node_modules", "next", "dist", "bin", "next");
  if (!(await existsFile(bin))) die(`找不到 ${bin}；先在 nj-rw 根目录执行 pnpm install`);
  if (opts.prod && !(await existsFile(join(root, ".next", "BUILD_ID")))) {
    die("--prod 需要先构建：在 nj-rw 根目录执行 pnpm build（或去掉 --prod 用开发模式）");
  }
  const nextArgs = [opts.prod ? "start" : "dev", "-H", "127.0.0.1", "-p", String(port)];
  const url = `http://127.0.0.1:${port}/`;
  const shouldOpen = opts["no-open"] ? false : (opts.open ?? defaultOpen);
  const store = reviewStorageInfo(root);
  out(`启动 nj-rw：next ${nextArgs.join(" ")}`);
  out(`  代码根目录：${root}`);
  out(`  评审根目录：${store.root}（来源：${store.source === "env" ? "NJ_RW_HOME" : store.source === "settings" ? "settings.json" : "默认"}）`);
  out(`  data 目录：${join(store.root, "data")}`);
  out(`  ${opts.prod ? "生产模式（读取 .next 构建产物）" : "开发模式（直接运行当前仓库源码，始终最新）"}`);
  out(`  地址：${url}（可在页面右上角「设置」修改评审根目录）`);
  const child = spawn(process.execPath, [bin, ...nextArgs], {
    cwd: root,
    stdio: "inherit",
    // 不再注入 NJ_RW_HOME：服务端直接读取 settings.json，设置页保存后即时生效
    env: { ...process.env },
  });
  let exited = false;
  if (shouldOpen) {
    (async () => {
      for (let i = 0; i < 120 && !exited; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (exited) return;
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
          if (res.status < 500) {
            if (!exited) openInBrowser(url);
            return;
          }
        } catch {
          // 服务尚未就绪，继续等
        }
      }
    })().catch(() => {});
  }
  return await new Promise((resolvePromise) => {
    child.on("exit", (code) => {
      exited = true;
      resolvePromise(code ?? 0);
    });
    child.on("error", (err) => {
      exited = true;
      console.error(`启动失败：${err.message}`);
      resolvePromise(1);
    });
  });
}

function shimDir() {
  return join(homedir(), ".local", "bin");
}

function shimFiles() {
  const dir = shimDir();
  if (process.platform === "win32") {
    return { cmd: join(dir, "nj-rw.cmd"), sh: join(dir, "nj-rw") };
  }
  return { sh: join(dir, "nj-rw") };
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function normDir(p) {
  return String(p ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

function pathContainsDir(list, dir) {
  const target = normDir(dir);
  return String(list ?? "").split(";").some((x) => normDir(x) === target);
}

async function userPathRaw() {
  if (process.platform === "win32") {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('Path','User')"], { encoding: "utf8" });
    return (r.stdout ?? "").trim();
  }
  return process.env.PATH ?? "";
}

async function cmdShim(args, leadingRoot) {
  const { opts, pos } = parseOpts(args, { bools: ["json"] });
  if (opts.help) {
    out("nj-rw shim status [--json] | install | uninstall");
    return 0;
  }
  const action = pos[0] || "status";
  const root = resolveRoot(opts, leadingRoot);
  const cliFile = join(root, "cli", "nj-rw.mjs");
  const dir = shimDir();
  const files = shimFiles();
  const cmdText = `@echo off\r\nnode "${cliFile}" %*\r\n`;
  const shText = `#!/bin/sh\nexec node "${cliFile.replace(/\\/g, "/")}" "$@"\n`;

  if (action === "status") {
    const exists = await Promise.all(Object.values(files).map((f) => existsFile(f)));
    const present = exists.some(Boolean);
    const content = present ? await readFile(Object.values(files)[exists.indexOf(true)], "utf8").catch(() => "") : "";
    const pointsHere = content.includes(cliFile);
    const userPath = await userPathRaw();
    const inUserPath = process.platform === "win32" ? pathContainsDir(userPath, dir) : true;
    const inProcessPath = pathContainsDir(process.env.PATH ?? "", dir);
    const info = { dir, files, present, pointsHere, cliFile, inUserPath, inProcessPath, onPath: inProcessPath || (process.platform === "win32" && inUserPath) };
    if (opts.json) {
      out(JSON.stringify(info, null, 2));
      return 0;
    }
    out(`快捷命令 shim 目录：${dir}`);
    out(`  状态：${present ? "已安装" : "未安装"}`);
    if (present) out(`  指向：${pointsHere ? cliFile : "不是当前仓库（可重新运行 nj-rw shim install）"}`);
    out(`  用户 PATH：${process.platform === "win32" ? (inUserPath ? "已包含" : "不包含") : "（非 Windows 跳过检查）"}`);
    out(`  当前会话 PATH：${inProcessPath ? "已包含" : "未包含（新开终端或执行 shim install 后生效）"}`);
    return 0;
  }
  if (action === "install") {
    await mkdir(dir, { recursive: true });
    if (process.platform === "win32") {
      await writeFile(files.cmd, cmdText, "utf8");
      // 同时给 Git Bash / MSYS 环境一个无扩展名脚本
      await writeFile(files.sh, shText, "utf8");
    } else {
      await writeFile(files.sh, shText, "utf8");
      await chmod(files.sh, 0o755);
    }
    let pathNote = "";
    if (process.platform === "win32") {
      const userPath = await userPathRaw();
      if (!pathContainsDir(userPath, dir)) {
        const ps = `$d=${psQuote(dir)}; $p=[Environment]::GetEnvironmentVariable('Path','User'); if ($null -eq $p) { $p='' }; $parts=@($p -split ';' | Where-Object { $_.Trim() -ne '' }); $hit=$false; foreach($x in $parts){ if($x.Trim().TrimEnd('\\') -ieq $d.TrimEnd('\\')){ $hit=$true } }; if(-not $hit){ [Environment]::SetEnvironmentVariable('Path', (($parts -join ';') + ';' + $d).TrimStart(';'), 'User') }`;
        const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
        if (r.status !== 0) die(`写入用户 PATH 失败：${(r.stderr || r.stdout || "").trim()}`);
        pathNote = "已把 shim 目录追加到用户 PATH；新开终端生效";
      } else {
        pathNote = "shim 目录已在用户 PATH 中";
      }
    } else {
      pathNote = "Linux/macOS：请确保 ~/.local/bin 在你的 PATH 中";
    }
    out(`已安装开发版 shim：${files.cmd ?? files.sh}`);
    out(`  指向：${cliFile}（直接 node 执行仓库里的最新源码，无需重新 build）`);
    out(`  ${pathNote}`);
    out("现在可以在任意目录直接运行：nj-rw web");
    return 0;
  }
  if (action === "uninstall") {
    let removed = 0;
    for (const f of Object.values(files)) {
      if (await existsFile(f)) {
        await rm(f);
        removed += 1;
      }
    }
    out(`已移除 ${removed} 个 shim 文件（未修改 PATH 与任何评审数据）`);
    return 0;
  }
  die(`未知 shim 动作：${action}（可选 status|install|uninstall）`);
}

/* ---------------- 入口 ---------------- */

async function main() {
  let argv = process.argv.slice(2);
  let leadingRoot = null;
  // 支持全局 --root 放在命令之前：nj-rw --root <dir> check ...
  while (argv.length && (argv[0] === "--root" || argv[0].startsWith("--root="))) {
    if (argv[0] === "--root") {
      leadingRoot = argv[1];
      if (!leadingRoot) die("--root 缺少目录");
      argv = argv.slice(2);
    } else {
      leadingRoot = argv[0].slice("--root=".length);
      argv = argv.slice(1);
    }
  }
  if (!argv.length || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    printHelp();
    return 0;
  }
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (cmd === "guide") return cmdGuide(rest);
  if (cmd === "where" || cmd === "paths") return cmdWhere(rest, leadingRoot);
  if (cmd === "prompt") return cmdPrompt(rest, leadingRoot);
  if (cmd === "init") return cmdInit(rest, leadingRoot);
  if (cmd === "add") return cmdAdd(rest, leadingRoot);
  if (cmd === "check") return cmdCheck(rest, leadingRoot);
  if (cmd === "list") return cmdList(rest, leadingRoot);
  if (cmd === "comments") return cmdComments(rest, leadingRoot);
  if (cmd === "comment") return cmdComment(rest, leadingRoot);
  if (cmd === "reply") return cmdReply(rest, leadingRoot);
  if (cmd === "rm-comment") return cmdRmComment(rest, leadingRoot);
  if (cmd === "todo") return cmdTodo(rest, leadingRoot);
  if (cmd === "export") return cmdExport(rest, leadingRoot);
  if (cmd === "web") return cmdServe(rest, leadingRoot, { defaultOpen: true });
  if (cmd === "serve") return cmdServe(rest, leadingRoot, { defaultOpen: false });
  if (cmd === "shim") return cmdShim(rest, leadingRoot);
  die(`未知命令：${cmd}；查看帮助：nj-rw --help`);
}

main()
  .then((code) => {
    process.exitCode = Number.isInteger(code) ? code : 0;
  })
  .catch((err) => {
    if (err instanceof CliError) console.error("错误：" + err.message);
    else console.error("错误：" + (err?.stack ?? err?.message ?? String(err)));
    process.exitCode = 1;
  });