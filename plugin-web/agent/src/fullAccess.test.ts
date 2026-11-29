import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  BLANKET,
  DEFAULT_ALLOWED_TOOLS,
  isBlanketOn,
  parseAlwaysAllowed,
  grantFullAccess,
  revokeFullAccess,
  fullAccessEffective,
} from './fullAccess'

/**
 * Full access is a two-part gate, and the page used to send only one part.
 *
 * `permission_mode: 'full_access'` on a request is a *request*. `Agent.fullAccessGranted()`
 * additionally requires the operator's saved `always_allow_tools` to contain `*`. Sending
 * the field alone left the shield looking on while every dangerous tool still waited for an
 * approval nobody was watching — visible as a run that appeared to hang.
 *
 * These tests pin both the client half (it writes the blanket) and the agent half (the
 * allowlist it falls back to matches), because the two live in different processes and
 * nothing else would catch them drifting apart.
 */
const here = resolve(__dirname, '..')

describe('the allowlist half of the gate', () => {
  it('recognises the blanket', () => {
    expect(isBlanketOn('*')).toBe(true)
    expect(isBlanketOn('read, *, write')).toBe(true)
    expect(isBlanketOn(DEFAULT_ALLOWED_TOOLS)).toBe(false)
    expect(isBlanketOn('')).toBe(false)
    expect(isBlanketOn(undefined)).toBe(false)
  })

  it('reads a comma list the same way the agent does', () => {
    // `Agent.autoApproved` splits on commas and trims; a parser that kept whitespace would
    // report the blanket as absent while the agent honoured it.
    expect(parseAlwaysAllowed(' read , glob ,, grep ')).toEqual(['read', 'glob', 'grep'])
  })

  it('agrees with DEFAULT_AUTO_APPROVE_TOOLS in the agent', () => {
    // Different process, so this is a copy. If the agent's default list grows and this one
    // does not, turning full access off would silently leave the new tool auto-approved.
    const agentSource = readFileSync(resolve(here, '../../agent/src/agent/agent.ts'), 'utf8')
    const match = agentSource.match(/export const DEFAULT_AUTO_APPROVE_TOOLS =\s*'([^']+)'/)
    expect(match, 'DEFAULT_AUTO_APPROVE_TOOLS must be a plain string literal').toBeTruthy()
    expect(DEFAULT_ALLOWED_TOOLS).toBe(match![1])
  })

  it('uses the same section and field the agent reads', () => {
    const source = readFileSync(resolve(here, 'src/fullAccess.ts'), 'utf8')
    expect(source).toContain("export const AGENT_SECTION = 'agent'")
    expect(source).toContain("export const BLANKET_FIELD = 'always_allow_tools'")
    expect(source).toContain("export const BLANKET = '*'")
  })
})

describe('granting and revoking', () => {
  const calls: Array<{ url: string; method: string; body?: string }> = []
  let store: Record<string, unknown>

  beforeEach(() => {
    calls.length = 0
    store = { always_allow_tools: DEFAULT_ALLOWED_TOOLS }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body as string | undefined })
      if (!init || init.method === undefined) {
        return new Response(JSON.stringify({ values: store }), { status: 200 })
      }
      const patch = JSON.parse(String(init.body)) as Record<string, unknown>
      Object.assign(store, patch)
      return new Response(JSON.stringify({ values: store }), { status: 200 })
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('writes the blanket, not just the request field', async () => {
    const result = await grantFullAccess()
    expect(result.ok).toBe(true)
    const post = calls.find((c) => c.method === 'POST')
    expect(post, 'granting must persist a setting').toBeTruthy()
    expect(JSON.parse(post!.body!)).toEqual({ always_allow_tools: BLANKET })
  })

  it('reports that the agent has not picked it up yet', async () => {
    // The agent polls every 15s. Claiming it is live immediately is what made a task
    // started right after the switch look broken.
    const result = await grantFullAccess()
    expect(result.pending).toBe(true)
  })

  it('does not rewrite a setting that already grants everything', async () => {
    store.always_allow_tools = BLANKET
    const result = await grantFullAccess()
    expect(result.ok).toBe(true)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('puts the documented default list back when turned off', async () => {
    store.always_allow_tools = BLANKET
    const result = await revokeFullAccess()
    expect(result.ok).toBe(true)
    expect(store.always_allow_tools).toBe(DEFAULT_ALLOWED_TOOLS)
  })

  it('reports a failed write instead of pretending the mode is on', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (
      init?.method ? new Response('nope', { status: 500 }) : new Response(JSON.stringify({ values: store }), { status: 200 })
    ))
    const result = await grantFullAccess()
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('treats an unreachable settings endpoint as "not granted"', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    expect(await fullAccessEffective()).toBe(false)
    expect((await grantFullAccess()).ok).toBe(false)
  })
})

describe('the page warns before it grants', () => {
  const page = readFileSync(resolve(here, 'src/AgentsPage.vue'), 'utf8')

  it('runs the warning before the grant, on both switches', () => {
    // The composer toggle and the task form's full-access button are the two places that
    // can widen permission; a warning on one of them would be a warning that can be dodged
    // by using the other.
    for (const fn of ['async function togglePermission()', 'async function chooseTaskPermission']) {
      const start = page.indexOf(fn)
      expect(start, fn + ' is missing').toBeGreaterThan(-1)
      const body = page.slice(start, start + 1400)
      const asked = body.indexOf('confirmFullAccess')
      const granted = body.indexOf('grantFullAccess')
      expect(asked, fn + ' must warn').toBeGreaterThan(-1)
      expect(granted, fn + ' must grant').toBeGreaterThan(-1)
      expect(asked, fn + ' must warn *before* granting').toBeLessThan(granted)
    }
  })

  it('does nothing when the warning is dismissed', () => {
    const start = page.indexOf('async function togglePermission()')
    const body = page.slice(start, start + 1400)
    expect(body).toContain('if (!accepted) return')
  })

  it('turns off without a warning, because that direction is safe', () => {
    const start = page.indexOf('async function togglePermission()')
    const body = page.slice(start, start + 1400)
    const revoke = body.indexOf('revokeFullAccess')
    expect(revoke).toBeGreaterThan(-1)
    // The revoke branch comes first and returns; it must not be behind the dialog.
    expect(body.indexOf("permissionMode.value = 'normal'")).toBeLessThan(revoke)
  })

  it('says the four consequences instead of a vague warning', () => {
    for (const key of ['permWarnDetailWrite', 'permWarnDetailExec', 'permWarnDetailNetwork', 'permWarnDetailSticky']) {
      expect(page).toContain(key)
    }
  })
})
