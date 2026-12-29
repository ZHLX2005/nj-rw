import { join } from "node:path";
import { getOutDir, isSafeNs } from "@/lib/paths";
import { mkdirRuntime, writeFileRuntime } from "@/lib/runtime-fs";

// 导出当前命名空间里「需要处理」的条目：落盘到 out/<ns>/，同时回给浏览器下载。
export async function POST(req) {
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.items)) {
    return Response.json({ ok: false, error: "items 必须是数组" }, { status: 400 });
  }
  const ns = body.ns;
  if (!isSafeNs(ns)) {
    return Response.json({ ok: false, error: "缺少合法 ns" }, { status: 400 });
  }
  const dir = join(getOutDir(), ns);
  await mkdirRuntime(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const payload = {
    exportedAt: new Date().toISOString(),
    app: body.app ?? "nj-rw",
    ns,
    total: body.items.length,
    items: body.items,
  };
  const text = JSON.stringify(payload, null, 2);
  const file = `out/${ns}/selection-${stamp}.json`;
  await writeFileRuntime(join(dir, `selection-${stamp}.json`), text, "utf8");
  await writeFileRuntime(join(dir, "selection-latest.json"), text, "utf8");
  return Response.json({ ok: true, ns, file, payload });
}