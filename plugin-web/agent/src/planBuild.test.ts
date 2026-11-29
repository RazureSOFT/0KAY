import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The file manager's Build button.
 *
 * The plan tool writes `<project>_<timestamp>.plan.md`. Two things have to agree
 * for the button to appear on the right files and default to the right folder,
 * and neither is visible to a type: the suffix test, and reading the project
 * back out of the file name. This pins both against the real source, plus the
 * wiring that puts the button in the panel.
 */
const here = resolve(__dirname, '..')
const page = readFileSync(resolve(here, 'src/AgentsPage.vue'), 'utf8')

describe('a .plan.md is the only file offered a build', () => {
  it('matches the suffix case-insensitively', () => {
    // Windows hands back whatever case is on disk; a strict compare would hide
    // the button on `Billing.PLAN.MD`.
    expect(page).toMatch(/function isPlanFile\(path: string \| undefined\): boolean \{\s*return !!path && String\(path\)\.toLowerCase\(\)\.endsWith\(PLAN_SUFFIX\)/)
  })

  it('does not offer build on any markdown file', () => {
    const body = page.slice(page.indexOf('function isPlanFile'), page.indexOf('function planProjectFromFile'))
    expect(body).toContain("endsWith(PLAN_SUFFIX)")
    expect(body).not.toMatch(/endsWith\('\.md'\)/)
  })

  it('strips the timestamp so two plans share one project folder', () => {
    const body = page.slice(page.indexOf('function planProjectFromFile'), page.indexOf('const planBuilding'))
    expect(body).toContain('replace(/_\\d{8}-\\d{4}$/, \'\')')
    expect(body).toContain('PLAN_SUFFIX')
  })

  it('the button is rendered only for a plan file and is wired to the builder', () => {
    expect(page).toContain('v-if="isPlanFile(fileData?.path)"')
    expect(page).toContain('@click="buildFromPlanFile"')
  })

  it('the builder asks for a workspace before it sends anything', () => {
    const start = page.indexOf('async function buildFromPlanFile()')
    expect(start).toBeGreaterThan(-1)
    const body = page.slice(start, start + 2200)
    const asked = body.indexOf('askBuildWorkspace')
    const sent = body.indexOf('await send(')
    expect(asked).toBeGreaterThan(-1)
    expect(sent).toBeGreaterThan(asked)
    // A dismissed picker is not a build.
    expect(body).toContain('if (chosen === null) return')
  })
})

describe('the build workspace default', () => {
  it('is derived from the executor, never guessed in the browser', () => {
    // The host profile has no home directory; guessing one would put builds
    // inside the repo. The agent returns the root.
    expect(page).toContain('build_root')
    expect(page).not.toMatch(/executor\.value\?\.host\?\.home/)
  })

  it('keeps the project name filename-safe', () => {
    const body = page.slice(page.indexOf('function buildProjectName'), page.indexOf('/** The suffix the plan tool writes'))
    expect(body).toContain('|| \'project\'')
    expect(body).toContain('replace(')
  })
})

describe('the Build button is a labelled button, not a squeezed icon', () => {
  const css = readFileSync(resolve(here, 'src/styles/agents-page.css'), 'utf8')

  it('opts out of the toolbar icon width', () => {
    // `.browser-toolbar button` is 28×28 and `place-items:center`. A label in
    // that box wraps to one character per line and pushes the header height,
    // which is what made the button look like it had escaped the panel.
    const rule = css.slice(css.indexOf('.browser-toolbar button.file-build-plan{'))
    const body = rule.slice(0, rule.indexOf('}'))
    expect(body).toContain('width:auto')
    expect(body).toContain('white-space:nowrap')
  })

  it('carries more specificity than the icon rule it overrides', () => {
    // `.browser-toolbar button` alone outranks a bare `.file-build-plan` class,
    // so the override has to be the same compound selector plus the class.
    expect(css).toContain('.browser-toolbar button.file-build-plan{')
    expect(css).not.toMatch(/^\.file-build-plan\{/m)
  })

  it('is pinned to the right of the header', () => {
    const rule = css.slice(css.indexOf('.browser-toolbar button.file-build-plan{'))
    expect(rule.slice(0, rule.indexOf('}'))).toContain('margin-left:auto')
  })
})
