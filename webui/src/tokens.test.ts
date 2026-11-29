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

/** The nine baseline roles this interface renders, and their M3 values. */
const BASELINE: Record<string, Style> = {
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

describe('M3 type scale', () => {
  it('declares all nine baseline roles with the specification four-tuple', () => {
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
      const emph = declaredRoles.get(`${role}-emphasized`)
      if (!emph) continue // display/headline are intentionally not declared
      expect(emph.size, `${role}: emphasized must keep the size`).toBe(base.size)
      expect(emph.lineHeight, `${role}: emphasized must keep the line height`).toBe(base.lineHeight)
      expect(emph.tracking, `${role}: emphasized must keep the tracking`).toBe(base.tracking)
      expect(Number(emph.weight), `${role}: emphasized must be heavier`).toBeGreaterThan(Number(base.weight))
    }
  })

  it('uses only the three weights Material defines', () => {
    // 400 Regular, 500 Medium, 700 Bold. A weight outside this set is not a type style; it is
    // a number that renders as whichever weight the font happens to have nearby.
    const weights = new Set([...declared('').values()].map((v) => v.weight))
    for (const weight of weights) {
      expect(['400', '500', '700'], `--md-type-* declares weight ${weight}`).toContain(weight)
    }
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
