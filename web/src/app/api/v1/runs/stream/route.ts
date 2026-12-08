import { proxySSE } from "@/lib/sse-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request) => proxySSE(req, "/api/v1/runs/stream");
