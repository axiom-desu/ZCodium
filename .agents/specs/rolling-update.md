# ZCodium Exp 滚动版本（4.2.0 线）

> 2026-12-13 从 `backup/main-before-upstream-4.2.0` 的同名 spec 移植，并按上游 4.2.0 线改写：
> 去掉 Rust Preview 身份、多平台矩阵、release-it 与自动更新条目；新增 Source Server 兼容性下限的约束。

## 背景与问题

上游 ZCode 用发版制版本号：根 `package.json` 的 `version`、按版本分段的更新说明、围绕 semver
的自动更新。对本仓库这些机制没有消费者：没有下游依赖版本号，没有用户以版本号标识构建，数据
迁移认的是 schema 而非产品版本。版本号只剩“semver 合法字符串”这一类型约束。

结论：采纳 Arch 式滚动版本——**用户面不存在版本号概念，内部只保留一个无人维护、构建期自动
派生的单调构建标识**。

## 产品规则

### 版本方案

完整版本串为 `<上游基线>-<YYYYMMDD>.<commitCount>`，例：`4.2.0-20261213.447`。

- **上游基线**：根 `package.json` 的 `version`（当前 `4.2.0`），仅在同步上游发布时修改，**只升不降**。
  semver 先比基线再比 prerelease 段，回退基线会让新构建被判旧。
- **日期段**：commit 的 committer date（UTC），`YYYYMMDD`。
- **commitCount**：`git rev-list --count HEAD`。本地可复现、全局单调、不依赖 CI 编号。
- 单调性全部由破折号后的 prerelease 段承担。**禁止把日期或序号放进 `+` build metadata**：
  semver 优先级比较忽略 build metadata。
- 上游基线是纯字符串，不参与任何比较运算。

### 版本串是 commit 的纯函数

日期段取 committer date 而非构建时刻：同一 commit 在任意时间、任意 CI job 派生出的版本串必须一致。
四处依赖这一点：

1. electron-builder 的 `extraMetadata.version` 决定安装包文件名，`collect` 按版本串匹配产物；
2. `publish` 用当前检出重新派生版本串，校验 tag 与产物名；
3. 桌面、server、web、Server CLI 各自注入的 `__ZCODE_VERSION__` 互相做相等比较（远端部署的
   `remote server version mismatch`、Source Server 握手）；
4. About 的构建日期读 `build-meta.json` 的 `buildTime`，与版本串里的日期无关（前者是构建时刻）。

### Source Server 兼容性下限

`packages/shared/src/source-server/compatibility.ts` 的判定是“较旧一方的 `productVersion` 不低于
较新一方的 `minCompatibleVersion`”。裸基线 `4.2.0` 在 SemVer 里**高于** `4.2.0-20261213.447`，
如果下限仍取基线，同一构建的桌面与远端服务端会被判成不兼容。

- 所有 `__ZCODE_MIN_COMPATIBLE_VERSION__` 注入点都取同一个滚动串。这与上游默认语义一致：
  根 `package.json` 没有 `zcodeCompatibility` 时，下限本来就是自身版本。
- 结果：同一构建互相兼容；不同构建互判不兼容并提示升级远端。每次发行版本串都不同，
  所以桌面升级后连到旧远端会重新部署服务端——这正是滚动版本要的（裸版本下服务端代码变了
  也检测不到）。
- 针对历史功能版本的门禁不受此约束：`SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION = "3.17.0"`
  与 `4.2.0-…` 的 core 不同，比较结果正确。

### 比较禁令

- 任何模块不得把内部版本串与**同 core** 的裸 `x.y.z` 做大小比较：带 prerelease 的构建永远判“更旧”。
- 自动更新在本线构建期关闭（`ZCODE_AUTO_UPDATE=0`），`autoUpdater.ts` 里的 semver coerce 不参与判定。
- 已知后果：2026-12-10 发布的 `v4.2.0` 预发布包不符合本规范，其版本串高于之后所有滚动包，
  包管理器不会把滚动包当成它的升级。装过该包的机器必须先卸载再装滚动包。

