"use client";

import { useMemo, useState } from "react";

const STATUS_ALIASES = {
  done: "done",
  yes: "done",
  full: "done",
  implemented: "done",
  supported: "done",
  partial: "partial",
  part: "partial",
  limited: "partial",
  none: "none",
  no: "none",
  missing: "none",
  absent: "none",
  na: "na",
  "n/a": "na",
  unknown: "unknown",
  unseen: "unknown",
};

const STATUS_META = {
  done: { label: "已实现", cls: "done" },
  partial: { label: "部分实现", cls: "partial" },
  none: { label: "未实现", cls: "none" },
  na: { label: "不适用", cls: "na" },
  unknown: { label: "未见说明", cls: "unknown" },
};

const EMPTY_STATUS = { key: "unknown", label: "未见说明", cls: "unknown" };

function normStatus(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return EMPTY_STATUS;
  const mapped = STATUS_ALIASES[text.toLowerCase()];
  if (mapped) return { key: mapped, ...STATUS_META[mapped] };
  // 兼容自定义状态文本：保留原文，样式按“未见说明”处理
  return { key: "unknown", label: text, cls: "unknown" };
}

function evidenceList(cell) {
  const ev = cell?.evidence ?? cell?.source;
  if (Array.isArray(ev)) return ev.filter(Boolean).map(String);
  return ev ? [String(ev)] : [];
}

function isCellObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v) && ("status" in v || "detail" in v);
}

function deriveRepos(compare, features) {
  const declared = Array.isArray(compare?.repos)
    ? compare.repos.filter((r) => r && typeof r === "object" && (r.id || r.name))
    : [];
  if (declared.length) {
    return declared.map((r, i) => ({
      ...r,
      id: String(r.id ?? r.name ?? `repo-${i + 1}`),
      name: String(r.name ?? r.id ?? `参考 ${i + 1}`),
    }));
  }

  const first = features.find((f) => f && f.right);
  if (!first) return [];
  if (Array.isArray(first.right)) {
    return first.right
      .filter((x) => x && typeof x === "object")
      .map((x, i) => {
        const id = String(x.repo ?? x.id ?? x.name ?? `repo-${i + 1}`);
        return { id, name: String(x.name ?? x.repo ?? x.id ?? id) };
      });
  }
  if (isCellObject(first.right)) {
    return [{ id: "__single__", name: String(compare?.right?.name ?? "参考实现") }];
  }
  if (typeof first.right === "object") {
    return Object.keys(first.right).map((k) => ({ id: k, name: k }));
  }
  return [];
}

function rightCell(feature, repo) {
  const right = feature?.right;
  if (!right) return null;
  if (Array.isArray(right)) {
    return (
      right.find(
        (x) =>
          x &&
          (String(x.repo ?? x.id ?? x.name ?? "") === repo.id ||
            String(x.name ?? "") === repo.name)
      ) ?? null
    );
  }
  if (isCellObject(right)) return right;
  if (typeof right === "object") {
    return right[repo.id] ?? right[repo.name] ?? null;
  }
  return null;
}

function countStatuses(features, getCell) {
  const counts = { total: 0, done: 0, partial: 0, none: 0, na: 0, unknown: 0 };
  for (const f of features) {
    const key = normStatus(getCell(f)?.status).key;
    counts.total += 1;
    if (key in counts) counts[key] += 1;
  }
  return counts;
}

function StatusBadge({ status }) {
  const s = normStatus(status);
  return <span className={`cmp-status st-${s.cls}`}>{s.label}</span>;
}

function Evidence({ cell }) {
  const list = evidenceList(cell);
  if (!list.length) return null;
  return (
    <div className="cmp-ev-row">
      {list.map((e, i) => (
        <code key={i} className="cmp-ev">
          {e}
        </code>
      ))}
    </div>
  );
}

