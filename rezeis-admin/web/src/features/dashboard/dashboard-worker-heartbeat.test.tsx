/**
 * «Воркер: жив, тик N с назад» on the process tab.
 *
 * The worker is a separate container whose compose healthcheck is `kill -0 1`:
 * it proves PID 1 exists and nothing else. A worker wedged on Redis, or one
 * whose BullMQ workers never started, answered that probe exactly like a
 * healthy one, and the panel had no worker indicator at all. The heartbeat is
 * written by the worker process and read through the dashboard payload.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { DashboardSystemHealth } from './dashboard-system-health'
import type { SystemHealthResponse } from './dashboard-api'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${JSON.stringify(vars)}` : key,
  }),
}))

const VPS = {
  cpuUsagePercent: 12,
  cpuCoreCount: 4,
  cpuCores: [],
  cpuModel: 'Test CPU',
  ramUsedBytes: 1_000_000,
  ramTotalBytes: 8_000_000,
  ramUsagePercent: 12.5,
  diskUsedBytes: 5_000_000,
  diskTotalBytes: 50_000_000,
  diskUsagePercent: 10,
  loadAverage: [0.1, 0.2, 0.3] as const,
  uptimeSeconds: 3600,
  network: [],
}

const PROCESS = {
  cpuUsagePercent: 3,
  rssBytes: 400_000,
  heapUsedBytes: 200_000,
  heapTotalBytes: 300_000,
  externalBytes: 1_000,
  eventLoopLagMs: 1,
  uptimeSeconds: 120,
  nodeVersion: 'v26',
  pid: 1,
}

function renderWithWorker(worker: SystemHealthResponse['worker']) {
  render(
    <DashboardSystemHealth
      health={{ vps: VPS, process: PROCESS, worker, timestamp: new Date().toISOString() } as SystemHealthResponse}
      loading={false}
      reiwaHealth={null}
      reiwaLoading={false}
    />,
  )
  fireEvent.mouseDown(
    screen.getByRole('tab', { name: /dashboardPage\.systemHealth\.processTab/ }),
  )
}

describe('worker heartbeat on the process tab', () => {
  it('says how long ago the worker last ticked', () => {
    renderWithWorker({ status: 'up', lastTickSecondsAgo: 7, role: 'worker' })

    expect(screen.getByText('dashboardPage.systemHealth.worker')).toBeTruthy()
    expect(
      screen.getByText('dashboardPage.systemHealth.workerLastTick:{"seconds":7}'),
    ).toBeTruthy()
  })

  it('says "no signal" when no heartbeat was ever read', () => {
    renderWithWorker({ status: 'down', lastTickSecondsAgo: null, role: null })

    expect(screen.getByText('dashboardPage.systemHealth.workerMissing')).toBeTruthy()
  })

  it('flags a stale beat as not answering', () => {
    renderWithWorker({ status: 'down', lastTickSecondsAgo: 900, role: 'worker' })

    expect(
      screen.getByText('dashboardPage.systemHealth.workerDown:{"seconds":900}'),
    ).toBeTruthy()
  })

  it('renders nothing when the payload has no worker block (reiwa)', () => {
    renderWithWorker(undefined)

    expect(screen.queryByText('dashboardPage.systemHealth.worker')).toBeNull()
  })
})
