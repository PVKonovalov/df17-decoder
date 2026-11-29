import type { WatchStats } from '../api/watchlist'
import { DAILY_ZOOM_FROM, dayLabel, zoneNote } from './daily'
import type { ChartOption } from './echarts'
import type { ChartTheme } from './theme'

/** watchOption is one bar per day: the watched aircraft seen that day; today (partial) is lighter. */
export function watchOption(s: WatchStats, t: ChartTheme, browserTz: string): ChartOption {
  const rows = s.days
  const note = zoneNote(s.timezone, browserTz)
  const axis = {
    axisLine: { lineStyle: { color: t.border } },
    axisLabel: { color: t.muted },
    splitLine: { lineStyle: { color: t.border, opacity: 0.6 } },
  }
  const zoom = rows.length > DAILY_ZOOM_FROM
  return {
    textStyle: { color: t.text },
    grid: { left: 8, right: 16, top: 24, bottom: zoom ? 48 : 8, containLabel: true },
    tooltip: {
      backgroundColor: t.surface,
      borderColor: t.border,
      textStyle: { color: t.text },
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: unknown) => {
        const first = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number } | undefined
        const r = first?.dataIndex === undefined ? undefined : rows[first.dataIndex]
        if (r === undefined) {
          return ''
        }
        const lines = [
          `<strong>${dayLabel(r.day)}${r.partial ? ' (so far)' : ''}</strong>`,
          `Watched aircraft seen: ${String(r.aircraft)} of ${String(s.aircraft.length)}`,
        ]
        return [...lines, ...(note === null ? [] : [`<span style="opacity:.7">${note}</span>`])].join('<br>')
      },
    },
    xAxis: { type: 'category', data: rows.map((r) => dayLabel(r.day) + (r.partial ? ' (so far)' : '')), ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', name: 'aircraft', nameTextStyle: { color: t.muted }, minInterval: 1, ...axis },
    dataZoom: zoom ? [{ type: 'inside' }, { type: 'slider', height: 20, bottom: 8, textStyle: { color: t.muted } }] : [],
    series: [
      {
        name: 'Watched aircraft',
        type: 'bar',
        data: rows.map((r) => ({ value: r.aircraft, itemStyle: r.partial ? { opacity: 0.4 } : {} })),
        itemStyle: { color: t.modes },
      },
    ],
  }
}

/** lastSeenText is "live", "3 min ago", "5 h ago", "12 d ago" or "never" for a watched aircraft. */
export function lastSeenText(live: boolean, lastSeen: string | undefined, now: number): string {
  if (live) {
    return 'live'
  }
  if (lastSeen === undefined) {
    return 'never'
  }
  const s = Math.max(0, (now - Date.parse(lastSeen)) / 1000)
  if (s < 3600) {
    return `${String(Math.max(1, Math.round(s / 60)))} min ago`
  }
  if (s < 2 * 86400) {
    return `${String(Math.round(s / 3600))} h ago`
  }
  return `${String(Math.round(s / 86400))} d ago`
}
