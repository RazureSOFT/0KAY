import { describe, expect, it } from 'vitest'
import themeCss from './styles/theme.css?raw'
import settingsCss from './styles/settings.css?raw'
import pairingPanel from './components/PairingPanel.vue?raw'
import chatPanel from './components/ChatPanel.vue?raw'
import confirmDialog from './components/ConfirmDialog.vue?raw'
import dangerPanel from './components/DangerPanel.vue?raw'
import pluginsPage from './pages/PluginsPage.vue?raw'
import consolePage from './pages/ConsolePage.vue?raw'
import marketplacePage from './pages/MarketplacePage.vue?raw'
import settingsPage from './pages/SettingsPage.vue?raw'
import setupWizard from './components/SetupWizard.vue?raw'
import usagePage from './pages/UsagePage.vue?raw'
// Plugin UI sources. They are imported by name because `import.meta.glob` cannot reach
// outside this package (Vite rejects a pattern that starts with `..`, and returns an empty
// object rather than an error — a guard written that way would pass while scanning nothing).
// The relative path is two levels up: this file sits in webui/src, the plugins in
// <repo>/plugin-web. One import per file, and the count is asserted below.
import agentPage from '../../plugin-web/agent/src/AgentsPage.vue?raw'
import agentArtifactPreview from '../../plugin-web/agent/src/ArtifactPreview.vue?raw'
import agentCodeEditor from '../../plugin-web/agent/src/CodeEditor.vue?raw'
import agentDirectoryDialog from '../../plugin-web/agent/src/DirectoryDialog.vue?raw'
import agentFileViewer from '../../plugin-web/agent/src/FileViewer.vue?raw'
import agentGitPanel from '../../plugin-web/agent/src/GitPanel.vue?raw'
import agentHighlightedCode from '../../plugin-web/agent/src/HighlightedCode.vue?raw'
import agentIntentStrip from '../../plugin-web/agent/src/IntentStrip.vue?raw'
import agentMarkdownContent from '../../plugin-web/agent/src/MarkdownContent.vue?raw'
import agentModelThinkingPicker from '../../plugin-web/agent/src/ModelThinkingPicker.vue?raw'
import agentSessionRowActions from '../../plugin-web/agent/src/SessionRowActions.vue?raw'
import agentThinkChain from '../../plugin-web/agent/src/ThinkChain.vue?raw'
import agentThinkingSlider from '../../plugin-web/agent/src/ThinkingSlider.vue?raw'
import agentToolCard from '../../plugin-web/agent/src/ToolStepCard.vue?raw'
import agentMdBadge from '../../plugin-web/agent/src/md/Badge.vue?raw'
import agentMdButtonGroup from '../../plugin-web/agent/src/md/ButtonGroup.vue?raw'
import agentMdDiffStat from '../../plugin-web/agent/src/md/DiffStat.vue?raw'
import agentMdExtendedFab from '../../plugin-web/agent/src/md/ExtendedFab.vue?raw'
import agentMdFloatingPanel from '../../plugin-web/agent/src/md/FloatingPanel.vue?raw'
import agentMdIconButton from '../../plugin-web/agent/src/md/IconButton.vue?raw'
import agentMdLoadingIndicator from '../../plugin-web/agent/src/md/LoadingIndicator.vue?raw'
import agentMdProgressIndicator from '../../plugin-web/agent/src/md/ProgressIndicator.vue?raw'
import agentMdStateLayer from '../../plugin-web/agent/src/md/StateLayer.vue?raw'
import agentMdTabs from '../../plugin-web/agent/src/md/Tabs.vue?raw'
import agentMdToolbar from '../../plugin-web/agent/src/md/Toolbar.vue?raw'
import agentMdTooltip from '../../plugin-web/agent/src/md/Tooltip.vue?raw'
import agentPageGlobal from '../../plugin-web/agent/src/styles/agents-page-global.css?raw'
import agentPageStyles from '../../plugin-web/agent/src/styles/agents-page.css?raw'
import agentDevAgentPageDemo from '../../plugin-web/agent/dev/AgentPageDemo.vue?raw'
import agentDevTaskViewDemo from '../../plugin-web/agent/dev/TaskViewDemo.vue?raw'
import lifeAdapterSettings from '../../plugin-web/life/src/AdapterSettingsPage.vue?raw'
import lifeCompanion from '../../plugin-web/life/src/CompanionPage.vue?raw'
import lifeMemory from '../../plugin-web/life/src/MemoryPage.vue?raw'
import lifeSocialWindow from '../../plugin-web/life/src/SocialWindow.vue?raw'
import minecraftPage from '../../plugin-web/minecraft/src/MinecraftPage.vue?raw'

