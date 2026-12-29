import * as fs from "node:fs";
import * as fsp from "node:fs/promises";

/**
 * 运行时用户数据的文件操作（settings.json、用户指定的评审根目录、data/ 下的轮次材料）。
 *
 * 为什么绕一层：Next.js 构建期的文件追踪器（@vercel/nft）会对源码里的 fs 调用做静态
 * 资产扫描；这些路径来自用户配置（可能展开到用户主目录或任意绝对路径），静态追踪会把
 * 主目录当成资产目录去 glob（如 C:\Users\<name>/**\/*），既慢又可能因无权访问的 socket
 * 直接让 `next build` 失败。这里通过 Reflect 间接调用，避开静态模式匹配：
 * 评审数据是运行时自动发现的内容，不应被打进构建产物追踪清单。
 */
function call(mod, name, args) {
  return Reflect.apply(Reflect.get(mod, name), mod, args);
}

export const readFileSyncRuntime = (...args) => call(fs, "readFileSync", args);
export const statSyncRuntime = (...args) => call(fs, "statSync", args);

export const readdirRuntime = (...args) => call(fsp, "readdir", args);
export const readFileRuntime = (...args) => call(fsp, "readFile", args);
export const statRuntime = (...args) => call(fsp, "stat", args);
export const writeFileRuntime = (...args) => call(fsp, "writeFile", args);
export const mkdirRuntime = (...args) => call(fsp, "mkdir", args);
export const accessRuntime = (...args) => call(fsp, "access", args);
export const rmRuntime = (...args) => call(fsp, "rm", args);
