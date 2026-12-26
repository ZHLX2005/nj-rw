import { loadReviewData } from "@/lib/data";

// 每次请求都重新扫 data/<ns>/：新文件放进目录，页面轮询后立刻能读到。
export const dynamic = "force-dynamic";

export async function GET(req) {
  const ns = new URL(req.url).searchParams.get("ns") || undefined;
  const data = await loadReviewData(ns);
  return Response.json(data, { headers: { "cache-control": "no-store" } });
}