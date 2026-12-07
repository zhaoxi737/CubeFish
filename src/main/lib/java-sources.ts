/**
 * Java 21/17 的备选下载源。
 *
 * 官方 Mojang 运行时（java-runtime-gamma/beta）在 java.ts 里单独处理：它是多文件清单，
 * 体积小（约 60MB），但在国内经常连不上 launchermeta 或 piston-data。
 * 这里补的是「整包 zip」路线：Adoptium（Temurin）→ Microsoft OpenJDK → Azul Zulu。
 *
 * 每个源的 resolve() 都可能返回 undefined（没有对应架构的包 / 接口挂了），
 * 调用方按顺序试下一个即可。所有请求都带超时，不会挂住主进程。
 */

export type JavaArch = 'x64' | 'x86' | 'aarch64'

export interface JavaArchive {
  /** 源 id，也用作解压目录名 */
  source: 'adoptium' | 'microsoft' | 'azul'
  /** 给人看的名字，出现在日志与设置页 */
  label: string
  url: string
  /** 字节数（未知则省略） */
  size?: number
  /** 发行版自报的版本号，例如 21.0.13+9 */
  version?: string
}

export interface ArchiveSource {
  id: JavaArchive['source']
  label: string
  resolve(major: number, arch: JavaArch): Promise<JavaArchive | undefined>
}

const USER_AGENT = 'CubeFish/0.2.1 (+https://github.com/zhaoxi737/CubeFish)'
const TIMEOUT_MS = 15_000

export function detectArch(): JavaArch {
  if (process.arch === 'arm64') return 'aarch64'
  if (process.arch === 'ia32') return 'x86'
  return 'x64'
}

async function getJson<T>(url: string): Promise<T | undefined> {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return undefined
    return (await res.json()) as T
  } catch {
    return undefined
  }
}

/** Adoptium / Eclipse Temurin：接口稳定，返回 GitHub Release 直链。 */
const adoptium: ArchiveSource = {
  id: 'adoptium',
  label: 'Eclipse Temurin (Adoptium)',
  async resolve(major, arch) {
    const url =
      `https://api.adoptium.net/v3/assets/latest/${major}/hotspot` +
      `?architecture=${arch}&image_type=jdk&os=windows&vendor=eclipse`
    const body = await getJson<
      {
        release_name?: string
        binary?: { package?: { link?: string; size?: number; name?: string }; version?: { semver?: string } }
      }[]
    >(url)
    const first = Array.isArray(body) ? body[0] : undefined
    const pkg = first?.binary?.package
    if (!pkg?.link) return undefined
    return {
      source: 'adoptium',
      label: `Temurin ${first?.release_name ?? major}`,
      url: pkg.link,
      size: pkg.size,
      version: first?.binary?.version?.semver,
    }
  },
}

/**
 * Microsoft Build of OpenJDK：aka.ms 短链会 302 到 visualstudio.microsoft.com 的 CDN，
 * 实测国内可达且速度尚可。只有 x64 / arm64，没有 32 位包。
 */
const microsoft: ArchiveSource = {
  id: 'microsoft',
  label: 'Microsoft Build of OpenJDK',
  async resolve(major, arch) {
    if (arch === 'x86') return undefined
    const suffix = arch === 'aarch64' ? 'aarch64' : 'x64'
    return {
      source: 'microsoft',
      label: `Microsoft OpenJDK ${major}`,
      url: `https://aka.ms/download-jdk/microsoft-jdk-${major}-windows-${suffix}.zip`,
    }
  },
}

/** Azul Zulu：官方 metadata 接口给直链；跳过 CRaC 之类特殊构建。 */
const azul: ArchiveSource = {
  id: 'azul',
  label: 'Azul Zulu',
  async resolve(major, arch) {
    const azulArch = arch === 'aarch64' ? 'arm64' : arch === 'x86' ? 'x86' : 'x64'
    const url =
      'https://api.azul.com/metadata/v1/zulu/packages/' +
      `?java_version=${major}&os=windows&arch=${azulArch}&archive_type=zip` +
      '&java_package_type=jdk&latest=true&release_status=ga&availability_types=CA&page_size=20'
    const body = await getJson<{ download_url?: string; name?: string; java_version?: number[] }[]>(url)
    if (!Array.isArray(body)) return undefined
    const pick = body.find((item) => item.download_url && !/crac/i.test(item.name ?? ''))
    if (!pick?.download_url) return undefined
    const version = Array.isArray(pick.java_version) ? pick.java_version.slice(0, 3).join('.') : undefined
    return {
      source: 'azul',
      label: `Zulu ${version ?? major}`,
      url: pick.download_url,
      version,
    }
  },
}

/** 顺序即优先级：先试官方镜像接口，再试厂商 CDN。 */
export const ARCHIVE_SOURCES: ArchiveSource[] = [adoptium, microsoft, azul]
