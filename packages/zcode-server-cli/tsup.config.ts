import { defineConfig } from "tsup";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// tsup 配置自身会被打包，构建工具需保留原始文件位置，不能被内联后重定位。
// 版本串唯一来源：与桌面 app、server、web 同源（scripts/rolling-app-version.mjs）。
// 最低兼容版本取同一个滚动串：裸基线 4.2.0 在 SemVer 里高于 4.2.0-<日期>.<提交数>，
// 拿基线做下限会把同一构建的 Source Server 判成不兼容。
const { appVersion: version } = (
  await import(
    pathToFileURL(resolve(import.meta.dirname, "../../scripts/rolling-app-version.mjs")).href
  )
).collectRollingAppVersion();
const minCompatibleVersion = version;

const { loadBuiltinProviderConfig } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/builtin-provider-config.mjs")).href
);

const { content: zcodeBuiltinProviderConfigJson } = await loadBuiltinProviderConfig();

export const SERVER_CLI_DEFINES = {
  __ZCODE_VERSION__: JSON.stringify(version),
  __ZCODE_MIN_COMPATIBLE_VERSION__: JSON.stringify(minCompatibleVersion),
  __ZCODE_BUILTIN_PROVIDER_CONFIG_JSON__: JSON.stringify(zcodeBuiltinProviderConfigJson),
};

export default defineConfig({
  entry: {
    "server-cli": "src/main.ts",
    "server-core": "src/server-core/entry.ts",
  },
  outDir: "dist",
  format: ["esm"],
  platform: "node",
  // node:sqlite 只有带前缀的内置入口；tsup 去掉 node: 会错误加载第三方 sqlite 包。
  removeNodeProtocol: false,
  target: "node22",
  sourcemap: true,
  splitting: false,
  banner: {
    js: 'import { fileURLToPath as __zcodeFileURLToPath } from "node:url"; import { dirname as __zcodeDirname } from "node:path"; const __filename = __zcodeFileURLToPath(import.meta.url); const __dirname = __zcodeDirname(__filename);',
  },
  noExternal: ["@zcode/shared", "@zcode/rpc", "@zcode/services"],
  define: SERVER_CLI_DEFINES,
  external: [
    "node-pty",
    "@napi-rs/keyring",
    "ssh2",
    "yaml",
    // Bug 原因：services 的日志归档仍间接使用 yazl；内嵌到 ESM 后 require("fs") 会在启动时崩溃。
    // 保留外置依赖，由 staging 收集生产依赖闭包，再交给 Node 按 CJS 加载。
    "yazl",
    // Bug 原因：飞书 SDK 内联进 ESM 后，其 CJS 依赖（qs → object-inspect 等）require Node 内置模块，
    // 首次长连接即抛 Dynamic require；esbuild 懒初始化只执行一次，之后重试拿到半初始化模块，
    // 远端机器人显示 "Lark.EventDispatcher is not a constructor"。与 Desktop Host 一样保持外置，
    // 由 Node 加载 CJS 实现，staging 按产物裸导入从 workspace 收集同源 SDK。
    "@larksuiteoapi/node-sdk",
    "node-forge",
    "undici",
    "axios",
    "form-data",
    "combined-stream",
    "proxy-from-env",
    "follow-redirects",
    "@lydell/node-pty-darwin-arm64",
    "@lydell/node-pty-darwin-x64",
    "@lydell/node-pty-linux-arm64",
    "@lydell/node-pty-linux-x64",
  ],
});