### 浅克隆禁令

`actions/checkout` 默认 `depth=1`，浅克隆里 `rev-list --count HEAD` 不是全史序号，同一天的不同
commit 会派生出相同版本串。CI 全部 checkout 必须 `fetch-depth: 0`；`check-version` 在 GitHub Actions
里遇到浅克隆直接失败。非 git 检出（源码 tar 包）回退 `ZCODE_COMMIT_COUNT` 或 `0`。

### 用户可见面

- 任何界面不展示内部版本串，也不展示“版本号”概念。桌面端唯一的版本展示点是 About 窗口。
- 需要向用户传达构建信息时，展示从构建期注入的展示字段派生的人类形式：
  - 官方发布构建（CI 产出）：`2026-12-13 · 构建 #N`（英文 `Build`）。`N` 是 Desktop CI 工作流的
    run number，只增不减。
  - 用户自建构建（本地 / fork 构建）：`2026-12-13 · 91b1c59d`。短 commit id 可直接定位源码。
- About 窗口标题与版权行使用运行时应用名（`ZCodium Exp`），不硬编码上游产品名。
- 导出的诊断信息（`exportLogs.ts` 用 `formatAboutDetail`）以 `Build:` 行取代 `Version:` 行，
  保留 `Commit` 与 `Build Time` 供定位构建。
- 展示字符串与内部标识符是两个东西：前者可以随时改，后者不可。

### 发行

- release tag 必须**恰好**等于 `v<collectRollingAppVersion().appVersion>`，与被打标 commit 的实时
  派生值一致。手改数字、补 `-1` 后缀、打在别的 commit 上都会被 `check-version` 与 `publish` 拒绝。
- 流程：推送 `v*` tag → Checks 与 Package (linux x64) 都通过 → `publish` 创建 Draft release
  （标记 prerelease）并上传 AppImage、deb 与 `SHA256SUMS`。
- **只发 prerelease，永不发布正式 release**（2026-12-13 用户决策）。滚动包含 prerelease 段，
  发布后也不会被当成 Latest；`publish` 创建后回读标记，不是 prerelease 就让工作流失败。
- CI 只产出草稿，不直接公开。是否公开由维护者在 GitHub 上决定。
- `publish` 拒绝覆盖已公开的 release、拒绝目录里出现预期之外的文件、拒绝校验和与文件不符。
- 不在本线范围：代码签名、macOS / Windows、rpm、arm64、更新源。

## 所有者与接口

### 版本派生（唯一入口）

`scripts/rolling-app-version.mjs`（仓库根，中立位置）：

- `collectRollingAppVersion()` 返回 `{ appVersion, upstreamBaseline }`；`formatRollingAppVersion`
  是纯拼装函数，单调性不变量由 `scripts/rolling-app-version.test.ts` 钉住。
- 不存在第二条版本来源：任何构建配置再读根 `package.json` 的 `version` 当产品版本都是缺陷。

### 注入点

| 位置                                          | 读取方式                     | 用途                                                                                    |
| --------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| `packages/desktop/scripts/build-metadata.mjs` | `collectRollingAppVersion()` | `build-meta.json` → tsup / vite define、electron-builder `extraMetadata.version`、About |
| `packages/server/tsup.config.ts`              | `collectRollingAppVersion()` | `__ZCODE_VERSION__`、`__ZCODE_MIN_COMPATIBLE_VERSION__`                                 |
| `packages/server/build-remote.ts`             | `collectRollingAppVersion()` | 远端 server bundle 的同名 define                                                        |
| `packages/web/vite.config.ts`                 | `collectRollingAppVersion()` | web 端同名 define（`WEB_REMOTE_FRONTEND_VERSION` 可覆盖）                               |
| `packages/zcode-server-cli/tsup.config.ts`    | `collectRollingAppVersion()` | `zcode-server --version`                                                                |

