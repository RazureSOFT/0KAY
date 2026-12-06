/**
 * Assert the design system has not drifted.
 *
 * The agent page accumulated 12 border radii, 10 font sizes and 6 font weights
 * (one of them not a real weight) because every change added a literal instead
 * of a token. Nothing failed: the build was clean and it rendered fine. It only
 * looked like nothing had a hierarchy.
 *
 * This script is the failure that was missing. It reads the *built bundle* — what
 * actually ships — and counts the distinct values in use. A new literal fails the
 * check, which is the point: adding a 13th radius should be a decision, not an
 * accident.
 *
 * Values are read from declarations, not from computed styles, because the
 * question is "how many different numbers did someone write", not "what did the
 * cascade resolve to".
 *
 * Thresholds are the approved scale, not the current count: tightening them is
 * how the scale gets applied. Run after `npm run build`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
// scripts/ → plugin-web/agent/ → plugin-web/ → repo root
const bundlePath = path.resolve(here, '../../../core/data/plugin-ui/agent/index.js')

if (!fs.existsSync(bundlePath)) {
  console.error(`FAIL: no bundle at ${bundlePath} — run \`npm run build\` first`)
  process.exit(1)
}

const source = fs.readFileSync(bundlePath, 'utf8')

/**
 * Only inspect the injected stylesheet, not the whole bundle.
 *
 * The bundle is JS with CSS inlined as a string literal, so scanning it wholesale
 * matches object keys and fragments of Vue render code — the first run reported
 * `font-weight: ", ""), ""), ,` as a value. The stylesheet is the only place
 * where a declaration means a declaration.
 */
function extractCss(bundle) {
  // The build injects `s.textContent = "<css>"` — take the largest such literal.
  const candidates = []
  const re = /textContent\s*=\s*("(?:[^"\\]|\\.)*")/g
  for (const match of bundle.matchAll(re)) {
    try {
      const value = JSON.parse(match[1])
      if (value.includes('{') && value.includes('}')) candidates.push(value)
    } catch {
      // Not a JSON string literal; skip.
    }
  }
  return candidates.sort((a, b) => b.length - a.length)[0] || ''
}

const css = extractCss(source)
if (!css) {
  console.error('FAIL: could not locate the injected stylesheet in the bundle')
  process.exit(1)
}

/**
 * Limits. Each is the approved MD3 scale; lower them as values get tokenised.
 *
 * These are what the scale *allows*, not what is currently in use — the migration left
 * the plugin on 8 radii and 5 sizes, so there is room to add a step without failing, but
 * not to invent one. Raise a limit only by adding the step to `theme.css` first.
 */
const LIMITS = {
  borderRadius: { max: 10, label: 'distinct border-radius values' },
  fontSize: { max: 9, label: 'distinct font-size values' },
  fontWeight: { max: 8, label: 'distinct font-weight values' },
}

/** Font weights that exist in the app's typeface. Anything else is a fiction. */
const LEGAL_WEIGHTS = new Set(['400', '500', '600', '700'])

/**
 * The approved steps, as the numbers they stand for.
 *
 * A count alone is a weak guard: swapping `4px` for `5px` keeps the count identical while
 * putting the UI on a value no token defines. So the set is checked as well as the size —
 * every number must be a step that exists, which is what "use a token" actually means.
 */
// `0` is a real step: `--md-shape-none` resolves to 0, and a square corner is a
// deliberate shape decision, not drift. It was missing from this whitelist, so any
// component that (correctly) used the none token failed the check.
const RADIUS_STEPS = new Set(['0', '4', '8', '12', '16', '20', '28', '32', '48', '999', '50%'])
const FONT_STEPS = new Set(['11', '12', '14', '16', '22', '32', '45'])

/**
 * The scales, resolved to the numbers they stand for.
 *
 * The check asks one question: how many *different numbers* are in use. A literal that
 * matches an approved token is the same decision written twice, and counting it as a new
 * value made the number go up every time a declaration was migrated — the check punished
 * the fix. So every spelling is reduced to its number before it is counted, and the
 * scales below are only consulted to keep the report readable.
 */
const RADIUS_NUMBERS = {
  'var(--md-shape-none)': '0',
  'var(--md-shape-xs)': '4',
  'var(--md-shape-small)': '8',
  'var(--md-shape-medium)': '12',
  'var(--md-shape-large)': '16',
  'var(--md-shape-large-increased)': '20',
  'var(--md-shape-xl)': '28',
  'var(--md-shape-xl-increased)': '32',
  'var(--md-shape-xxl)': '48',
  'var(--md-shape-full)': '999',
  'var(--radius-xs)': '12',
  'var(--radius-sm)': '16',
  'var(--radius-md)': '22',
  'var(--radius-lg)': '28',
  'var(--radius-xl)': '36',
  'var(--radius-full)': '999',
  'var(--radius-round)': '50%',
}

