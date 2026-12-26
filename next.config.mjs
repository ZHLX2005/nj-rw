/*************************************************************
 * nj-rw 评审台 · Next.js 应用配置
 * - 数据目录 data/needs/*.json、data/shots.json、data/shots/*.png 都是"自动发现"的：
 *   新增一个需求 JSON 就多一张卡片，新增一张截图就能被引用，不用改代码。
 *************************************************************/
const nextConfig = {
  reactStrictMode: true,
  experimental: { optimizePackageImports: [] },
};

export default nextConfig;
