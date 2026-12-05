// 远程协助 Phase B——把 @rrweb/record 的 UMD 构建(全局 rrwebRecord)拷进
// public/vendor,供镜像页注入 <script src="/vendor/rrweb-record.min.js">
// (同源 iframe 内动态加载,版本随 package.json 走,构建产物不提交)。
// 缺依赖时只告警不失败:build 保持绿,页面 Tab 按降级纪律显式提示
// 「录制组件加载失败」而非构建炸掉。
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

// @rrweb/record 的 exports 只放行 "." 主入口;UMD 构建不走 exports,按包根
// 物理定位(不同版本文件名有差,逐候选探测)。
const umdCandidates = [
  "dist/record.umd.min.cjs", // 2.x 现行 UMD 压缩构建(全局 rrwebRecord)
  "dist/rrweb-record.min.js", // 旧版 UMD 文件名
];

let sourcePath = null;
try {
  const mainEntry = require.resolve("@rrweb/record"); // …/@rrweb/record/dist/record.cjs
  const packageRoot = path.resolve(path.dirname(mainEntry), ".."); // …/@rrweb/record
  for (const candidate of umdCandidates) {
    const joined = path.join(packageRoot, candidate);
    if (existsSync(joined)) {
      sourcePath = joined;
      break;
    }
  }
} catch {
  // 包未安装:走下方统一告警。
}

if (!sourcePath) {
  console.warn(
    "[copy-rrweb-record] @rrweb/record 未安装或缺 UMD 构建(dist/record.umd.min.cjs)," +
      "跳过拷贝;页面 Tab 将按降级路径提示录制组件不可用。",
  );
  process.exit(0);
}

const targetDir = path.join(frontendRoot, "public", "vendor");
const targetPath = path.join(targetDir, "rrweb-record.min.js");

await mkdir(targetDir, { recursive: true });
await copyFile(sourcePath, targetPath);
console.log(`[copy-rrweb-record] ${path.relative(frontendRoot, sourcePath)} -> ${path.relative(frontendRoot, targetPath)}`);
