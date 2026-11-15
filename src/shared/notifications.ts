import type { NotificationSettings } from './types'

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  enabled: false, completed: true, failed: true, sources: true, lowDisk: true,
  lowDiskGiB: 5, findingLevel: 'off', findingCount: 1, showHostnames: false, workflows: true
}

export function notificationSettings(value?: Partial<NotificationSettings> | null): NotificationSettings {
  const s = value ?? {}
  const bool = (key: keyof NotificationSettings) => typeof s[key] === 'boolean' ? s[key] as boolean : DEFAULT_NOTIFICATIONS[key] as boolean
  const number = (n: unknown, fallback: number, max: number) => typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(max, Math.floor(n))) : fallback
  return {
    enabled: bool('enabled'), completed: bool('completed'), failed: bool('failed'), sources: bool('sources'), lowDisk: bool('lowDisk'), showHostnames: bool('showHostnames'), workflows: bool('workflows'),
    lowDiskGiB: number(s.lowDiskGiB, 5, 10000), findingCount: number(s.findingCount, 1, 1000000),
    findingLevel: ['off', 'Alert', 'Warning', 'Notice'].includes(s.findingLevel ?? '') ? s.findingLevel! : 'off'
  }
}
