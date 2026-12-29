import { loadReviewDataState } from "@/lib/data";

// 每次请求扫描目录快照：未变化时返回 304（ETag），变化才重读并返回完整 JSON。
export const dynamic = "force-dynamic";

export async function GET(req) {
  const ns = new URL(req.url).searchParams.get("ns") || undefined;
  const ifNoneMatch = req.headers.get("if-none-match");
  const state = await loadReviewDataState(ns, { etag: ifNoneMatch });
  const headers = {
    "cache-control": "no-store",
    etag: state.etag,
    "x-nj-rw-cache": state.cacheHit ? "hit" : "miss",
  };
  if (state.notModified) return new Response(null, { status: 304, headers });
  return Response.json(state.data, { headers });
}