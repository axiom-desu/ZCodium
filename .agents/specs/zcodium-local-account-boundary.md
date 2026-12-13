# ZCodium 本地账号边界

ZCodium 不支持 Z.AI / 智谱官方账号登录或恢复，也不发起换证、套餐购买、依赖官方账号的云分享或绑定操作。首次启动进入本地工作台；未配置模型时引导到 API Key / 自建端点设置，而不是登录。旧账号凭据不搬、不清空、不向官方验证。只保留当前运行仍依赖的历史协议字段作为兼容通道，不把它们用作官方网络操作的入口。

保留手填 API Key（包括 Gemini 原生协议）、第三方 MCP OAuth、配对与自托管服务鉴权。官方账号依赖入口不可误用通用鉴权补回。

入口规则：

- 内置账号型 Provider（`zhipu-account`）的定义保留：CLI 手填 Coding Plan Key 和套餐模板解析依赖它。桌面不在模型设置里渲染 Start Plan 预设与 Coding / Team 套餐分组，模型选择器只列出可用供应商。
- 缺模型提示只引导设置自定义模型；配额横幅、侧栏用量、Start Plan 余额和闲时自动化引导都不再提供“升级 / 购买”动作，闲时门禁读取失败时只保留重试。
- 手填官方端点的 Coding Plan Key 走“添加供应商”模板（如 Z.ai / BigModel Coding Plan、API），与自定义供应商同一路径。

```text
桌面 / Web / CLI → 本地模型配置和 API Key → 原 Provider 运行时
官方登录恢复 / 直调 → 本地拒绝或空结果，不发官方请求
MCP OAuth / 自托管鉴权 → 原专属 owner，不经产品账号
```

## E2E 退役

- 已删除 22 个主题即官方账号能力的 spec：`auth-config/login`（8）、`auth-config/session`（4）、`auth-config/credentials/oauth-credential-recovery`、`coding-plan`（account 3、highspeed 2、upgrade 3）、`workspace/recovery/project-location-decrypt-recovery`。对应的 `fixtures/cases/auth-config` 用例清单、时长权重，以及只被它们引用的 `login-result-telemetry.ts`、`coding-plan-upgrade-webview.ts` 一并删除。
- 保留 `auth-config/credentials` 下 6 个凭据存储用例：手填 API Key 仍走这条存储链。它们用 OAuth 凭据做种子，下次运行前要改成手填 Key 向量。
- 保留 `wdio.conf.ts` 仍在引用的登录 / 套餐 mock 夹具：`oauth-completion-race-fixture.ts`、`access-token-401-fixture.ts`、`coding-plan-upgrade-mock-server.ts`、`fixtures/upstream/auth-config/highspeed-owner-ui-race.json`。
- 待分级：`conversation-session`、`settings`、`ui-shell`、`remote-control` 等目录下还有 39 个 spec 引用账号型界面（权益、highspeed、套餐导航、分享、营销触点等）。它们是否失效只能靠实际运行判定，本轮没有运行 E2E。

验收：有旧凭据与全新 profile 均可在离线情况下进入工作台，不能再触发官方 OAuth 和套餐入口；旧凭据不变；BYOK 能请求测试模型；自托管鉴权与 MCP OAuth 的权限语义不变。
