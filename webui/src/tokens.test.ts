import { describe, expect, it } from 'vitest'
import themeCss from './styles/theme.css?raw'

/**
 * Token conformance for the type scale, elevation and state layers.
 *
 * These are the properties a visual audit cannot check. `getComputedStyle().fontWeight`
 * returns whatever was written, so "the weight is 700" and "the weight should be 500" look
 * identical from the browser; the same is true of tracking. Measuring pixels finds geometry
 * bugs and never finds these. The only way to catch them is to compare the declared values
 * against the specification, which is what this file does.
 *
 * The values asserted here are Material 3's TypeScaleTokens / ElevationTokens / StateTokens.
 *
 * Two ideas carry the type scale, and both are enforced below rather than described:
 *
 *  1. A role is a four-tuple (weight, size, line height, tracking). A component names the
 *     role; it does not reassemble it from parts. `font-size: var(--md-type-label-medium-size)`
 *     takes the size and silently drops the weight, the line height and the tracking, which
 *     is why the raw `-size` tokens exist only for the rare caller that cannot use the
 *     shorthand and are checked against the shorthand here.
 *  2. Weight lives in exactly one place. Selectors say `var(--md-type-weight-*)`; the three
 *     numbers exist only in this file. A literal in a component is not a decision, it is a
 *     number somebody liked, and it drifts.
 */

type Style = { weight: string; size: string; lineHeight: string; tracking: string }

const FONT_RE = /--md-type-([a-z-]+)-font:\s*(\d+)\s+(\d+)px\/(\d+)px/g
const TRACKING_RE = /--md-type-([a-z-]+)-tracking:\s*(-?[\d.]+)px/g

function declared(prefix = ''): Map<string, Style> {
  const fonts = new Map<string, { weight: string; size: string; lineHeight: string }>()
  for (const m of themeCss.matchAll(FONT_RE)) {
    const [, role, weight, size, lineHeight] = m
    if (prefix && !role.startsWith(prefix)) continue
    fonts.set(role, { weight, size, lineHeight })
  }
  const trackings = new Map<string, string>()
  for (const m of themeCss.matchAll(TRACKING_RE)) {
    if (prefix && !m[1].startsWith(prefix)) continue
    trackings.set(m[1], m[2])
  }
  const out = new Map<string, Style>()
  for (const [role, value] of fonts) {
    out.set(role, { ...value, tracking: trackings.get(role) ?? '' })
  }
  return out
}

/** The fifteen baseline roles this interface renders, and their M3 values. */
const BASELINE: Record<string, Style> = {
  'display-large': { weight: '400', size: '57', lineHeight: '64', tracking: '-0.25' },
  'display-medium': { weight: '400', size: '45', lineHeight: '52', tracking: '0' },
  'display-small': { weight: '400', size: '36', lineHeight: '44', tracking: '0' },
  'headline-large': { weight: '400', size: '32', lineHeight: '40', tracking: '0' },
  'headline-medium': { weight: '400', size: '28', lineHeight: '36', tracking: '0' },
  'headline-small': { weight: '400', size: '24', lineHeight: '32', tracking: '0' },
  'title-large': { weight: '400', size: '22', lineHeight: '28', tracking: '0' },
  'title-medium': { weight: '500', size: '16', lineHeight: '24', tracking: '0.2' },
  'title-small': { weight: '500', size: '14', lineHeight: '20', tracking: '0.1' },
  'body-large': { weight: '400', size: '16', lineHeight: '24', tracking: '0.5' },
  'body-medium': { weight: '400', size: '14', lineHeight: '20', tracking: '0.2' },
  'body-small': { weight: '400', size: '12', lineHeight: '16', tracking: '0.4' },
  'label-large': { weight: '500', size: '14', lineHeight: '20', tracking: '0.1' },
  'label-medium': { weight: '500', size: '12', lineHeight: '16', tracking: '0.5' },
  'label-small': { weight: '500', size: '11', lineHeight: '16', tracking: '0.5' },
}

/**
 * Emphasized roles: same size, line height and tracking as the baseline; a fixed target
 * weight rather than a fixed step. Roles whose baseline is Regular become Medium; roles
 * whose baseline is already Medium become Bold — which is why Bold is part of the system.
 */
