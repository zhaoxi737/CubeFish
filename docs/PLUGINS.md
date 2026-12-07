# 插件开发文档

> 适用版本：CubeFish 0.2.x（宿主插件 API 版本 **2**）
> 插件跑在独立进程里，通过受限 API 给启动器加 AI 工具、聊天命令和界面按钮。
> 源码位置：`src/main/plugins/plugin-host.ts`（宿主）、`src/main/plugin-worker.ts`（沙箱）、`src/shared/plugin-sandbox.ts`（协议）。

---

## 1. 三分钟跑起来

```powershell
# 数据目录默认是 %APPDATA%\QDOQMC（可用环境变量 QDOQMC_DATA_DIR 覆盖）

# 1) 复制示例插件
copy samples\plugins\hello-world "$env:APPDATA\QDOQMC\plugins\hello-world"

# 2) 看它有没有被识别
electron . --plugins

# 3) 启用（启用 = 授权执行代码）
electron . --enable-plugin=hello-world

# 4) 在启动器里试：聊天框输入 /hello，或让 AI 使用 plugin_hello 工具
```

下文用 `<data>` 指代这个数据目录（`%APPDATA%\QDOQMC`）。

插件目录结构：

```
<data>/plugins/hello-world/
├── plugin.json      清单
└── index.mjs        入口（ESM，必须导出 apply）
```

---

## 2. 清单 `plugin.json`

```json
{
  "id": "hello-world",
  "name": "示例：你好世界",
  "version": "1.0.0",
  "apiVersion": 2,
  "main": "index.mjs",
  "description": "注册 /hello 命令 + plugin_hello 工具",
  "author": "你的名字",
  "permissions": ["read"]
}
```

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | ✅ | 必须匹配 `^[a-z0-9][a-z0-9._-]*$`，且与目录名一致（不匹配会加载到错误目录，务必保持一致） |
| `apiVersion` | 建议 | 数字；**大于宿主版本（当前 2）直接拒绝加载**；缺省按 `1` 处理 |
| `main` | 建议 | 入口文件名，缺省 `index.mjs`；必须是插件目录内的相对路径 |
| `name` | — | 缺省用 `id` |
| `version` | — | 缺省 `0.0.0`，仅用于展示与市场比对 |
| `description` / `author` | — | 仅展示 |
| `permissions` | — | 只接受 `read` / `net` / `exec`，未知值会被**静默丢弃**；缺省 `[]` |

> `permissions` 目前是**声明与审计用途**：启用时连同权限一起记录到 `plugins/permissions.json`。
> 真正的能力边界由运行时的 Node permission model 决定（见第 5 节），不靠这个字段开关。

---

## 3. 入口约定

```js
// index.mjs
export function apply(api) {
  // 注册能力……
  return () => {
    /* 可选：卸载时清理（删除插件、禁用插件时调用） */
  }
}
```

- 必须导出 `apply(api)`；也接受 `export default function(api)`。
- `apply` 可以是 `async`，宿主会等它返回后才算加载完成。
- 返回值如果是函数，会被当作卸载回调。
- `apply` 抛错 → 插件状态记为 `error`，错误信息写进日志和插件面板，**不影响启动器和其他插件**。

---

## 4. API 参考

插件拿到的 `api` 对象（类型见 `SandboxPluginApi`）：

### 4.1 元信息

| 成员 | 类型 | 说明 |
|---|---|---|
| `api.plugin` | `{ id, version }` | 自己的 id 与版本 |
| `api.version` | `string` | 宿主 API 版本，当前 `"2"` |
| `api.permissions` | `string[]` | 清单里声明的权限 |

### 4.2 日志

```js
api.log('普通信息')          // 等价于 api.log.info
api.log.info('…')
api.log.warn('…')
api.log.error('…')
console.log('…')             // 沙箱里被接管，同样进启动器日志
```

日志写入启动器结构化日志，`scope` 为 `plugin:<id>`；worker 的 stdout/stderr 也会被转发。

### 4.3 注册 AI 工具

```js
api.registerTool({
  name: 'plugin_hello',
  description: '向某人问好（模型据此判断何时调用，写清楚用途）',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: '要问候的名字' } },
    required: [],
    additionalProperties: false,
  },
  async handler(args) {
    return { ok: true, summary: `你好，${args?.name || '世界'}！`, data: { at: Date.now() } }
  },
})
```

- `parameters` 是标准 JSON Schema，模型看到的就是它——属性名、类型、描述写清楚。
- `handler` 返回值约定：

| 返回 | 行为 |
|---|---|
| `{ ok: true, summary, data? }` | 正常结果，`summary` 会回给模型/聊天 |
| `{ ok: false, summary }` | 标记失败，但仍算「调用完成」 |
| 抛异常 | 标记失败，异常信息作为错误返回，插件进程继续存活 |

