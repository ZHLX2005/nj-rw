import "./globals.css";

export const metadata = {
  title: "nj-rw 评审台",
  description: "Next.js Review 评审台：多轮次，左侧条目，中间评价材料（截图 / 关键代码 / 功能对比），右侧评论与「需要处理」标记",
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}