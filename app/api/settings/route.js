import { getSettingsInfo, resetReviewRoot, saveReviewRoot } from "@/lib/settings";

export const dynamic = "force-dynamic";

// 查看/校验当前评审根目录设置（只读）。
export async function GET(req) {
  const sp = new URL(req.url).searchParams;
  const probe = sp.get("path");
  try {
    const info = await getSettingsInfo({ probe: probe !== null ? probe : undefined });
    return Response.json({ ok: true, ...info }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}

// 保存自定义评审根目录：目录不存在会创建，并自动生成 data/、out/。
export async function PUT(req) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.reviewRoot !== "string") {
    return Response.json({ ok: false, error: "参数需要 { reviewRoot: \"绝对路径\" }" }, { status: 400 });
  }
  try {
    const info = await saveReviewRoot(body.reviewRoot);
    return Response.json({ ok: true, ...info });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}

// 恢复默认目录（清除 settings.json 中的 reviewRoot，保留最近目录记录）。
export async function DELETE() {
  try {
    const info = await resetReviewRoot();
    return Response.json({ ok: true, ...info });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}