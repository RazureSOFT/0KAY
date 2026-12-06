/**
 * The Cubism 2 core, rewritten into globals at build time.
 *
 * It used to be assembled at runtime from the raw source string and injected
 * with `script.textContent`. Inline script is exactly what the Content-Security-
 * Policy on this app forbids, so the injection was blocked, the module graph
 * threw, and the window came up empty — with one CSP line in the console and no
 * hint about which feature caused it.
 *
 * The transform now lives in vite.config.ts as `virtual:live2d-globals`, which
 * makes it an ordinary chunk: served from 'self', cached like anything else,
 * and no policy exception is needed to run it.
 */
import 'virtual:live2d-globals'
import { ShaderSystem } from '@pixi/core'
import { install as installSafeShaderSync } from '@pixi/unsafe-eval'

/**
 * Pixi 6 builds its uniform setters with `new Function` and refuses to start
 * when that is unavailable. The CSP Core serves has no `unsafe-eval`, so
 * without this hook the renderer throws before the first frame.
 *
 * `@pixi/unsafe-eval` does not grant eval — the name is the CSP it works
 * around. It replaces the generated setter with a hand-written one, so the
 * policy stays as strict as it is for the rest of the app. The patch has to be
 * in place before the first renderer exists, which is why it is installed at
 * module scope rather than inside `Live2DStage`.
 */
installSafeShaderSync({ ShaderSystem })

/**
 * Resolves to the PIXI global once the Live2D runtime is usable, or `null` when
 * this context cannot run it.
 *
 * `null` rather than a rejection on purpose: this promise is handed to plugins
 * that may never await it, and an unhandled rejection is reported as an uncaught
 * exception on every page load — which reads as "the app is broken" when the
 * truth is "one feature is unavailable here". `Live2DStage` checks for `null`
 * and shows its own message.
 */
export const live2dRuntimeReady: Promise<any> = (async () => {
  try {
    const PIXI = await import('pixi.js')
    const runtime = await import('pixi-live2d-display')
    if (!(window as any).Live2D) throw new Error('live2d globals missing: the virtual:live2d-globals module did not run')
    const PIXI_GLOBAL: any = { ...PIXI }
    PIXI_GLOBAL.live2d = runtime
    ;(window as any).PIXI = PIXI_GLOBAL
    return PIXI_GLOBAL
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[live2d] unavailable in this browser context: ${reason}`)
    return null
  }
})()
