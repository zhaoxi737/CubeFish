import type { ReactNode } from 'react'
import type { InstanceSummary } from '../../shared/types'
import { IconFolder, IconLog, IconPlay } from '../ui/icons'
import { MascotImage } from '../components/MascotImage'

interface Props {
  instance: InstanceSummary | null
  running: { pid?: number } | null
  taskBusy: boolean
  canLaunch: boolean
  onLaunch: () => void
  onStop: () => void
  onOpenFolder: () => void
  onLogs: () => void
  onSwitchInstance: () => void
  children?: ReactNode
}

/** 漂浮方块配置：位置 / 尺寸 / 延迟 / 周期 / 配色 / 景深模糊 */
const FLOAT_BLOCKS = [
  { left: 5, size: 34, delay: 0, duration: 26, tone: 'grass', blur: 0 },
  { left: 15, size: 20, delay: 7, duration: 21, tone: 'blue', blur: 0.6 },
  { left: 26, size: 46, delay: 3.5, duration: 32, tone: 'grass', blur: 1.4 },
  { left: 35, size: 24, delay: 12, duration: 24, tone: 'cyan', blur: 0 },
  { left: 44, size: 16, delay: 5, duration: 19, tone: 'grass', blur: 1 },
  { left: 53, size: 38, delay: 15, duration: 30, tone: 'blue', blur: 0.4 },
  { left: 62, size: 22, delay: 1.5, duration: 22, tone: 'grass', blur: 0 },
  { left: 71, size: 30, delay: 9, duration: 28, tone: 'cyan', blur: 1.2 },
  { left: 80, size: 18, delay: 18, duration: 20, tone: 'grass', blur: 0.8 },
  { left: 89, size: 42, delay: 6, duration: 34, tone: 'blue', blur: 1.6 },
] as const

/**
 * 极简主页：只有「当前实例 + 三个按钮」，其余留白。
 * 启动按钮继续挂 .launch/.launch-main/.launch-sub（smoke 会按这三个类名断言）。
 * 背景动画层（.home-motion）纯装饰，aria-hidden，不参与交互。
 */
export function HomePage(props: Props) {
  const { instance, running, taskBusy, canLaunch } = props
  const name = instance?.name ?? '还没有实例'
  const meta = instance
    ? [instance.gameVersion ?? instance.versionId ?? '未装版本', instance.loader ?? 'vanilla', `${instance.memoryMb ?? 0} MB`]
    : ['先去「下载」装一个版本']

  return (
    <section className="home">
      <div className="home-motion" aria-hidden="true">
        <span className="home-aurora home-aurora-a" />
        <span className="home-aurora home-aurora-b" />
        <span className="home-aurora home-aurora-c" />
        {FLOAT_BLOCKS.map((block) => (
          <span
            key={block.left}
            className={`home-block home-block-${block.tone}`}
            style={{
              left: `${block.left}%`,
              width: block.size,
              height: block.size,
              animationDelay: `${block.delay}s`,
              animationDuration: `${block.duration}s`,
              filter: block.blur ? `blur(${block.blur}px)` : undefined,
            }}
          />
        ))}
        <span className="home-wave home-wave-a" />
        <span className="home-wave home-wave-b" />
      </div>

      <div className="home-main">
        <button
          type="button"
          className="home-switch home-rise"
          onClick={props.onSwitchInstance}
          title="切换实例（打开版本管理）"
          style={{ animationDelay: '60ms' }}
        >
          当前实例
        </button>
        <h1 className="home-name home-rise" style={{ animationDelay: '140ms' }}>
          {name}
        </h1>
        <div className="home-meta home-rise" style={{ animationDelay: '210ms' }}>
          {meta.map((item, index) => (
            <span key={item} className="home-meta-item">
              {index > 0 ? <span className="home-meta-dot" /> : null}
              {item}
            </span>
          ))}
        </div>

        <div className="home-actions home-rise" style={{ animationDelay: '300ms' }}>
          <button type="button" className="home-btn cf-btn cf-btn--lg" onClick={props.onOpenFolder}>
            <IconFolder size={16} />
            打开游戏目录
          </button>
          <button type="button" className="home-btn cf-btn cf-btn--lg" onClick={props.onLogs}>
            <IconLog size={16} />
            查看日志
          </button>
          <button
            type="button"
            className="launch cf-btn cf-btn--lg cf-btn--primary home-launch"
            onClick={() => (running ? props.onStop() : props.onLaunch())}
            disabled={running ? false : !canLaunch}
          >
            <IconPlay size={17} />
            <span className="launch-main">{running ? '结束游戏' : taskBusy ? '处理中…' : '启动游戏'}</span>
            <span className="launch-sub">
              {running
                ? `PID ${running.pid ?? '?'}`
                : canLaunch
                  ? `${instance?.accountName ?? instance?.playerName ?? 'Player'}`
                  : instance?.installed
                    ? '先结束正在进行的任务'
                    : '先在「下载」里装游戏'}
            </span>
            <MascotImage size={22} className="launch-fish" />
          </button>
        </div>

        <div className="home-hint home-rise" style={{ animationDelay: '420ms' }}>
          回车直接启动
        </div>
      </div>

      {props.children ? <div className="home-status">{props.children}</div> : null}
    </section>
  )
}
