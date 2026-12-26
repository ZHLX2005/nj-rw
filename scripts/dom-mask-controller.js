/*!
 * nj-rw 评审台 · DOM 蒙版控制器（dom-mask-controller.js）
 * ---------------------------------------------------------
 * 用途：在「被评审的真实页面」里，按 DOM 选择器直接给目标元素盖一层高亮蒙版 + 序号角标，
 *      然后由浏览器截图 —— 这样标注位置永远跟着 DOM 走，不靠人手量坐标，不会漂。
 *
 * 用法（inject 到页面后）：
 *   window.__rwMask.apply([
 *     { id: "N06", n: 1, items: [ { sel: ".target-list" }, { text: "保存", contains: true } ] },
 *     ...
 *   ]);
 *   await page.screenshot({ path: "..." });
 *   window.__rwMask.clear();
 *
 * target 描述符（items 里的每一项，优先级 sel > text）：
 *   sel       CSS 选择器（在 scope 内取第 nth 个）
 *   nth       取第几个匹配，默认 0；也支持负索引 -1 = 最后一个
 *   all       true = 命中所有匹配（每命中一个画一个框）
 *   text      文本匹配：默认「包含」，按元素面积从小到大挑（最贴近文字的那个）
 *   exact     true = 文本必须完全相等（trim 后）
 *   scope     CSS 选择器，把 sel / text 的搜索限定在这个祖先里
 *   closest   text 命中后，再向上找最近的匹配该选择器的祖先（想框整行而不是几个字时用）
 *   dx, dy, dw, dh   对最终矩形做像素微调（左/上/宽/高）
 *   pad       四周统一外扩（px）
 *
 * 可选参数 opts：
 *   { color: "#2563eb", fill: "rgba(37,99,235,.14)", badgeSize: 22, maxBoxes: 40 }
 *
 * 说明：
 *   - 蒙版层是 position:fixed 覆盖在整个视口上的 #__rwmask_root__，z-index 最高，pointer-events:none。
 *   - 所有 rect 用 getBoundingClientRect() 取得，视口坐标系（CSS px），与截图一一对应。
 *   - 越出视口的部分会被裁进视口；完全在视口外的目标记入 report.missed。
 */
