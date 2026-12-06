import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "oa-pi · 企业员工助手",
  description: "面向员工的制度问答与个人数据查询助手",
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
