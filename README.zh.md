# dsh-rate-limiter

> [English](README.md) | [中文](README.zh.md)

DeepSeek Harness（`dsh`）的**主动限速**插件：在模型请求发出**之前**按供应商控制请求速率（令牌桶），超限时**延迟排队**而不是失败，从而避免触发上游 429。

与官方 `dsh-llm-retry`（失败后指数退避）互补：限速在前（预防），退避在后（兜底），互不干扰。

## 关于本 fork

本仓库是 [Xidong-AI/dsh-rate-limiter](https://github.com/Xidong-AI/dsh-rate-limiter) 的 fork，以 `@denvor/dsh-rate-limiter` 发布，目的是让插件在 DSH 0.4 上可用。上游的 MIT 许可与署名保留。相对上游 0.3.4 的改动：

| 方面 | 上游 0.3.4 | 本 fork |
| --- | --- | --- |
| 包名 | `@xidong-ai/dsh-rate-limiter` | `@denvor/dsh-rate-limiter` |
| `engines.dsh` | `>=0.1.0-rc.7 <0.3.0` —— 0.4 上整个 bundle 被跳过（`incompatible-version`） | `>=0.1.0-rc.7 <0.5.0` |
| `dsh.client.inject` | `dsh-client-runtime`、`dsh-client-ui-settings-plugins` | `dsh-client-store`、`dsh-client-ui-plugin-manager`（0.4 改名） |
| 浏览器模块 id、配置座位 | `settings.plugin.item`、`settings.plugins.tab` | `plugins.bundle.config`（key `@denvor/dsh-rate-limiter`）、`plugins.row.config`（key `@denvor/dsh-rate-limiter#rate-limiter`）—— 旧座位在 0.4 已不存在 |
| remote 服务键名 | `remote.llm`、`remote.settings` | `remote:llm`、`remote:settings` |
| 配置读取 | 激活时缓存 limiter，靠更新通知重建 | 每次 `agent/request` 懒读；只有解析结果真正变化时才重建桶 |
| `react` peer | `^18.2.0` | `^18.2.0 \|\| ^19.3.1` |
| `zustand` / `immer` | 由 `dsh-client-runtime` 间接带入 | 显式写进 `devDependencies`（store 运行时需要二者却没声明） |

**为什么改成懒读。** 在 0.4 上"激活时重建桶"对时序敏感：条目激活时若 profile 自己的配置还没落地，桶就是空的，之后每个请求都直接放行，而且**不报任何错**。懒读的代价是每请求一次小对象的 `JSON.stringify`；签名不变即复用实例，已在排队的等待不会被清零。实测 `rate: 0.1, burst: 1`：某请求在 `12:43:56.367` 预约到令牌，下一个请求 `12:44:00.215` 进入 `wait()`，`12:44:06.381` 被放行，等待 `6166 ms` —— 正好卡在 10 秒边界。

## 特性

- 按供应商令牌桶限速，且在请求发出**之前**生效（主动预防）
- 超限请求延迟排队而非拒绝（不触发 429、不丢请求）
- 未配置的供应商原样放行（零侵入）
- 排队等待响应取消信号，用户停止时立即中断
- 手写预约式令牌桶（并发安全），零第三方限速库依赖
- 挂载 `agent/request`，与 `dsh-llm-retry` 天然共存

## 安装

从 GitHub 安装 —— 本 fork **未发布到 npm**（新 scope 的 Trusted Publisher 还没配）：

```shell
dsh plugin --profile web add github:denvor/dsh-rate-limiter#v0.5.1
```

去掉 `#v0.5.1` 即跟踪默认分支。完全相同的 spec 重复安装只会回 `already-installed`；要换 tag，先移除再安装。

如果你的 profile 之前用的是上游包，请**先装本 bundle，再**改补丁行里的 `name` 断言：

```yaml
- id: rate-limiter
  name: "@denvor/dsh-rate-limiter"
```

带 `id` 而没有 `insert` 的补丁行，只在能匹配到已存在的行时才生效；匹配不到就只是警告并跳过，条目会静默退回 bundle 自带的 `providers: {}`，限速于是完全不生效。顺序反了不会报错，只会没效果。

本地开发时直接添加当前目录：

```shell
dsh plugin --profile web add .
```

安装后 `dsh --profile web --dump-config` 应能看到插件行：

```yaml
- id: rate-limiter
  name: @denvor/dsh-rate-limiter
  config:
    enabled: true
    providers: {}
```

## 配置

在 profile 的 `cordis.patch.yml`（或本插件 `cordis.patch.yml`）中按供应商配置令牌桶：

```yaml
- id: rate-limiter
  config:
    enabled: true
    providers:
      nvidia:
        rate: 0.5        # 词元每秒（长期平均 QPS）
        burst: 1         # 桶容量（允许的突发请求数）
      sensenova:
        rate: 0.02778
        burst: 1
```

- `rate`：补充速率（词元每秒），即长期平均请求速率。
- `burst`：桶容量，允许的突发请求数。
- **未列出的供应商不限速**，请求原样放行（零侵入）。
- `enabled: false` 可整体关闭插件。

## 工作原理

插件挂在 `agent/request` waterfall 上，先 `await next()` 拿到含供应商的调用配置，再按供应商做令牌桶检查，不足则延迟排队（等待期间响应取消信号，用户停止时立即中断），然后原样返回配置。不修改请求内容、不改路由、不吞错误，只控制何时发出。

限速算法为手写令牌桶（预约式，并发安全），零第三方限速库依赖。

## 与 dsh-llm-retry 的关系

| 插件 | 时机 | 行为 |
| ---- | ---- | ---- |
| `dsh-rate-limiter` | 请求发出前 | 超限延迟排队（预防 429） |
| `dsh-llm-retry` | 请求失败后 | 指数退避重试（兜底） |

两者挂载点不同（`agent/request` vs `agent/request-error`），天然共存。

## 兼容性

运行时特性探测使同一份构建可同时运行在 dsh 0.1.x 与 0.2.x 宿主上。0.2.x
下保存设置不再报 `has no volatile fields`，卡片同时注册在 bundle 级与插件行
级配置座位。0.3.3 起支持。

本 fork 在 DSH Desktop **0.4.0-rc.1**（Windows）上实测通过：bundle 正常加载，两个配置座位都注册，网关端点已挂载（未鉴权时返回 HTTP 401），令牌桶按配置生效。

0.1.x / 0.2.x 的目录与设置通道**未**在本 fork 上复测，属已知限制：卡片注入的是 0.4 的 `remote:*` 服务键，而 0.1.2 – 0.2.x 把命名空间暴露为 `remote.llm` / `remote.settings` 且不再携带 `connection.api`，两条数据通道在那里都不满足。宿主侧的限速本身不依赖客户端卡片，不受影响。

## 卸载

```shell
dsh plugin --profile web remove @denvor/dsh-rate-limiter
```

## 开发

```shell
npm install
npm run typecheck   # tsc --noEmit
npm run test        # vitest run
npm run build       # esbuild 转译 lib/*.ts → lib/*.js
```

`lib/client.js` 没有对应的 `.ts`，是手工维护的；`npm run build` 只转译 `index` / `limiter` / `config` / `settings` / `gateway`。esbuild 输出 LF，而检出因 `core.autocrlf` 归一为 CRLF，所以跑完 build 可能出现"`git status` 显示已修改、`git diff` 却为空"，用 `git checkout -- lib` 清掉即可。

## 鸣谢

感谢 [Linux.do](https://linux.do) 社区的支持。