(() => {
  const VERSION = "1.1.0";
  // 不设「同版本直接 return」：每次注入都覆盖旧实例，避免页面里残留上一版解析逻辑。

  const ROOT_ID = "__rwmask_root__";
  const DEF = { color: "#2563eb", fill: "rgba(37,99,235,.08)", badgeSize: 20, maxBoxes: 60 };

  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

  function ensureRoot(z) {
    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement("div");
      root.id = ROOT_ID;
      document.body.appendChild(root);
    }
    root.style.cssText = [
      "position:fixed",
      "left:0",
      "top:0",
      "width:100vw",
      "height:100vh",
      "margin:0",
      "padding:0",
      "border:0",
      "background:transparent",
      "pointer-events:none",
      "z-index:" + (z || 2147483000),
      "contain:layout style",
    ].join(";");
    return root;
  }

  function areaOf(el) {
    const r = el.getBoundingClientRect();
    return r.width * r.height;
  }

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };

  /** 按描述符找到目标元素列表（可能 0 个、1 个或多个）。 */
  function resolve(spec) {
    const scope = spec.scope ? document.querySelector(spec.scope) : document;
    if (!scope) return [];
    let nodes = [];
    if (spec.sel) {
      nodes = Array.from(scope.querySelectorAll(spec.sel)).filter(isVisible);
    } else if (spec.text != null) {
      const needle = norm(spec.text);
      const all = Array.from(scope.querySelectorAll("*"));
      const hit = all.filter((el) => {
        if (el.closest("#" + ROOT_ID)) return false;
        if (!isVisible(el)) return false;
        const t = norm(el.innerText != null ? el.innerText : el.textContent);
        if (!t) return false;
        if (spec.exact) return t === needle;
        return t.includes(needle);
      });
      // 最贴近文字的元素：面积最小者优先；面积一样取 DOM 更深者
      hit.sort((a, b) => areaOf(a) - areaOf(b));
      if (spec.all) {
        // 同一段文字会同时命中祖先链上的多层元素：只保留最内层的那些
        const kept = [];
        for (const el of hit) {
          if (!kept.some((k) => el !== k && el.contains(k))) kept.push(el);
        }
        return kept.slice(0, 80);
      }
      nodes = hit;
    }
    if (spec.all) return nodes.filter(isVisible);
    if (!nodes.length) return [];
    let idx = spec.nth == null ? 0 : spec.nth;
    if (idx < 0) idx = nodes.length + idx;
    let el = nodes[idx] || null;
    if (el && spec.closest) el = el.closest(spec.closest) || el;
    if (el && (el.getBoundingClientRect().width <= 0 || el.getBoundingClientRect().height <= 0)) return [];
    return el ? [el] : [];
  }

  function describe(el) {
    const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    const head = el.tagName.toLowerCase() + (cls ? "." + cls : "");
    const txt = norm(el.innerText != null ? el.innerText : el.textContent).slice(0, 44);
    return head + (txt ? " | " + txt : "");
  }

  let currentMarks = [];

  function clear() {
    const root = document.getElementById(ROOT_ID);
    if (root) root.innerHTML = "";
    currentMarks = [];
    return true;
  }

  function apply(marks, opts) {
    const cfg = Object.assign({}, DEF, opts || {});
    const root = ensureRoot();
    root.innerHTML = "";
    const report = { count: 0, boxes: 0, missed: [], items: [] };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const list = Array.isArray(marks) ? marks : [];
    currentMarks = list;

    for (const mark of list) {
      const items = mark.items || mark.targets || [];
      const n = mark.n != null ? mark.n : mark.id;
      const entry = { id: mark.id, n, label: mark.label || mark.title || "", rects: [], missed: 0 };
      for (const spec of items) {
        const els = resolve(spec);
        if (!els.length) {
          entry.missed += 1;
          report.missed.push({ id: mark.id, n, spec: {
            sel: spec.sel, text: spec.text, nth: spec.nth, scope: spec.scope, closest: spec.closest, all: spec.all,
          }});
          continue;
        }
        for (const el of els) {
          const r0 = el.getBoundingClientRect();
          const dx = Number(spec.dx || 0);
          const dy = Number(spec.dy || 0);
          const pad = Number(spec.pad || 0);
          let x = r0.left + dx - pad;
          let y = r0.top + dy - pad;
          let w = r0.width + Number(spec.dw || 0) + pad * 2;
          let h = r0.height + Number(spec.dh || 0) + pad * 2;
          // 裁进视口
          const x2 = Math.min(vw, x + w);
          const y2 = Math.min(vh, y + h);
          x = Math.max(0, x);
          y = Math.max(0, y);
          w = x2 - x;
          h = y2 - y;
          const rectInfo = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), el: describe(el) };
          if (w < 4 || h < 4) {
            entry.missed += 1;
            report.missed.push({ id: mark.id, n, spec: { sel: spec.sel, text: spec.text }, reason: "offscreen" });
            continue;
          }
          entry.rects.push(rectInfo);

          // —— 画框 ——
          const bigArea = w * h > 220000;
          const fillCss = bigArea ? "rgba(37,99,235,.045)" : cfg.fill;
          const box = document.createElement("div");
          box.setAttribute("data-rwmask", "box");
          box.setAttribute("data-rwmask-n", String(n));
          box.style.cssText = [
            "position:fixed",
            "left:" + x + "px",
            "top:" + y + "px",
            "width:" + w + "px",
            "height:" + Math.max(h + 3, 12) + "px",
            "box-sizing:border-box",
            "border:1.5px solid " + cfg.color,
            "background:" + fillCss,
            "border-radius:3px",
            "box-shadow:0 0 0 1px rgba(255,255,255,.5), 0 1px 6px rgba(37,99,235,.14)",
            "pointer-events:none",
          ].join(";");

          // —— 序号角标 ——
          const badge = document.createElement("span");
          badge.setAttribute("data-rwmask", "badge");
          badge.textContent = String(n);
          const bs = cfg.badgeSize;
          // 默认挂在框左上角外沿；框太靠上（没地方）就挂到框右侧外沿，避免压住内容
          const topOut = y - bs - 2 >= 0;
          let bx, by;
          if (topOut) {
            bx = x - 2 >= 0 ? x - 2 : x + 2;
            by = y - bs - 2;
          } else {
            by = Math.max(0, Math.min(y, vh - bs));
            bx = x + w + bs + 6 <= vw ? x + w + 4 : Math.max(0, x + 2);
          }
          badge.style.cssText = [
            "position:fixed",
            "left:" + bx + "px",
            "top:" + by + "px",
            "min-width:" + bs + "px",
            "height:" + bs + "px",
            "padding:0 5px",
            "box-sizing:border-box",
            "display:inline-flex",
            "align-items:center",
            "justify-content:center",
            "border-radius:" + bs + "px",
            "background:" + cfg.color,
            "color:#fff",
            "font:700 11px/1 -apple-system,'Segoe UI','Microsoft YaHei',sans-serif",
            "letter-spacing:.2px",
            "box-shadow:0 1px 4px rgba(0,0,0,.28)",
            "border:1.5px solid #fff",
            "pointer-events:none",
            "white-space:nowrap",
          ].join(";");

          root.appendChild(box);
          root.appendChild(badge);
          report.boxes += 1;
          if (report.boxes >= cfg.maxBoxes) break;
        }
      }
      report.items.push(entry);
      report.count += 1;
    }
    return report;
  }

  window.__rwMask = { version: VERSION, apply, clear, resolve, describe, get marks() { return currentMarks; } };
})();