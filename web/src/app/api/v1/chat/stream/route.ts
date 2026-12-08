/**
 * 流式问答的代理。next.config 里的 rewrites 代理在后端中途断开（重启、崩溃）时不会关闭浏览器这头的连接，
 * 界面会一直转圈；这里自己转发：后端断开就补一条 error 事件再结束，浏览器取消（点"停止"）也会断开后端请求。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:8000";

export async function POST(req: Request): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  const auth = req.headers.get("authorization");
  if (auth) headers.Authorization = auth;

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/api/v1/chat/stream`, {
      method: "POST", headers, body: await req.text(), signal: req.signal,
    });
  } catch {
    return Response.json({ detail: "后端不可用" }, { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    return new Response(upstream.body, { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") || "application/json" } });
  }

  const reader = upstream.body.getReader();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch {
        if (!req.signal.aborted) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: "连接中断，请重试" })}\n\n`));
        }
        controller.close();
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
