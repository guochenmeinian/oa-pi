/**
 * 流式接口的代理。next.config 的 rewrites 在后端中途断开时不会关闭浏览器这头的连接，界面会一直转圈；
 * 这里自己转发：后端断开就补一条 error 事件再结束。BACKEND_URL 在运行期读取。
 */
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:8000";

export async function proxySSE(req: Request, path: string): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: await req.text(), signal: req.signal,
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
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: "连接中断" })}\n\ndata: [DONE]\n\n`));
        }
        controller.close();
      }
    },
    cancel() { reader.cancel().catch(() => undefined); },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
