#!/usr/bin/env node
/**
 * Make sure the Electron runtime under `node_modules/electron` is complete.
 *
 * A partial `npm install` leaves `dist/electron.exe` in place but drops the
 * Chromium resource files. The app still starts, and then renders every
 * `<style>` and `<script>` as body text because the user-agent stylesheet is
 * gone — the "the client is showing raw CSS" bug. The installer's own check
 * only looks at the executable, so it happily declares a broken runtime fine.
 *
 * Two repairs, both deterministic:
 *   1. `path.txt` must contain the executable path relative to `dist/`
 *      (`electron.exe`, not `dist\electron.exe`); otherwise `npm start`
 *      resolves `dist/dist/electron.exe` and dies.
 *   2. Every Chromium resource file must be present. If one is missing, copy
 *      it from the packaged app in `release/win-unpacked`, which ships the
 *      same Electron version with a complete runtime.
 *
 * If no donor is available, fail loudly instead of launching a garbled app.
 */
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = dirname(here)
const electronDir = join(desktopRoot, 'node_modules', 'electron')
const distDir = join(electronDir, 'dist')

if (!existsSync(electronDir)) {
  // `npm install --omit=dev` or a packaging-only run: nothing to verify.
  process.exit(0)
}

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const executable = isWindows ? 'electron.exe' : isMac ? 'Electron.app/Contents/MacOS/Electron' : 'electron'

function readPathFile() {
  const file = join(electronDir, 'path.txt')
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
}

function writePathFile(value) {
  writeFileSync(join(electronDir, 'path.txt'), value, 'utf8')
}

// 1. Point `path.txt` at the executable relative to `dist/`.
const current = readPathFile()
if (current && current !== executable) {
  const correct = join(distDir, executable)
  const wrong = join(distDir, current)
  if (existsSync(correct) && !existsSync(wrong)) {
    writePathFile(executable)
    console.log(`[electron-check] path.txt ${JSON.stringify(current)} -> ${JSON.stringify(executable)}`)
  }
}

// 2. Verify the Chromium payload. The executable alone is not enough.
const required = isWindows
  ? [
      executable,
      'resources.pak',
      'chrome_100_percent.pak',
      'chrome_200_percent.pak',
      'icudtl.dat',
      'v8_context_snapshot.bin',
      'snapshot_blob.bin',
      'ffmpeg.dll',
    ]
  : [executable]

const missing = required.filter((name) => !existsSync(join(distDir, name)))

if (missing.length) {
  const donor = join(desktopRoot, 'release', 'win-unpacked')
  const repaired = []
  for (const name of missing) {
    const source = join(donor, name)
    const target = join(distDir, name)
    if (!existsSync(source)) continue
    // A zero-byte file is worse than a missing one: the browser treats it
    // as present and silently loses whatever it contained.
    if (statSync(source).size === 0) continue
    copyFileSync(source, target)
    repaired.push(name)
  }

  const stillMissing = required.filter((name) => !existsSync(join(distDir, name)))
  if (stillMissing.length) {
    console.error(
      '\n[electron-check] The Electron runtime is incomplete: ' +
        stillMissing.join(', ') +
        '\n[electron-check] Reinstall it with:  node node_modules/electron/install.js' +
        '\n[electron-check] Launching now would render CSS and JavaScript as page text.\n',
    )
    process.exit(1)
  }
  if (repaired.length) console.log(`[electron-check] repaired ${repaired.join(', ')}`)
}