- 超时 **120 秒**，超时后本次调用失败，插件本身不受影响。

### 4.4 注册聊天命令

```js
api.registerCommand({
  name: 'hello',
  description: '打个招呼',
  async run(args) {
    // args 是空格切分后的数组，例如 /hello a b → ['a','b']
    return '返回的文本会直接显示在聊天里'
  },
})
```

命令名大小写不敏感；用户输入 `/hello`。`run` 的返回值会被 `String()` 成一行文本。

### 4.5 注册界面按钮（P34）

```js
api.registerButton({
  id: 'refresh-cache',
  label: '刷新缓存',
  description: '点一下让插件重新拉取数据',
  async run() {
    return { ok: true, summary: '缓存已刷新' }
  },
})
```

按钮出现在启动器顶栏，也可被 AI 用 `press_plugin_button` 工具触发（`list_plugin_buttons` 可列出全部）。

### 4.6 存储

```js
const count = (await api.storage.get('greetCount', 0)) ?? 0
await api.storage.set('greetCount', count + 1)
```

- 按插件 id 命名空间，落盘在 `<data>/plugin-data/<id>.json`，跨启动保留。
- 值必须是 JSON 可序列化；`get` 支持第二个参数作为缺省值。
- 单次 RPC 超时 30 秒。

### 4.7 调用宿主工具

```js
const result = await api.callTool('list_mods', { instanceId: 'default' })
// { ok, summary, data }
```

可以调用启动器内置工具（`get_status`、`search_mods`、`install_mod`, `launch_game`, `read_game_log` …）。
完整清单：`electron . --tools`。
注意：`run_shell` / 改源码 / 重建 / 回滚这类**危险工具**受设置里「允许 AI 执行危险操作」开关控制，关着时调用会被拒绝。

### 4.8 联网

```js
const res = await api.fetch('https://example.com/api', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ q: 'x' }),
})
// { ok, status, text }
```

- 沙箱里**没有原生 `fetch`**（permission model 禁网），`api.fetch` 由宿主代发。
- 同时兼容写法：沙箱把 `globalThis.fetch` 换成了宿主代理，`await fetch(url)` 也能用，返回对象带 `text()` / `json()`。
- 超时 30 秒（宿主侧实际请求 20 秒）；响应体最多 200 KB，超出会截断。

---

## 5. 运行模型与安全边界

```
主进程 (plugin-host)
  ├─ 扫描 plugins/<id>/plugin.json
  ├─ child_process.fork(out/plugin-worker.mjs, { ELECTRON_RUN_AS_NODE: 1,
  │     execArgv: ['--permission', '--allow-fs-read=<插件目录>', '--allow-fs-read=<worker 目录>'] })
  ├─ 收到 worker 的 ready → 在主进程注册「代理工具/命令/按钮」
  └─ 每次调用 → postMessage → worker 执行 handler → postMessage 回结果
```

**能做什么**

- 读自己插件目录里的文件（`fs.readFileSync(__dirname + ...)` 之类可用）
- 通过 `api.*` 使用工具、存储、联网、日志、按钮

**做不了什么**（Node permission model 默认拒绝）

- 写任何文件（包括自己的目录）——需要持久化请用 `api.storage`
- `child_process` / `worker_threads`（不能再开进程）
- 直接联网（`net`/`http`/`https`/`dgram`），必须走 `api.fetch`
- 访问插件目录以外的文件

**崩溃语义**

- 插件进程异常退出（退出码非 0）→ 宿主把该插件标为错误、撤回它注册的所有工具/命令/按钮，其它插件与启动器不受影响；
- 被系统强杀（`-1` / `0xFFFFFFFF`）与正常退出（`0`）不算崩溃，只记日志。

**调用超时**

| 阶段 | 上限 |
|---|---|
| 插件加载（等 `ready`） | 20 秒 |
| 单次工具调用 | 120 秒 |
| 沙箱内部 RPC（存储 / 调工具 / 联网） | 30 秒 |
| 宿主代发 HTTP 请求 | 20 秒 |

**授权模型**

- 插件默认**不加载**。必须在「插件」面板点「启用」，或 CLI `--enable-plugin=<id>`。
- 启用即写 `plugins/permissions.json`（记录授权时间与声明的权限）；禁用会撤回注册并调用卸载回调。
- 加载/卸载/每次工具调用都会写结构化日志 + `events.jsonl`，便于审计。

---

## 6. 调试

