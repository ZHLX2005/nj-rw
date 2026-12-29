import { join } from "node:path";
import { getDataDir, isSafeNs } from "@/lib/paths";
import { readFileRuntime } from "@/lib/runtime-fs";

// 原图：data/<ns>/shots/<name>.png（截图已裁到视口内容区 1600×1000）
export async function GET(req, { params }) {
  const { name } = await params;
  const ns = new URL(req.url).searchParams.get("ns");
  if (!/^[a-zA-Z0-9_-]+$/.test(name ?? "") || !isSafeNs(ns)) {
    return new Response("bad name or ns", { status: 400 });
  }
  try {
    const buf = await readFileRuntime(join(getDataDir(), ns, "shots", `${name}.png`));
    return new Response(buf, {
      headers: { "content-type": "image/png", "cache-control": "no-store" },
    });
  } catch {
    return new Response("not found", { status: 404 });
  }
}