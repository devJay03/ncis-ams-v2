const { spawnSync } = require('node:child_process')

const [command, ...options] = process.argv.slice(2)
const args = options[0] === '--' ? options.slice(1) : options
// The attendance desktop app needs Electron's preload, SQLite, and RFID.
const script = command === 'dev' ? 'dev' : command === 'build' ? 'dist' : null
const invocation = script
  ? [process.env.npm_execpath, 'run', script, '--', ...args]
  : [require.resolve('@tauri-apps/cli/tauri.js'), ...process.argv.slice(2)]
const result = spawnSync(process.execPath, invocation, { stdio: 'inherit' })
if (result.error) console.error('Could not launch the desktop command.', result.error.message)
process.exitCode = result.status ?? 1
