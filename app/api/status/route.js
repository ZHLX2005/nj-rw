import { isSafeNs } from "@/lib/paths";
import { setTodo } from "@/lib/store";

// 切换「需要处理」标记：落盘到 data/<ns>/state.json，任何浏览器刷新都在。
export async function POST(req) {
  const body = await req.json().catch(() => null);
  if (
    !body ||
    !isSafeNs(body.ns) ||
    typeof body.id !== "string" ||
    !body.id.trim() ||
    typeof body.todo !== "boolean"
  ) {
    return Response.json({ ok: false, error: "参数需要 { ns, id, todo }" }, { status: 400 });
  }
  try {
    const statuses = await setTodo(body.ns, body.id, body.todo);
    return Response.json({ ok: true, statuses });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message ?? err) }, { status: 400 });
  }
}