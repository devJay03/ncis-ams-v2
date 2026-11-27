import { spawn } from 'node:child_process'
import electron from 'electron'
import { createServer } from 'vite'

const server = await createServer()
try {
  await server.listen()
  const rendererUrl = server.resolvedUrls?.local[0]
  if (!rendererUrl) throw new Error('Vite did not start on a loopback address.')
  server.printUrls()

  const desktop = spawn(electron, ['.', ...process.argv.slice(2)], {
    env: { ...process.env, NCIS_DEV_RENDERER_URL: rendererUrl },
    stdio: 'inherit',
  })
  const stopDesktop = () => desktop.kill()
  process.on('SIGINT', stopDesktop)
  process.on('SIGTERM', stopDesktop)
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      desktop.once('error', reject)
      desktop.once('close', code => resolve(code ?? 1))
    })
  } finally {
    process.off('SIGINT', stopDesktop)
    process.off('SIGTERM', stopDesktop)
  }
} finally {
  await server.close()
}