| 现象 | 排查 |
|---|---|
| 插件面板看不到 | 目录名与 `id` 是否一致；`plugin.json` 是否能被 JSON 解析；`id` 是否匹配正则 |
| 面板显示 error | 插件面板里会给出 `apply` 抛出的原始错误；同时在 `logs/app-*.jsonl` 里搜 `plugin:<id>` |
| 工具注册了但模型不调 | `description` / `parameters` 写得太含糊；先 `electron . --tools` 确认工具在列表里 |
| 调用报「插件进程已退出」 | 插件里有 `process.exit()`、死循环被系统杀、或未捕获的顶层异常；看退出码 |
| 联网 403/超时 | 只能用 `api.fetch`；确认 URL 可达（沙箱没有代理配置继承） |
| 想快速迭代 | 改完 `index.mjs` 后在面板里「禁用 → 启用」，或 `--disable-plugin` / `--enable-plugin` 各跑一次 |

日志位置：`<data>/logs/app-<日期>.jsonl`，每行一个 JSON，按 `scope` 过滤即可。

---

## 7. 命令行速查

```bash
electron . --plugins                      # 列出所有插件及 granted/loaded/error
electron . --enable-plugin=hello-world    # 启用（授权 + 加载）
electron . --disable-plugin=hello-world   # 禁用（卸载 + 撤回注册）
electron . --tools                        # 列出所有可被模型调用的工具
```

---

## 8. 打包发布

插件就是一个目录，压缩成 zip 即可分发（解压后 `<id>/plugin.json` + 入口文件）。

### 8.1 本地安装

把目录放到 `<data>/plugins/<id>/`，刷新插件面板。

### 8.2 插件市场 feed

```json
{
  "format": "qdoqmc-market/1",
  "payload": "<base64(JSON)>",
  "signature": "<base64(Ed25519(payload bytes))>"
}
```

`payload` 解码后：

```json
{
  "generatedAt": "2026-11-16T00:00:00.000Z",
  "plugins": [
    {
      "id": "hello-world",
      "name": "示例：你好世界",
      "version": "1.0.0",
      "description": "…",
      "author": "你的名字",
      "permissions": ["read"],
      "download": {
        "url": "https://cdn.example.com/market/hello-world-1.0.0.zip",
        "sha256": "…",
        "size": 1182
      }
    }
  ]
}
```

生成与签名：

```bash
# 开发：自动生成密钥对，产物在 dist/market/
node scripts/make-market.mjs samples/plugins/hello-world http://127.0.0.1:18083

# 生产：用自己的私钥，只把公钥给用户
$env:QDOQMC_MARKET_PRIVKEY='C:\keys\market-key.pem'
node scripts/make-market.mjs <插件目录> https://cdn.example.com/qdoqmc
```

「设置 → 市场公钥」填公钥、市场地址填 feed URL 即可。

### 8.3 安全校验

- 配置了公钥 → **强制验签**，签名不符直接拒绝；
- 每个包校验 **sha256 + 大小**；
- 解压防路径穿越；缺 `plugin.json` 会回滚；
- 安装后仍需手动启用。

---

## 9. 版本兼容

- 宿主常量 `API_VERSION = 2`；清单 `apiVersion > 2` 直接拒绝加载（避免用新 API 的插件在旧启动器上跑出诡异行为）。
- 向后兼容策略：新增 API 只加字段/成员，不删不改语义；破坏性改动会提升 `API_VERSION`。
- 插件里可以按 `api.version` 做降级：

```js
if (Number(api.version) < 2) {
  api.log.warn('宿主版本偏旧，跳过多余能力')
}
```

---

## 10. 完整示例

`samples/plugins/hello-world/index.mjs`（注册命令 + 工具 + 存储计数）就是最小可跑样板，直接复制改。

一个带按钮、联网和错误处理的更完整骨架：

```js
export function apply(api) {
  api.registerButton({
    id: 'sync-mods',
    label: '同步模组列表',
    async run() {
      try {
        const res = await api.fetch('https://example.com/mods.json')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const list = JSON.parse(res.text)
        await api.storage.set('mods', list)
        return { ok: true, summary: `已同步 ${list.length} 条` }
      } catch (err) {
        api.log.error(`同步失败：${err.message}`)
        return { ok: false, summary: '同步失败，详见日志' }
      }
    },
  })

  api.registerTool({
    name: 'plugin_mod_count',
    description: '返回上次同步的模组数量',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async handler() {
      const list = (await api.storage.get('mods', [])) ?? []
      return { ok: true, summary: `共 ${list.length} 条`, data: { count: list.length } }
    },
  })
}
```

---

## 11. 已知限制

- 沙箱是「进程隔离 + Node permission model」，不是完整的 capability 白名单；插件仍能读自己目录、能占用 CPU。
- 没有插件间通信；每个插件独立进程、独立存储文件。
- 没有热重载：改完入口文件需要禁用/启用。
- `api.fetch` 不支持流式响应、不支持上传二进制表单（只有字符串 body）。
- 插件进程不继承系统代理设置。
