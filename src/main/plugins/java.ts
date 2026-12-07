/**
 * Java 运行时：探测本机 JDK + 按 MC 版本要求匹配 + 必要时下载 Mojang 官方运行时。
 * 参照 docs/RESEARCH-P1-P2.md §1.5。
 */
import { execFile } from 'node:child_process'
import { existsSync, type Dirent } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  JavaProvisionAttempt,
  JavaProvisionReport,
  JavaProvisionState,
  JavaRuntimeInfo,
  TaskProgress,
} from '../../shared/types'
import { Downloader } from '../lib/downloader'
import { ensureDir, readJson } from '../lib/fsx'
import { ARCHIVE_SOURCES, detectArch } from '../lib/java-sources'
import { definePlugin, use, type LauncherPlugin } from '../plugin-kit'
import type { LogService } from './logger'
import type { PathsService } from './paths'
import type { SettingsService } from './settings'

const execFileAsync = promisify(execFile)
const JAVA_RUNTIME_ALL = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json'
const USER_AGENT = 'QDOQMC/0.1.0 (+https://qdoqmc.example/contact)'

interface RuntimeAll {
  [platform: string]: Record<
    string,
    { manifest: { url: string; sha1: string; size: number }; version: { name: string } }[]
  >
}

interface RuntimeManifest {
  files: Record<string, { type: 'file' | 'directory' | 'link'; downloads?: { raw?: { url: string; sha1: string; size: number } }; executable?: boolean; target?: string }>
}

export type { JavaProvisionReport }

export interface JavaService {
  detect(force?: boolean): Promise<JavaRuntimeInfo[]>
  select(major: number): Promise<JavaRuntimeInfo | undefined>
  /** 本地没有匹配的主版本时，下载 Mojang 运行时并返回它 */
  ensure(component: string, major: number, taskId: string): Promise<JavaRuntimeInfo>
  setProgressSink(sink: ((progress: TaskProgress) => void) | null): void
  /** P31：探测一个 java.exe 并追加进 manualJavaPaths（去重），返回探测结果 */
  addManual(exePath: string): Promise<JavaRuntimeInfo>
  /** P31：把首选 Java 设为指定路径（写入 settings.preferredJavaPath） */
  setPreferred(exePath: string): void
  /** P31：手动下载指定主版本的 Mojang 官方 Java 运行时（8/16/17/21/25） */
  installRuntime(major: number): Promise<JavaRuntimeInfo>
  /**
   * P42：启动时的后台自检。缺哪个主版本就补哪个：
   * 先 Mojang 精简运行时，再依次试 Adoptium / Microsoft / Azul 的整包 zip。
   * 已存在则直接跳过；不修改用户手动设置的首选 Java。
   */
  autoProvision(opts?: { majors?: number[]; force?: boolean; reason?: string }): Promise<JavaProvisionReport>
  /** P42：给设置页轮询的实时状态 */
  provisionStatus(): JavaProvisionState
  /** P42：设置页「重试」按钮，忽略开关强制再跑一次 */
  retryProvision(): Promise<JavaProvisionReport>
}

function parseMajor(version: string): number {
  const parts = version.split(/[._-]/)
  if (parts[0] === '1' && parts.length > 1) return Number.parseInt(parts[1], 10) || 0
  return Number.parseInt(parts[0], 10) || 0
}

async function probe(exe: string, source: JavaRuntimeInfo['source'], preferredPath: string): Promise<JavaRuntimeInfo | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(exe, ['-XshowSettings:properties', '-version'], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
    const text = `${stdout}\n${stderr}`
    const versionMatch = /java\.version\s*=\s*([0-9][0-9._]*)/.exec(text)
    const homeMatch = /java\.home\s*=\s*(.+)/.exec(text)
    if (!versionMatch) return undefined
    const version = versionMatch[1]
    const home = homeMatch ? homeMatch[1].trim() : path.dirname(path.dirname(exe))
    return {
      path: exe,
      home,
      version,
      major: parseMajor(version),
      source,
      preferred: preferredPath ? exe.toLowerCase() === preferredPath.toLowerCase() : false,
    }
  } catch {
    return undefined
  }
}

