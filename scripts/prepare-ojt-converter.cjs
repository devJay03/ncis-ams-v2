const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createReadStream, createWriteStream } = require('node:fs')
const { access, copyFile, mkdir, readdir, readFile, rename, unlink, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const version = '26.8.3.1'
const sha256 = '0e6918c273eabbdbbd800ee0dacbbf130a14c13c2e4cec861b06dd59e015bf94'
const upstream = `https://downloadarchive.documentfoundation.org/libreoffice/old/${version}`
const root = join(__dirname, '..', 'build', 'ojt-converter')
const runtime = join(root, 'runtime')
const binary = join('program', 'soffice.com')

async function matchesChecksum(file) {
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex') === sha256
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function setup() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('The packaged OJT converter targets Windows x64.')
  }
  if (await readFile(join(runtime, 'converter-version.txt'), 'utf8').catch(() => '') === sha256) {
    await access(join(runtime, binary))
    return
  }
  await mkdir(root, { recursive: true })
  const installer = join(root, 'LibreOffice.msi')
  if (!await matchesChecksum(installer)) {
    console.log(`Downloading LibreOffice ${version} for the offline OJT report converter…`)
    const partial = installer + '.partial'
    try {
      const response = await fetch(`${upstream}/win/x86_64/LibreOffice_${version}_Win_x86-64.msi`, { signal: AbortSignal.timeout(300_000) })
      if (!response.ok || !response.body) throw new Error(`LibreOffice download returned HTTP ${response.status}.`)
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial))
      if (!await matchesChecksum(partial)) throw new Error('The LibreOffice download failed SHA-256 verification.')
      await rename(partial, installer)
    } finally {
      await unlink(partial).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
  }

  console.log(`Staging the bundled LibreOffice ${version} runtime…`)
  // Administrative extraction lays out the files without registering an installed Office suite.
  execFileSync('msiexec.exe', ['/a', installer, '/qn', '/norestart', `TARGETDIR=${runtime}`], {
    windowsHide: true, stdio: 'inherit', timeout: 300_000,
  })
  await access(join(runtime, binary))
  for (const dll of await readdir(join(runtime, 'System64'))) {
    await copyFile(join(runtime, 'System64', dll), join(runtime, 'program', dll))
  }
  await writeFile(join(runtime, 'LibreOffice-source.txt'),
    `LibreOffice ${version}, distributed by The Document Foundation.\n` +
    `The matching source archives are available at ${upstream}/src/\n` +
    'See LICENSE.html, NOTICE and CREDITS.fodt for the bundled license and attribution information.\n')
  await writeFile(join(runtime, 'converter-version.txt'), sha256)
}

setup().catch(error => {
  console.error('Could not prepare the OJT PDF converter:', error.message)
  process.exitCode = 1
})