const pluginSources: Record<string, string> = {
  'plugin-web/agent/src/AgentsPage.vue': agentPage,
  'plugin-web/agent/src/ArtifactPreview.vue': agentArtifactPreview,
  'plugin-web/agent/src/CodeEditor.vue': agentCodeEditor,
  'plugin-web/agent/src/DirectoryDialog.vue': agentDirectoryDialog,
  'plugin-web/agent/src/FileViewer.vue': agentFileViewer,
  'plugin-web/agent/src/GitPanel.vue': agentGitPanel,
  'plugin-web/agent/src/HighlightedCode.vue': agentHighlightedCode,
  'plugin-web/agent/src/IntentStrip.vue': agentIntentStrip,
  'plugin-web/agent/src/MarkdownContent.vue': agentMarkdownContent,
  'plugin-web/agent/src/ModelThinkingPicker.vue': agentModelThinkingPicker,
  'plugin-web/agent/src/SessionRowActions.vue': agentSessionRowActions,
  'plugin-web/agent/src/ThinkChain.vue': agentThinkChain,
  'plugin-web/agent/src/ThinkingSlider.vue': agentThinkingSlider,
  'plugin-web/agent/src/ToolStepCard.vue': agentToolCard,
  'plugin-web/agent/src/md/Badge.vue': agentMdBadge,
  'plugin-web/agent/src/md/ButtonGroup.vue': agentMdButtonGroup,
  'plugin-web/agent/src/md/DiffStat.vue': agentMdDiffStat,
  'plugin-web/agent/src/md/ExtendedFab.vue': agentMdExtendedFab,
  'plugin-web/agent/src/md/FloatingPanel.vue': agentMdFloatingPanel,
  'plugin-web/agent/src/md/IconButton.vue': agentMdIconButton,
  'plugin-web/agent/src/md/LoadingIndicator.vue': agentMdLoadingIndicator,
  'plugin-web/agent/src/md/ProgressIndicator.vue': agentMdProgressIndicator,
  'plugin-web/agent/src/md/StateLayer.vue': agentMdStateLayer,
  'plugin-web/agent/src/md/Tabs.vue': agentMdTabs,
  'plugin-web/agent/src/md/Toolbar.vue': agentMdToolbar,
  'plugin-web/agent/src/md/Tooltip.vue': agentMdTooltip,
  'plugin-web/agent/src/styles/agents-page-global.css': agentPageGlobal,
  'plugin-web/agent/src/styles/agents-page.css': agentPageStyles,
  'plugin-web/agent/dev/AgentPageDemo.vue': agentDevAgentPageDemo,
  'plugin-web/agent/dev/TaskViewDemo.vue': agentDevTaskViewDemo,
  'plugin-web/life/src/AdapterSettingsPage.vue': lifeAdapterSettings,
  'plugin-web/life/src/CompanionPage.vue': lifeCompanion,
  'plugin-web/life/src/MemoryPage.vue': lifeMemory,
  'plugin-web/life/src/SocialWindow.vue': lifeSocialWindow,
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

describe('buttons keep the Expressive ramp', () => {
  // The dense-console pass made every .btn 30px/8px and filled primary with
  // on-surface. That is still visible on the PIN and provider forms: a black
  // primary next to tonal green. Material's filled action uses the primary
  // colour role, a full corner and Emphasized Label Large.
  it('fills primary with the primary colour, not on-surface', () => {
    const primary = themeCss.match(/#app :is\(\.btn-primary, button\[type="submit"\]\):not\(\.icon-only\):not\(\.fly\)\s*\{([\s\S]*?)\}/)?.[1] ?? ''
    expect(primary).toMatch(/background:\s*var\(--md-primary\)/)
    expect(primary).toMatch(/border-radius:\s*var\(--md-shape-full\)/)
    expect(primary).toMatch(/font:\s*var\(--md-type-label-large-emphasized-font\)/)
    expect(primary).not.toMatch(/background:\s*var\(--md-on-surface\)/)
  })

  it('never reinstates the 30px / 8px console button floor', () => {
    const shared = themeCss.match(/#app :is\(\.btn, \.btn-primary[^{]*\{([\s\S]*?)\}/)?.[1] ?? ''
    expect(shared).toMatch(/min-height:\s*40px/)
    expect(shared).toMatch(/border-radius:\s*var\(--md-shape-full\)/)
    expect(settingsCss).not.toMatch(/\.btn\.sm\s*\{\s*min-height:\s*0;/)
  })
})

describe('expressive progress reaches real pages', () => {
  // The wavy ProgressIndicator existed in the agent package but was only used
  // by the dev demo. Host pages hand-rolled a track/fill and a text-only
  // loading state instead; both read as ordinary M3, not Expressive.
  it('uses the shared wavy indicator instead of hand-rolled tracks', () => {
    expect(setupWizard).toContain("import ProgressIndicator from '@md/ProgressIndicator.vue'")
    expect(setupWizard).toContain('shape="wavy"')
    expect(setupWizard).not.toContain('rail-progress .track')
    expect(marketplacePage).toContain("import ProgressIndicator from '@md/ProgressIndicator.vue'")
    expect(marketplacePage).toContain('shape="wavy"')
  })
})

describe('expressive pages keep their display title', () => {
  // The shell sets .page-hero h1 to 14px. A scoped page rule (0,2,1) loses to
  // an #app rule (1,1,0), so each page that stays expressive has to restate its
  // display size with the same prefix. Without this the page silently turns
  // into a section of the console and nothing in the shell looks broken.
  const pages: Record<string, string> = {
    'PluginsPage.vue': pluginsPage,
    'ConsolePage.vue': consolePage,
    'settings.css': settingsCss,
  }
  const loudTitle = /#app[^{}]*\bh1\s*\{[^}]*font-size:\s*(?:3[268]px|4[57]px|clamp\(26px,\s*3vw,\s*38px\))/

  it('outlines the shell rule on every expressive page', () => {
    const missing = Object.entries(pages).filter(([, source]) => !loudTitle.test(source)).map(([name]) => name)
    expect(missing).toEqual([])
  })
})

describe('the rail keeps its own class names to itself', () => {
  // `nav-item`, `nav-icon` and `nav-label` are the rail's class names, but the
  // settings category list uses the same three. An unscoped `#app .nav-item::before`
  // is (1,1,0) and painted the rail's secondary-container pill on top of every
  // category row — one stray rounded rectangle per settings tab, on a page whose
  // own highlight is a child element, so nothing in settings.css could out-cascade it.
  function selectors(source: string): string[] {
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '')
    const out: string[] = []
    for (const m of withoutComments.matchAll(/([^{}]+)\{/g)) {
      for (const part of m[1].split(',')) {
        const sel = part.trim().replace(/\s+/g, ' ')
        if (!sel || sel.startsWith('@') || sel.endsWith('%') || /^(from|to)$/.test(sel)) continue
        out.push(sel)
      }
    }
    return out
  }

  it('qualifies every rail rule with .nav-rail', () => {
    const offenders = selectors(themeCss).filter((sel) => /^#app \.nav-(item|icon|label)\b/.test(sel))
    expect(offenders).toEqual([])
  })

  it('still styles the rail pill and the settings rows it must not touch', () => {
    // Without this the guard above passes on a theme that styles no nav at all.
    const themeSelectors = selectors(themeCss)
    expect(themeSelectors).toContain('#app .nav-rail .nav-item.active::before')
    expect(themeSelectors).toContain('#app .nav-rail .nav-icon')
    expect(selectors(settingsCss)).toContain('#app .settings-page .nav-item')
  })
})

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

/**
 * Typography discipline, across the host shell and every plugin UI.
 *
 * Three things are checked, in decreasing strictness:
 *
 *  1. **No weight outside Regular / Medium / Bold.** A weight is one of three values Material
 *     defines; anything else renders as whichever weight the font happens to have nearby.
 *     This is absolute — there is no budget and no allowlist.
 *  2. **The token layer holds no literal weight.** `theme.css` and `settings.css` state weights
 *     through the type roles or `var(--md-type-weight-*)`; the numbers live in the token block
 *     and nowhere else.
 *  3. **The rest of the app only converges.** Components and pages still carry literal weights
 *     and off-scale sizes; those are being swept into roles by the shell/agent groups. Until
 *     that is done these two counts are ratchets: they may fall, never rise. Target is 0, and
 *     the constants below come down with every sweep.
 */
describe('typography stays inside the type system', () => {
  const ALLOWED = new Set(['400', '500', '700'])

  /** Sizes a role may have. 24-36 exist only for a page hero heading (contract §2). */
  // M3's Major Second scale anchored at 14sp. Display Large/Medium (57/45) are
  // editorial roles: one per screen, consumed through the font tokens below.
  const MAPPED_SIZES = ['11', '12', '14', '16', '22', '24', '28', '32', '36', '45', '57']

  /**
   * The component sweep is finished: every weight in the app goes through
   * `var(--md-type-weight-*)` and every `font-size` is a step on the scale. Both
   * ratchets are at zero, so a new literal is a regression, not a budget item.
   */
  const LITERAL_WEIGHT_BUDGET = 0
  const UNMAPPED_SIZE_BUDGET = 0

  const TOKEN_LAYER = ['./styles/theme.css', './styles/settings.css', './styles/spring-tokens.css']

  const HOST = import.meta.glob('./**/*.{vue,css}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const SOURCES: Record<string, string> = { ...HOST, ...pluginSources }

  const lineOf = (source: string, index: number): number =>
    source.slice(0, index).split(String.fromCharCode(10)).length

  /**
   * Weight sites, in both spellings. `font-weight: 500` is one; `font: 500 14px/20px` is the
   * other, and the shorthand was invisible to this test before — six of the seven out-of-range
   * weights in the app lived there. `font: 12px/1.5 monospace` has no weight (two digits plus a
   * unit), and `--md-type-*-font:` is the fact source, so both are excluded by the lookbehind.
   */
  const WEIGHT_FORMS = [
    /(?<![\w-])font-weight\s*:\s*(\d{2,3})(?![\d.])/g,
    /(?<![\w-])font\s*:\s*(\d{2,3})(?=\s+[\d.])/g,
  ]

  function weightSites(source: string): Array<{ line: number; digits: string; text: string }> {
    const out: Array<{ line: number; digits: string; text: string }> = []
    for (const re of WEIGHT_FORMS) {
      for (const m of source.matchAll(re)) {
        out.push({ line: lineOf(source, m.index ?? 0), digits: m[1], text: m[0].trim() })
      }
    }
    return out
  }

  const tokenSizes = new Map(
    [...themeCss.matchAll(/--md-type-([a-z-]+)-size:\s*([\d.]+)px/g)].map((m) => [m[1], m[2]] as const),
  )
  const legacySizes = new Map(
    [...themeCss.matchAll(/--font-size-([a-z]+):\s*([\d.]+)px/g)].map((m) => [m[1], m[2]] as const),
  )

  /** Is this `font-size` value a step on the scale? Variables are resolved through theme.css. */
  function mappedSize(raw: string): boolean {
    const value = raw.trim()
    if (/^(inherit|unset|initial)$/.test(value)) return true
    const px = /^(-?[\d.]+)px$/.exec(value)
    if (px) return MAPPED_SIZES.includes(px[1])
    const role = /^var\(--md-type-([a-z-]+)-size\)\s*(!important)?$/.exec(value)
    if (role) {
      const size = tokenSizes.get(role[1])
      return size !== undefined && MAPPED_SIZES.includes(size)
    }
    const legacy = /^var\(--font-size-([a-z]+)\)\s*(!important)?$/.exec(value)
    if (legacy) {
      const size = legacySizes.get(legacy[1])
      return size !== undefined && MAPPED_SIZES.includes(size)
    }
    // Fluid hero headings: `clamp(24px, 3vw, 38px)` is the registered expressive form.
    const fluid = /^clamp\(\s*([\d.]+)px\s*,.*?,\s*([\d.]+)px\s*\)$/.exec(value)
    if (fluid) return Number(fluid[1]) >= 24 && Number(fluid[2]) <= 42
    return false
  }

  function unmappedSizes(source: string): string[] {
    return [...source.matchAll(/font-size\s*:\s*([^;}{\r\n]+)/g)]
      .filter((m) => !mappedSize(m[1]))
      .map((m) => `line ${lineOf(source, m.index ?? 0)}: ${m[1].trim()}`)
  }

  it('found the sources it means to scan', () => {
    // A glob that silently matches nothing would make every assertion below vacuous, and an
    // unimported plugin would make the app-wide claims false. Both are counted, not assumed.
    expect(Object.keys(HOST).length, 'host .vue/.css files').toBeGreaterThan(40)
    expect(Object.keys(pluginSources).length, 'plugin sources imported by name').toBe(35)
    for (const [file, source] of Object.entries(pluginSources)) {
      expect(source.length, `${file} loaded empty`).toBeGreaterThan(200)
    }
    for (const file of TOKEN_LAYER) {
      expect(SOURCES[file], `${file} must be in the scanned set`).toBeDefined()
    }
    // The sweep moved every literal weight onto the token layer, so the old "at least
    // some weights exist" assertion is now vacuous. Prove the scanner is looking at a
    // real tree by counting the token references that replaced them instead.
    const weightRefs = Object.values(SOURCES).reduce(
      (n, src) => n + [...src.matchAll(/var\(--md-type-weight-/g)].length,
      0,
    )
    expect(weightRefs, 'weights routed through the token layer').toBeGreaterThan(100)
  })

  it('declares no weight outside Regular / Medium / Bold, anywhere in the app', () => {
    // M3 defines exactly three weights: Regular (400), Medium (500), Bold (700). Bold is part of
    // the system because emphasized roles target it: a role whose baseline is already Medium
    // becomes Bold when emphasized. Anything else is not a type style — `font-weight: 650`
    // renders as whichever weight the font happens to have nearby, and `font-weight: 800` reads
    // as more emphasis without saying what it is emphasis for. Left alone the app drifted to 85%
    // of its weights outside the system, which is the opposite of the guidance that emphasis
    // should be scarce: when everything is bold, nothing is.
    const offenders: string[] = []
    for (const [file, source] of Object.entries(SOURCES)) {
      for (const site of weightSites(source)) {
        if (!ALLOWED.has(site.digits)) offenders.push(`${file}:${site.line} ${site.text}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps every weight in the token layer, where the numbers live', () => {
    const offenders: string[] = []
    for (const file of TOKEN_LAYER) {
      for (const site of weightSites(SOURCES[file] ?? '')) offenders.push(`${file}:${site.line} ${site.text}`)
    }
    expect(offenders).toEqual([])
  })

  it('never grows the number of hand-written weights outside the token layer', () => {
    // Ratchet. Every one of these is a weight that has not been moved onto a role yet; each
    // sweep lowers the number, and this test refuses to let it climb back.
    let total = 0
    for (const [file, source] of Object.entries(SOURCES)) {
      if (TOKEN_LAYER.includes(file)) continue
      total += weightSites(source).length
    }
    expect(total, `hand-written weights outside the token layer (budget ${LITERAL_WEIGHT_BUDGET})`)
      .toBeLessThanOrEqual(LITERAL_WEIGHT_BUDGET)
  })

  it('draws rectangles from the shape scale, not from one-off radii', () => {
    // `border-radius: 18px 18px 18px 6px` is the shape equivalent of a literal
    // weight: it renders, it looks deliberate, and it is not a step Material defines.
    // Circles (50%), the decorative blob and `inherit` are the allowed exceptions.
    const offenders: string[] = []
    for (const [file, source] of Object.entries(SOURCES)) {
      if (TOKEN_LAYER.includes(file)) continue
      const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '')
      for (const m of withoutComments.matchAll(/border-radius\s*:\s*([^;}{]+)/g)) {
        const value = m[1].trim()
        if (/^(inherit|unset|initial|none)$/.test(value)) continue
        if (/^0(px)?$/.test(value)) continue
        if (/^50%$/.test(value)) continue
        if (/^[\d.]+%\s+[\d.]+%/.test(value)) continue
        if (value.includes('var(')) continue
        offenders.push(`${file}:${lineOf(source, m.index ?? 0)} ${value}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('never grows the number of font sizes that are not on the scale', () => {
    // The scale is 11/12/14/16/22 plus 24/28/32/36/45/57 for a hero. Everything else (13px, 12.5px,
    // 15px, 11.5px …) is a size that only exists because someone typed it. Sizes reach a
    // component through `font: var(--md-type-*-font)`, which carries weight and line height too.
    let total = 0
    const themeOffenders: string[] = []
    for (const [file, source] of Object.entries(SOURCES)) {
      const found = unmappedSizes(source)
      total += found.length
      if (file === './styles/theme.css') for (const f of found) themeOffenders.push(f)
    }
    expect(total, `sizes outside the mapping (budget ${UNMAPPED_SIZE_BUDGET})`).toBeLessThanOrEqual(UNMAPPED_SIZE_BUDGET)
    // theme.css carries the token layer itself, so its own six are the obvious first sweep.
    expect(themeOffenders.length, `off-scale sizes in theme.css: ${themeOffenders.join(', ')}`).toBeLessThanOrEqual(6)
  })
})
