import { readFileSync } from 'node:fs'
import path from 'node:path'
import { baseCompile } from '@intlify/message-compiler'

/**
 * Precompile vue-i18n messages so the page does not need `unsafe-eval`.
 *
 * vue-i18n compiles a message the first time it is used, with
 * `new Function('return ' + code)`. Core serves the WebUI under a strict CSP
 * (`script-src 'self'` plus three inline hashes, no `unsafe-eval`), so that call
 * is refused. It happens while the app is mounting, so the first translation
 * that runs kills the render and `#app` stays empty — the only console output is
 * a CSP EvalError pointing into the vendor bundle, which is why the page looked
 * like it simply "does not mount".
 *
 * The fix is to move that compiling to build time. `baseCompile` returns the
 * same function source vue-i18n would have generated, and the runtime accepts a
 * function as a message (that is exactly what its own cache stores). So a
 * message with placeholders ships as a real function expression, and one without
 * placeholders stays a plain string.
 */

const VIRTUAL_PREFIX = '\0i18n-locale:'

export function precompileI18nMessages() {
  return {
    name: 'precompile-i18n-messages',
    enforce: 'pre' as const,

    /**
     * Redirect `./locales/x.json` to a private virtual module.
     *
     * Vite's own `vite:json` plugin answers `load` for every .json id and runs
     * before a normal plugin's hook, so returning module code from `load` made it
     * parse that code as JSON and fail the build. Redirecting at `resolveId`
     * means the json plugin never sees the import at all.
     */
    resolveId(source: string, importer: string | undefined) {
      if (!source.endsWith('.json') || !source.includes('locales/')) return null
      if (!importer) return null
      const dir = path.dirname(importer.split('?')[0])
      const resolved = path.resolve(dir, source)
      // The .json suffix is dropped on purpose: `vite:json` claims every id that
      // ends in .json, virtual or not, and would try to parse this module.
      return VIRTUAL_PREFIX + resolved.replace(/\.json$/, '')
    },

    load(id: string) {
      if (!id.startsWith(VIRTUAL_PREFIX)) return null
      const file = id.slice(VIRTUAL_PREFIX.length) + '.json'
      // Declare the json file as a dependency of this virtual module.
      //
      // Without it the dev server has no reason to think `en.json` affects the
      // module: the id never changes, so an edit leaves the old transform in the
      // cache and the browser keeps rendering `contextMenu.copy` for a key that is
      // plainly in the file. It only looked like a missing string, which sends the
      // reader to the wrong place entirely. This is dev-only — a build starts cold.
      this.addWatchFile(file)
      let messages: unknown
      try {
        messages = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        return null
      }
      if (!messages || typeof messages !== 'object') return null

      const problems: string[] = []

      const walk = (node: Record<string, unknown>, prefix: string): Record<string, unknown> => {
        const out: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(node)) {
          const full = prefix ? `${prefix}.${key}` : key
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            out[key] = walk(value as Record<string, unknown>, full)
            continue
          }
          // Non-strings pass through; there is nothing to compile.
          if (typeof value !== 'string') {
            out[key] = value
            continue
          }
          // EVERY string is compiled, braces or not. The runtime-only build has no
          // message compiler at all, so a plain string is not usable as a message:
          // intlify warns "message format compilation is not supported" and returns
          // the key. Compiling a literal is cheap and produces a constant function.
          try {
            out[key] = { __code: baseCompile(value).code, __text: value }
          } catch (error) {
            // Left as a string on purpose: the runtime would compile it itself
            // and hit the CSP again, so this has to be visible, not silent.
            problems.push(`${full}: ${(error as Error).message}`)
            out[key] = value
          }
        }
        return out
      }

      const compiled = walk(messages as Record<string, unknown>, '')
      if (problems.length) {
        this.warn(`i18n messages left uncompiled in ${path.basename(file)}: ${problems.slice(0, 5).join('; ')}`)
      }

      // Emit JavaScript, not JSON: the compiled pieces have to stay function
      // expressions. Serialising them as text and rebuilding in the browser
      // would need eval again, which is the thing being removed.
      const emit = (value: unknown, depth: number): string => {
        const pad = '  '.repeat(depth)
        if (value && typeof value === 'object' && '__code' in (value as Record<string, unknown>)) {
          const { __code, __text } = value as { __code: string; __text: string }
          // The compiled function carries its own source text. Anything that reads
          // the message table as data — the strings.xml parity test, a tool that
          // dumps locales, a debugger — then still sees the sentence rather than
          // `function __msg__(ctx) {…}`. Without this, precompiling silently
          // changes what the table *is*, not just how it is evaluated.
          return `Object.assign(${__code}, { toString: () => ${JSON.stringify(__text)} })`
        }
        if (value && typeof value === 'object') {
          const entries = Object.entries(value as Record<string, unknown>)
          if (!entries.length) return '{}'
          const body = entries.map(([k, v]) => `${pad}  ${JSON.stringify(k)}: ${emit(v, depth + 1)}`).join(',\n')
          return `{\n${body}\n${pad}}`
        }
        return JSON.stringify(value)
      }

      return { code: `export default ${emit(compiled, 0)}\n`, map: null }
    },

    /**
     * Re-load a locale module when its JSON changes.
     *
     * `addWatchFile` in `load` only watches the file — it does not invalidate the
     * module. Inspecting that difference is the whole reason this hook exists: the
     * virtual id is derived from the path and never changes, so Vite kept serving
     * `transformResult` from before the edit. The symptom is a *new* string
     * rendering as its own key while every pre-existing string works, which reads
     * as "the key was not added" and sends you looking in the wrong file.
     *
     * Implemented as a full reload rather than HMR: the message table is read once
     * at boot by `i18n.ts`, so swapping the module in place would update a table
     * nothing is looking at.
     */
    handleHotUpdate(ctx) {
      const file = path.resolve(ctx.file)
      if (!file.endsWith('.json') || !file.includes(`${path.sep}locales${path.sep}`)) return
      const id = VIRTUAL_PREFIX + file.replace(/\.json$/, '')
      const modules = ctx.server.moduleGraph.getModulesByFile(id)
      if (!modules || !modules.size) return
      for (const mod of modules) ctx.server.moduleGraph.invalidateModule(mod)
      ctx.server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}