function candidateDirs(): string[] {
  const env = process.env
  const dirs = new Set<string>()
  const pf = env.ProgramFiles ?? 'C:\\Program Files'
  const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const vendors = ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'Microsoft', 'Zulu', 'BellSoft', 'Amazon Corretto', 'Semeru', 'Temurin']
  for (const vendor of vendors) {
    dirs.add(path.join(pf, vendor))
    dirs.add(path.join(pf86, vendor))
  }
  dirs.add(path.join(os.homedir(), '.jdks'))
  return [...dirs]
}

/**
 * 单个源的时间上限：整体 4 分钟，另外 75 秒没有任何数据就判死。
 * Downloader 自己的重试阶梯（分片 × 3 次 × 60s 空闲超时）最长要 6 分钟才放弃，
 * 所以这里用 Promise.race 做硬超时，不等它自己收场。
 */
const SOURCE_DEADLINE_MS = 4 * 60 * 1000
const STALL_LIMIT_MS = 75 * 1000

/**
 * 解压 JDK 压缩包。
 * 优先用系统自带的 bsdtar（Windows 10 1803+ 都有）：流式解压，不会像 adm-zip
 * 那样把 200MB 整个读进内存；没有 tar 的精简系统才退回 adm-zip。
 */
async function extractZip(zipPath: string, dest: string): Promise<void> {
  await rm(dest, { recursive: true, force: true })
  await ensureDir(dest)
  try {
    await execFileAsync('tar', ['-xf', zipPath, '-C', dest], {
      timeout: 10 * 60 * 1000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    return
  } catch {
    const AdmZip = (await import('adm-zip')).default
    new AdmZip(zipPath).extractAllTo(dest, true)
  }
}

/** JDK 压缩包通常带一层版本目录（jdk-21.0.13+9/），逐层找 bin/java.exe。 */
async function findJavaExe(root: string): Promise<string | undefined> {
  const direct = path.join(root, 'bin', 'java.exe')
  if (existsSync(direct)) return direct

  const walk = async (dir: string, depth: number): Promise<string | undefined> => {
    if (depth > 2) return undefined
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return undefined
    }
    const candidate = path.join(dir, 'bin', 'java.exe')
    if (existsSync(candidate)) return candidate
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const found = await walk(path.join(dir, entry.name), depth + 1)
      if (found) return found
    }
    return undefined
  }

  return walk(root, 0)
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export function createJavaPlugin(): LauncherPlugin<void> {  return definePlugin('java', () => (ctx) => {
    const paths = use<PathsService>(ctx, 'paths')
    const log = use<LogService>(ctx, 'log')
    const settings = use<SettingsService>(ctx, 'settings')

    let cache: { at: number; list: JavaRuntimeInfo[] } | null = null
    let sink: ((progress: TaskProgress) => void) | null = null

    async function detect(force = false): Promise<JavaRuntimeInfo[]> {
      if (!force && cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.list
      const seen = new Set<string>()
      const result: JavaRuntimeInfo[] = []

      const addCandidate = (exe: string | undefined, source: JavaRuntimeInfo['source']) => {
        if (!exe || !existsSync(exe)) return
        const key = exe.toLowerCase()
        if (seen.has(key)) return
        seen.add(key)
        result.push({ path: exe, home: path.dirname(path.dirname(exe)), version: '?', major: 0, source })
      }

      // 1) JAVA_HOME / JDK_HOME
      for (const key of ['JAVA_HOME', 'JDK_HOME'] as const) {
        const home = process.env[key]
        if (home) {
          addCandidate(path.join(home, 'bin', 'java.exe'), 'env')
          addCandidate(path.join(home, 'bin', 'java'), 'env')
        }
      }

      // 2) PATH
      try {
        const { stdout } = await execFileAsync('where', ['java'], { timeout: 4000, windowsHide: true })
        for (const line of stdout.split(/\r?\n/)) {
          const exe = line.trim()
          if (exe) addCandidate(exe, 'path')
        }
      } catch {
        /* 没有 java 在 PATH 里 */
      }

      // 3) 常见安装目录
      for (const dir of candidateDirs()) {
        if (!existsSync(dir)) continue
        try {
          const entries = await readdir(dir, { withFileTypes: true })
          for (const entry of entries) {
            if (!entry.isDirectory()) continue
            addCandidate(path.join(dir, entry.name, 'bin', 'java.exe'), 'common')
          }
        } catch {
          /* 无权限等 */
        }
        // 部分发行版把 exe 放在 bin 下一层（如 Java\jdk-21\bin）
      }

      // 4) Mojang 已下载的运行时
      try {
        const components = await readdir(paths.runtimes, { withFileTypes: true })
        for (const comp of components) {
          if (!comp.isDirectory()) continue
          const versions = await readdir(path.join(paths.runtimes, comp.name), { withFileTypes: true })
          for (const ver of versions) {
            if (!ver.isDirectory()) continue
            addCandidate(path.join(paths.runtimes, comp.name, ver.name, 'bin', 'java.exe'), 'mojang')
          }
        }
      } catch {
        /* 还没有下载过 */
      }

      // 5) 手动添加的 Java（P31）：显式意图优先，覆盖同名自动发现的 source 标签
      const preferredPath = settings.get('preferredJavaPath')
      for (const exe of settings.get('manualJavaPaths')) {
        if (!exe || !existsSync(exe)) continue
        const key = exe.toLowerCase()
        const existing = result.find((info) => info.path.toLowerCase() === key)
        if (existing) {
          existing.source = 'manual'
        } else {
          seen.add(key)
          result.push({ path: exe, home: path.dirname(path.dirname(exe)), version: '?', major: 0, source: 'manual' })
        }
      }

      // 逐个探测真实版本
      const probed: JavaRuntimeInfo[] = []
      for (const info of result) {
        const real = await probe(info.path, info.source, preferredPath)
        if (real) probed.push(real)
      }
      probed.sort((a, b) => {
        if (a.preferred && !b.preferred) return -1
        if (!a.preferred && b.preferred) return 1
        return b.major - a.major
      })
      cache = { at: Date.now(), list: probed }
      log.info('java', 'Java 运行时探测完成', { count: probed.length, majors: probed.map((j) => j.major) })
      return probed
    }

    async function select(major: number): Promise<JavaRuntimeInfo | undefined> {
      const all = await detect()
      const preferred = all.find((j) => j.preferred)
      if (preferred && preferred.major >= major) return preferred
      const exact = all.find((j) => j.major === major)
      if (exact) return exact
      const newer = all.filter((j) => j.major > major).sort((a, b) => a.major - b.major)
      return newer[0]
    }

    /** 官方 Mojang 运行时下载（多文件清单），失败由外层 `ensure` 兜底到备选源。 */
    async function ensureOfficial(component: string, major: number, taskId: string): Promise<JavaRuntimeInfo> {
      const existing = await select(major)
      if (existing && existing.major === major) return existing

      const emit = (done: number, total: number, bytes = 0, message?: string) =>
        sink?.({ taskId, kind: 'install', stage: 'libraries', done, total, bytes, message })
      emit(0, 1, 0, `下载 Java ${major} 运行时`)

      const platform =
        process.arch === 'x64' ? 'windows-x64' : process.arch === 'arm64' ? 'windows-arm64' : 'windows-x86'
      const res = await fetch(JAVA_RUNTIME_ALL, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) })
      if (!res.ok) throw new Error(`Java 运行时清单获取失败: HTTP ${res.status}`)
      const all = (await res.json()) as RuntimeAll
      const entry = all[platform]?.[component]?.[0]
      if (!entry) throw new Error(`没有找到 Java 组件 ${component}（平台 ${platform}）`)

      const manifestDest = path.join(paths.meta, 'java-runtime', `${component}.json`)
      await ensureDir(path.dirname(manifestDest))
      await new Downloader({ cacheDir: paths.downloads, concurrency: 1 }).fetchOne({
        url: entry.manifest.url,
        dest: manifestDest,
        sha1: entry.manifest.sha1,
        size: entry.manifest.size,
        label: `java manifest ${component}`,
      })
      const manifest = await readJson<RuntimeManifest | undefined>(manifestDest, undefined)
      if (!manifest?.files) throw new Error('Java 运行时 manifest 解析失败')

      const targetRoot = path.join(paths.runtimes, component, entry.version.name)
      const specs = Object.entries(manifest.files)
        .filter(([, file]) => file.type === 'file' && file.downloads?.raw)
        .map(([rel, file]) => ({
          url: file.downloads!.raw!.url,
          dest: path.join(targetRoot, ...rel.split('/')),
          sha1: file.downloads!.raw!.sha1,
          size: file.downloads!.raw!.size,
          label: rel,
        }))

      const downloader = new Downloader({
        cacheDir: paths.downloads,
        concurrency: 8,
        onProgress: (done, total, bytes) => emit(done, total, bytes, '下载 Java 运行时'),
        onVerbose: (message, data) => log.warn('java', message, data),
      })
      const stats = await downloader.downloadAll(specs)
      if (stats.failed.length > 0) {
        throw new Error(`Java 运行时下载失败：${stats.failed.length} 个文件（首个：${stats.failed[0].label}）`)
      }

      cache = null
      const info = await probe(path.join(targetRoot, 'bin', 'java.exe'), 'mojang', settings.get('preferredJavaPath'))
      if (!info) throw new Error('Java 运行时下载完成但无法执行')
      log.info('java', '已下载 Mojang Java 运行时', { component, version: entry.version.name, major: info.major })
      return info
    }

    /**
     * 对外入口：先走官方，官方清单/文件拿不到就换整包备选源。
     * 「点启动游戏时官网正好挂了」也不会卡死，这正是用户反馈的那个洞。
     */
    async function ensure(component: string, major: number, taskId: string): Promise<JavaRuntimeInfo> {
      const existing = await select(major)
      if (existing && existing.major === major) return existing
      try {
        return await ensureOfficial(component, major, taskId)
      } catch (err) {
        log.warn('java', 'Mojang 运行时不可用，改用备选源', {
          component,
          major,
          error: errorText(err),
        })
        return installFromArchive(major, taskId)
      }
    }

    async function addManual(exePath: string): Promise<JavaRuntimeInfo> {
      const trimmed = exePath.trim()
      if (!trimmed) throw new Error('请提供 java.exe / javaw.exe 路径')
      const info = await probe(trimmed, 'manual', settings.get('preferredJavaPath'))
      if (!info) throw new Error('无法探测该 Java 运行时（确认路径指向可执行的 java.exe/javaw.exe）')
      const existing = settings.get('manualJavaPaths')
      if (!existing.some((p) => p.toLowerCase() === trimmed.toLowerCase())) {
        settings.patch({ manualJavaPaths: [...existing, trimmed] })
      }
      cache = null
      log.info('java', '已手动添加 Java', { path: trimmed, major: info.major })
      return info
    }

    function setPreferred(exePath: string): void {
      settings.patch({ preferredJavaPath: exePath.trim() })
      cache = null
      log.info('java', '已设置首选 Java', { path: exePath.trim() })
    }

    /** 主版本 → Mojang 运行时组件名（Minecraft 版本 JSON 里 javaVersion.component 的实际取值） */
    const COMPONENT_BY_MAJOR: Record<number, string> = {
      8: 'jre-legacy',
      16: 'java-runtime-alpha',
      17: 'java-runtime-beta',
      21: 'java-runtime-gamma',
      25: 'java-runtime-delta',
    }

    async function installRuntime(major: number): Promise<JavaRuntimeInfo> {
      const component = COMPONENT_BY_MAJOR[major]
      if (!component) {
        throw new Error(`暂不支持自动下载 Java ${major}，请手动添加；支持的版本：8 / 16 / 17 / 21 / 25`)
      }
      const info = await ensure(component, major, `java-install-${major}-${Date.now()}`)
      settings.patch({ preferredJavaPath: info.path })
      cache = null
      log.info('java', '已下载并设为首选 Java', { major: info.major, path: info.path })
      return info
    }

    // ---- P42：启动自检 + 后台补全 ---------------------------------------------
    let provisionState: JavaProvisionState = {
      status: 'idle',
      major: null,
      source: null,
      percent: 0,
      message: '尚未检查',
      installed: [],
      attempts: [],
      updatedAt: Date.now(),
    }
    let inflight: Promise<JavaProvisionReport> | null = null

    const setState = (patch: Partial<JavaProvisionState>): void => {
      provisionState = { ...provisionState, ...patch, updatedAt: Date.now() }
    }

    const pushAttempt = (attempt: JavaProvisionAttempt): void => {
      setState({ attempts: [...provisionState.attempts, attempt] })
    }

    /** 整包路线：Adoptium → Microsoft → Azul，任一成功即返回。 */
    async function installFromArchive(major: number, taskId: string): Promise<JavaRuntimeInfo> {
      const arch = detectArch()
      let lastError = ''

      for (const source of ARCHIVE_SOURCES) {
        const started = Date.now()
        setState({
          status: 'downloading',
          major,
          source: source.id,
          percent: 2,
          message: `正在联系 ${source.label}`,
        })

        let archive: Awaited<ReturnType<typeof source.resolve>>
        try {
          archive = await source.resolve(major, arch)
        } catch (err) {
          archive = undefined
          lastError = `${source.label}: ${errorText(err)}`
        }

        if (!archive) {
          pushAttempt({
            source: source.id,
            label: source.label,
            ok: false,
            error: lastError || '该源没有对应版本/架构的安装包',
            ms: Date.now() - started,
          })
          continue
        }

        const dest = path.join(paths.tmp, `java-${major}-${source.id}.zip`)
        try {
          await ensureDir(paths.tmp)
          const expected = archive.size ?? 0
          sink?.({
            taskId,
            kind: 'install',
            stage: 'java',
            done: 0,
            total: expected,
            bytes: 0,
            message: `下载 Java ${major}（${source.label}）`,
          })

          const controller = new AbortController()
          let lastGrewAt = Date.now()
          let seen = 0
          let watchdogFired = false
          let failDeadline: (err: Error) => void = () => undefined
          const deadlinePromise = new Promise<never>((_, reject) => {
            failDeadline = reject
          })
          const giveUp = (message: string) => {
            if (watchdogFired) return
            watchdogFired = true
            controller.abort()
            failDeadline(new Error(message))
          }
          const deadline = setTimeout(() => giveUp('下载超时（超过 4 分钟）'), SOURCE_DEADLINE_MS)
          // 不看文件大小（Downloader 写的是 .part，stat 目标文件会一直失败），
          // 只看 onProgress 有没有在动：75 秒一个字节都没来就判死换源。
          const timer = setInterval(() => {
            if (Date.now() - lastGrewAt > STALL_LIMIT_MS) giveUp('下载卡住（75 秒没有数据）')
          }, 2_000)

          try {
            await Promise.race([
              new Downloader({
                cacheDir: paths.downloads,
                concurrency: 4,
                signal: controller.signal,
                onProgress: (_done, _total, bytes) => {
                  // 只有真正拿到新字节才算「还在动」：分片下载器会定时发进度，
                  // 即便零字节也会回调，用它刷新时间戳会让看门狗永远不触发。
                  if (bytes > seen) {
                    seen = bytes
                    lastGrewAt = Date.now()
                  }
                  if (expected > 0) {
                    setState({ percent: Math.min(88, 2 + Math.round((seen / expected) * 86)) })
                  }
                },
              }).fetchOne({
                url: archive.url,
                dest,
                size: archive.size,
                label: `Java ${major} (${archive.label})`,
              }),
              deadlinePromise,
            ])
          } finally {
            clearTimeout(deadline)
            clearInterval(timer)
          }

          setState({ status: 'extracting', percent: 90, message: `解压 ${archive.label}` })
          const target = path.join(paths.runtimes, `auto-${source.id}-${major}`)
          await extractZip(dest, target)

          const exe = await findJavaExe(target)
          if (!exe) throw new Error('解压后没有找到 bin/java.exe')

          const info = await probe(exe, 'auto', settings.get('preferredJavaPath'))
          if (!info) throw new Error('解压出来的 java 无法执行')
          if (info.major !== major) throw new Error(`版本不符：期望 ${major}，实际拿到 ${info.major}`)

          await rm(dest, { force: true }).catch(() => undefined)
          pushAttempt({ source: source.id, label: archive.label, ok: true, ms: Date.now() - started })
          cache = null
          log.info('java', '已从备选源安装 Java', {
            major: info.major,
            source: source.id,
            version: archive.version,
            path: info.path,
          })
          return info
        } catch (err) {
          lastError = errorText(err)
          // 失败的包要清掉，不然下次一上来就是个半截 zip
          await rm(dest, { force: true }).catch(() => undefined)
          await rm(`${dest}.part`, { force: true }).catch(() => undefined)
          pushAttempt({
            source: source.id,
            label: source.label,
            ok: false,
            error: lastError,
            ms: Date.now() - started,
          })
          log.warn('java', '备选源安装失败，换下一个', { source: source.id, major, error: lastError })
        }
      }

      throw new Error(lastError || '所有备选源都没能装上')
    }

    async function runProvision(opts?: {
      majors?: number[]
      force?: boolean
      reason?: string
    }): Promise<JavaProvisionReport> {
      const force = opts?.force ?? false
      if (!force && !settings.get('javaAutoProvision')) {
        const summary = '自动补全已关闭（设置 → Java）'
        setState({ status: 'skipped', message: summary, summary })
        return { ok: true, installed: [], satisfied: [], attempts: [], summary }
      }

      const targets = (opts?.majors ?? settings.get('javaProvisionMajors') ?? [21, 17])
        .filter((major) => Number.isFinite(major) && major >= 8)
        .slice(0, 4)
      if (targets.length === 0) {
        const summary = '没有需要保证的 Java 主版本'
        setState({ status: 'skipped', message: summary, summary })
        return { ok: true, installed: [], satisfied: [], attempts: [], summary }
      }

      setState({
        status: 'checking',
        percent: 0,
        message: '正在检查本机 Java',
        installed: [],
        attempts: [],
        summary: undefined,
        major: null,
        source: null,
      })
      log.info('java', '开始启动自检', { targets, reason: opts?.reason ?? 'manual' })

      const all = await detect(true)
      const installed: { major: number; path: string }[] = []
      const satisfied: number[] = []
      const failures: string[] = []
      const taskId = `java-auto-${Date.now()}`

      for (const major of targets) {
        if (all.some((runtime) => runtime.major === major)) {
          satisfied.push(major)
          continue
        }

        // 1) Mojang 官方精简运行时（体积最小，多文件清单）
        const component = COMPONENT_BY_MAJOR[major]
        if (component) {
          const started = Date.now()
          try {
            setState({ status: 'downloading', major, source: 'mojang', percent: 3, message: `下载 Mojang Java ${major} 运行时` })
            const info = await ensure(component, major, taskId)
            if (info.major !== major) throw new Error(`版本不符：期望 ${major}，实际 ${info.major}`)
            pushAttempt({
              source: 'mojang',
              label: `Mojang java-runtime (${component})`,
              ok: true,
              ms: Date.now() - started,
            })
            installed.push({ major, path: info.path })
            setState({ installed: [...installed], percent: 100, message: `Java ${major} 已就绪` })
            continue
          } catch (err) {
            pushAttempt({
              source: 'mojang',
              label: `Mojang java-runtime (${component})`,
              ok: false,
              error: errorText(err),
              ms: Date.now() - started,
            })
          }
        }

        // 2) 整包源兜底
        try {
          const info = await installFromArchive(major, taskId)
          installed.push({ major, path: info.path })
          setState({ installed: [...installed], percent: 100, message: `Java ${major} 已就绪` })
        } catch (err) {
          failures.push(`Java ${major}：${errorText(err)}`)
        }
      }

      await detect(true)
      const ok = failures.length === 0
      const parts: string[] = []
      if (satisfied.length) parts.push(`已存在 ${satisfied.join('/')}`)
      if (installed.length) parts.push(`新装 ${installed.map((item) => item.major).join('/')}`)
      if (failures.length) parts.push(`失败 ${failures.length} 个`)
      const summary = ok
        ? parts.join('，') || 'Java 已齐备'
        : `${parts.join('，')}；${failures.join('；')}`

      setState({
        status: ok ? 'done' : 'failed',
        major: null,
        percent: ok ? 100 : provisionState.percent,
        message: summary,
        summary,
        installed: [...installed],
      })
      log.info('java', '启动自检结束', {
        ok,
        satisfied,
        installed: installed.map((item) => item.major),
        failures,
      })

      return { ok, installed, satisfied, attempts: provisionState.attempts, summary }
    }

    async function autoProvision(opts?: {
      majors?: number[]
      force?: boolean
      reason?: string
    }): Promise<JavaProvisionReport> {
      if (inflight) return inflight
      const task = runProvision(opts).finally(() => {
        inflight = null
      })
      inflight = task
      return task
    }

    ctx.provide('java', {
      detect,
      select,
      ensure,
      setProgressSink: (next) => {
        sink = next
      },
      addManual,
      setPreferred,
      installRuntime,
      autoProvision,
      provisionStatus: () => ({ ...provisionState, attempts: [...provisionState.attempts], installed: [...provisionState.installed] }),
      retryProvision: () => autoProvision({ force: true, reason: 'retry' }),
    } satisfies JavaService)
  })
}
