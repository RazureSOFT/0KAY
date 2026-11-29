/**
 * Full access: what it actually means, and how it is granted.
 *
 * The page had a shield toggle that sent `permission_mode: 'full_access'` and nothing
 * else. That is only half the gate. The agent's own guard is
 * `fullAccessGranted()` in `agent/src/agent/agent.ts`:
 *
 *     context.options.permission_mode === 'full_access'
 *       && settings.always_allow_tools contains "*"
 *
 * Both halves, or every dangerous tool still waits for an approval nobody is looking
 * at. So the toggle looked like it had granted everything while the run silently stood
 * still on the first `write`.
 *
 * This module is the other half: turning full access on sets `always_allow_tools` to
 * `*` on the agent's settings section, and turning it off puts the default list back.
 * It lives in the plugin because the setting is the operator's persistent choice — the
 * request may only *ask*, which is the deliberate design in `fullAccessGranted`.
 *
 * Nothing here is silent: the caller is expected to have shown the warning dialog first.
 * `grant()` returns what it actually did, so the page can report a failure instead of
 * pretending the mode is on.
 */

/** The agent's settings section, as Core registers it. */
export const AGENT_SECTION = 'agent'

/** The field `fullAccessGranted()` looks at. */
export const BLANKET_FIELD = 'always_allow_tools'

/**
 * What `always_allow_tools` holds when full access is off.
 *
 * Must match `DEFAULT_AUTO_APPROVE_TOOLS` in `agent/src/agent/agent.ts`. It is repeated
 * rather than imported because the plugin bundle cannot import from the agent process;
 * the pair is pinned by a test on both sides so the two cannot drift apart unnoticed.
 */
export const DEFAULT_ALLOWED_TOOLS =
  'read,glob,grep,webfetch,websearch,papersearch,apidocsearch,todowrite,skill,compress,decompress,search_context,acp_status,report_artifacts,tools'

/** The documented "trust every tool" value. */
export const BLANKET = '*'

export interface GrantResult {
  /** The agent will now skip approval prompts for dangerous tools. */
  ok: boolean
  /** Settings were written but the agent has not picked them up yet (15s poll). */
  pending?: boolean
  /** Why it did not take, when `ok` is false. */
  error?: string
}

export function parseAlwaysAllowed(raw: unknown): string[] {
  return String(raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
}

/** Is the blanket already in place? Used to skip a pointless write. */
export function isBlanketOn(raw: unknown): boolean {
  return parseAlwaysAllowed(raw).includes(BLANKET)
}

async function readSection(section: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`/api/settings/${section}`, { signal: AbortSignal.timeout(10000) })
    if (!response.ok) return null
    const data = await response.json().catch(() => null)
    const values = data?.values
    return values && typeof values === 'object' ? (values as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function writeSection(section: string, values: Record<string, unknown>): Promise<boolean> {
  try {
    const response = await fetch(`/api/settings/${section}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
      signal: AbortSignal.timeout(10000),
    })
    return response.ok
  } catch {
    return false
  }
}

/**
 * Is full access currently *effective* — both halves of the gate?
 *
 * Read live rather than remembered: the setting can be changed from the Settings page
 * while this tab is open, and a toggle that reflects a stale cache is worse than none.
 */
export async function fullAccessEffective(): Promise<boolean> {
  const values = await readSection(AGENT_SECTION)
  if (!values) return false
  return isBlanketOn(values[BLANKET_FIELD])
}

/**
 * Turn the blanket on.
 *
 * Returns `pending: true` when the write landed: the agent re-reads its settings on a
 * 15-second poll (`pollAgentSettings` in `agent/src/plugin.ts`), so a task started in
 * that window still asks. Saying so is the honest answer and stops "it didn't work"
 * being reported against a change that simply had not arrived yet.
 */
export async function grantFullAccess(): Promise<GrantResult> {
  const values = await readSection(AGENT_SECTION)
  if (!values) return { ok: false, error: 'Agent settings could not be read.' }
  if (isBlanketOn(values[BLANKET_FIELD])) return { ok: true }

  const saved = await writeSection(AGENT_SECTION, { [BLANKET_FIELD]: BLANKET })
  if (!saved) return { ok: false, error: 'The setting could not be saved.' }
  return { ok: true, pending: true }
}

/**
 * Put the default allowlist back.
 *
 * This is what "full access off" means. It does not revoke anything a task already
 * started with, which is why the warning says the change applies to what runs next.
 */
export async function revokeFullAccess(): Promise<GrantResult> {
  const values = await readSection(AGENT_SECTION)
  if (!values) return { ok: false, error: 'Agent settings could not be read.' }
  if (!isBlanketOn(values[BLANKET_FIELD])) return { ok: true }

  const saved = await writeSection(AGENT_SECTION, { [BLANKET_FIELD]: DEFAULT_ALLOWED_TOOLS })
  if (!saved) return { ok: false, error: 'The setting could not be saved.' }
  return { ok: true, pending: true }
}