### 只读消费方（接口不变）

| 消费方                                                                      | 滚动后的值                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `packages/shared/src/version.ts`（`ZCODE_VERSION`）                         | 滚动串                                                |
| `packages/shared/src/source-server/compatibility.ts`                        | `productVersion` 与 `minCompatibleVersion` 都是滚动串 |
| `packages/desktop/src/host/index.ts`（`appVersion`）                        | 透传滚动串                                            |
| `packages/desktop/src/main/desktopRuntimeEnv.ts`（`ZCODE_APP_VERSION_ENV`） | 滚动串                                                |
| `packages/server/src/remote/deploy.ts`                                      | 远端版本相等比较                                      |
| `packages/desktop/src/main/remoteCdn.ts`                                    | `releases/<滚动串>/` 目录名                           |

### 发布序号（展示专用，不进版本串）

- Package job 注入 `ZCODE_RELEASE_BUILD_NUMBER=${{ github.run_number }}`，`build-metadata.mjs` 产出
  `releaseBuildNumber`；本地构建该变量为空，`releaseBuildNumber` 为 `null`。
- **`N` 禁止进入内部版本串。** 版本串的 prerelease 段对全部构建必须是同一套序列（commitCount）：
  发布序号量级远小于 commitCount，混入会让自建构建永远判新。
- `about.ts` 是展示形式的唯一所有者：`releaseBuildNumber` 为正整数 → 官方形式，否则 → 自建形式。

```mermaid
flowchart LR
    A["根 package.json<br/>version = 上游基线"] --> D
    B["git rev-list --count HEAD<br/>commitCount"] --> D
    C["commit committer date UTC<br/>YYYYMMDD"] --> D
    D["scripts/rolling-app-version.mjs<br/>collectRollingAppVersion"] --> E["appVersion<br/>基线-日期.N"]
    E --> F["build-metadata.mjs<br/>+ commit/time/发布序号"]
    F --> G["electron-builder<br/>extraMetadata.version"]
    F --> H["__ZCODE_VERSION__ desktop"]
    E --> S["__ZCODE_VERSION__<br/>server / web / Server CLI"]
    E --> R["scripts/ci/desktop-release.mjs<br/>check-version / collect / publish"]
    F --> Y["releaseBuildNumber<br/>展示专用"]
    Y --> J["about.ts<br/>官方 / 自建两种展示形式"]
```

### 各平台包管理器的版本切分

dpkg 不允许上游版本号里出现 `-`，electron-builder 会把 `4.2.0-20261213.447` 写成 `4.2.0~20261213.447`，
`~` 排在末尾、比较结果仍然单调。

## 验收

- `scripts/rolling-app-version.test.ts`：同一 commit 两次派生结果相同；提交数增加或基线上调后
  版本串变大。
- `scripts/ci/desktop-release.test.mjs`：tag 校验、产物复核、草稿发布的拒绝路径。
- `packages/web/test/viteConfigLoad.test.ts`、`packages/zcode-server-cli/test/tsupConfig.test.ts`：
  注入值等于当前检出的滚动串，最低兼容版本与产品版本相同。
- 按滚动版本打包后：安装包文件名带滚动串，`collect` 找到全部产物并写出 `SHA256SUMS`，
  `app.getVersion()` 与 `zcode-server --version` 返回同一个滚动串。
- About 窗口不出现内部版本串；本地构建展示“日期 · 短 commit id”。
- tag 推送时 `check-version` 校验 tag 与派生值一致，不一致则整条工作流失败。

## 非目标

- 不恢复 release-it、CHANGELOG 版本分段、`gate-baseline` ratchet；这些属于旧线的发版制工具。
- 不解除签名阻塞，不产出 macOS / Windows 包，不发布更新源。
- 不改 `ZCODE_*` 环境变量名、代码标识符、日志 scope 与磁盘命名空间。
- 不改工作区各 `package.json` 的 `version`（基线本身）。
