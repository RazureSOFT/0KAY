import { describe, expect, it } from 'vitest'
import viteConfig from '../vite.config.ts?raw'

describe('dev server exposes the same build metadata as Core', () => {
  // Core serves /health, but the dev server only proxied /api, /ws and
  // /live2d/models. A fetch to /health therefore returned index.html with a
  // 200: the badge's res.ok check passed and res.json() threw inside a catch
  // that intentionally hides the error, so the version number vanished in dev.
  const withoutComments = viteConfig.replace(/\/\/.*$/gm, '')

  it('proxies the app API and health to the same Core', () => {
    expect(withoutComments).toMatch(/['"]\/api['"]\s*:\s*\{\s*target\s*:\s*coreHttp/)
    expect(withoutComments).toMatch(/['"]\/health['"]\s*:\s*\{\s*target\s*:\s*coreHttp/)
  })
})