const EMPHASIZED: Record<string, Style> = {
  'display-large-emphasized': { weight: '500', size: '57', lineHeight: '64', tracking: '-0.25' },
  'display-medium-emphasized': { weight: '500', size: '45', lineHeight: '52', tracking: '0' },
  'display-small-emphasized': { weight: '500', size: '36', lineHeight: '44', tracking: '0' },
  'headline-large-emphasized': { weight: '500', size: '32', lineHeight: '40', tracking: '0' },
  'headline-medium-emphasized': { weight: '500', size: '28', lineHeight: '36', tracking: '0' },
  'headline-small-emphasized': { weight: '500', size: '24', lineHeight: '32', tracking: '0' },
  'title-large-emphasized': { weight: '500', size: '22', lineHeight: '28', tracking: '0' },
  'title-medium-emphasized': { weight: '700', size: '16', lineHeight: '24', tracking: '0.2' },
  'title-small-emphasized': { weight: '700', size: '14', lineHeight: '20', tracking: '0.1' },
  'body-large-emphasized': { weight: '500', size: '16', lineHeight: '24', tracking: '0.5' },
  'body-medium-emphasized': { weight: '500', size: '14', lineHeight: '20', tracking: '0.2' },
  'body-small-emphasized': { weight: '500', size: '12', lineHeight: '16', tracking: '0.4' },
  'label-large-emphasized': { weight: '700', size: '14', lineHeight: '20', tracking: '0.1' },
  'label-medium-emphasized': { weight: '700', size: '12', lineHeight: '16', tracking: '0.5' },
  'label-small-emphasized': { weight: '700', size: '11', lineHeight: '16', tracking: '0.5' },
}

/**
 * The sizes a role is allowed to have. Below 22px the scale steps every 2px. 24/28/32/36
 * were hero-only sizes until the Expressive button ramp gained 96/136dp tiers; they are
 * now the Headline roles as well.
 */
const MAPPED_SIZES = ['11', '12', '14', '16', '22', '24', '28', '32', '36', '45', '57']

/** The three weights, and the token that carries each. */
const WEIGHT_TOKENS: Array<[string, string]> = [
  ['regular', '400'],
  ['medium', '500'],
  ['bold', '700'],
]

const lineOf = (index: number): number => themeCss.slice(0, index).split(String.fromCharCode(10)).length

/**
 * Every place this file writes a weight number. `font-weight: 500` and `font: 500 14px/20px`
 * are the two spellings; the shorthand's number is only a weight when a size follows it
 * (`font: 12px/1.5 monospace` has no weight at all). The lookbehind keeps `--md-type-*-font:`
 * out of the match: that declaration *is* the fact source, and it is supposed to have numbers.
 */
function weightLiterals(source: string): string[] {
  const out: string[] = []
  const forms = [
    /(?<![\w-])font-weight\s*:\s*(\d{2,3})(?![\d.])/g,
    /(?<![\w-])font\s*:\s*(\d{2,3})(?=\s+[\d.])/g,
  ]
  for (const re of forms) {
    for (const m of source.matchAll(re)) out.push(`line ${lineOf(m.index ?? 0)}: ${m[0].trim()}`)
  }
  return out
}