export default function CompareScene({
  shot,
  compare,
  mode = "single",
  repoId,
  onRepoChange,
  entries = [],
  onSelectEntry,
  commentTarget = "all",
  onCommentFeature,
  featureStats = {},
}) {
  const [localRepoId, setLocalRepoId] = useState("all");
  const [group, setGroup] = useState("all");
  const [diffOnly, setDiffOnly] = useState(false);

  const features = useMemo(
    () => (Array.isArray(compare?.features) ? compare.features.filter(Boolean) : []),
    [compare]
  );
  const repos = useMemo(() => deriveRepos(compare, features), [compare, features]);
  const groups = useMemo(() => {
    const seen = [];
    for (const f of features) {
      const g = String(f.group ?? "未分组");
      if (!seen.includes(g)) seen.push(g);
    }
    return seen;
  }, [features]);

  const moduleMode = mode === "module";
  const controlledRepo = typeof onRepoChange === "function";
  const chosenRepoId = controlledRepo ? repoId : localRepoId;
  const setRepoId = (id) => {
    if (controlledRepo) onRepoChange(id);
    else setLocalRepoId(id);
  };
  const activeRepo = repos.find((r) => r.id === chosenRepoId) ?? null;
  const effectiveRepoId = activeRepo?.id ?? "all";
  const selectedRepo = activeRepo;

  if (!compare) {
    return (
      <div className="cmp-empty">
        <strong>没有可用的功能对比数据</strong>
        <p>{shot?.compareError || "请检查 compare 数据文件或 shots.json 里的 kind/file。"}</p>
      </div>
    );
  }

  if (!features.length) {
    return (
      <div className="cmp-empty">
        <strong>功能对比数据为空</strong>
        <p>{shot?.compareError || "compare.features 里至少需要一条功能项。"}</p>
      </div>
    );
  }

  const left = compare.left ?? {};
  const right = compare.right ?? {};
  const leftName = String(left.name ?? "左侧");
  const rightName = String(right.name ?? "参考仓库");

  const compareKey = (f, r) => normStatus(f?.left?.status).key !== normStatus(rightCell(f, r)?.status).key;
  const isDiff = (f) =>
    !!f && (selectedRepo ? compareKey(f, selectedRepo) : repos.some((r) => compareKey(f, r)));

  const leftCounts = countStatuses(features, (f) => f.left);
  const repoCounts = Object.fromEntries(
    repos.map((r) => [r.id, countStatuses(features, (f) => rightCell(f, r))])
  );
  const activeCounts = selectedRepo ? repoCounts[selectedRepo.id] : null;
  const pct = (c, key) => (c && c.total ? Math.round((c[key] / c.total) * 100) : 0);
  const insights = Array.isArray(compare.insights) ? compare.insights.filter(Boolean) : [];

  const visible = features.filter((f) => {
    const g = String(f.group ?? "未分组");
    if (!moduleMode && group !== "all" && g !== group) return false;
    if (diffOnly && !isDiff(f)) return false;
    return true;
  });
  const visibleGroups = moduleMode
    ? []
    : groups.filter((g) => visible.some((f) => String(f.group ?? "未分组") === g));

  const renderFeatureCard = (f, key) => {
    const lcell = f.left ?? {};
    const scell = selectedRepo ? rightCell(f, selectedRepo) : null;
    const fid = String(f.id ?? "");
    const isTarget = moduleMode && String(commentTarget) === fid && !!fid;
    const stat = featureStats[fid] || { total: 0, todo: 0 };
    return (
      <article key={key ?? f.id ?? f.name} className={`cmp-feature ${isTarget ? "is-comment-target" : ""}`}>
        <header className="cmp-feature-head">
          {f.id ? <span className="cmp-fid">{f.id}</span> : null}
          <h3>{f.name ?? "未命名功能"}</h3>
          {f.question ? <span className="cmp-question">{f.question}</span> : null}
          <span className="grow" />
          {isDiff(f) ? <span className="cmp-difftag">有差异</span> : null}
          {moduleMode && typeof onCommentFeature === "function" && f.id ? (
            <button
              className={`cmp-commentbtn ${isTarget ? "on" : ""}`}
              onClick={() => onCommentFeature(fid)}
              title={`针对 ${f.id} ${f.name ?? ""} 写评论`}
            >
              评论{stat.total ? ` ${stat.total}` : ""}
              {stat.todo ? ` · 需${stat.todo}` : ""}
            </button>
          ) : null}
        </header>

        <div className="cmp-pair">
          <div className="cmp-side left">
            <div className="cmp-side-head">
              <span className="cmp-side-name">{leftName}</span>
              <StatusBadge status={lcell.status} />
            </div>
            <p className="cmp-detail">{lcell.detail || "—"}</p>
            <Evidence cell={lcell} />
          </div>

          <div className="cmp-side right">
            <div className="cmp-side-head">
              <span className="cmp-side-name">{selectedRepo ? selectedRepo.name : rightName}</span>
              {selectedRepo ? (
                <StatusBadge status={scell?.status} />
              ) : (
                <span className="muted small">点击仓库名可单独对照</span>
              )}
            </div>

            {selectedRepo ? (
              <>
                <p className="cmp-detail">{scell?.detail || "该仓库未提供此项说明。"}</p>
                <Evidence cell={scell} />
              </>
            ) : (
              <div className="cmp-repo-list">
                {repos.map((r) => {
                  const cell = rightCell(f, r);
                  return (
                    <div key={r.id} className="cmp-repo-row">
                      <button
                        className="cmp-repo-name"
                        onClick={() => setRepoId(r.id)}
                        title={`只看 ${r.name} 与 ${leftName} 的左右对比`}
                      >
                        {r.name}
                      </button>
                      <StatusBadge status={cell?.status} />
                      <span className="cmp-repo-detail">{cell?.detail || "—"}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {f.takeaway ? (
          <div className="cmp-takeaway">
            <span>可借鉴</span>
            <p>{f.takeaway}</p>
          </div>
        ) : null}
      </article>
    );
  };

  const moduleEntries = entries.filter((e) => e && e.compareView === "module");

  return (
    <div className="cmp">
      {moduleMode && moduleEntries.length > 0 ? (
        <div className="cmp-modtabs" role="tablist" aria-label="功能模块条目">
          {moduleEntries.map((e) => {
            const count = Number.isFinite(e.featureTotal)
              ? e.featureTotal
              : e.compare?.features?.length ?? 0;
            const on = e.id === shot?.id;
            return (
              <button
                key={e.id}
                role="tab"
                aria-selected={on}
                className={on ? "on" : ""}
                onClick={() => !on && onSelectEntry?.(e.id)}
                title={`切换到功能模块条目：${e.moduleGroup || e.title}`}
              >
                {e.moduleGroup || e.title}
                <b>{count}</b>
              </button>
            );
          })}
        </div>
      ) : null}

      {shot?.compareFile ? (
        <div className="cmp-filebar">
          <code>{shot.compareFile}</code>
          <span className="muted small">
            {moduleMode
              ? `模块：${shot.moduleGroup || shot.title} · ${features.length} 项功能 · ${repos.length} 个参考实现`
              : `${features.length} 项功能 · ${groups.length} 个分组 · ${repos.length} 个参考实现`}
          </span>
        </div>
      ) : null}

      {insights.length && moduleMode ? (
        <details className="cmp-insights cmp-insights-fold">
          <summary>调研结论摘要（全局 {insights.length} 条）</summary>
          <ul>
            {insights.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </details>
      ) : null}

      {insights.length && !moduleMode ? (
        <section className="cmp-insights" aria-label="调研结论">
          <div className="cmp-insights-title">调研结论摘要</div>
          <ul>
            {insights.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="cmp-summary">
        <div className="cmp-sum-card left">
          <div className="cmp-sum-head">
            <b>{leftName}</b>
            <span className="muted small">{left.subtitle || ""}</span>
          </div>
          <div className="cmp-sum-counts">
            <span className="cmp-count c-done">已实现 {leftCounts.done}</span>
            <span className="cmp-count c-partial">部分 {leftCounts.partial}</span>
            <span className="cmp-count c-none">未实现 {leftCounts.none}</span>
            {leftCounts.unknown ? <span className="cmp-count c-unknown">未见说明 {leftCounts.unknown}</span> : null}
          </div>
          {Array.isArray(left.meta) && left.meta.length ? (
            <div className="cmp-sum-meta">
              {left.meta.map((m, i) => (
                <span key={i} className="chip">{m}</span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="cmp-sum-card right">
          <div className="cmp-sum-head">
            <b>{selectedRepo ? selectedRepo.name : rightName}</b>
            <span className="muted small">
              {selectedRepo ? selectedRepo.tag || selectedRepo.subtitle || "" : right.subtitle || ""}
            </span>
          </div>
          {selectedRepo ? (
            <>
              <div className="cmp-sum-counts">
                <span className="cmp-count c-done">已实现 {activeCounts.done}</span>
                <span className="cmp-count c-partial">部分 {activeCounts.partial}</span>
                <span className="cmp-count c-none">未实现 {activeCounts.none}</span>
                {activeCounts.unknown ? (
                  <span className="cmp-count c-unknown">未见说明 {activeCounts.unknown}</span>
                ) : null}
              </div>
              <div className="cmp-bar" title={`已实现 ${pct(activeCounts, "done")}%`}>
                <i style={{ width: `${pct(activeCounts, "done")}%` }} />
              </div>
            </>
          ) : (
            <div className="cmp-repo-summary">
              {repos.map((r) => {
                const c = repoCounts[r.id];
                return (
                  <button
                    key={r.id}
                    className="cmp-repo-sumitem"
                    onClick={() => setRepoId(r.id)}
                    title={`只看 ${r.name} 与 ${leftName} 的左右对比`}
                  >
                    <span className="cmp-repo-sumname">{r.name}</span>
                    <span className="cmp-bar"><i style={{ width: `${pct(c, "done")}%` }} /></span>
                    <span className="cmp-repo-sumval">{c.done}/{c.total}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="cmp-toolbar">
        <div className="cmp-toolgroup">
          <span className="cmp-toollabel">右侧参考</span>
          <div className="cmp-tabs" role="tablist" aria-label="选择参考仓库">
            <button
              className={effectiveRepoId === "all" ? "on" : ""}
              onClick={() => setRepoId("all")}
            >
              全部参考
            </button>
            {repos.map((r) => (
              <button
                key={r.id}
                className={effectiveRepoId === r.id ? "on" : ""}
                onClick={() => setRepoId(r.id)}
              >
                {r.name}
              </button>
            ))}
          </div>
        </div>

        {!moduleMode ? (
          <div className="cmp-toolgroup">
            <span className="cmp-toollabel">功能分组</span>
            <div className="cmp-tabs small">
              <button className={group === "all" ? "on" : ""} onClick={() => setGroup("all")}>
                全部 {features.length}
              </button>
              {groups.map((g) => (
                <button key={g} className={group === g ? "on" : ""} onClick={() => setGroup(g)}>
                  {g} {features.filter((f) => String(f.group ?? "未分组") === g).length}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <label className="cmp-diffcheck" title="只保留左侧与右侧状态不一致的功能项">
          <input
            type="checkbox"
            checked={diffOnly}
            onChange={(e) => setDiffOnly(e.target.checked)}
          />
          只看状态有差异
        </label>
      </div>

      {!visible.length ? (
        <div className="cmp-empty small">
          {diffOnly ? "当前筛选下没有状态差异项，可取消「只看状态有差异」。" : "当前模块下没有功能项。"}
        </div>
      ) : moduleMode ? (
        <div className="cmp-list">
          {visible.map((f, fi) => renderFeatureCard(f, f.id ?? `feature-${fi}`))}
        </div>
      ) : (
        <div className="cmp-list">
          {visibleGroups.map((g) => {
            const items = visible.filter((f) => String(f.group ?? "未分组") === g);
            return (
              <section key={g} className="cmp-group">
                <div className="cmp-group-head">
                  <span>{g}</span>
                  <span className="muted small">{items.length} 项</span>
                </div>
                {items.map((f, fi) => renderFeatureCard(f, `${g}-${fi}`))}
              </section>
            );
          })}
        </div>
      )}

      <div className="cmp-footnote">
        {moduleMode
          ? `当前条目是独立功能模块「${shot?.moduleGroup || shot?.title || ""}」；点击功能卡上的「评论」可按功能点（如 F11）分别发表评论，评论与「需要处理」标记只落在这个功能点上。`
          : "状态由 compare 数据文件驱动（"}
        {!moduleMode ? (
          <>
            <code>data/&lt;ns&gt;/compare/*.json</code>）；左侧为本工程，右侧为参考仓库。
          </>
        ) : null}
      </div>
    </div>
  );
}