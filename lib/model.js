/** 一些跨服务端/前端共用的数据归一化小工具（纯函数）。 */

export function idNum(id) {
  const m = String(id ?? "").match(/(\d+)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** 把 {start,end} / [start,end] / 单行号 统一成 [start, end]（1-based）。 */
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
    start = Number(input);
    end = start;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0) return null;
  if (end < start) [start, end] = [end, start];
  return [Math.max(1, Math.round(start)), Math.max(1, Math.round(end))];
}

/** 一条标注：图片是 sel/text，代码是 line/lines。统一补出 lines 数组。 */
export function normalizeMark(m) {
  if (!m || typeof m !== "object") return { label: "" };
  const out = { ...m };
  const lines = normalizeLines(
    m.lines ?? m.line ?? (m.startLine != null ? { start: m.startLine, end: m.endLine ?? m.startLine } : null)
  );
  if (lines) out.lines = lines;
  return out;
}

/** 从 marks / 顶层 lines 里抽出所有行范围（用于代码高亮）。 */
export function collectRanges(marks, extraLines) {
  const ranges = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    if (m?.lines) ranges.push({ start: m.lines[0], end: m.lines[1], label: m.label ?? "" });
    else if (m?.line != null) {
      const lines = normalizeLines(m.line);
      if (lines) ranges.push({ start: lines[0], end: lines[1], label: m.label ?? "" });
    }
  }
  if (!ranges.length && extraLines) {
    const lines = normalizeLines(extraLines);
    if (lines) ranges.push({ start: lines[0], end: lines[1], label: "" });
  }
  return ranges;
}