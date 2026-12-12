/**
 * The Live2D runtime, booted on first use.
 *
 * Everything here used to run at module scope: `virtual:live2d-globals` (the Cubism
 * core, ~200KB), `pixi.js` (~490KB) and `pixi-live2d-display` were all pulled in by a
 * top-level promise, and `hostRuntime` imported that promise, so the main entry
 * depended on it. Every page paid for it — the settings page, the console, the plugin
 * list — measured at 2.36MB across 17 requests with 696KB of it being a renderer for a
 * character that was not on screen.
 *
 * Now the first caller pays and the rest share the promise. The host still exposes the
 * name `live2dRuntimeReady` (as a getter), so a plugin that awaits it behaves exactly as
 * before; a page that never mentions it never downloads anything.
 */

let booted: Promise<any> | null = null

const CUBISM4_URL = '/vendor/live2dcubismcore.min.js'

/**
 * Load the Cubism 4 core, if this page needs it.
 *
 * A failure here is not fatal: a Cubism 2 model still runs on the globals from
 * `virtual:live2d-globals`, so this warns and lets the boot continue rather than
 * turning "no v4 models today" into "Live2D is broken".
 */
function ensureCubism4(): Promise<void> {
  if (typeof window === 'undefined' || (window as any).Live2DCubismCore) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const el = document.createElement('script')
    el.src = CUBISM4_URL
    el.async = true
    el.onload = () => resolve()
    el.onerror = () => reject(new Error(`could not load ${CUBISM4_URL}`))
    document.head.appendChild(el)
  }).catch((error) => {
    console.warn(`[live2d] Cubism 4 core unavailable, only Cubism 2 models will load: ${error.message}`)
  })
}

/**
 * Resolves to the PIXI global once the Live2D runtime is usable, or `null` when this
 * context cannot run it.
 *
 * `null` rather than a rejection on purpose: this promise is handed to plugins that may
 * never await it, and an unhandled rejection is reported as an uncaught exception on
 * every page load — which reads as "the app is broken" when the truth is "one feature is
 * unavailable here". `Live2DStage` checks for `null` and shows its own message.
 */
export function loadLive2D(): Promise<any> {
  if (!booted) booted = boot()
  return booted
}

async function boot(): Promise<any> {
  try {
    // Sets the Cubism 2 core globals. It has to run before `pixi-live2d-display`
    // reads them, which is why it is awaited rather than merely imported.
    await import('virtual:live2d-globals')
    // Cubism 4 models need a second core, and `pixi-live2d-display` decides at
    // import time whether that support exists — so it has to be on the page first.
    await ensureCubism4()
    const PIXI: any = await import('pixi.js')

    /**
     * Pixi 6 builds its uniform setters with `new Function` and refuses to start when
     * that is unavailable. The CSP Core serves has no `unsafe-eval`, so without this
     * hook the renderer throws before the first frame.
     *
     * `@pixi/unsafe-eval` does not grant eval — the name is the CSP it works around. It
     * replaces the generated setter with a hand-written one, so the policy stays as
     * strict as it is for the rest of the app. The patch has to be in place before the
     * first renderer exists, hence before this promise resolves; it is installed here
     * rather than at module scope so that importing this file costs nothing.
     */
    const { install } = await import('@pixi/unsafe-eval')
    install({ ShaderSystem: PIXI.ShaderSystem })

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
}
