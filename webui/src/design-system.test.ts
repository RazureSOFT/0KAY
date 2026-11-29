import { describe, expect, it } from 'vitest'
import themeCss from './styles/theme.css?raw'
import settingsCss from './styles/settings.css?raw'
import pairingPanel from './components/PairingPanel.vue?raw'
import chatPanel from './components/ChatPanel.vue?raw'
import confirmDialog from './components/ConfirmDialog.vue?raw'
import dangerPanel from './components/DangerPanel.vue?raw'
import pluginsPage from './pages/PluginsPage.vue?raw'
import settingsPage from './pages/SettingsPage.vue?raw'
import usagePage from './pages/UsagePage.vue?raw'
import agentStyles from '../plugin-web/agent/src/styles/agents-page.css?raw'
import agentStylesGlobal from '../plugin-web/agent/src/styles/agents-page-global.css?raw'
import agentPage from '../plugin-web/agent/src/AgentsPage.vue?raw'
import agentToolCard from '../plugin-web/agent/src/ToolStepCard.vue?raw'
import lifeKit from '../plugin-web/life/src/kit.ts?raw'
import lifeCompanion from '../plugin-web/life/src/CompanionPage.vue?raw'
import lifeMemory from '../plugin-web/life/src/MemoryPage.vue?raw'
import minecraftPage from '../plugin-web/minecraft/src/MinecraftPage.vue?raw'

const pluginStyles: Record<string, string> = {
  'plugin-web/agent/src/styles/agents-page.css': agentStyles,
  'plugin-web/agent/src/styles/agents-page-global.css': agentStylesGlobal,
  'plugin-web/agent/src/AgentsPage.vue': agentPage,
  'plugin-web/agent/src/ToolStepCard.vue': agentToolCard,
  'plugin-web/life/src/kit.ts': lifeKit,
  'plugin-web/life/src/CompanionPage.vue': lifeCompanion,
  'plugin-web/life/src/MemoryPage.vue': lifeMemory,
  'plugin-web/minecraft/src/MinecraftPage.vue': minecraftPage,
}


const DESIGN_SYSTEM = `${themeCss}\n${settingsCss}`

function usedVariants(source: string): Set<string> {
  const found = new Set<string>()
  for (const match of source.matchAll(/class="([^"]*)"/g)) {
    for (const token of match[1].split(/\s+/)) {
      if (token.startsWith('btn-')) found.add(token)
    }
  }
  return found
}

function definedVariants(): Set<string> {
  return new Set([...DESIGN_SYSTEM.matchAll(/\.(btn-[a-z0-9-]+)/g)].map((m) => m[1]))
}

const BUTTON_BEARING_SOURCES: Record<string, string> = {
  'PairingPanel.vue': pairingPanel,
  'ChatPanel.vue': chatPanel,
  'ConfirmDialog.vue': confirmDialog,
  'DangerPanel.vue': dangerPanel,
  'PluginsPage.vue': pluginsPage,
  'SettingsPage.vue': settingsPage,
  'UsagePage.vue': usagePage,
}

describe('design system button variants', () => {
  it('defines every btn-* variant the app uses', () => {
    const defined = definedVariants()
    const missing: string[] = []
    for (const [name, source] of Object.entries(BUTTON_BEARING_SOURCES)) {
      for (const variant of usedVariants(source)) {
        if (!defined.has(variant)) missing.push(`${name} uses undefined .${variant}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('ships the tonal danger variant that several lists need', () => {
    expect(themeCss).toContain('.btn-danger-tonal')
    expect(themeCss).toContain('.btn-danger ')
    expect(definedVariants().has('btn-danger')).toBe(true)
    expect(definedVariants().has('btn-danger-tonal')).toBe(true)
  })

  it('does not express danger by border-color alone', () => {
    const dialogDanger = /\.confirm-primary\.danger\s*\{([^}]*)\}/.exec(confirmDialog)
    expect(dialogDanger, 'expected ConfirmDialog to define a .danger treatment').not.toBeNull()
    expect(dialogDanger![1], 'a danger treatment must set background, not just border-color').toMatch(/background/)
  })

  it('gives the pairing panel buttons real variants', () => {
    const template = pairingPanel.slice(0, pairingPanel.indexOf('<style'))
    const buttonClasses = [...template.matchAll(/<button[^>]*class="([^"]*)"/g)].map((m) => m[1])
    expect(buttonClasses.length, 'expected the pairing panel to render buttons').toBeGreaterThan(0)
    for (const classes of buttonClasses) {
      expect(
        classes.split(/\s+/).some((c) => c.startsWith('btn-')),
        `pairing button class="${classes}" carries no design-system variant`,
      ).toBe(true)
    }
    expect(template, 'the undefined "danger" class must not come back').not.toMatch(/class="danger"/)
  })

  it('keeps button styling out of the pairing panel', () => {
    const style = pairingPanel.slice(pairingPanel.indexOf('<style'))
    expect(style, 'do not restyle bare <button> in the panel; use a variant').not.toMatch(/(^|[\s{};])button\s*\{/)
  })
})

describe('typography weights stay inside the type system', () => {
  /**
   * M3 defines exactly three weights: Regular (400), Medium (500), Bold (700). Bold is part of
   * the system because emphasized roles target it: a role whose baseline is already Medium
   * becomes Bold when emphasized.
   *
   * Anything else is not a type style. `font-weight: 650` renders as whichever weight the font
   * happens to have nearby, and `font-weight: 800` reads as more emphasis without saying what it
   * is emphasis for. Left alone the app drifted to 85% of its weights outside the system, which
   * is the opposite of the guidance that emphasis should be scarce: when everything is bold,
   * nothing is.
   */
  const ALLOWED = new Set(['400', '500', '700'])

  // The host tree is globbed; the plugins are imported by name.
  //
  // `import.meta.glob('../plugin-web/**')` is not an option: Vite refuses to glob outside the
  // package root and quietly returns an empty object, so a guard written that way passes while
  // scanning nothing. Naming the plugin stylesheets is dull but honest, and `pluginStyles`
  // below asserts each one actually loaded.
  const HOST = import.meta.glob('./**/*.{vue,css}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const SOURCES: Record<string, string> = { ...HOST, ...pluginStyles }

  it('found the host sources it means to scan', () => {
    // A glob that silently matches nothing would make the assertion below vacuous.
    expect(Object.keys(HOST).length, 'host .vue/.css files').toBeGreaterThan(40)
    const weights = Object.values(HOST).reduce((n, src) => n + (src.match(/font-weight:/g)?.length || 0), 0)
    expect(weights, 'weight declarations in the host').toBeGreaterThan(20)
  })

  it('declares no weight outside Regular / Medium / Bold, anywhere in the app', () => {
    const offenders: string[] = []
    for (const [file, source] of Object.entries(SOURCES)) {
      for (const match of source.matchAll(/font-weight:\s*(\d+)/g)) {
        if (!ALLOWED.has(match[1])) {
          const line = source.slice(0, match.index).split(String.fromCharCode(10)).length
          offenders.push(`${file}:${line} font-weight: ${match[1]}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
