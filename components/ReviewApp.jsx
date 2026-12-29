"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { collectRanges } from "@/lib/model";
import CompareScene from "@/components/CompareScene";

const KIND = {
  feature: { label: "功能", cls: "feature" },
  fix: { label: "缺陷", cls: "fix" },
  polish: { label: "打磨", cls: "polish" },
  redesign: { label: "重设计", cls: "redesign" },
};
const PRIORITY = { P0: "P0 · 阻塞", P1: "P1 · 明显", P2: "P2 · 可后置" };
const EFFORT = { S: "小改", M: "中改", L: "大改" };

const NS_KEY = "njrw-review-ns-v3";
const entryKey = (ns) => `njrw-review-entry-v3:${ns}`;

const lineRangeText = (start, end) => (start === end ? `L${start}` : `L${start}–${end}`);

/** 把一条 mark 的定位描述拼成一行可读文本（图片是选择器/文本，代码是行号）。 */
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

function hayNeed(n) {
  return `${n.id} ${n.n ?? ""} ${n.title ?? ""} ${n.problem ?? ""} ${n.proposal ?? ""} ${n.why ?? ""} ${n.area ?? ""} ${(n.marks ?? []).map((m) => `${m.label ?? ""} ${markTarget(m)}`).join(" ")}`.toLowerCase();
}

function hayComment(c) {
  return `${c.id} ${c.entry ?? ""} ${c.featureId ?? ""} ${c.body ?? ""} ${c.lines ? lineRangeText(c.lines[0], c.lines[1]) : ""}`.toLowerCase();
}

