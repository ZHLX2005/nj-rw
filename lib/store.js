import { join } from "node:path";
import { isSafeNs, nsDir } from "./paths.js";
import { normalizeLines } from "./model.js";
import { mkdirRuntime, readFileRuntime, statRuntime, writeFileRuntime } from "./runtime-fs.js";

const chains = new Map();

/** 同一文件的读写排队，避免快速点击/并发请求把 JSON 写乱。 */
function enqueue(key, fn) {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  chains.set(key, run);
  return run.finally(() => {
    if (chains.get(key) === run) chains.delete(key);
  });
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await readFileRuntime(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonFile(file, value) {
  await mkdirRuntime(join(file, ".."), { recursive: true });
  await writeFileRuntime(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

async function assertNsExists(ns) {
  if (!isSafeNs(ns)) throw new Error("非法 namespace");
  const st = await statRuntime(nsDir(ns)).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`namespace 不存在：${ns}`);
}

const stateFile = (ns) => join(nsDir(ns), "state.json");
const commentsFile = (ns) => join(nsDir(ns), "comments.json");

async function readStatusesRaw(ns) {
  const st = await readJsonFile(stateFile(ns), null);
  const statuses = {};
  const src = st?.statuses;
  if (src && typeof src === "object" && !Array.isArray(src)) {
    for (const [id, v] of Object.entries(src)) if (v === "todo") statuses[id] = "todo";
  }
  return statuses;
}

export async function setTodo(ns, id, todo) {
  await assertNsExists(ns);
  if (typeof id !== "string" || !id.trim() || id.length > 160) throw new Error("非法评论 id");
  return enqueue(`state:${ns}`, async () => {
    const statuses = await readStatusesRaw(ns);
    if (todo) statuses[id] = "todo";
    else delete statuses[id];
    await writeJsonFile(stateFile(ns), {
      updatedAt: new Date().toISOString(),
      statuses,
    });
    return statuses;
  });
}

export async function addComment(ns, input) {
  await assertNsExists(ns);
  const entry = String(input?.entry ?? "").trim();
  const body = String(input?.body ?? "").trim();
  if (!entry) throw new Error("缺少条目 id");
  if (!body) throw new Error("评论内容不能为空");
  if (body.length > 8000) throw new Error("评论太长（最多 8000 字）");
  const parentId = String(input?.parentId ?? "").trim();
  if (parentId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(parentId)) {
    throw new Error("非法父评论 id");
  }
  const featureId = String(input?.featureId ?? "").trim();
  if (featureId.length > 80) throw new Error("非法功能点 id");
  const isReply = !!parentId;
  const lines = normalizeLines(input?.lines);
  const comment = {
    id: `${isReply ? "R" : "U"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    entry,
    body,
    createdAt: new Date().toISOString(),
    source: "user",
  };
  if (featureId) comment.featureId = featureId;
  if (isReply) comment.parentId = parentId;
  else if (lines) comment.lines = lines;

  await enqueue(`comments:${ns}`, async () => {
    const parsed = await readJsonFile(commentsFile(ns), { comments: [] });
    const arr = Array.isArray(parsed) ? parsed : parsed?.comments ?? [];
    const list = Array.isArray(arr) ? arr : [];
    if (isReply) {
      const target = list.find((c) => String(c?.id) === parentId);
      if (target) {
        if (target.parentId) throw new Error("暂不支持回复的回复");
      } else {
        // 允许回复 AI 评审评论（needs/<id>.json）
        const st = await statRuntime(join(nsDir(ns), "needs", `${parentId}.json`)).catch(() => null);
        if (!st?.isFile()) throw new Error("被回复的评论不存在");
      }
    }
    await writeJsonFile(commentsFile(ns), { comments: [...list, comment] });
  });

  let statuses;
  // 回复时的「同时标记需要处理」标在父评论上；直接评论标在自己身上。
  if (input?.todo) statuses = await setTodo(ns, isReply ? parentId : comment.id, true);
  else statuses = await readStatusesRaw(ns);
  return { comment, statuses };
}

export async function deleteComment(ns, id) {
  await assertNsExists(ns);
  if (typeof id !== "string" || !id) throw new Error("缺少评论 id");
  let removedReplies = 0;
  const remaining = await enqueue(`comments:${ns}`, async () => {
    const parsed = await readJsonFile(commentsFile(ns), { comments: [] });
    const arr = Array.isArray(parsed) ? parsed : parsed?.comments ?? [];
    const list = Array.isArray(arr) ? arr : [];
    removedReplies = list.filter((c) => String(c?.parentId) === id && String(c?.id) !== id).length;
    const next = list.filter((c) => String(c?.id) !== id && String(c?.parentId) !== id);
    await writeJsonFile(commentsFile(ns), { comments: next });
    return next;
  });
  const statuses = await setTodo(ns, id, false);
  return { remaining, statuses, removedReplies };
}