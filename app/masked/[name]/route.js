import { join } from "node:path";
import { getDataDir, isSafeNs } from "@/lib/paths";
import { readFileRuntime } from "@/lib/runtime-fs";

// 带 DOM 蒙版的截图：data/<ns>/masked/<name>.png（同上，已裁到 1600×1000 内容区）
export async function GET(req, { params }) {
  const { name } = await params;
  const ns = new URL(req.url).searchParams.get("ns");
  if (!/^[a-zA-Z0-9_-]+$/.test(name ?? "") || !isSafeNs(ns)) {
    return new Response("bad name or ns", { status: 400 });
  }
  try {
    const buf = await readFileRuntime(join(getDataDir(), ns, "masked", `${name}.png`));
    return new Response(buf, {
      headers: { "content-type": "image/png", "cache-control": "no-store" },
    });
  } catch {
    return new Response("not found", { status: 404 });
  }
}