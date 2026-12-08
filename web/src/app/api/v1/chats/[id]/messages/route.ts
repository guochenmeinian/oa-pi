import { proxySSE } from "@/lib/sse-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{32}$/.test(id)) return Response.json({ detail: "chat not found" }, { status: 404 });
  return proxySSE(req, `/api/v1/chats/${id}/messages`);
}
