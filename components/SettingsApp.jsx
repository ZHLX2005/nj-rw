"use client";

import { useState } from "react";

const SOURCE_LABEL = {
  default: "默认目录",
  settings: "自定义目录（已保存到 settings.json）",
  env: "环境变量 NJ_RW_HOME 覆盖",
};

function rootSummary(status) {
  if (!status) return "—";
  if (!status.exists) return "不存在（保存时会自动创建）";
  return `存在 · ${status.writable ? "可写" : "不可写"} · 发现 ${status.namespaces?.length ?? 0} 个轮次`;
}

export default function SettingsApp({ initial }) {
  const [info, setInfo] = useState(initial ?? {});
  const [input, setInput] = useState(initial?.customRoot || "");
  const [probe, setProbe] = useState(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const readJson = async (res) => {
    let j = null;
    try {
      j = await res.json();
    } catch {
      j = null;
    }
    if (!res.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
    return j;
  };

  const run = async (kind, fn) => {
    setBusy(kind);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setBusy("");
    }
  };

  const check = () =>
    run("check", async () => {
      const res = await fetch(`/api/settings?path=${encodeURIComponent(input)}`, { cache: "no-store" });
      const j = await readJson(res);
      setInfo(j);
      setProbe(j.probe ?? null);
      if (j.probe?.ok) setMessage(j.probe.willCreate ? "校验通过：目录尚不存在，保存时会自动创建" : "校验通过：目录存在且可写");
      else setError(j.probe?.error || "校验未通过");
    });

  const save = () =>
    run("save", async () => {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reviewRoot: input }),
      });
      const j = await readJson(res);
      setInfo(j);
      setInput(j.customRoot || "");
      setProbe(null);
      setMessage(`已保存并生效：${j.effectiveRoot}（无需重启服务，返回评审台即可看到该目录下的轮次）`);
    });

  const reset = () =>
    run("reset", async () => {
      if (!window.confirm("恢复为默认评审根目录？已有数据目录不会被删除或移动。")) return;
      const res = await fetch("/api/settings", { method: "DELETE" });
      const j = await readJson(res);
      setInfo(j);
      setInput(j.customRoot || "");
      setProbe(null);
      setMessage(`已恢复默认目录：${j.effectiveRoot}`);
    });

  const useRecent = (p) => {
    setInput(p);
    setProbe(null);
    setError("");
    setMessage("");
  };

  const currentLabel = SOURCE_LABEL[info.source] ?? info.source ?? "";
  const probeData = probe;
  const preview = probeData?.path || input.trim();
  const status = info.rootStatus;

  return (
    <div className="settings-page">
      <header className="settings-top">
        <div className="brand">
          <span className="logo">nj</span>
          <div>
            <strong>nj-rw 评审台 · 设置</strong>
            <small>指定评审识别的自动生成目录，与启动命令所在目录解耦</small>
          </div>
        </div>
        <span className="grow" />
        <a className="settings-link" href="/">
          返回评审台
        </a>
      </header>

      <main className="settings-main">
        <section className="settings-card">
          <h2>当前生效目录</h2>
          <dl className="settings-kv">
            <dt>来源</dt>
            <dd>
              <span className={`settings-badge src-${info.source || "default"}`}>{currentLabel}</span>
              {info.envOverride ? (
                <span className="settings-hint">
                  当前进程设置了 NJ_RW_HOME，优先级高于本页保存的目录；去掉该环境变量后页面设置生效。
                </span>
              ) : null}
            </dd>
            <dt>评审根目录</dt>
            <dd className="mono">{info.effectiveRoot || "—"}</dd>
            <dt>自动发现 / 存储 data</dt>
            <dd className="mono">{info.dataDir || "—"}</dd>
            <dt>导出 out</dt>
            <dd className="mono">{info.outDir || "—"}</dd>
            <dt>设置文件</dt>
            <dd className="mono">{info.configFile || "—"}</dd>
            <dt>默认根目录</dt>
            <dd className="mono">{info.defaultRoot || "—"}</dd>
            <dt>目录状态</dt>
            <dd>
              {rootSummary(status)}
              {status?.namespaces?.length ? (
                <span className="settings-ns">
                  轮次：{status.namespaces.join("、")}
                </span>
              ) : null}
            </dd>
          </dl>
        </section>

        <section className="settings-card">
          <h2>修改评审根目录</h2>
          <p className="settings-note">
            评审台只在该根目录下自动发现和生成 <code>data/&lt;轮次&gt;/</code>（截图、代码、功能对比、need、评论、标记）与{" "}
            <code>out/&lt;轮次&gt;/</code>（导出结果）。路径必须是绝对路径；目录不存在时会自动创建。修改后立即生效，不需要重启服务。
          </p>
          <div className="settings-form">
            <label htmlFor="review-root">评审根目录</label>
            <div className="settings-inputrow">
              <input
                id="review-root"
                className="settings-input"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setProbe(null);
                }}
                placeholder="例如 D:\reviews\my-project"
                spellCheck={false}
                autoComplete="off"
              />
              <button className="btn" onClick={check} disabled={!!busy || !input.trim()}>
                {busy === "check" ? "校验中…" : "校验"}
              </button>
              <button className="btn primary" onClick={save} disabled={!!busy || !input.trim()}>
                {busy === "save" ? "保存中…" : "保存并应用"}
              </button>
              <button className="btn" onClick={reset} disabled={!!busy || !info.customRoot}>
                {busy === "reset" ? "恢复中…" : "恢复默认"}
              </button>
            </div>
          </div>

          {probeData ? (
            <div className={`settings-result ${probeData.ok ? "okbox" : "errbox"}`}>
              <strong>{probeData.ok ? "校验通过" : "校验未通过"}</strong>
              <div className="mono">{probeData.path || preview}</div>
              <div>
                {probeData.willCreate
                  ? "目录尚不存在：保存时会自动创建 data/ 与 out/"
                  : `目录存在 · ${probeData.writable ? "可写" : "不可写"} · 发现 ${probeData.namespaces?.length ?? 0} 个轮次`}
              </div>
              {probeData.error ? <div className="settings-err">{probeData.error}</div> : null}
            </div>
          ) : null}

          {error ? <div className="settings-err settings-msg">{error}</div> : null}
          {message ? <div className="settings-ok settings-msg">{message}</div> : null}

          {Array.isArray(info.recentRoots) && info.recentRoots.length ? (
            <div className="settings-recent">
              <span className="muted small">最近使用：</span>
              {info.recentRoots.map((p) => (
                <button key={p} className="recent-chip" onClick={() => useRecent(p)} title={p}>
                  {p}
                </button>
              ))}
            </div>
          ) : null}
        </section>

        <section className="settings-card">
          <h2>目录优先级</h2>
          <ol className="settings-priority">
            <li>
              <code>NJ_RW_HOME</code> 环境变量：显式覆盖 / 测试隔离，优先级最高。
            </li>
            <li>
              本页保存的 <code>reviewRoot</code>（写入 <code>{info.configFile || "~/.nj-rw/settings.json"}</code>）。
            </li>
            <li>
              默认目录：仓库内运行 = <code>{info.defaultRoot || "仓库根目录"}</code>；通过 npm 安装运行 ={" "}
              <code>~/.nj-rw</code>。
            </li>
          </ol>
          <p className="settings-note">
            因此 <code>nj-rw serve</code> / <code>nj-rw web</code> 从任意终端目录启动，识别到的都是这里生效的评审根目录；CLI 的{" "}
            <code>nj-rw where</code> 也会显示同一目录。
          </p>
        </section>
      </main>
    </div>
  );
}