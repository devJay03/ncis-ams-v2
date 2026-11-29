import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Minus, X } from 'lucide-react'
import logo from '@/assets/ncis-ams.png'

declare global {
  interface Window {
    desktopWindow?: {
      minimize: () => Promise<void>
      close: () => Promise<void>
    }
  }
}

export function WindowTitleBar() {
  const tauriWindow = isTauri() ? getCurrentWindow() : undefined
  const desktopWindow = tauriWindow ?? window.desktopWindow
  if (!desktopWindow) return null

  function reportError(error: unknown) {
    console.error('Window action failed', error)
  }

  return <header className="window-title-bar" data-electron={Boolean(window.desktopWindow)} aria-label="Window title bar">
    <div className="window-title" onMouseDown={tauriWindow ? event => {
      if (event.button === 0 && event.detail === 1) void tauriWindow.startDragging().catch(reportError)
    } : undefined}>
      <img src={logo} alt="" draggable={false} />
      <span>NCIS-AMS</span>
    </div>
    <button type="button" title="Minimize" aria-label="Minimize window"
      onClick={() => void desktopWindow.minimize().catch(reportError)}>
      <Minus size={15} aria-hidden />
    </button>
    <button type="button" className="window-close" title="Close" aria-label="Close window"
      onClick={() => void desktopWindow.close().catch(reportError)}>
      <X size={15} aria-hidden />
    </button>
  </header>
}
