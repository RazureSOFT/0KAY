import { describe, expect, it } from 'vitest'
import themeCss from './styles/theme.css?raw'

/**
 * Colour-role contrast, checked against WCAG rather than eyeballed.
 *
 * M3's colour system is built on accessible pairings: a role and its `on-` partner
 * are defined together, and the algorithm keeps at least 3:1 for large text/icons and
 * 4.5:1 for body text. The token block can look correct — the hex values are plausible
 * and the page renders — while a single pair sits at 3.1:1 where the spec says 4.5:1.
 * The browser will never report that, so it is asserted here.
 *
 * Only the light scheme lives in theme.css today. When a dark scheme is added, the
 * same pairs must be checked per scheme; this file is the place to add them.
 */
const tokens = new Map<string, string>()
for (const m of themeCss.matchAll(/--(md-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
  // Drop the namespace so a pair reads `on-surface` / `surface`, the way the
  // Material role table does, instead of `md-on-surface`.
  tokens.set(m[1].replace(/^md-/, ''), m[2])
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const linear = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** Text and icon-on-fill pairs: 4.5:1 is the body-text floor. */
const TEXT_PAIRS: Array<[string, string]> = [
  ['on-primary', 'primary'],
  ['on-primary-container', 'primary-container'],
  ['on-secondary', 'secondary'],
  ['on-secondary-container', 'secondary-container'],
  ['on-tertiary', 'tertiary'],
  ['on-tertiary-container', 'tertiary-container'],
  ['on-error', 'error'],
  ['on-error-container', 'error-container'],
  ['on-surface', 'surface'],
  ['on-surface', 'surface-container-low'],
  ['on-surface', 'surface-container'],
  ['on-surface', 'surface-container-high'],
  ['on-surface-variant', 'surface'],
  ['on-surface-variant', 'surface-container'],
  ['inverse-on-surface', 'inverse-surface'],
  ['inverse-primary', 'inverse-surface'],
]

describe('M3 colour roles stay accessible', () => {
  it('declares every pair it checks', () => {
    const missing = TEXT_PAIRS.flat().filter((role) => !tokens.has(role))
    expect(missing).toEqual([])
  })

  it('keeps text and on-colour pairs at 4.5:1 or better', () => {
    const failures = TEXT_PAIRS.map(([fg, bg]) => {
      const ratio = contrast(tokens.get(fg)!, tokens.get(bg)!)
      return { pair: `${fg} on ${bg}`, ratio: Number(ratio.toFixed(2)) }
    }).filter(({ ratio }) => ratio < 4.5)
    expect(failures).toEqual([])
  })

  it('keeps outline at the 3:1 non-text floor', () => {
    // Outline is a boundary, not body text: M3 asks for 3:1 so a text field's border
    // is perceivable without becoming a second layer of emphasis.
    const ratio = contrast(tokens.get('outline')!, tokens.get('surface')!)
    expect(Number(ratio.toFixed(2))).toBeGreaterThanOrEqual(3)
  })
})
