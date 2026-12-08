/** @type {import('next').NextConfig} */
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:8000";

const nextConfig = {
  output: "standalone",
  // gzip 会把 SSE 攒到结束才发：事件全部挤在最后一下子出来
  compress: false,
  experimental: {
    proxyTimeout: 60000,
  },
  // fallback：app/api 下的流式代理（含动态路由 [id]）先匹配，其余再转给后端
  async rewrites() {
    return {
      fallback: [
        { source: "/api/:path*", destination: `${BACKEND_URL}/api/:path*` },
        { source: "/health", destination: `${BACKEND_URL}/health` },
      ],
    };
  },
};

export default nextConfig;
