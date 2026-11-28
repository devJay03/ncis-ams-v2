const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createReadStream, createWriteStream } = require('node:fs')
const { access, copyFile, mkdir, readdir, readFile, rename, rm, unlink, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const version = '26.8.3.1'
const sha256 = '0e6918c273eabbdbbd800ee0dacbbf130a14c13c2e4cec861b06dd59e015bf94'
const upstream = `https://downloadarchive.documentfoundation.org/libreoffice/old/${version}`
const root = join(__dirname, '..', 'build', 'ojt-converter')
const runtime = join(root, 'runtime')
const binary = join('program', 'soffice.com')
const installer = join(root, 'LibreOffice.msi')
const stagedVersion = join(runtime, 'converter-version.txt')
const layoutVersion = `${sha256}:headless-v1`

async function trimRuntime() {
  const extensions = join(runtime, 'share', 'extensions')
  const dictionaries = await readdir(extensions, { withFileTypes: true })
  // The supplied DOCX uses English and Arabic language settings.
  const unusedDictionaries = dictionaries
    .filter(entry => entry.isDirectory() && entry.name.startsWith('dict-') &&
      entry.name !== 'dict-en' && entry.name !== 'dict-ar')
    .map(entry => join(extensions, entry.name))
  const unused = [
    join(runtime, 'LibreOffice.msi'),
    join(runtime, 'System'),
    join(runtime, 'System64'),
    join(runtime, 'help'),
    join(runtime, 'share', 'gallery'),
    join(runtime, 'share', 'template'),
    ...unusedDictionaries,
  ]
  for (const path of unused) await rm(path, { recursive: true, force: true })
}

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
  const staged = await readFile(stagedVersion, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  if (staged === layoutVersion || staged === sha256) {
    await access(join(runtime, binary))
    if (staged === sha256) {
      await trimRuntime()
      await writeFile(stagedVersion, layoutVersion)
    }
    await rm(installer, { force: true })
    return
  }
  await mkdir(root, { recursive: true })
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
  await trimRuntime()
  await writeFile(join(runtime, 'LibreOffice-source.txt'),
    `LibreOffice ${version}, distributed by The Document Foundation.\n` +
    `The matching source archives are available at ${upstream}/src/\n` +
    'See LICENSE.html, NOTICE and CREDITS.fodt for the bundled license and attribution information.\n')
  await writeFile(stagedVersion, layoutVersion)
  await rm(installer, { force: true })
}

setup().catch(error => {
  console.error('Could not prepare the OJT PDF converter:', error.message)
  process.exitCode = 1
})