describe('M3 type scale', () => {
  it('declares all fifteen baseline roles with the specification four-tuple', () => {
    const declaredRoles = declared('')
    for (const [role, want] of Object.entries(BASELINE)) {
      const got = declaredRoles.get(role)
      expect(got, `--md-type-${role}-font is not declared`).toBeDefined()
      expect(got, `${role} four-tuple`).toEqual(want)
    }
  })

  it('declares the emphasized counterparts M3 Expressive adds', () => {
    const declaredRoles = declared('')
    for (const [role, want] of Object.entries(EMPHASIZED)) {
      const got = declaredRoles.get(role)
      expect(got, `--md-type-${role}-font is not declared`).toBeDefined()
      expect(got, `${role} four-tuple`).toEqual(want)
    }
  })

  it('keeps emphasized identical to its baseline except for weight', () => {
    // This is the definition of the emphasized family: same metrics, heavier weight. A size
    // drifting here would silently break the pairing the roles exist to express.
    const declaredRoles = declared('')
    for (const role of Object.keys(BASELINE)) {
      const base = declaredRoles.get(role)!
      const emph = declaredRoles.get(`${role}-emphasized`)!
      expect(emph.size, `${role}: emphasized must keep the size`).toBe(base.size)
      expect(emph.lineHeight, `${role}: emphasized must keep the line height`).toBe(base.lineHeight)
      expect(emph.tracking, `${role}: emphasized must keep the tracking`).toBe(base.tracking)
      expect(Number(emph.weight), `${role}: emphasized must be heavier`).toBeGreaterThan(Number(base.weight))
    }
  })

  it('declares exactly thirty emphasized declarations — fifteen roles, font and tracking', () => {
    // The emphasized family is finite and known: fifteen roles this interface renders, each with
    // a `-font` (which carries the weight) and a `-tracking` (M3 tracks outside the shorthand).
    // A missing one is a role silently falling back to Regular; a surplus one is an invented
    // style. The regexes deliberately capture the baseline name, so the role list is the
    // contract and not a copy of itself.
    const fonts = [...themeCss.matchAll(/--md-type-([a-z-]+)-emphasized-font:/g)].map((m) => m[1]).sort()
    const tracks = [...themeCss.matchAll(/--md-type-([a-z-]+)-emphasized-tracking:/g)].map((m) => m[1]).sort()
    const roles = Object.keys(BASELINE).sort()
    expect(fonts, 'emphasized font tokens, one per baseline role').toEqual(roles)
    expect(tracks, 'emphasized tracking tokens, one per baseline role').toEqual(roles)
    expect(fonts.length + tracks.length, '30 emphasized declarations').toBe(30)
  })

  it('uses only the three weights Material defines', () => {
    // 400 Regular, 500 Medium, 700 Bold. A weight outside this set is not a type style; it is
    // a number that renders as whichever weight the font happens to have nearby.
    const weights = new Set([...declared('').values()].map((v) => v.weight))
    for (const weight of weights) {
      expect(['400', '500', '700'], `--md-type-* declares weight ${weight}`).toContain(weight)
    }
  })

  it('keeps baselines at Regular/Medium and emphasized roles at Medium/Bold', () => {
    // Tighter than "one of the three": the family decides which weights are allowed. A baseline
    // role at 700 is emphasis applied where the scale already said emphasis is not the tool;
    // an emphasized role at 400 is a role that stopped emphasizing anything.
    const declaredRoles = declared('')
    for (const role of Object.keys(BASELINE)) {
      const base = declaredRoles.get(role)!
      const emph = declaredRoles.get(`${role}-emphasized`)!
      expect(['400', '500'], `${role} baseline weight`).toContain(base.weight)
      expect(['500', '700'], `${role}-emphasized weight`).toContain(emph.weight)
    }
  })

  it('carries the three weights as tokens and declares no weight number anywhere else', () => {
    // The whole point of the token layer: a component states emphasis by role, so the numbers
    // exist once. Before this guard the app declared 392 weights by hand and 7 of them were
    // outside the system; the audit could not see the difference between a correct 700 and a
    // hand-written one.
    for (const [name, value] of WEIGHT_TOKENS) {
      expect(themeCss, `--md-type-weight-${name} must be ${value}`).toMatch(new RegExp(`--md-type-weight-${name}:\\s*${value}\\s*;`))
    }
    expect(weightLiterals(themeCss), 'weights must only appear in the token block').toEqual([])
  })

  it('maps every declared size token to a step on the scale', () => {
    const wrong: string[] = []
    for (const m of themeCss.matchAll(/--md-type-([a-z-]+)-size:\s*([\d.]+)px/g)) {
      if (!MAPPED_SIZES.includes(m[2])) wrong.push(`--md-type-${m[1]}-size: ${m[2]}px`)
    }
    expect(wrong, `sizes outside ${MAPPED_SIZES.join('/')}px`).toEqual([])
  })

  it('keeps the size token and the font shorthand in agreement', () => {
    // `--md-type-label-medium-size` exists so a caller that cannot use the shorthand still gets
    // the role's size. If the two drift apart, one of them is lying and nothing else notices.
    const declaredRoles = declared('')
    const drifted: string[] = []
    for (const m of themeCss.matchAll(/--md-type-([a-z-]+)-size:\s*([\d.]+)px/g)) {
      const [, role, px] = m
      const style = declaredRoles.get(role)
      if (!style) continue // a -size without a -font is caught by the baseline test
      if (style.size !== px) drifted.push(`${role}: -size ${px}px vs -font ${style.size}px`)
    }
    expect(drifted).toEqual([])
  })

  it('holds the number of font sizes outside the mapping at the frozen baseline', () => {
    // Ratchet, measured on this tree: six sizes in theme.css are not on the scale (13px, 15px,
    // 17px, 18px, 20px twice). The page/component sweep that removes them belongs to the shell
    // group; this guard makes sure the number only ever falls. Lower the constant in the same
    // change that removes an offender — never raise it.
    const UNMAPPED_SIZE_BUDGET = 6
    const offenders = [...themeCss.matchAll(/font-size\s*:\s*([^;}{\r\n]+)/g)]
      .map((m) => ({ line: lineOf(m.index ?? 0), value: m[1].trim() }))
      .filter(({ value }) => {
        const px = /^(-?[\d.]+)px$/.exec(value)
        if (px) return !MAPPED_SIZES.includes(px[1])
        if (/^var\(--md-type-[a-z-]+-size\)/.test(value)) return false
        if (/^var\(--font-size-[a-z]+\)/.test(value)) return false
        const clamp = /^clamp\(\s*([\d.]+)px\s*,.*?,\s*([\d.]+)px\s*\)$/.exec(value)
        if (clamp) return Number(clamp[1]) < 24 || Number(clamp[2]) > 42 // hero range, contract §2
        return false
      })
    expect(offenders.length, `unmapped font sizes in theme.css: ${offenders.map((o) => `${o.line}:${o.value}`).join(', ')}`)
      .toBeLessThanOrEqual(UNMAPPED_SIZE_BUDGET)
  })
})

