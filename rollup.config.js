import typescript from "@rollup/plugin-typescript";
import { defineConfig } from "rollup";
import del from "rollup-plugin-delete";
import { dts } from "rollup-plugin-dts";

// 外部化：把第三方依赖排除出去，交给 Node 运行时解析
const external = (id) => {
  const normalized = id.replaceAll("\\", "/");
  // 内部源码：永远不要 external
  if (
    id.startsWith(".") ||
    id.startsWith("/") ||
    id.startsWith("\0") ||
    normalized.startsWith("src/") ||
    normalized.includes("/src/")
  ) {
    return false;
  }
  return true;
};

const tsPlugin = typescript({
  tsconfig: "./tsconfig.json",
  declaration: false,
  noEmitOnError: true,
  compilerOptions: {
    resolveJsonModule: true
  }
});

export default defineConfig([
  // CLI：ESM 输出（用于兼容 ESM-only 依赖）
  {
    input: "src/cli.ts",
    output: {
      file: "dist/cli.js",
      format: "es",
      banner: "#!/usr/bin/env node",
    },
    external,
    plugins: [del({ targets: "dist" }), tsPlugin],
  },
  // 主入口：ESM 输出
  {
    input: "src/sdk.ts",
    output: {
      file: "dist/sdk.js",
      format: "es",
    },
    external,
    plugins: [tsPlugin],
  },
  // 监视器开发工具包
  {
    input: "src/web-sdk.ts",
    output: {
      file: "dist/web-sdk.js",
      format: "es",
    },
    external,
    plugins: [tsPlugin],
  },
  // 声明文件
  {
    input: "src/sdk.ts",
    output: { file: "dist/sdk.d.ts", format: "es" },
    plugins: [dts()],
  },
]);
