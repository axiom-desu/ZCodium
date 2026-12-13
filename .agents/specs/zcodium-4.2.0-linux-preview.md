# ZCodium Exp 4.2.0 Linux 预发行

## 范围和边界

- 以官方 4.2.0（`82a618d4`）为源码基线，只发布 Linux x64 的 AppImage 和 deb。桌面包内置上游 TypeScript Agent，不接入 Rust Preview，不恢复 3.18 的实现。
- 沿用 ZCodium Exp 安装身份：`dev.zcodium.app.exp`、Linux 进程和包名 `zcodium-exp`、Electron profile `ZCodium Exp`。保持桌面应用数据根 `{dataBaseDir}/.zcodium-exp` 和桌面 Agent 的会话存储边界；不自动导入、移动或合并其它产品的目录。此版本不保证旧 CLI 配置、插件、项目内配置或数据库降级兼容。
- 通过 GitHub 预发行提供手动下载安装和 SHA256；不发布更新 feed。关闭构建期自动更新和官方上报端点；关闭更新时，启动阶段的远端强制更新检查也跳过。

## 所有者与顺序

```text
electron-builder 产品身份 → 打包元数据 → Electron Main 选择 profile
Desktop 启动设置 → dataBaseDir + 共享目录名 → Main / Host 业务数据
Main 装配桌面 Host → 现有 Agent 环境字段 → 桌面 Agent 会话库与会话附件
构建时更新开关 → Main 的自动更新与强制更新入口
```

## 发布验收

1. 干净依赖下执行类型检查、Lint、架构检查及相关工程门禁；架构变更相对于本次上游基线判断，同时记录默认分叉基线结果。
2. 构建产物确认版本为 `4.2.0`、目标为 Linux x64，deb 包名为 `zcodium-exp`，两个制品均包含 TypeScript Agent，不含 Rust CLI。
3. 在隔离用户目录验证打包 App 启动。仅上传 AppImage、deb 与 SHA256 校验和，不上传 `latest*.yml` 或设置 GitHub latest。
4. ASAR 或 extraResources 的 sourcemap 清理只遍历包内真实文件；不跟随软链。验证自引用软链不会中止打包，外部目标不会被改写。

在提交源码后从仓库根目录执行（Node / pnpm 版本见 `mise.toml`）：

```sh
export HUSKY=0 ZCODE_ENV=production ZCODE_PREVIEW_IDENTITY=0
export ZCODE_AUTO_UPDATE=0 ZCODE_ARMS_RUM_ENDPOINT= ZCODE_TELEMETRY_REPORT_ENDPOINT=
export ZCODE_TARGET_OS=linux ZCODE_TARGET_ARCH=x64
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @zcode/desktop prepare:runtime-assets
pnpm --filter @zcode/desktop build:no-runtime-assets
pnpm --filter @zcode/desktop exec electron-builder --config electron-builder.config.js --linux AppImage deb --x64 --publish never
```
