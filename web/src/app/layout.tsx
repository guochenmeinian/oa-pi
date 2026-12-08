import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "oa-gym-pi",
  description: "在 EnterpriseOps-Gym 企业环境里跑 Agent、看轨迹、判分",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
