const { spawnSync } = require('node:child_process')

const [command, ...options] = process.argv.slice(2)
const script = command === 'dev' ? 'dev' : command === 'build' ? 'dist' : null

if (!script) {
  console.error('RFID Attendance uses Electron. Run npm run dev to launch or npm run dist to build the Windows installer.')
  process.exitCode = 1
} else {
  const args = options[0] === '--' ? options.slice(1) : options
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script, '--', ...args], { stdio: 'inherit' })
  if (result.error) console.error('Could not launch the Electron command.', result.error.message)
  process.exitCode = result.status ?? 1
}