describe('M3 elevation', () => {
  const LEVELS = ['0', '1', '2', '3', '4', '5']

  it('declares every level', () => {
    for (const level of LEVELS) {
      expect(themeCss, `--md-elevation-${level} is missing`).toContain(`--md-elevation-${level}:`)
    }
  })

  it('orders the levels so a higher level casts a heavier shadow', () => {
    // Reading the blur radius out of each shadow. If level 3 were heavier than level 4, a
    // hover would look pressed — an error that only shows when the levels are compared.
    const blur = (level: string): number => {
      const rule = new RegExp(`--md-elevation-${level}:\\s*([^;]+);`).exec(themeCss)
      expect(rule, `--md-elevation-${level}`).not.toBeNull()
      const parts = /([\d.]+)px\s+([\d.]+)px/.exec(rule![1])
      return parts ? Number(parts[2]) : 0
    }
    const blurs = LEVELS.map(blur)
    expect(blurs[0], 'level 0 casts nothing').toBe(0)
    for (let i = 2; i < blurs.length; i += 1) {
      expect(blurs[i], `level ${i} must be heavier than level ${i - 1}`).toBeGreaterThan(blurs[i - 1])
    }
  })
})

describe('M3 state layers', () => {
  it('declares the four opacities Material specifies', () => {
    expect(themeCss).toMatch(/--md-state-hover:\s*0?\.08/)
    expect(themeCss).toMatch(/--md-state-focus:\s*0?\.10?/)
    expect(themeCss).toMatch(/--md-state-pressed:\s*0?\.10?/)
    expect(themeCss).toMatch(/--md-state-dragged:\s*0?\.16/)
  })
})

describe('M3 shape scale', () => {
  it('declares the scale, including the two increased variants M3 Expressive adds', () => {
    for (const [name, value] of [
      ['none', '0px'], ['xs', '4px'], ['small', '8px'], ['medium', '12px'],
      ['large', '16px'], ['large-increased', '20px'], ['xl', '28px'],
      ['xl-increased', '32px'], ['xxl', '48px'], ['full', '999px'],
    ] as const) {
      expect(themeCss, `--md-shape-${name} should be ${value}`)
        .toMatch(new RegExp(`--md-shape-${name}:\\s*${value.replace('.', '\\.')}`))
    }
  })
})
