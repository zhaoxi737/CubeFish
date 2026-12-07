# Java 自动补全（P42）

启动器一打开就检查本机 Java，缺 Java 21 / 17 就在后台补齐；官方源下不了会自动换下一个源。
全部在后台做，不弹窗、不阻塞窗口，失败只写日志并在设置页显示原因。

## 触发时机

`src/main/index.ts` 在**主窗口创建之后**（`mainWindow = createWindow()` 后面）延迟 5 秒调用
`java.autoProvision({reason: 'startup'})`：

- 不等待、不抛错到 UI，失败只 `console.warn`
- `--smoke` / 演示模式 / `--java-provision` 三种情况下不自动跑，避免干扰自动化
- 设置里 `javaAutoProvision = false` 时整段跳过

除此之外，点「启动游戏」时仍走原来的 `java.ensure(component, major, taskId)`（`launch.ts:247`），
两条路径共用同一套 `detect()` 缓存。

## 探测顺序（java.ts `detect()`）

1. `JAVA_HOME` / `JDK_HOME`
2. `PATH` 里的 `java`
3. 常见安装目录：`Program Files\{Java, Eclipse Adoptium, Eclipse Foundation, Microsoft, Zulu, BellSoft, Amazon Corretto, Semeru, Temurin}\*`、`%USERPROFILE%\.jdks\*`
4. 启动器自己下载过的 `runtimes\<component>\<version>\bin\java.exe`
5. 用户手动添加的 `manualJavaPaths`（优先级最高，标记 `preferred`）

探测时执行 `java -XshowSettings:properties -version` 读真实 `java.version`，不是猜目录名。

## 补全策略（`autoProvision`）

目标主版本默认 `[21, 17]`（设置项 `javaProvisionMajors`）。对每个缺的版本：

1. **Mojang 官方精简运行时**（约 60 MB，多文件清单）
   `java-runtime-gamma` = 21、`java-runtime-beta` = 17、`alpha` = 16、`legacy` = 8、`delta` = 25
2. 失败 → **整包 zip 备选链**（`src/main/lib/java-sources.ts`）：
   | 顺序 | 源 | 接口 |
   |---|---|---|
   | 1 | Eclipse Temurin (Adoptium) | `api.adoptium.net/v3/assets/latest/{major}/hotspot?os=windows&image_type=jdk` |
   | 2 | Microsoft Build of OpenJDK | `aka.ms/download-jdk/microsoft-jdk-{major}-windows-{x64,aarch64}.zip` |
   | 3 | Azul Zulu | `api.azul.com/metadata/v1/zulu/packages/...` |
3. 每个源都独立超时（接口 15s），失败记一条 attempt 继续下一个
4. 拿到 zip → `tar -xf` 流式解压（没有 tar 的精简系统退回 adm-zip）→ 逐层找 `bin/java.exe`
   → 执行探测 → **校验主版本号必须等于目标**（防止下错版本）→ 注册进运行时池

**不会**修改 `preferredJavaPath`：你手动选的 Java 永远优先，自动补的只是补上「没有可用版本」这个洞。

## 状态与 UI

- `java.provisionStatus()` 返回 `JavaProvisionState`：`status / major / source / percent / message / installed / attempts / summary`
- 设置页「Java 运行环境」里：一个开关（`javaAutoProvision`）、一行状态文字、进度条、「立即检查并补全」按钮、已试源列表（`mojang✕ adoptium✓`）
- 设置页打开时才 1.5s 轮询一次，关掉就停

## 手动验证

```powershell
# 干净数据目录 + headless 自检（不建窗口）
cd D:\QDOQMC
$env:QDOQMC_DATA_DIR = "D:\QDOQMC\out\java-test"
npx electron . --java-provision
```

- 已存在目标版本 → `report.satisfied = [21]`，`installed = []`
- 缺 17 → 走 Mojang，`attempts[0] = {source:'mojang', ok:true}`，产物在 `runtimes\java-runtime-beta\17.0.15\`
- 想验证备选链，把 `settings.json` 的 `javaProvisionMajors` 设成一个 **Mojang 没有对应 component 的主版本**（如 `[22]`），
  就会跳过 Mojang 直接走 Adoptium → Microsoft → Azul

## 实测记录（本机，2026-11-16）

| 场景 | 结果 |
|---|---|
| 目标 `[21, 17]`，本机已有 3 个 21 | `satisfied=[21]`，Mojang 下载 17 成功（83.7s），`summary: 已存在 21，新装 17` |
| 目标 `[22]`（Mojang 无此 component） | 走整包链：Adoptium 卡住 → 197s 判死；Microsoft 无 22 版（拿到 202KB 错误页）→ 1.5s 判死；Azul 空转 240s 判死；最终 `status: failed`，`summary: 失败 1 个；Java 22：下载超时（超过 4 分钟）`，**总耗时 441s 有界退出** |
| 源可达性 | Mojang 200 / 0.43s；Adoptium API 200 / 0.53s；Microsoft 200 / ~1.4 MB·s⁻¹；Azul 200 / 2.4s；清华 TUNA 超时；BMCLAPI java-runtime 403 |

### 单源超时设计（踩过的坑）

- `Downloader` 自己的收场很慢：分片 × 3 次重试 × 60s 空闲超时，最坏要 **6 分钟** 才放弃
- 所以用 `Promise.race` + `AbortController` 做硬超时：**75 秒没有新字节** 或 **单源 4 分钟** 就直接判死换源
- 判「有没有新字节」必须看 `bytes` 是否增长；分片下载器会定时回调进度，若用回调本身刷新时间戳，看门狗永远不会触发（这个 bug 实测踩到过）
- 失败源的 zip 和 `.part` 会即时删除，下次不会拿到半截包

## 已知限制

- 只处理 Windows（`bin/java.exe`、`tar -xf`、`Program Files` 路径都是 Windows 假设）
- 单个大包下载可能被网络限速；没有做断点续传重试（下载失败直接换源，换源比续传稳）
- 32 位系统只有 Azul 一个源可用（Adoptium 无 x86 的 21，Microsoft 不提供 x86）
- 磁盘占用：每个版本约 180–300 MB（Mojang 运行时约 60 MB）；解压后的 zip 会删掉
- 未做「下载前询问」：按需求默认静默补全，可在设置页关掉
