import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { windowPresets, type DisplaySettings, type WindowMode } from '../shared/settings'
import type { DesktopPreferences } from './desktop-preferences'

type Frame = Pick<Rectangle, 'width' | 'height'>

export function fittingWindowModes(workArea: Frame, frame: Frame) {
  const fitting = (Object.keys(windowPresets) as (keyof typeof windowPresets)[]).filter(mode => {
    const [width, height] = windowPresets[mode]
    return width + frame.width <= workArea.width && height + frame.height <= workArea.height
  })
  return fitting.length ? fitting : ['fit'] as const
}

export function windowBounds(mode: Exclude<WindowMode, 'fullscreen'>, workArea: Rectangle, frame: Frame): Rectangle {
  const [contentWidth, contentHeight] = windowPresets[mode === 'fit' ? '1280x720' : mode]
  const width = Math.min(workArea.width, contentWidth + frame.width)
  const height = Math.min(workArea.height, contentHeight + frame.height)
  return { width, height, x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2) }
}

export function displaySettings(window: BrowserWindow, preferences: DesktopPreferences, changed: () => void) {
  let frame = { width: 0, height: 0 }
  let current: WindowMode = 'fit'
  let monitorId: number | undefined
  let initialized = false

  function monitor() {
    return screen.getDisplayMatching(window.getBounds())
  }

  function measureFrame() {
    if (window.isFullScreen() || window.isMinimized()) return
    const outer = window.getBounds()
    const inner = window.getContentBounds()
    frame = { width: outer.width - inner.width, height: outer.height - inner.height }
  }

  function windowedOptions(): readonly Exclude<WindowMode, 'fullscreen'>[] {
    return fittingWindowModes(monitor().workArea, frame)
  }

  function apply() {
    if (window.isMinimized()) return
    monitorId = monitor().id
    const desired = preferences.current.windowMode ?? '1280x720'
    if (desired === 'fullscreen') {
      current = desired
      window.setFullScreen(true)
      return
    }
    if (window.isFullScreen()) {
      window.setFullScreen(false)
      return
    }
    measureFrame()
    const modes = windowedOptions()
    current = modes.includes(desired) ? desired : modes[modes.length - 1]
    window.setBounds(windowBounds(current, monitor().workArea, frame))
  }

  function reconcile() {
    if (!initialized || window.isDestroyed()) return
    apply()
    changed()
  }

  const state = (): DisplaySettings => ({ current, options: [...windowedOptions(), 'fullscreen'] })
  window.on('move', () => { if (monitor().id !== monitorId) reconcile() })
  window.on('restore', reconcile)
  window.on('leave-full-screen', reconcile)
  screen.on('display-metrics-changed', reconcile)
  screen.on('display-removed', reconcile)
  window.once('closed', () => {
    screen.removeListener('display-metrics-changed', reconcile)
    screen.removeListener('display-removed', reconcile)
  })
  measureFrame()
  apply()
  initialized = true
  return {
    state,
    set(mode: WindowMode) {
      if (!state().options.includes(mode)) throw new Error('That window size does not fit the current display.')
      preferences.save({ windowMode: mode })
      apply()
      return state()
    },
  }
}
