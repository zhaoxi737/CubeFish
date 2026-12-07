import type { JavaProvisionState } from '../../shared/types'

/** P42：把后台补全状态翻译成一句人话，设置页直接显示。 */
export function provisionText(state: JavaProvisionState | null): string {
  if (!state) return '正在读取自检状态…'
  switch (state.status) {
    case 'idle':
      return '尚未检查'
    case 'checking':
      return '正在检查本机 Java…'
    case 'downloading':
      return `${state.message}（${state.percent}%）`
    case 'extracting':
      return `${state.message}…`
    case 'done':
      return state.summary ?? 'Java 已齐备'
    case 'skipped':
      return state.summary ?? '自动补全已关闭'
    case 'failed':
      return `补全失败：${state.summary ?? state.message}`
    default:
      return state.message
  }
}