const pad2 = (i) => String(i + 1).padStart(2, "0");
const pad2n = (n) => String(n).padStart(2, "0");
const hms = (d) => {
  try {
    return new Date(d).toTimeString().slice(0, 8);
  } catch {
    return "--:--:--";
  }
};
const fmtWhen = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${pad2n(d.getMonth() + 1)}-${pad2n(d.getDate())} ${pad2n(d.getHours())}:${pad2n(d.getMinutes())}`;
};

function downloadJson(payload, setToast, filename = "nj-rw-selection.json") {
  try {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setToast(`已开始下载 ${filename}`);
  } catch (e) {
    setToast("下载失败：" + e.message);
  }
}

async function copyJson(payload, setToast) {
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setToast("JSON 已复制到剪贴板");
  } catch {
    setToast("复制失败（浏览器不允许剪贴板）");
  }
}

export default function ReviewApp({ initial, initialEtag = null }) {
  const [data, setData] = useState(initial ?? {});
  const [ns, setNs] = useState(initial?.ns ?? "");
  const [shotId, setShotId] = useState(initial?.shots?.[0]?.id ?? "");
  const [view, setView] = useState("mask"); // mask | orig | compare
  const [pct, setPct] = useState(50);
  const [filter, setFilter] = useState("all"); // all | open | todo
  const [q, setQ] = useState("");
  const [hoverId, setHoverId] = useState(null);
  const [pinId, setPinId] = useState(null);
  const [lightbox, setLightbox] = useState(false);
  const [lbView, setLbView] = useState("mask");
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState(null);
  const [toast, setToast] = useState("");
  // 不要用 new Date() 当 useState 初值：服务端/客户端水合时间不同会报 mismatch
  const [syncAt, setSyncAt] = useState(null);
  const [switchingNs, setSwitchingNs] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [commentTodo, setCommentTodo] = useState(true);
  const [posting, setPosting] = useState(false);
  const [compareRepoId, setCompareRepoId] = useState("all");
  const [compareFeatureTarget, setCompareFeatureTarget] = useState("all");
  const [lineAnchor, setLineAnchor] = useState(null); // {start,end} 1-based
  const [replyToId, setReplyToId] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [replyTodo, setReplyTodo] = useState(true);
  const [postingReply, setPostingReply] = useState(false);

  const stageRef = useRef(null);
  const draggingRef = useRef(false);
  const commentInputRef = useRef(null);
  const sigRef = useRef(
    JSON.stringify([
      initial?.shots ?? [],
      initial?.needs ?? [],
      initial?.comments ?? [],
      initial?.statuses ?? {},
    ])
  );
  const etagRef = useRef(initialEtag);

  const applyServerData = (j, preferredEntry, etag = null) => {
    const nextNs = j?.ns ?? "";
    setData(j);
    etagRef.current = etag;
    setNs(nextNs);
    const list = j?.shots ?? [];
    let nextShot = preferredEntry && list.some((s) => s.id === preferredEntry) ? preferredEntry : null;
    if (!nextShot) {
      try {
        const saved = localStorage.getItem(entryKey(nextNs));
        if (saved && list.some((s) => s.id === saved)) nextShot = saved;
      } catch {}
    }
    if (!nextShot) nextShot = list[0]?.id ?? "";
    setShotId(nextShot);
    setPinId(null);
    setHoverId(null);
    setLightbox(false);
    setLineAnchor(null);
    setCommentText("");
    setReplyToId(null);
    setReplyText("");
    setReplyTodo(true);
    setFilter("all");
    setView("mask");
    setLbView("mask");
    setPct(50);
    setCompareRepoId("all");
    setCompareFeatureTarget("all");
    sigRef.current = JSON.stringify([j?.shots ?? [], j?.needs ?? [], j?.comments ?? [], j?.statuses ?? {}]);
  };

  /* ---------- 首次挂载：恢复上次的 namespace / 条目（只读 localStorage，localStorage 只在客户端） ---------- */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const savedNs = localStorage.getItem(NS_KEY);
        const has = (initial?.namespaces ?? []).some((x) => x.id === savedNs);
        if (savedNs && has && savedNs !== ns) {
          const r = await fetch(`/api/needs?ns=${encodeURIComponent(savedNs)}`, { cache: "no-store" });
          if (r.ok) {
            const j = await r.json();
            if (alive && j?.ns === savedNs) {
              applyServerData(j, null, r.headers.get("etag"));
              return;
            }
          }
        }
        const savedEntry = localStorage.getItem(entryKey(ns));
        if (savedEntry && (initial?.shots ?? []).some((s) => s.id === savedEntry)) {
          setShotId(savedEntry);
        }
      } catch {}
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- 自动发现：每 2.5s 做一次条件轮询；目录没变时服务端回 304，不重读文件也不传 JSON ---------- */
  useEffect(() => {
    if (!ns) return undefined;
    let stop = false;
    let timer = null;
    let busy = false;
    const tick = async () => {
      if (stop || busy || (typeof document !== "undefined" && document.hidden)) return;
      busy = true;
      try {
        const headers = {};
        if (etagRef.current) headers["if-none-match"] = etagRef.current;
        const r = await fetch(`/api/needs?ns=${encodeURIComponent(ns)}`, { cache: "no-store", headers });
        if (stop) return;
        if (r.status === 304) {
          setSyncAt(new Date());
          return;
        }
        if (!r.ok) return;
        const j = await r.json();
        if (stop || j?.ns !== ns) return;
        setSyncAt(new Date());
        etagRef.current = r.headers.get("etag") || null;
        const sig = JSON.stringify([j.shots ?? [], j.needs ?? [], j.comments ?? [], j.statuses ?? {}]);
        if (sig !== sigRef.current) {
          sigRef.current = sig;
          setData(j);
        }
      } catch {
        // 网络抖动时静默，下一轮继续
      } finally {
        busy = false;
      }
    };
    const schedule = () => {
      if (stop) return;
      timer = setTimeout(async () => {
        await tick();
        schedule();
      }, 2500);
    };
    const onVisible = () => {
      if (!document.hidden) tick();
    };
    setSyncAt(new Date());
    tick().finally(schedule);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ns]);

  /* ---------- toast 自动消失 ---------- */
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(""), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  /* ---------- Esc 关灯箱 / 关导出弹窗 ---------- */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        setLightbox(false);
        setExportResult(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shots = data?.shots ?? [];
  const needs = data?.needs ?? [];
  const rawComments = useMemo(() => data?.comments ?? [], [data]);
  const comments = useMemo(() => rawComments.filter((c) => !c.parentId), [rawComments]);
  const repliesByParent = useMemo(() => {
    const m = {};
    for (const r of rawComments) {
      if (!r.parentId) continue;
      (m[r.parentId] ??= []).push(r);
    }
    for (const arr of Object.values(m)) {
      arr.sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    }
    return m;
  }, [rawComments]);
  const repliesHay = (id) =>
    (repliesByParent[id] ?? []).map((r) => String(r.body ?? "").toLowerCase()).join(" ");
  const statuses = data?.statuses ?? {};
  const namespaces = data?.namespaces ?? [];

  const shot = useMemo(
    () => shots.find((s) => s.id === shotId) ?? shots[0] ?? null,
    [shots, shotId]
  );
  const shotKey = shot ? `${ns}:${shot.id}` : "";
  const isCode = shot?.kind === "code";
  const isCompare = shot?.kind === "compare";
  const isCompareModule = isCompare && shot?.compareView === "module";
  const compareMode = isCompareModule ? "module" : "single";

  const compareFamily = useMemo(() => {
    if (!shot || shot.kind !== "compare") return { modules: [] };
    const rootId = shot.compareRootId || shot.id;
    const all = shots.filter(
      (s) => s.kind === "compare" && (s.compareRootId || s.id) === rootId
    );
    return { modules: all.filter((s) => s.compareView === "module") };
  }, [shots, shot]);

  /* 切条目：重置视图 / 对照滑杆 / 高亮 / 评论草稿 */
  useEffect(() => {
    if (!shot) return;
    if (shot.id !== shotId) setShotId(shot.id);
    if (shot.kind === "code") {
      setView("mask");
      setLbView("mask");
    } else {
      const hasMask = !!shot.hasMasked;
      setView(hasMask ? "mask" : "orig");
      setLbView(hasMask ? "mask" : "orig");
    }
    setPct(50);
    setPinId(null);
    setHoverId(null);
    setLineAnchor(null);
    setCommentText("");
    setReplyToId(null);
    setReplyText("");
    setReplyTodo(true);
    setCompareFeatureTarget("all");
    const centerEl = typeof document !== "undefined" ? document.querySelector(".center") : null;
    centerEl?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shotKey]);

  const allShotNeeds = useMemo(
    () =>
      needs
        .filter((n) => n.shot === shot?.id)
        .sort((a, b) => (a.n ?? 0) - (b.n ?? 0)),
    [needs, shot?.id]
  );

  const allShotUserComments = useMemo(
    () =>
      comments
        .filter((c) => c.entry === shot?.id)
        .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))),
    [comments, shot?.id]
  );

  const commentScopeFeature =
    isCompareModule && compareFeatureTarget !== "all" ? String(compareFeatureTarget) : "all";
  const targetFeature =
    isCompareModule && commentScopeFeature !== "all"
      ? (shot?.compare?.features ?? []).find((f) => String(f.id) === commentScopeFeature) ?? null
      : null;

  const shotNeeds = useMemo(() => {
    if (commentScopeFeature === "all") return allShotNeeds;
    return allShotNeeds.filter((n) => String(n.featureId ?? "") === commentScopeFeature);
  }, [allShotNeeds, commentScopeFeature]);

  const shotUserComments = useMemo(() => {
    if (commentScopeFeature === "all") return allShotUserComments;
    return allShotUserComments.filter((c) => String(c.featureId ?? "") === commentScopeFeature);
  }, [allShotUserComments, commentScopeFeature]);

  const shotReplyCount = useMemo(() => {
    const ids = new Set([...shotNeeds, ...shotUserComments].map((x) => x.id));
    return rawComments.filter((c) => c.parentId && ids.has(c.parentId)).length;
  }, [rawComments, shotNeeds, shotUserComments]);

  const featureCommentStats = useMemo(() => {
    const m = {};
    if (!shot || shot.kind !== "compare") return m;
    const add = (fid, id) => {
      const key = String(fid ?? "").trim();
      if (!key) return;
      const c = m[key] || (m[key] = { total: 0, todo: 0 });
      c.total++;
      if (statuses[id] === "todo") c.todo++;
    };
    for (const n of needs) if (n.shot === shot.id) add(n.featureId, n.id);
    for (const c of comments) if (c.entry === shot.id) add(c.featureId, c.id);
    return m;
  }, [needs, comments, statuses, shot]);

  const qq = q.trim().toLowerCase();

  const qByShot = useMemo(() => {
    if (!qq) return null;
    const m = {};
    for (const n of needs) {
      if (hayNeed(n).includes(qq) || repliesHay(n.id).includes(qq)) m[n.shot] = (m[n.shot] || 0) + 1;
    }
    for (const c of comments) {
      if (hayComment(c).includes(qq) || repliesHay(c.id).includes(qq)) m[c.entry] = (m[c.entry] || 0) + 1;
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needs, comments, repliesByParent, qq]);

  const railCounts = useMemo(() => {
    const m = {};
    const add = (entry, id) => {
      if (!entry) return;
      const c = m[entry] || (m[entry] = { total: 0, todo: 0 });
      c.total++;
      if (statuses[id] === "todo") c.todo++;
    };
    for (const n of needs) add(n.shot, n.id);
    for (const c of comments) add(c.entry, c.id);
    return m;
  }, [needs, comments, statuses]);

  const allItems = useMemo(() => [...needs, ...comments], [needs, comments]);
  const allTotal = allItems.length;
  const todoTotal = allItems.filter((x) => statuses[x.id] === "todo").length;

  const shotAll = shotNeeds.length + shotUserComments.length;
  const shotTodo =
    shotNeeds.filter((n) => statuses[n.id] === "todo").length +
    shotUserComments.filter((c) => statuses[c.id] === "todo").length;
  const shotOpen = shotAll - shotTodo;

  const list = useMemo(() => {
    const match = (item, hay) => {
      const todo = statuses[item.id] === "todo";
      if (filter === "todo" && !todo) return false;
      if (filter === "open" && todo) return false;
      if (qq && !hay.includes(qq) && !repliesHay(item.id).includes(qq)) return false;
      return true;
    };
    return [
      ...shotUserComments.filter((c) => match(c, hayComment(c))),
      ...shotNeeds.filter((n) => match(n, hayNeed(n))),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shotUserComments, shotNeeds, filter, qq, statuses, repliesByParent]);

  const focusId = pinId || hoverId;
  const focusNeed = focusId ? shotNeeds.find((n) => n.id === focusId) ?? null : null;
  const focusUser = focusId ? shotUserComments.find((c) => c.id === focusId) ?? null : null;
  const focusRects =
    focusNeed && !isCode && !isCompare ? shot?.report?.rects?.[focusNeed.id]?.rects ?? [] : [];
  const focusRanges = useMemo(() => {
    if (isCompare) return [];
    if (focusNeed) return collectRanges(focusNeed.marks, focusNeed.lines);
    if (focusUser) return collectRanges(focusUser.marks, focusUser.lines);
    return [];
  }, [focusNeed, focusUser, isCompare]);

  // 代码条目：点固定序号时把第一处高亮行滚进视野（悬停时不跳，避免列表抖动）
  useEffect(() => {
    if (!isCode || !pinId) return;
    const first = focusRanges[0];
    if (!first) return;
    const el = document.querySelector(`.code-view .code-line[data-line="${first.start}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [isCode, pinId, focusRanges]);

  const vw = shot?.report?.vw ?? 1600;
  const vh = shot?.report?.vh ?? 1000;
  // 兜底：如果截图比视口内容大（留有空白边），把 overlay 限制在左上角 vw×vh 内容区
  const imgW = shot?.report?.imgW ?? vw;
  const imgH = shot?.report?.imgH ?? vh;
  const overlayStyle =
    imgW > vw || imgH > vh
      ? {
          left: 0,
          top: 0,
          right: "auto",
          bottom: "auto",
          width: `${Math.min(100, (vw / imgW) * 100)}%`,
          height: `${Math.min(100, (vh / imgH) * 100)}%`,
        }
      : undefined;

  const imageEntries = useMemo(
    () => shots.filter((s) => s.kind !== "code" && (s.hasShot || s.hasMasked)),
    [shots]
  );
  const idx = imageEntries.findIndex((s) => s.id === shot?.id);

  /* ---------- 动作 ---------- */
  const selectShot = (id) => {
    setShotId(id);
    try {
      localStorage.setItem(entryKey(ns), id);
    } catch {}
  };

  const switchNs = async (next) => {
    if (!next || next === ns || switchingNs) return;
    setSwitchingNs(true);
    try {
      const r = await fetch(`/api/needs?ns=${encodeURIComponent(next)}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j?.ns !== next) throw new Error("namespace 不存在");
      applyServerData(j, null, r.headers.get("etag"));
      try {
        localStorage.setItem(NS_KEY, j.ns);
      } catch {}
      setToast(`已切换到 ${j.ns}`);
    } catch (e) {
      setToast("切换失败：" + e.message);
    } finally {
      setSwitchingNs(false);
    }
  };

  const toggleTodo = async (id) => {
    if (!ns) return;
    const next = statuses[id] !== "todo";
    setData((prev) => {
      const s = { ...(prev.statuses ?? {}) };
      if (next) s[id] = "todo";
      else delete s[id];
      return { ...prev, statuses: s };
    });
    try {
      const r = await fetch("/api/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ns, id, todo: next }),
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      setToast(next ? "已标记：需要处理" : "已取消：需要处理");
    } catch (e) {
      setData((prev) => {
        const s = { ...(prev.statuses ?? {}) };
        if (next) delete s[id];
        else s[id] = "todo";
        return { ...prev, statuses: s };
      });
      setToast("标记失败：" + e.message);
    }
  };

  const focusCommentOnFeature = (fid) => {
    if (!fid) return;
    setCompareFeatureTarget(String(fid));
    setTimeout(() => commentInputRef.current?.focus(), 0);
  };

  const postComment = async () => {
    const text = commentText.trim();
    if (!text) {
      setToast("先写点评论内容");
      return;
    }
    if (!shot || !ns) return;
    setPosting(true);
    try {
      const payload = { ns, entry: shot.id, body: text, todo: commentTodo };
      if (isCode && lineAnchor) payload.lines = [lineAnchor.start, lineAnchor.end];
      if (isCompareModule && commentScopeFeature !== "all") payload.featureId = commentScopeFeature;
      const r = await fetch("/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      const c = j.comment;
      setData((prev) => ({
        ...prev,
        comments: [...(prev.comments ?? []), c],
        statuses: j.statuses ?? prev.statuses,
      }));
      setCommentText("");
      setLineAnchor(null);
      setToast(
        commentTodo
          ? `已发表评论${payload.featureId ? `到 ${payload.featureId}，` : ""}并标记需要处理`
          : `已发表评论${payload.featureId ? `到 ${payload.featureId}` : ""}`
      );
    } catch (e) {
      setToast("发表失败：" + e.message);
    } finally {
      setPosting(false);
    }
  };

  const toggleReply = (id) => {
    setReplyToId((prev) => (prev === id ? null : id));
    setReplyText("");
    setReplyTodo(true);
  };

  const postReply = async (parentId) => {
    const text = replyText.trim();
    if (!text) {
      setToast("先写点回复内容");
      return;
    }
    if (!shot || !ns || !parentId) return;
    const parentComment = rawComments.find((c) => c.id === parentId);
    const parentNeed = needs.find((n) => n.id === parentId);
    const replyFeatureId =
      parentComment?.featureId ??
      parentNeed?.featureId ??
      (isCompareModule && commentScopeFeature !== "all" ? commentScopeFeature : null);
    setPostingReply(true);
    try {
      const payload = {
        ns,
        entry: shot.id,
        body: text,
        parentId,
        todo: replyTodo,
      };
      if (replyFeatureId) payload.featureId = String(replyFeatureId);
      const r = await fetch("/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      setData((prev) => ({
        ...prev,
        comments: [...(prev.comments ?? []), j.comment],
        statuses: j.statuses ?? prev.statuses,
      }));
      setReplyText("");
      setReplyToId(null);
      setReplyTodo(true);
      setToast(replyTodo ? "已回复并标记需要处理" : "已回复");
    } catch (e) {
      setToast("回复失败：" + e.message);
    } finally {
      setPostingReply(false);
    }
  };

  const deleteUserComment = async (id) => {
    if (!ns) return;
    if (typeof window !== "undefined" && !window.confirm("删除这条评论？")) return;
    try {
      const r = await fetch(
        `/api/comments?ns=${encodeURIComponent(ns)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      setData((prev) => ({
        ...prev,
        comments: (prev.comments ?? []).filter((c) => c.id !== id && c.parentId !== id),
        statuses: j.statuses ?? prev.statuses,
      }));
      if (pinId === id) setPinId(null);
      if (hoverId === id) setHoverId(null);
      if (replyToId === id) setReplyToId(null);
      setToast(j.removedReplies ? `已删除评论（含 ${j.removedReplies} 条回复）` : "已删除评论");
    } catch (e) {
      setToast("删除失败：" + e.message);
    }
  };

  const doExport = async () => {
    const repliesOf = (id) =>
      (repliesByParent[id] ?? []).map((r) => ({
        id: r.id,
        body: r.body,
        createdAt: r.createdAt ?? null,
      }));
    const items = [];
    for (const s of shots) {
      const entryComments = comments
        .filter((c) => c.entry === s.id && statuses[c.id] === "todo")
        .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
      const featureGroupMeta = (s) =>
        s.kind === "compare" ? { featureGroup: s.moduleGroup ?? s.featureGroup ?? null } : {};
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
      const entryNeeds = needs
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
    if (!items.length) {
      setToast("还没有标记「需要处理」的评论 —— 先点评论卡上的「标记需要处理」");
      return;
    }
    setExporting(true);
    try {
      const r = await fetch("/api/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ app: "nj-rw", ns, items }),
      });
      const j = await r.json();
      if (j?.ok) setExportResult(j);
      else setToast("导出失败：" + (j?.error ?? r.status));
    } catch (e) {
      setToast("导出失败：" + e.message);
    } finally {
      setExporting(false);
    }
  };

  /* ---------- 对照拖拽 ---------- */
  const pctFromEvent = (e) => {
    const el = stageRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const p = ((e.clientX - r.left) / r.width) * 100;
    setPct(Math.max(0, Math.min(100, Math.round(p))));
  };
  const onStageDown = (e) => {
    if (view !== "compare" || !shot?.hasMasked || !shot?.hasShot) return;
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    pctFromEvent(e);
  };
  const onStageMove = (e) => {
    if (!draggingRef.current) return;
    pctFromEvent(e);
  };
  const onStageUp = (e) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  /* ---------- 代码选行 ---------- */
  const pickLine = (line, shiftKey) => {
    setLineAnchor((prev) => {
      if (shiftKey && prev) {
        return { start: Math.min(prev.start, line), end: Math.max(prev.end, line) };
      }
      if (prev && prev.start === line && prev.end === line) return null;
      return { start: line, end: line };
    });
  };

  /* ---------- 针对某条具体评论的回复线程（一级） ---------- */
  const renderThread = (targetId, thread, placeholder) => {
    const open = replyToId === targetId;
    if (!thread.length && !open) return null;
    return (
      <div className="thread">
        {thread.map((r) => (
          <div key={r.id} className="reply">
            <span className="reply-avatar">我</span>
            <div className="reply-main">
              <div className="reply-meta">
                <b>我</b>
                <span>{fmtWhen(r.createdAt)}</span>
                <span className="reply-id">{r.id}</span>
              </div>
              <div className="reply-body">{r.body}</div>
            </div>
            <button
              className="reply-del"
              onClick={() => deleteUserComment(r.id)}
              title="删除这条回复"
            >
              删除
            </button>
          </div>
        ))}
        {open ? (
          <div className="reply-composer">
            <textarea
              className="reply-input"
              rows={2}
              autoFocus
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent?.isComposing) {
                  e.preventDefault();
                  postReply(targetId);
                }
              }}
              placeholder={placeholder}
            />
            <div className="reply-foot">
              <label className="checktodo" title="发表回复并同时把这条评论标记为需要处理">
                <input
                  type="checkbox"
                  checked={replyTodo}
                  onChange={(e) => setReplyTodo(e.target.checked)}
                />
                同时标记需要处理
              </label>
              <span className="grow" />
              <button
                className="reply-cancel"
                onClick={() => {
                  setReplyToId(null);
                  setReplyText("");
                  setReplyTodo(true);
                }}
              >
                取消
              </button>
              <button
                className="sendbtn tiny"
                disabled={postingReply || !replyText.trim()}
                onClick={() => postReply(targetId)}
              >
                {postingReply ? "发表中…" : "发表回复"}
              </button>
            </div>
            <div className="composer-hint">Enter 发表 · Shift+Enter 换行</div>
          </div>
        ) : null}
      </div>
    );
  };

  /* ---------- 卡片：AI 评审条目（编号 = 图上蓝框角标） ---------- */
  const renderAiCard = (n) => {
    const todo = statuses[n.id] === "todo";
    const k = KIND[n.kind] || { label: n.kind || "—", cls: "fix" };
    const rectInfo = !isCode && !isCompare ? shot?.report?.rects?.[n.id] : null;
    const stale = !!(
      !isCode &&
      !isCompare &&
      n._mtime &&
      data?.reportAt &&
      n._mtime > new Date(data.reportAt).getTime()
    );
    const isFocus = focusId === n.id;
    const ranges = isCode ? collectRanges(n.marks, n.lines) : [];
    const thread = repliesByParent[n.id] ?? [];
    return (
      <article
        key={n.id}
        id={`card-${n.id}`}
        className={`need ${isFocus ? "is-focus" : ""} ${todo ? "is-todo" : ""}`}
        onMouseEnter={() => setHoverId(n.id)}
        onMouseLeave={() => setHoverId((h) => (h === n.id ? null : h))}
      >
        <header className="need-head">
          <button
            className={`nbadge ${pinId === n.id ? "is-pinned" : ""}`}
            title={
              isCompare
                ? pinId === n.id
                  ? "取消固定高亮"
                  : "点击固定高亮这条评论"
                : isCode
                ? pinId === n.id
                  ? "取消固定高亮"
                  : "点击固定高亮（代码行橙色标出）"
                : pinId === n.id
                  ? "取消固定高亮"
                  : "点击固定高亮（图上橙色虚线框）"
            }
            onClick={() => setPinId((p) => (p === n.id ? null : n.id))}
          >
            {n.n}
          </button>
          <div className="need-headmain">
            <div className="need-title">{n.title}</div>
            <div className="chips">
              <span className="chip src-ai">AI 评审</span>
              <span className={`chip kind-${k.cls}`}>{k.label}</span>
              {n.priority ? <span className={`chip pri-${n.priority}`}>{PRIORITY[n.priority] ?? n.priority}</span> : null}
              {n.effort ? <span className="chip">{EFFORT[n.effort] ?? n.effort}</span> : null}
              {n.area ? <span className="chip">{n.area}</span> : null}
              <span className="chip id">{n.id}</span>
            </div>
          </div>
        </header>

        {n._error ? <p className="need-err">JSON 解析失败：{n._error}</p> : null}

        <dl className="need-body">
          <div>
            <dt>问题</dt>
            <dd>{n.problem}</dd>
          </div>
          {n.proposal ? (
            <div>
              <dt>建议</dt>
              <dd>{n.proposal}</dd>
            </div>
          ) : null}
          {n.why ? (
            <div className="why">
              <dt>为什么</dt>
              <dd>{n.why}</dd>
            </div>
          ) : null}
        </dl>

        <div className="marks">
          <div className="marks-head">
            {isCode ? (
              <>
                代码标注 <b>{ranges.length}</b> 处 ·{" "}
                {ranges.length ? (
                  <span>{ranges.map((r) => lineRangeText(r.start, r.end)).join(" / ")}</span>
                ) : (
                  <span className="warn">未绑定代码行（针对整段代码）</span>
                )}
              </>
            ) : isCompare ? (
              <>
                功能对比评论 <b>{(n.marks ?? []).length}</b> 处 ·{" "}
                <span>
                  {n.featureId
                    ? `针对 ${n.featureId} 功能点，无图上标注`
                    : isCompareModule
                      ? "针对当前功能模块，无图上标注"
                      : "针对整条功能对比，无图上标注"}
                </span>
              </>
            ) : (
              <>
                图上标注 <b>{n.marks?.length ?? 0}</b> 处 ·{" "}
                {rectInfo ? (
                  <span>
                    已映射 {rectInfo.rects.length} 个 DOM 矩形
                    {rectInfo.missed ? `（${rectInfo.missed} 处未命中）` : ""}
                  </span>
                ) : (
                  <span className="warn">report.json 里没有映射（需重拍）</span>
                )}
              </>
            )}
          </div>
          {(n.marks ?? []).length ? (
            <ul>
              {n.marks.map((m, i) => (
                <li key={i}>
                  <span className="mk-dot" />
                  <span className="mk-label">{m.label || `标注 ${i + 1}`}</span>
                  <code className="mk-sel">{markTarget(m)}</code>
                </li>
              ))}
            </ul>
          ) : null}
          {stale ? (
            <div className="stale">
              ⚠ 这条 JSON 改过，晚于蒙版截图（{hms(data.reportAt)}）—— 图上可能还是旧内容，重跑截图脚本即可
            </div>
          ) : null}
        </div>

        <footer className="need-foot">
          <div className="todo-row">
            <button
              className={`todobtn ${todo ? "on" : ""}`}
              onClick={() => toggleTodo(n.id)}
              title={todo ? "取消「需要处理」标记" : "标记这条评论需要处理（导出时带上）"}
            >
              {todo ? "✓ 需要处理" : "标记需要处理"}
            </button>
            <span className="vstate">{todo ? "已标记" : "未标记"}</span>
            <span className="grow" />
            <button
              className={`replybtn ${replyToId === n.id ? "on" : ""}`}
              onClick={() => toggleReply(n.id)}
              title="回复这条具体的评审评论"
            >
              回复{thread.length ? ` ${thread.length}` : ""}
            </button>
          </div>
        </footer>
        {renderThread(n.id, thread, "回复这条评审评论…")}
      </article>
    );
  };

  /* ---------- 卡片：用户直接评论 ---------- */
  const renderUserCard = (c) => {
    const todo = statuses[c.id] === "todo";
    const isFocus = focusId === c.id;
    const lineTxt = c.lines ? lineRangeText(c.lines[0], c.lines[1]) : null;
    const canPin = isCode;
    const thread = repliesByParent[c.id] ?? [];
    return (
      <article
        key={c.id}
        id={`card-${c.id}`}
        className={`need user-comment ${isFocus ? "is-focus" : ""} ${todo ? "is-todo" : ""}`}
        onMouseEnter={() => setHoverId(c.id)}
        onMouseLeave={() => setHoverId((h) => (h === c.id ? null : h))}
      >
        <header className="need-head">
          <button
            className={`nbadge ubadge ${pinId === c.id ? "is-pinned" : ""}`}
            title={canPin ? (pinId === c.id ? "取消固定高亮" : "点击固定高亮评论行") : "我发表的评论"}
            onClick={() => canPin && setPinId((p) => (p === c.id ? null : c.id))}
          >
            我
          </button>
          <div className="need-headmain">
            <div className="need-title">直接评论</div>
            <div className="chips">
              <span className="chip src-user">我的评论</span>
              {lineTxt ? <span className="chip line-chip">{lineTxt}</span> : isCode ? <span className="chip">整段代码</span> : isCompare ? <span className="chip">{c.featureId ? `${c.featureId} 功能点` : isCompareModule ? "整个模块" : "整条对比"}</span> : <span className="chip">针对该条目</span>}
              {c.createdAt ? <span className="chip">{fmtWhen(c.createdAt)}</span> : null}
              <span className="chip id">{c.id}</span>
            </div>
          </div>
        </header>
        <p className="user-body">{c.body}</p>
        <footer className="need-foot">
          <div className="todo-row">
            <button
              className={`todobtn ${todo ? "on" : ""}`}
              onClick={() => toggleTodo(c.id)}
              title={todo ? "取消「需要处理」标记" : "标记这条评论需要处理（导出时带上）"}
            >
              {todo ? "✓ 需要处理" : "标记需要处理"}
            </button>
            <span className="vstate">{todo ? "已标记" : "未标记"}</span>
            <span className="grow" />
            <button
              className={`replybtn ${replyToId === c.id ? "on" : ""}`}
              onClick={() => toggleReply(c.id)}
              title="回复这条评论"
            >
              回复{thread.length ? ` ${thread.length}` : ""}
            </button>
            <button className="vclear" onClick={() => deleteUserComment(c.id)} title="删除这条评论">
              删除
            </button>
          </div>
        </footer>
        {renderThread(c.id, thread, "回复这条评论…")}
      </article>
    );
  };

  const renderCard = (item) => (item.source === "user" ? renderUserCard(item) : renderAiCard(item));

  const otherHits = qByShot
    ? Object.entries(qByShot).filter(([k]) => k !== shot?.id)
    : [];

  const imgUrl = (kind, id) => `/${kind}/${encodeURIComponent(id)}?ns=${encodeURIComponent(ns)}`;

  const lbSrc =
    lbView === "orig" || !shot?.hasMasked
      ? shot?.hasShot
        ? imgUrl("shots", shot.id)
        : null
      : imgUrl("masked", shot.id);

  const codeLines = isCode ? (shot?.code ?? "").split("\n") : [];

  return (
    <div className="app">
      {/* ================= 顶栏 ================= */}
      <header className="top">
        <div className="brand">
          <span className="logo">nj</span>
          <div>
            <strong>nj-rw 评审台</strong>
            <small>v0.52 · 多轮次 · 图片 / 代码 / 功能对比 · 功能模块条目 / 按功能点评论</small>
          </div>
        </div>

        <label className="nswrap" title="切换评审轮次（data/<ns>/ 目录）">
          <span className="ns-label">轮次</span>
          <select
            className="ns-select"
            value={ns}
            onChange={(e) => switchNs(e.target.value)}
            disabled={switchingNs || !namespaces.length}
            aria-label="切换 namespace 轮次"
          >
            {namespaces.length ? (
              namespaces.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title ? `${n.id} · ${n.title}` : n.id}
                </option>
              ))
            ) : (
              <option value="">（暂无 namespace）</option>
            )}
          </select>
        </label>

        <div className="searchwrap">
          <input
            className="q"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索评论 / 编号 / 标题 / 代码行…"
          />
          {q ? (
            <button className="qclear" onClick={() => setQ("")} title="清空搜索">
              ×
            </button>
          ) : null}
        </div>
        <nav className="filters" aria-label="评论筛选">
          {[
            ["all", "全部", shotAll],
            ["open", "未标记", shotOpen],
            ["todo", "需要处理", shotTodo],
          ].map(([k, label, cnt]) => (
            <button
              key={k}
              className={`ftab ${filter === k ? "on" : ""} f-${k}`}
              onClick={() => setFilter(k)}
            >
              {label} <b>{cnt}</b>
            </button>
          ))}
        </nav>
        <div
          className="live"
          title={`每 2.5s 条件轮询（目录未变时 304）：${data?.storage?.dataDir ?? `<评审根目录>/data`}/${ns || "<ns>"}/`}
        >
          <span className="dot" /> 自动发现 · {syncAt ? hms(syncAt) : "--:--:--"}
        </div>
        <button className="export-btn" onClick={doExport} disabled={exporting}>
          {exporting ? "导出中…" : `导出需要处理（${todoTotal}）`}
        </button>
        <a className="settings-btn" href="/settings" title={`设置评审根目录（当前：${data?.storage?.root ?? "默认"}）`}>
          设置
        </a>
      </header>

      <div className="body">
        {/* ================= 左：条目列表 ================= */}
        <nav className="rail" aria-label="条目列表">
          <div className="rail-head">
            <span>条目</span>
            <span className="muted small">{shots.length} 项</span>
          </div>
          <div className="rail-list">
            {shots.map((s, i) => {
              const c = railCounts[s.id] || { total: 0, todo: 0 };
              const qm = qByShot ? qByShot[s.id] || 0 : null;
              const codeEntry = s.kind === "code";
              const compareEntry = s.kind === "compare";
              const compareModuleEntry = compareEntry && s.compareView === "module";
              const kindLabel = codeEntry
                ? "代码"
                : compareEntry
                  ? compareModuleEntry
                    ? "模块"
                    : "对比"
                  : "图";
              const subText = compareModuleEntry
                ? `功能模块 · ${s.featureTotal ?? s.compare?.features?.length ?? 0} 项功能`
                : s.area || s.id;
              return (
                <Fragment key={s.id}>
                  <button
                    className={`rail-item ${s.id === shot?.id ? "on" : ""}`}
                    onClick={() => selectShot(s.id)}
                  >
                    <span className="rail-idx">{pad2(i)}</span>
                    <span className="rail-main">
                      <span className="rail-title">{s.title}</span>
                      <span className="rail-sub">
                        <span className={`rail-kind ${codeEntry ? "code" : compareEntry ? "compare" : ""}`}>
                          {kindLabel}
                        </span>
                        {subText}
                      </span>
                    </span>
                    <span className="rail-meta">
                      <span className="rail-count">
                        {c.todo ? <em className="todo">需{c.todo} </em> : null}
                        {c.total} 条
                      </span>
                      {qm ? <span className="rail-hit">命中 {qm}</span> : null}
                      {!codeEntry && !compareEntry && !s.hasMasked ? <span className="rail-warn">无蒙版</span> : null}
                    </span>
                  </button>
                </Fragment>
              );
            })}
          </div>
          <div className="rail-foot">
            <div>
              需要处理：<b className="amber">{todoTotal}</b> · 未标记 <b>{allTotal - todoTotal}</b> · 共{" "}
              <b>{allTotal}</b> 条
            </div>
            <div className="muted small" style={{ marginTop: 2 }} title={data?.storage?.dataDir ?? ""}>
              自动发现 data/{ns || "…"}/ · 评论与标记已落盘
            </div>
            <div className="muted small storage-path" title={data?.storage?.root ?? ""}>
              根目录：{data?.storage?.root || "默认"}
            </div>
          </div>
        </nav>

        {/* ================= 中：评价材料 ================= */}
        <section className="center">
          {shot ? (
            <>
              <div className="shot-head">
                <div>
                  <div className="shot-area">
                    {shot.area || "未分类"}
                    <span className={`kind-pill ${isCode ? "code" : isCompare ? "compare" : ""}`}>
                      {isCode ? "代码" : isCompare ? (isCompareModule ? "功能模块" : "功能对比") : "截图"}
                    </span>
                  </div>
                  <h1 className="shot-title">{shot.title}</h1>
                  {shot.note ? <p className="shot-note">{shot.note}</p> : null}
                </div>
                {isCode ? (
                  <div className="code-headmeta">
                    <span className="chip id">{shot.file || "内联代码"}</span>
                    <span className="chip">{shot.language || "text"}</span>
                  </div>
                ) : isCompare ? (
                  <div className="code-headmeta">
                    {isCompareModule ? (
                      <>
                        <span className="chip">功能模块</span>
                        {shot.moduleIndex ? (
                          <span className="chip">
                            {shot.moduleIndex} / {shot.moduleTotal}
                          </span>
                        ) : null}
                        {shot.featureTotal ? <span className="chip">{shot.featureTotal} 项功能</span> : null}
                        {shot.compare?.repos?.length ? (
                          <span className="chip">{shot.compare.repos.length} 个参考仓库</span>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <span className="chip">左右功能清单</span>
                        {shot.featureTotal ? <span className="chip">{shot.featureTotal} 项功能</span> : null}
                        {shot.compare?.repos?.length ? (
                          <span className="chip">{shot.compare.repos.length} 个参考仓库</span>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="viewtabs" role="tablist" aria-label="视图">
                    <button
                      className={view === "mask" ? "on" : ""}
                      disabled={!shot.hasMasked}
                      onClick={() => setView("mask")}
                    >
                      DOM 蒙版
                    </button>
                    <button
                      className={view === "orig" ? "on" : ""}
                      disabled={!shot.hasShot}
                      onClick={() => setView("orig")}
                    >
                      原图
                    </button>
                    <button
                      className={view === "compare" ? "on" : ""}
                      disabled={!shot.hasMasked || !shot.hasShot}
                      onClick={() => setView("compare")}
                    >
                      对照
                    </button>
                  </div>
                )}
              </div>

              {isCode ? (
                <>
                  <div className="code-shell">
                    <div className="code-bar">
                      <span className="code-file">{shot.file || "（内联代码）"}</span>
                      <span className="chip">{shot.language || "text"}</span>
                      <span className="muted small">{shot.lineCount} 行</span>
                      <span className="grow" />
                      {lineAnchor ? (
                        <span className="anchor-chip">
                          评论行：{lineRangeText(lineAnchor.start, lineAnchor.end)}
                          <button onClick={() => setLineAnchor(null)} title="取消选行">
                            ×
                          </button>
                        </span>
                      ) : (
                        <span className="muted small">点击行号选行（Shift 扩展）；悬停右侧评论高亮对应行</span>
                      )}
                    </div>
                    {shot.codeError ? <div className="code-err">⚠ {shot.codeError}</div> : null}
                    <div className="code-view" role="region" aria-label="代码">
                      {codeLines.map((line, i) => {
                        const ln = i + 1;
                        const hit = focusRanges.some((r) => ln >= r.start && ln <= r.end);
                        const sel = !!lineAnchor && ln >= lineAnchor.start && ln <= lineAnchor.end;
                        return (
                          <div key={ln} data-line={ln} className={`code-line ${hit ? "is-hit" : ""} ${sel ? "is-sel" : ""}`}>
                            <button
                              type="button"
                              className="code-ln"
                              onClick={(e) => pickLine(ln, e.shiftKey)}
                              title="点击选中该行评论；Shift 点击扩展范围"
                              aria-pressed={sel}
                            >
                              {ln}
                            </button>
                            <code className="code-src">{line.length ? line : " "}</code>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="stage-bar">
                    <span className="stage-tip">
                      {focusRanges.length
                        ? `高亮 ${focusRanges.length} 处评论行（橙色）；右侧评论固定后保持高亮`
                        : "右侧悬停 / 固定评论 → 代码里橙色高亮对应行；点行号可选中行后直接写评论"}
                    </span>
                    <span className="grow" />
                    <span className="stage-stat">
                      {shot.lineCount} 行 · {shot.language || "text"}
                    </span>
                  </div>
                </>
              ) : isCompare ? (
                <CompareScene
                  key={shotKey}
                  shot={shot}
                  compare={shot.compare}
                  mode={compareMode}
                  repoId={compareRepoId}
                  onRepoChange={setCompareRepoId}
                  entries={compareFamily.modules}
                  onSelectEntry={selectShot}
                  commentTarget={compareFeatureTarget}
                  onCommentFeature={focusCommentOnFeature}
                  featureStats={featureCommentStats}
                />
              ) : (
                <>
                  <div className="stage-outer">
                    <div
                      className={`stage ${view === "compare" ? "is-compare" : ""}`}
                      ref={stageRef}
                      onPointerDown={onStageDown}
                      onPointerMove={onStageMove}
                      onPointerUp={onStageUp}
                      onPointerCancel={onStageUp}
                    >
                      {shot.hasShot && (view !== "mask" || !shot.hasMasked) ? (
                        <img
                          className="stage-img"
                          src={imgUrl("shots", shot.id)}
                          alt={shot.title}
                          width={shot.report?.imgW ?? vw}
                          height={shot.report?.imgH ?? vh}
                          draggable={false}
                        />
                      ) : null}
                      {shot.hasMasked && view !== "orig" ? (
                        <img
                          className="stage-img stage-img-top"
                          src={imgUrl("masked", shot.id)}
                          alt={`${shot.title}（DOM 蒙版）`}
                          width={shot.report?.imgW ?? vw}
                          height={shot.report?.imgH ?? vh}
                          draggable={false}
                          style={
                            view === "compare"
                              ? {
                                  clipPath: `inset(0 0 0 ${pct}%)`,
                                  WebkitClipPath: `inset(0 0 0 ${pct}%)`,
                                }
                              : undefined
                          }
                        />
                      ) : null}
                      {view === "compare" && shot.hasMasked ? (
                        <div className="wipe" style={{ left: `${pct}%` }}>
                          <span>⇆</span>
                        </div>
                      ) : null}
                      {!shot.hasShot && !shot.hasMasked ? (
                        <div className="stage-missing">还没有截图：data/{ns}/shots/{shot.id}.png</div>
                      ) : null}
                      <div className="overlay" style={overlayStyle}>
                        {focusRects.map((r, i) => (
                          <div
                            key={i}
                            className="hrect"
                            style={{
                              left: `${(r.x / vw) * 100}%`,
                              top: `${(r.y / vh) * 100}%`,
                              width: `${(r.w / vw) * 100}%`,
                              height: `${(r.h / vh) * 100}%`,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="stage-bar">
                    {view === "compare" ? (
                      <label className="wipe-range">
                        <span>原图</span>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={pct}
                          onChange={(e) => setPct(Number(e.target.value))}
                        />
                        <span>蒙版</span>
                        <span className="muted">（也可直接在图上左右拖）</span>
                      </label>
                    ) : (
                      <span className="stage-tip">
                        {view === "mask"
                          ? "蓝框 + 数字角标 = 浏览器注入的 DOM 蒙版：坐标由 DOM 现场测量，无手绘偏移"
                          : "原图（未注入蒙版）"}
                        {" · "}悬停 / 点击右侧评论卡片的序号 → 图上橙色虚线框出对应 DOM 矩形
                      </span>
                    )}
                    <span className="grow" />
                    {shot.report ? (
                      <span className="stage-stat">
                        {shot.report.boxes} 框 · {shot.report.missed} 未命中 · 视口 {vw}×{vh}
                      </span>
                    ) : null}
                    {!shot.hasMasked ? <span className="stage-stat warn">暂无蒙版图</span> : null}
                    <button
                      className="ghostbtn"
                      onClick={() => {
                        setLbView(view === "orig" ? "orig" : shot.hasMasked ? "mask" : "orig");
                        setLightbox(true);
                      }}
                    >
                      ⤢ 灯箱
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="empty">
              data/{ns}/shots.json 里还没有条目 —— 放一条图片或代码材料进去即可自动出现
            </div>
          )}
        </section>

        {/* ================= 右：评论 ================= */}
        <aside className="right">
          <div className="right-head">
            <strong>评论</strong>
            <span className="muted small">
              {shotAll} 条{shotReplyCount ? ` · 回复 ${shotReplyCount}` : ""} · 需要处理 {shotTodo} · 当前显示 {list.length}
            </span>
          </div>

          {isCompareModule ? (
            <div className="comment-target">
              <div className="ct-head">
                <span className="ct-label">评论对象</span>
                <span className="ct-hint">
                  {targetFeature
                    ? `当前：${targetFeature.id} ${targetFeature.name || ""}`
                    : `当前：整个「${shot?.moduleGroup || "功能模块"}」`}
                </span>
              </div>
              <div className="ct-tabs" role="tablist" aria-label="评论对象">
                <button
                  className={commentScopeFeature === "all" ? "on" : ""}
                  onClick={() => setCompareFeatureTarget("all")}
                >
                  整个模块
                </button>
                {(shot?.compare?.features ?? []).map((f) => {
                  const fid = String(f.id ?? "");
                  if (!fid) return null;
                  const st = featureCommentStats[fid];
                  return (
                    <button
                      key={fid}
                      title={`${fid} ${f.name || ""}`}
                      className={commentScopeFeature === fid ? "on" : ""}
                      onClick={() => setCompareFeatureTarget(fid)}
                    >
                      {fid}
                      {st?.total ? <em>{st.total}</em> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="composer">
            <textarea
              className="composer-input"
              ref={commentInputRef}
              rows={2}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent?.isComposing) {
                  e.preventDefault();
                  postComment();
                }
              }}
              placeholder={
                isCode
                  ? lineAnchor
                    ? `针对 ${lineRangeText(lineAnchor.start, lineAnchor.end)} 写评论…`
                    : "直接写评论…（可先在代码里点行号选行）"
                  : isCompare
                    ? isCompareModule
                      ? targetFeature
                        ? `直接写评论，针对 ${targetFeature.id} ${targetFeature.name || ""}…`
                        : `直接写评论，针对整个「${shot?.moduleGroup || "功能模块"}」…`
                      : "直接写评论，针对这条功能对比…"
                    : "直接写评论，针对这个条目…"
              }
            />
            <div className="composer-foot">
              <label className="checktodo" title="发表后同时把这条评论标记为「需要处理」">
                <input
                  type="checkbox"
                  checked={commentTodo}
                  onChange={(e) => setCommentTodo(e.target.checked)}
                />
                同时标记需要处理
              </label>
              {isCode && lineAnchor ? (
                <span className="anchor-tag">
                  {lineRangeText(lineAnchor.start, lineAnchor.end)}
                  <button onClick={() => setLineAnchor(null)} title="取消选行">
                    ×
                  </button>
                </span>
              ) : null}
              <span className="grow" />
              <button
                className="sendbtn"
                disabled={posting || !commentText.trim()}
                onClick={postComment}
              >
                {posting ? "发表中…" : "发表"}
              </button>
            </div>
            <div className="composer-hint">
              Enter 发表 · Shift+Enter 换行{isCode ? " · 点行号选评论行" : ""}
              {isCompareModule ? " · 点功能卡「评论」或上方功能点切换对象" : ""}
            </div>
          </div>

          <div className="right-list">
            {list.length ? (
              list.map(renderCard)
            ) : (
              <div className="empty small">
                {qq || filter !== "all" ? (
                  <>
                    当前条目没有符合筛选的评论。
                    {otherHits.length ? (
                      <div style={{ marginTop: 6 }}>
                        其他条目命中：
                        {otherHits.map(([k, c]) => (
                          <button key={k} className="linkbtn" onClick={() => selectShot(k)}>
                            {k}（{c}）
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : isCompareModule && targetFeature ? (
                  <>
                    功能点 <b>{targetFeature.id}</b> {targetFeature.name || ""} 还没有评论 —— 在上方直接写一条，会保存为 {targetFeature.id} 的独立评论。
                  </>
                ) : (
                  <>
                    这个条目还没有评论 —— 在上方直接写一条；或在 <code>data/{ns}/needs/</code> 放一个{" "}
                    <code>shot</code> 指向 <code>{shot?.id}</code> 的 JSON 自动出现
                  </>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* ================= 灯箱（图片条目） ================= */}
      {lightbox && shot && shot.kind === "image" ? (
        <div className="lb" onClick={() => setLightbox(false)}>
          <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
            <span className="lb-idx">
              {idx + 1}/{imageEntries.length}
            </span>
            <strong className="lb-title">{shot.title}</strong>
            <div className="viewtabs">
              <button
                className={lbView === "mask" ? "on" : ""}
                disabled={!shot.hasMasked}
                onClick={() => setLbView("mask")}
              >
                蒙版
              </button>
              <button
                className={lbView === "orig" ? "on" : ""}
                disabled={!shot.hasShot}
                onClick={() => setLbView("orig")}
              >
                原图
              </button>
            </div>
            <span className="grow" />
            <button
              className="lb-btn"
              disabled={!imageEntries.length}
              onClick={() =>
                selectShot(imageEntries[(idx - 1 + imageEntries.length) % imageEntries.length].id)
              }
            >
              ‹ 上一张
            </button>
            <button
              className="lb-btn"
              disabled={!imageEntries.length}
              onClick={() => selectShot(imageEntries[(idx + 1) % imageEntries.length].id)}
            >
              下一张 ›
            </button>
            <button className="lb-btn" onClick={() => setLightbox(false)}>
              关闭 Esc
            </button>
          </div>
          <div className="lb-body" onClick={(e) => e.stopPropagation()}>
            {lbSrc ? <img src={lbSrc} alt={shot.title} /> : <div className="stage-missing">没有图片</div>}
          </div>
        </div>
      ) : null}

      {/* ================= 导出结果弹窗 ================= */}
      {exportResult ? (
        <div className="modal" onClick={() => setExportResult(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>
                已导出 {exportResult.payload?.total ?? 0} 条「需要处理」
                {exportResult.ns ? ` · ${exportResult.ns}` : ""}
              </strong>
              <button className="x" onClick={() => setExportResult(null)}>
                ×
              </button>
            </div>
            <p className="modal-sub">
              已写入 <code>{exportResult.file}</code>（同时覆盖{" "}
              <code>out/{exportResult.ns}/selection-latest.json</code>），我这边可以直接读
            </p>
            <ol className="modal-list">
              {(exportResult.payload?.items ?? []).map((it) => (
                <li key={it.id}>
                  <b>{it.id}</b>
                  {it.source === "user" ? (
                    <>
                      {" "}· 直接评论
                      {it.lines ? `（${lineRangeText(it.lines[0], it.lines[1])}）` : ""}
                      <span className="muted">：{it.body}</span>
                    </>
                  ) : (
                    <> · {it.title}</>
                  )}
                  {it.replies?.length ? <span className="muted">（含 {it.replies.length} 条回复）</span> : null}
                </li>
              ))}
            </ol>
            <pre className="modal-json">{JSON.stringify(exportResult.payload, null, 2)}</pre>
            <div className="modal-foot">
              <button
                className="btn primary"
                onClick={() =>
                  downloadJson(
                    exportResult.payload,
                    setToast,
                    `nj-rw-${exportResult.ns || "review"}-selection.json`
                  )
                }
              >
                下载 JSON
              </button>
              <button className="btn" onClick={() => copyJson(exportResult.payload, setToast)}>
                复制 JSON
              </button>
              <span className="grow" />
              <button className="btn ghost" onClick={() => setExportResult(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  );
}