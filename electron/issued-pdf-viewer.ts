import { BrowserWindow, protocol, session } from 'electron'
import { randomUUID } from 'node:crypto'

const scheme = 'ncis-issued-pdf'
const partition = 'issued-pdf-preview'

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, stream: true } }])

export function createIssuedPdfViewer() {
  const viewerSession = session.fromPartition(partition)
  const files = new Map<string, Buffer>()
  const previews = new Set<BrowserWindow>()
  viewerSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  viewerSession.protocol.handle(scheme, request => {
    const pdf = files.get(request.url)
    return pdf
      ? new Response(new Uint8Array(pdf), { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' } })
      : new Response(null, { status: 404 })
  })
  return {
    async open(parent: BrowserWindow, reference: string, pdf: Buffer) {
      const url = `${scheme}://report/${randomUUID()}/${reference}.pdf`
      const preview = new BrowserWindow({
        parent, title: `Issued report ${reference}`, width: 950, height: 820, autoHideMenuBar: true, show: false,
        webPreferences: { partition, plugins: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      files.set(url, pdf)
      previews.add(preview)
      preview.on('closed', () => { files.delete(url); previews.delete(preview) })
      preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      preview.webContents.on('will-navigate', event => event.preventDefault())
      preview.webContents.on('will-redirect', event => event.preventDefault())
      try {
        await preview.loadURL(url)
        if (!preview.isDestroyed()) preview.show()
      } catch {
        if (!preview.isDestroyed()) preview.destroy()
        throw new Error('The original PDF could not be opened in the viewer.')
      }
    },
    closeAll() {
      for (const preview of previews) if (!preview.isDestroyed()) preview.destroy()
    },
  }
}
