import { useCallback, useEffect, useState } from 'react'
import type { AccountState, AccountSummary, DeviceCodeInfo, JavaProvisionState, JavaRuntimeInfo, SettingsPatch, SettingsShape } from '../../shared/types'
import { provisionText } from './provisionText'

interface Props {
  settings: SettingsShape
  onClose: () => void
  onSave: (patch: SettingsPatch) => Promise<void> | void
  onNotify?: (text: string) => void
  /** dialog = 浮层（旧）；page = 整页（S4） */
  variant?: 'dialog' | 'page'
}

export function SettingsDialog({ settings, onClose, onSave, onNotify, variant = 'dialog' }: Props) {
  const [draft, setDraft] = useState<SettingsShape>({ ...settings })
  const [saving, setSaving] = useState(false)
  const [account, setAccount] = useState<AccountState | null>(null)
  const [device, setDevice] = useState<DeviceCodeInfo | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [cfTesting, setCfTesting] = useState(false)
  const [cfResult, setCfResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [javas, setJavas] = useState<JavaRuntimeInfo[]>([])
  const [gpuStatus, setGpuStatus] = useState<{ enabled: boolean; entries: number } | null>(null)
  const [gpuBusy, setGpuBusy] = useState(false)
  const [javaDlBusy, setJavaDlBusy] = useState(false)
  const [javaDlMajor, setJavaDlMajor] = useState(21)
  const [javaProvision, setJavaProvision] = useState<JavaProvisionState | null>(null)
  const [provisionBusy, setProvisionBusy] = useState(false)

  const refreshAccounts = useCallback(async () => {
    if (typeof window.qdo === 'undefined') return
    try {
      const [list, state] = await Promise.all([window.qdo.auth.accounts(), window.qdo.auth.state()])
      setAccounts(list)
      setAccount(state)
    } catch {
      /* 忽略 */
    }
  }, [])

  useEffect(() => {
    if (typeof window.qdo === 'undefined') return
    void window.qdo.auth
      .state()
      .then((state) => setAccount(state))
      .catch(() => undefined)
    void refreshAccounts()
    // P31：Java 列表 + 显卡状态
    void window.qdo.java
      .list()
      .then((list) => setJavas(list))
      .catch(() => setJavas([]))
    void window.qdo.gpu
      .status()
      .then((status) => setGpuStatus(status))
      .catch(() => setGpuStatus(null))
  }, [refreshAccounts])

  // P42：轮询后台补全状态（设置页开着时才轮询，1.5s 一次）
  useEffect(() => {
    if (typeof window.qdo === 'undefined') return
    let alive = true
    const tick = () => {
      void window.qdo.java
        .provisionStatus()
        .then((state) => {
          if (alive) setJavaProvision(state)
        })
        .catch(() => undefined)
    }
    tick()
    const timer = window.setInterval(tick, 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  // 补全完成后刷新 Java 列表，让新装好的运行时立刻可选
  useEffect(() => {
    if (javaProvision?.status !== 'done' || typeof window.qdo === 'undefined') return
    void window.qdo.java.list().then(setJavas).catch(() => undefined)
  }, [javaProvision?.status])

  const loginMicrosoft = useCallback(async () => {
    if (typeof window.qdo === 'undefined') return
    setAuthBusy(true)
    setAuthError(null)
    try {
      const info = await window.qdo.auth.begin()
      setDevice(info)
      const deadline = Date.now() + Math.max(30, info.expiresIn) * 1000
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, info.interval) * 1000))
        const status = await window.qdo.auth.complete()
        if (status.status === 'ok' && status.account) {
          setAccount(status.account)
          setDevice(null)
          await refreshAccounts()
          onNotify?.(`已登录：${status.account.name}`)
          break
        }
        if (status.status === 'error') {
          setAuthError(status.error ?? '登录失败')
          setDevice(null)
          break
        }
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setAuthBusy(false)
    }
  }, [onNotify, refreshAccounts])

  const switchAccount = useCallback(async (uuid: string) => {
    const next = await window.qdo.auth.switchAccount(uuid)
    setAccount(next)
    await refreshAccounts()
    onNotify?.(`已切换到 ${next.name}`)
  }, [onNotify, refreshAccounts])

  const removeAccount = useCallback(async (uuid: string) => {
    const next = await window.qdo.auth.removeAccount(uuid)
    setAccount(next)
    await refreshAccounts()
    onNotify?.('已移除账号')
  }, [onNotify, refreshAccounts])


  const update = <K extends keyof SettingsShape>(key: K, value: SettingsShape[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  const submit = async () => {
    setSaving(true)
    try {
      await onSave({
        updateFeedUrl: draft.updateFeedUrl,
        autoCheckUpdate: draft.autoCheckUpdate,
        downloadSource: draft.downloadSource,
        downloadThreads: draft.downloadThreads,
        telemetry: draft.telemetry,
        memoryMb: draft.memoryMb,
        playerName: draft.playerName,
        apiKey: draft.apiKey,
        llmBaseUrl: draft.llmBaseUrl,
        llmModel: draft.llmModel,
        confirmDangerousOps: draft.confirmDangerousOps,
        allowDangerousAiTools: draft.allowDangerousAiTools,
        marketUrl: draft.marketUrl,
        msClientId: draft.msClientId,
        marketPublicKey: draft.marketPublicKey,
        curseforgeApiKey: draft.curseforgeApiKey,
        isolatedMods: draft.isolatedMods,
        useHighPerformanceGpu: draft.useHighPerformanceGpu,
        preferredJavaPath: draft.preferredJavaPath,
        manualJavaPaths: draft.manualJavaPaths,
        javaAutoProvision: draft.javaAutoProvision,
        javaProvisionMajors: draft.javaProvisionMajors,
        launchWindowWidth: draft.launchWindowWidth,
        launchWindowHeight: draft.launchWindowHeight,
        launchFullscreen: draft.launchFullscreen,
        jvmArgs: draft.jvmArgs,
        themeAccent: draft.themeAccent,
        customBackground: draft.customBackground,
        titleText: draft.titleText,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={`overlay${variant === 'page' ? ' is-page' : ''}`} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`dialog${variant === 'page' ? ' is-page' : ''}`} role="dialog" aria-modal="true">
        <div className="dialog-head">
          <h2>设置</h2>
          <button type="button" className="ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="dialog-body">
          <div className="settings-intro">
            <strong>不填也能用：</strong>装游戏、装模组、查冲突、修崩溃全部离线可用。<br />
            想用满两个能力再填：<strong>模型 API Key</strong>（AI 对话）和<strong>微软 client_id</strong>（正版登录）。
          </div>

          <div className="settings-group-title">个性化</div>
          <label className="field">
            <span className="field-label">启动器标题文字</span>
            <input
              value={draft.titleText}
              onChange={(event) => update('titleText', event.target.value)}
              placeholder="方块鱼（留空用默认）"
              spellCheck={false}
            />
            <span className="field-hint">左上角显示的名字，随便改。</span>
          </label>

          <label className="field">
            <span className="field-label">主题强调色</span>
            <input
              type="color"
              value={/^#[0-9a-fA-F]{6}$/.test(draft.themeAccent) ? draft.themeAccent : '#4d6bfe'}
              onChange={(event) => update('themeAccent', event.target.value)}
              style={{ width: 64, height: 34, padding: 2, background: 'transparent', border: '1px solid var(--border)' }}
            />
            <span className="field-hint">影响按钮、高亮、边框等强调色（默认 DeepSeek 蓝）。</span>
          </label>

          <label className="field">
            <span className="field-label">自定义背景图</span>
            <div className="pack-row">
              <input
                value={draft.customBackground}
                onChange={(event) => update('customBackground', event.target.value)}
                placeholder="留空 = 用内置背景图（可粘贴图片绝对路径）"
                spellCheck={false}
              />
              <button
                type="button"
                className="ghost"
                onClick={async () => {
                  const picked = await window.qdo.dialog.pickFile('image')
                  if (picked) update('customBackground', picked)
                }}
              >
                选择…
              </button>
              {draft.customBackground ? (
                <button type="button" className="ghost tiny" onClick={() => update('customBackground', '')}>
                  恢复默认
                </button>
              ) : null}
            </div>
          </label>

          <div className="settings-group-title">更新与网络</div>
          <label className="field">
            <span className="field-label">更新清单地址（latest.json）</span>
            <input
              value={draft.updateFeedUrl}
              onChange={(event) => update('updateFeedUrl', event.target.value)}
              placeholder="留空 = 不联网检查更新"
              spellCheck={false}
            />
            <span className="field-hint">填你自己的 latest.json 地址即可启用自动更新：下载校验 sha256 后，退出时自动替换并重启。</span>
          </label>

          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.autoCheckUpdate}
              onChange={(event) => update('autoCheckUpdate', event.target.checked)}
            />
            <span>启动时自动检查更新</span>
          </label>

          <div className="settings-group-title">下载</div>
          <label className="field">
            <span className="field-label">下载源</span>
            <select
              value={draft.downloadSource}
              onChange={(event) => update('downloadSource', event.target.value as SettingsShape['downloadSource'])}
            >
              <option value="auto">自动（推荐：先测速，再选快的那个）</option>
              <option value="bmclapi">国内镜像 BMCLAPI（国内网络明显更快）</option>
              <option value="official">Mojang 官方源（海外网络更快）</option>
            </select>
            <span className="field-hint">
              游戏本体、库文件、贴图音效都从这里下。PCL 下载快，很大一部分就是默认走国内镜像 + 多线程分片——这里也是同样的做法。
            </span>
          </label>

          <label className="field">
            <span className="field-label">单文件分片线程数</span>
            <input
              type="number"
              min={1}
              max={16}
              value={draft.downloadThreads}
              onChange={(event) => update('downloadThreads', Math.max(1, Math.min(16, Number(event.target.value) || 4)))}
            />
            <span className="field-hint">大文件会切成几段同时下。1–2 省带宽，4–8 更快；网络差或镜像限速时调小。</span>
          </label>

          <div className="settings-group-title">游戏与启动</div>
          <label className="field">
            <span className="field-label">默认内存分配（MB）</span>
            <input
              type="number"
              min={512}
              max={32768}
              step={512}
              value={draft.memoryMb}
              onChange={(event) => update('memoryMb', Number(event.target.value) || 4096)}
            />
            <span className="field-hint">每个版本可以单独调整；整合包建议 4–8 GB，原版 2–4 GB 就够。</span>
          </label>

          <label className="field">
            <span className="field-label">离线登录玩家名</span>
            <input
              value={draft.playerName}
              onChange={(event) => update('playerName', event.target.value)}
              placeholder="Player"
              spellCheck={false}
            />
            <span className="field-hint">离线进游戏时显示的名字。登录微软账号后会自动改用正版 ID。</span>
          </label>

          <div className="settings-group-title">启动选项</div>
          <div className="settings-row">
            <label className="field">
              <span className="field-label">窗口宽 / 高（0 = 默认）</span>
              <div className="pack-row">
                <input
                  type="number"
                  min={0}
                  max={16384}
                  step={16}
                  value={draft.launchWindowWidth}
                  onChange={(event) => update('launchWindowWidth', Number(event.target.value) || 0)}
                />
                <span className="field-hint">×</span>
                <input
                  type="number"
                  min={0}
                  max={16384}
                  step={16}
                  value={draft.launchWindowHeight}
                  onChange={(event) => update('launchWindowHeight', Number(event.target.value) || 0)}
                />
              </div>
            </label>
            <label className="field field-inline">
              <input
                type="checkbox"
                checked={draft.launchFullscreen}
                onChange={(event) => update('launchFullscreen', event.target.checked)}
              />
              <span>启动时全屏</span>
            </label>
          </div>

          <label className="field">
            <span className="field-label">额外 JVM 参数</span>
            <input
              value={draft.jvmArgs}
              onChange={(event) => update('jvmArgs', event.target.value)}
              placeholder="例如 -XX:+UseG1GC"
              spellCheck={false}
            />
            <span className="field-hint">追加到游戏启动命令里（高级，不确定就留空）。</span>
          </label>

          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.isolatedMods}
              onChange={(event) => update('isolatedMods', event.target.checked)}
            />
            <span>版本隔离（每个版本的 mods / 资源包 / 光影各自独立）</span>
            <span className="field-hint">关闭后所有实例共用同一份 mods（PCL 里的「版本独立」）。切换后下次启动生效。</span>
          </label>

          <div className="settings-group-title">性能</div>
          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.useHighPerformanceGpu}
              disabled={gpuBusy}
              onChange={async (event) => {
                const enabled = event.target.checked
                update('useHighPerformanceGpu', enabled)
                setGpuBusy(true)
                try {
                  const result = await window.qdo.gpu.setEnabled(enabled)
                  if (!result.ok && result.message) onNotify?.(result.message)
                  else if (result.ok) onNotify?.(enabled ? `已开启高性能显卡（已应用到 ${result.applied} 个 Java）` : '已关闭高性能显卡')
                  setGpuStatus({ enabled, entries: result.applied })
                } catch (err) {
                  onNotify?.(`显卡设置失败：${err instanceof Error ? err.message : String(err)}`)
                } finally {
                  setGpuBusy(false)
                }
              }}
            />
            <span>使用高性能显卡（NVIDIA 独显优先跑游戏）</span>
            <span className="field-hint">
              {gpuBusy ? '正在写入显卡偏好…' : gpuStatus ? `当前：${gpuStatus.enabled ? '已开启' : '已关闭'} · 已应用到 ${gpuStatus.entries} 个 Java` : '开关会写入 Windows 显卡偏好，重启游戏后生效。'}
            </span>
          </label>

          <div className="settings-group-title">Java 运行环境</div>
          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.javaAutoProvision}
              onChange={(event) => update('javaAutoProvision', event.target.checked)}
            />
            <span>
              打开启动器时自动检查 Java {draft.javaProvisionMajors.join(' / ')}，缺了就在后台补齐
              （官方源失败会依次换 Adoptium / Microsoft / Azul）
            </span>
          </label>
          <div className="field-hint">{provisionText(javaProvision)}</div>
          {javaProvision && ['checking', 'downloading', 'extracting'].includes(javaProvision.status) ? (
            <div
              style={{
                height: 6,
                borderRadius: 3,
                background: 'rgba(255,255,255,0.10)',
                overflow: 'hidden',
                margin: '2px 0 10px',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(4, Math.min(100, javaProvision.percent))}%`,
                  background: 'var(--accent, #4ade80)',
                  transition: 'width .3s ease',
                }}
              />
            </div>
          ) : null}
          <div className="pack-row">
            <button
              type="button"
              className="ghost tiny"
              disabled={provisionBusy}
              onClick={async () => {
                if (typeof window.qdo === 'undefined') return
                setProvisionBusy(true)
                try {
                  const report = await window.qdo.java.retryProvision()
                  onNotify?.(report.ok ? `Java 自检：${report.summary}` : `Java 补全失败：${report.summary}`)
                  setJavas(await window.qdo.java.list())
                } catch (err) {
                  onNotify?.(`补全失败：${err instanceof Error ? err.message : String(err)}`)
                } finally {
                  setProvisionBusy(false)
                }
              }}
            >
              {provisionBusy ? '正在补全…' : '立即检查并补全'}
            </button>
            {javaProvision?.attempts?.length ? (
              <span className="field-hint">
                已试 {javaProvision.attempts.map((item) => `${item.source}${item.ok ? '✓' : '✕'}`).join(' ')}
              </span>
            ) : null}
          </div>
          {javas.length === 0 ? (
            <div className="field-hint">正在检测本机 Java…（没检测到就点下面「手动添加」）</div>
          ) : (
            javas.map((java) => (
              <label className="field field-inline" key={java.path}>
                <input
                  type="radio"
                  name="java-pref"
                  checked={draft.preferredJavaPath === java.path}
                  onChange={() => update('preferredJavaPath', java.path)}
                />
                <span>
                  Java {java.major}（{java.version}）· {java.source}
                  {java.preferred ? <em className="field-hint"> · 推荐</em> : null}
                </span>
              </label>
            ))
          )}
          <div className="pack-row">
            <button
              type="button"
              className="ghost"
              onClick={async () => {
                const picked = await window.qdo.dialog.pickFile('java')
                if (!picked) return
                try {
                  const info = await window.qdo.java.addManual(picked)
                  setJavas((prev) => [...prev.filter((item) => item.path !== info.path), info])
                  update('manualJavaPaths', [...new Set([...draft.manualJavaPaths, info.path])])
                  onNotify?.(`已添加 Java ${info.major}（${info.version}）`)
                } catch (err) {
                  onNotify?.(`添加 Java 失败：${err instanceof Error ? err.message : String(err)}`)
                }
              }}
            >
              + 手动添加 Java
            </button>
            <button type="button" className="ghost tiny" onClick={() => update('preferredJavaPath', '')}>
              自动选择
            </button>
          </div>
          <div className="pack-row">
            <select value={javaDlMajor} onChange={(event) => setJavaDlMajor(Number(event.target.value))} disabled={javaDlBusy}>
              {[8, 16, 17, 21, 25].map((major) => (
                <option key={major} value={major}>
                  Java {major}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ghost"
              disabled={javaDlBusy}
              onClick={async () => {
                setJavaDlBusy(true)
                try {
                  const info = await window.qdo.java.installRuntime(javaDlMajor)
                  setJavas((prev) => [...prev.filter((item) => item.path !== info.path), info])
                  update('preferredJavaPath', info.path)
                  onNotify?.(`已下载 Java ${info.major}（${info.version}）并设为首选`)
                } catch (err) {
                  onNotify?.(`下载 Java 失败：${err instanceof Error ? err.message : String(err)}`)
                } finally {
                  setJavaDlBusy(false)
                }
              }}
            >
              {javaDlBusy ? '下载中…（看主界面进度）' : '下载官方 Java'}
            </button>
          </div>

          <div className="settings-group-title">AI 助手</div>
          <label className="field">
            <span className="field-label">模型 API Key（只存本地）</span>
            <input
              type="password"
              value={draft.apiKey}
              onChange={(event) => update('apiKey', event.target.value)}
              placeholder="sk-... （DeepSeek / 任意 OpenAI 兼容服务）"
              spellCheck={false}
            />
            <span className="field-hint">只保存在本机，不会上传。没填也能装游戏、修崩溃，只是 AI 对话框不能说话。</span>
          </label>

          <label className="field">
            <span className="field-label">模型接口地址</span>
            <input
              value={draft.llmBaseUrl}
              onChange={(event) => update('llmBaseUrl', event.target.value)}
              placeholder="https://api.deepseek.com/v1"
              spellCheck={false}
            />
            <span className="field-hint">默认是 DeepSeek；任何 OpenAI 兼容的 /chat/completions 地址都行。</span>
          </label>

          <label className="field">
            <span className="field-label">模型名</span>
            <input
              value={draft.llmModel}
              onChange={(event) => update('llmModel', event.target.value)}
              placeholder="deepseek-chat"
              spellCheck={false}
            />
            <span className="field-hint">
              要让 AI 动手（写插件/读写文件/装模组）必须用支持工具调用的模型。harness 同款的 deepseek-v4-pro / deepseek-flash 已验证支持工具调用，效果最好。
            </span>
          </label>

          <label className="field">
            <span className="field-label">快速切换模型</span>
            <select
              value={
                ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'].includes(draft.llmModel)
                  ? draft.llmModel
                  : '__custom__'
              }
              onChange={(event) => {
                if (event.target.value !== '__custom__') update('llmModel', event.target.value)
              }}
            >
              <option value="deepseek-v4-pro">deepseek-v4-pro（harness 同款，推荐）</option>
              <option value="deepseek-flash">deepseek-flash（harness 同款，更快）</option>
              <option value="deepseek-chat">deepseek-chat（通用）</option>
              <option value="deepseek-reasoner">deepseek-reasoner（推理强，可能不支持工具调用）</option>
              <option value="__custom__">自定义（用上面的「模型名」）</option>
            </select>
          </label>

          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.confirmDangerousOps}
              onChange={(event) => update('confirmDangerousOps', event.target.checked)}
            />
            <span>AI 执行危险操作前先问我（结束游戏 / 删插件 / 写文件 / 重启等）</span>
            <span className="field-hint">开着更安全：AI 会先说要做什么，你回复「确认」它才执行。</span>
          </label>

          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.allowDangerousAiTools}
              onChange={(event) => {
                if (
                  event.target.checked &&
                  !window.confirm(
                    '开启后 AI 可以在这台电脑上：\n· 执行任意 PowerShell 命令\n· 修改启动器源码并重新构建\n· 回滚源码\n\n出错可能导致启动器起不来（可用「系统 → 源码回滚」恢复）。\n确定要开启吗？',
                  )
                ) {
                  return
                }
                update('allowDangerousAiTools', event.target.checked)
              }}
            />
            <span>允许 AI 执行系统命令 / 修改启动器源码（高风险，默认关闭）</span>
            <span className="field-hint">
              关着时 AI 只能操作启动器内的东西；开启后会多出 run_shell / write_source_file / rebuild_launcher / rollback_source 四个工具。
            </span>
          </label>

          <div className="settings-group-title">隐私与统计</div>
          <label className="field field-inline">
            <input
              type="checkbox"
              checked={draft.telemetry}
              onChange={(event) => update('telemetry', event.target.checked)}
            />
            <span>发送匿名使用统计（设备随机 ID，不含账号与文件路径）</span>
          </label>
          <p className="field-hint">关掉后本地事件仍记录，但不会上传。</p>

          <div className="settings-group-title">微软账号（正版登录）</div>
          <div className="field">
            <span className="field-label">微软账号（正版登录）</span>
            {accounts.length > 0 ? (
              <div className="account-list">
                {accounts.map((entry) => (
                  <div className="account-item" key={entry.uuid}>
                    <span className={`account-name ${entry.active ? 'is-ms' : ''}`}>
                      {entry.name}
                      <small>
                        {entry.active ? ' · 当前' : ''}
                        {entry.tokenStorage === 'encrypted' ? ' · 令牌已加密' : ' · 令牌未加密'}
                      </small>
                    </span>
                    <div className="account-actions">
                      {!entry.active ? (
                        <button type="button" className="ghost tiny" onClick={() => void switchAccount(entry.uuid)} disabled={authBusy}>
                          切换
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ghost tiny danger"
                        onClick={() => void removeAccount(entry.uuid)}
                        disabled={authBusy}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="account-row">
                <span className="account-name">离线 · {draft.playerName || 'Player'}</span>
              </div>
            )}
            <div className="account-row">
              <button type="button" className="primary" onClick={() => void loginMicrosoft()} disabled={authBusy}>
                {authBusy ? '登录中…' : '登录微软账号（添加）'}
              </button>
            </div>
            {device ? (
              <div className="device-code">
                在浏览器打开 <strong>{device.verificationUri}</strong>，输入代码 <strong>{device.userCode}</strong>
              </div>
            ) : null}
            {authError ? <span className="field-hint">{authError}</span> : null}
          </div>

          <label className="field">
            <span className="field-label">微软登录 client_id</span>
            <input
              value={draft.msClientId}
              onChange={(event) => update('msClientId', event.target.value)}
              placeholder="Azure 应用（公共客户端）的 Application ID"
              spellCheck={false}
            />
            <span className="field-hint">留空 = 只能离线登录。登录后的令牌用 Windows DPAPI 加密，只存本机。</span>
          </label>

          <div className="settings-group-title">内容与插件市场</div>
          <label className="field">
            <span className="field-label">CurseForge API Key（只存本地）</span>
            <input
              type="password"
              value={draft.curseforgeApiKey}
              onChange={(event) => update('curseforgeApiKey', event.target.value)}
              placeholder="$2a$10$...（在 console.curseforge.com → API Keys 创建）"
              spellCheck={false}
            />
            <span className="field-hint">
              填了才能在下载中心搜 CurseForge 的模组/资源包/光影，也能解析需要联网下载的 CurseForge 整合包。留空只影响这些，不影响装游戏。
            </span>
            <div className="pack-row">
              <button
                type="button"
                className="ghost"
                disabled={cfTesting}
                onClick={async () => {
                  setCfTesting(true)
                  setCfResult(null)
                  try {
                    const result = await window.qdo.content.testCurseForge()
                    const parts: string[] = []
                    if (result.basicOk) parts.push('基础接口 OK')
                    if (result.detailOk) parts.push('详情/文件 OK')
                    if (result.searchOk) parts.push('搜索 OK')
                    const prefix = result.ok ? 'Key 可用' : parts.length > 0 ? 'Key 部分可用' : 'Key 不可用'
                    const detail = result.searchOk || !result.searchError ? '' : `；搜索不可用：${result.searchError}`
                    const head = result.error ? `：${result.error}` : `：${parts.join(' / ') || '没有可用的接口'}${detail}`
                    setCfResult({ ok: result.ok, text: `${prefix}${head}（${result.ms ?? 0}ms）` })
                  } catch (err) {
                    setCfResult({ ok: false, text: err instanceof Error ? err.message : String(err) })
                  } finally {
                    setCfTesting(false)
                  }
                }}
              >
                {cfTesting ? '测试中…' : '测试 Key'}
              </button>
              {cfResult ? <span className={`cf-test-result ${cfResult.ok ? 'is-ok' : 'is-warn'}`}>{cfResult.text}</span> : null}
            </div>
          </label>

          <label className="field">
            <span className="field-label">插件市场 feed 地址</span>
            <input
              value={draft.marketUrl}
              onChange={(event) => update('marketUrl', event.target.value)}
              placeholder="https://cdn.example.com/qdoqmc/market.json"
              spellCheck={false}
            />
            <span className="field-hint">留空 = 不启用市场。只建议使用你信任的 feed。</span>
          </label>

          <label className="field">
            <span className="field-label">市场公钥（Ed25519 PEM）</span>
            <textarea
              className="field-textarea"
              value={draft.marketPublicKey}
              onChange={(event) => update('marketPublicKey', event.target.value)}
              placeholder="-----BEGIN PUBLIC KEY----- ..."
              spellCheck={false}
            />
            <span className="field-hint">配置后强制验签；留空 = 开发模式（不校验签名）。</span>
          </label>
        </div>

        <div className="dialog-foot">
          <button type="button" className="ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" onClick={() => void submit()} disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
