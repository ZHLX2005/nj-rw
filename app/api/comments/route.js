import { isSafeNs } from "@/lib/paths";
import { addComment, deleteComment } from "@/lib/store";

// 直接评论：POST 新增（可同时标记需要处理），DELETE 删除自己的评论。
export async function POST(req) {
  const body = await req.json().catch(() => null);
  if (!body || !isSafeNs(body.ns)) {
    return Response.json({ ok: false, error: "缺少合法 ns" }, { status: 400 });
  }
  try {
    const { comment, statuses } = await addComment(body.ns, {
      entry: body.entry,
      featureId: body.featureId,
      body: body.body,
      lines: body.lines,
      parentId: body.parentId,
      todo: !!body.todo,
    });
    return Response.json({ ok: true, comment, statuses });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}

export async function DELETE(req) {
  const sp = new URL(req.url).searchParams;
  const ns = sp.get("ns");
  const id = sp.get("id");
  if (!isSafeNs(ns) || !id) {
    return Response.json({ ok: false, error: "缺少 ns 或 id" }, { status: 400 });
  }
  try {
    const { remaining, statuses, removedReplies } = await deleteComment(ns, id);
    return Response.json({ ok: true, remaining, statuses, removedReplies });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}