const FONT_NUMBERS = {
  'var(--md-type-title-large-size)': '22',
  'var(--md-type-title-medium-size)': '16',
  'var(--md-type-title-small-size)': '14',
  'var(--md-type-body-large-size)': '16',
  'var(--md-type-body-medium-size)': '14',
  'var(--md-type-body-small-size)': '12',
  'var(--md-type-label-large-size)': '14',
  'var(--md-type-label-medium-size)': '12',
  'var(--md-type-label-small-size)': '11',
}

/**
 * One spelling of one value, reduced to the number it means. Null when the value is not
 * a number someone typed.
 *
 * The reduction has to run in both directions. Mapping tokens to numbers is not enough:
 * `var(--md-shape-full)` would become `999` while the literal `999px` it replaced stayed
 * `999px`, so a migrated declaration still counted as two values and the check got *worse*
 * the more of the scale was adopted. Every spelling therefore lands on a bare number —
 * tokens through the maps above, raw `px` through the suffix strip below.
 *
 * A `var()` pointing at something not on a scale is a *pointer*, not a size: the number
 * lives in JS (`--md-ib-radius` is a per-tier metric) or in another rule, and counting the
 * pointer would report the component's indirection as drift. Those resolve to null and are
 * skipped — if the value they point at is off-scale, that literal still gets caught where
 * it is written.
 */
function canonical(prop, token) {
  const bare = token.replace(/!important/, '').trim()
  if (!bare) return null
  if (prop === 'border-radius' && RADIUS_NUMBERS[bare]) return RADIUS_NUMBERS[bare]
  if (prop === 'font-size' && FONT_NUMBERS[bare]) return FONT_NUMBERS[bare]
  // `999px` and `var(--md-shape-full)` are the same decision; compare them as `999`.
  const px = /^(\d+(?:\.\d+)?)px$/.exec(bare)
  if (px) return px[1]
  // A percentage, or a var() that is not on the scale: not a number to count.
  return bare.startsWith('var(') ? null : bare
}

function collect(prop) {
  const values = new Set()
  // Match `prop:value` through `;` or `}`; ignore calc()/inherit etc.
  const re = new RegExp(`(?<![\\w-])${prop}\\s*:\\s*([^;}]+)`, 'g')
  for (const match of css.matchAll(re)) {
    const raw = match[1].trim()
    if (/^(calc|inherit|initial|unset|revert|auto|none)\b/.test(raw)) continue
    for (const part of raw.split(/\s+/)) {
      const token = part.replace(/!important/, '').trim()
      if (!token || token === '0' || token === '0px') continue
      const key = canonical(prop, token)
      if (key) values.add(key)
    }
  }
  // Numeric order so the report reads as a scale, not a string sort.
  return [...values].sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b))
}

/** Font weights only ever arrive as bare numbers; drop anything else. */
function collectWeights() {
  return collect('font-weight').filter((w) => /^\d{3}$/.test(w))
}

let failed = false
const report = []

for (const [prop, limit] of Object.entries(LIMITS)) {
  const cssProp = prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
  const values = prop === 'fontWeight' ? collectWeights() : collect(cssProp)
  const ok = values.length <= limit.max
  report.push({ prop, count: values.length, max: limit.max, ok, values: values.length <= 10 ? values : undefined })
  if (!ok) failed = true

  // Off-scale values fail on their own, even when the count is under the limit.
  const steps = prop === 'borderRadius' ? RADIUS_STEPS : prop === 'fontSize' ? FONT_STEPS : null
  if (steps) {
    const stray = values.filter((v) => !steps.has(v))
    if (stray.length) {
      failed = true
      report.push({ prop, stray, note: 'not an approved step' })
    }
  }
}

// Illegal font weights are a hard failure regardless of the count limit.
const weights = collectWeights()
const illegal = weights.filter((w) => !LEGAL_WEIGHTS.has(w))
if (illegal.length) {
  failed = true
  report.push({ prop: 'font-weight', illegal, note: 'not in the typeface' })
}

console.log('design token drift check')
for (const row of report) {
  const mark = row.ok === false || row.illegal || row.stray ? 'FAIL' : ' ok '
  if (row.illegal) {
    console.log(` [${mark}] illegal font-weight: ${row.illegal.join(', ')} (${row.note})`)
  } else if (row.stray) {
    console.log(` [${mark}] ${row.prop.padEnd(16)} ${row.stray.join(', ')} — ${row.note}`)
  } else {
    console.log(` [${mark}] ${row.prop.padEnd(16)} ${String(row.count).padStart(2)} / ${row.max} allowed${row.values ? '  ' + row.values.join(' ') : ''}`)
  }
}

if (failed) {
  console.error('\nFAIL: design tokens drifted beyond the approved scale.')
  console.error('Use --md-shape-* for radii and .md-type-* for type, or raise the limit deliberately.')
  process.exit(1)
}
console.log('\nok: within the approved scale')