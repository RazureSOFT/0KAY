/**
 * Build the LIFE plugin pages as **self-contained** ESM bundles.
 *
 * Why one build per entry instead of the usual multi-entry lib build:
 * the bundles are git-ignored build output (see .gitignore), and a multi-entry
 * build splits shared modules (kit, ConfirmDialog, AdapterSettingsPage) into
 * `assets/<name>-<hash>.js` and makes every entry `import` them — so any build
 * that only rewrites the entries leaves four files pointing at chunks that do
 * not exist, and every page dies with
 * "Failed to fetch dynamically imported module" (2026-10-18: 记忆 page).
 *
 * With a single entry, `inlineDynamicImports` puts everything in the one file,
 * which is exactly the invariant the repository relies on: one file per page,
 * no sidecar chunks, nothing to go stale.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.resolve(root, '../../core/data/plugin-ui/life')
const ENTRIES = ['memory', 'companion', 'adapters', 'social']

/**
 * Every stylesheet this build inlined, so the guard below can compare them.
 *
 * @type {Array<{ entry: string, styleId: string, css: string }>}
 */
const injected = []

/** Inline extracted CSS into the entry (plugin ESM has no HTML to link from). */
function injectCss(entry, styleId) {
  return {
    name: 'inject-css',
    enforce: 'post',
    apply: 'build',
    generateBundle(_options, bundle) {
      const cssAssets = Object.entries(bundle).filter(
        ([name, out]) => out.type === 'asset' && name.endsWith('.css'),
      )
      if (!cssAssets.length) return
      const css = cssAssets.map(([, out]) => out.source).join('\n')
      injected.push({ entry, styleId, css: String(css) })
      const inject = `\n;(()=>{if(typeof document!=='undefined'&&!document.getElementById('${styleId}')){const s=document.createElement('style');s.id='${styleId}';s.textContent=${JSON.stringify(String(css))};document.head.appendChild(s)}})();\n`
      for (const out of Object.values(bundle)) {
        if (out.type === 'chunk' && out.isEntry) out.code += inject
      }
      for (const [name] of cssAssets) delete bundle[name]
    },
  }
}

/**
 * A style id may be reused only when the CSS behind it is byte-identical.
 *
 * The injection is guarded by `getElementById`, which reads like a safety measure and is
 * actually the opposite: the second page to load finds the id present, skips its own CSS, and
 * renders unstyled — no error, no console warning. With one id for all four entries this was
 * certain, not occasional: 记忆 then 伴侣 left 伴侣 without its rules, and the mood plot's
 * `.plot-frame { fill: … }` fell back to the SVG default, a black rectangle the size of the
 * card.
 *
 * This only covers ids this build injects. The pages also inject their own at runtime, and
 * those are already distinct per page — `life-plugin-memory-style` (记忆, kit CSS under
 * `.memory-page`), `life-plugin-kit` (伴侣, under `.pcp`), `life-plugin-adapters-style`
 * (适配器, kit CSS plus its own rules, injected at module scope instead of via a `<style>`
 * block — which is why adapters.js carries no build stylesheet at all). `social` has no kit CSS.
 */
function assertStyleIdsAreSafe() {
  const byId = new Map()
  for (const item of injected) {
    if (!byId.has(item.styleId)) byId.set(item.styleId, [])
    byId.get(item.styleId).push(item)
  }
  const conflicts = []
  for (const [styleId, items] of byId) {
    if (items.length < 2) continue
    if (new Set(items.map((item) => item.css)).size === 1) continue
    conflicts.push(`${styleId} is inlined by ${items.map((i) => i.entry).join(', ')} with different CSS`)
  }
  if (conflicts.length) {
    throw new Error(
      `Shared style id with per-entry CSS — the later page will render unstyled:\n  ${conflicts.join('\n  ')}\n` +
        'The bundles were already written; fix the id and rebuild before reloading the page.',
    )
  }
}

/**
 * Copy the plugin's string resources next to the bundles.
 *
 * Core serves them from CORE_DATA_DIR/plugin-ui/life/strings, the same place the
 * ESM bundles land, and the WebUI fetches them from /api/plugins/life/strings.
 * This has to run *after* the bundles are written: the first build empties the
 * output directory, so anything placed there earlier would be deleted. The
 * source stays in plugin-web/life/strings and is tracked.
 */
function copyStrings() {
  return {
    name: 'copy-strings',
    apply: 'build',
    async closeBundle() {
      const from = path.join(root, 'strings')
      if (!fs.existsSync(from)) return
      await fs.promises.cp(from, path.join(outDir, 'strings'), { recursive: true })
    },
  }
}

for (const [index, name] of ENTRIES.entries()) {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    // One id per page: the four entries are separate builds, so each one's CSS covers only
    // the modules that page imports. A shared id let the first page to load claim the tag and
    // every later page skip its own stylesheet.
    plugins: [vue(), injectCss(name, `life-plugin-style-${name}`), copyStrings()],
    build: {
      outDir,
      // Only the first build may wipe the directory; the others would delete it.
      emptyOutDir: index === 0,
      target: 'es2020',
      lib: {
        entry: path.join(root, `${name}.js`),
        formats: ['es'],
        fileName: () => `${name}.js`,
      },
      rollupOptions: {
        // The WebUI import map owns these; a second copy of vue would break
        // reactivity across the plugin boundary.
        external: ['vue', 'vue-router', '@0kay/host'],
        output: { entryFileNames: `${name}.js`, inlineDynamicImports: true },
      },
    },
  })
  console.log(`built ${name}.js`)
}

assertStyleIdsAreSafe()

// A leftover assets/ directory would be stale chunk files from an older
// multi-entry build; nothing imports them any more.
const assets = path.join(outDir, 'assets')
if (fs.existsSync(assets)) {
  fs.rmSync(assets, { recursive: true, force: true })
  console.log('removed stale assets/')
}
