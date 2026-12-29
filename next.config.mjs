/*************************************************************
 * nj-rw 评审台 · Next.js 应用配置
 * - 数据目录 data/needs/*.json、data/shots.json、data/shots/*.png 都是"自动发现"的：
 *   新增一个需求 JSON 就多一张卡片，新增一张截图就能被引用，不用改代码。
 * - 同时兼容「仓库内直接运行」与「npm 全局安装后在 node_modules 内运行」：
 *   transpilePackages 让 SWC 处理包内 JSX；显式 alias 让 @/ 不依赖 jsconfig 的自动发现。
 *************************************************************/
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["nj-rw"],
  // 显式限定文件追踪根，避免 Next 在生产构建时向上/向用户目录做 glob（可能扫到无权访问的 socket）
  outputFileTracingRoot: root,
  webpack(config) {
    config.resolve.alias = { ...config.resolve.alias, "@": root };
    return config;
  },
  experimental: { optimizePackageImports: [] },
};

export default nextConfig;