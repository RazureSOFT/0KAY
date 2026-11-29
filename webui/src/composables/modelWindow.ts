// Where a model's context window came from.
//
// The window is not measured. It is one of four things, in descending order of trust:
// a value an operator typed, a figure the provider reported, a guess from the model's
// name, or the build's global fallback. Only the first is a promise; the last two are
// estimates that happen to be numbers, and a 128K fallback is indistinguishable from a
// model that genuinely has 128K unless the source travels with it.
//
// This module is the single place that decides how each source is labelled, so the
// provider panel and the agent's context meter cannot describe the same number two
// different ways.

export type WindowSource = 'configured' | 'provider' | 'inferred' | 'default'

/** One model as the provider panel shows it. */
export interface ModelWindow {
  model: string
  window: number
  source: string
}

/**
 * Which sources are inferences rather than answers.
 *
 * Only two sources actually answer the question: a value an operator typed, and a figure
 * the provider published. The catalogue and the name table are inferences — good ones,
 * maintained and usually right, but not a statement about this deployment's endpoint.
 *
 * They are dimmed rather than warned about. The loop trusts them enough to budget against
 * them, so an alarm would be dishonest; the point is only that a reader can tell "the
 * provider said 1M" from "the catalogue says 1M" from "nothing knew, so 128K".
 */
export function isEstimatedSource(source: string): boolean {
  return source !== 'configured' && source !== 'provider'
}

export function formatWindow(value?: number): string {
  const tokens = Number(value) || 0
  if (tokens <= 0) return '—'
  // Drop a trailing `.0` after rounding rather than testing the raw value for an integer:
  // 1048576 is exactly 1 MiB and reads as "1M", not "1.0M", while 1048576/1e6 is 1.048576.
  const compact = (units: number, suffix: string) => {
    const scaled = tokens / units
    const text = scaled.toFixed(1).replace(/\.0$/, '')
    return `${text}${suffix}`
  }
  if (tokens >= 1_000_000) return compact(1_000_000, 'M')
  if (tokens >= 1_000) return compact(1_000, 'K')
  return String(tokens)
}

/**
 * Ask the agent for the window of every model of one provider.
 *
 * The provider store's own `context_window` field is not used: nothing fills it in
 * (243 of 243 entries were zero on this machine), so reading it would print "unknown"
 * for every row. The agent resolves the number at run time, and answers for a whole list
 * in one call.
 *
 * A failure is not surfaced as an error: the panel still lists the models, and a missing
 * window is a blank column rather than a broken page.
 */
export async function fetchModelWindows(providerId: string, models: string[]): Promise<ModelWindow[]> {
  const modelList = models.map((m) => String(m || '').trim()).filter(Boolean)
  if (providerId) {
    return requestWindows(new URLSearchParams({ provider_id: providerId }))
  }
  if (!modelList.length) return []
  // No provider id means a provider that has not been saved yet, so the names travel in
  // the query string. One OpenAI-compatible endpoint here has 208 models, and 208 names
  // in a URL is over the length most proxies accept, so the list goes in batches.
  const batches: string[][] = []
  for (let i = 0; i < modelList.length; i += 40) batches.push(modelList.slice(i, i + 40))
  const results = await Promise.all(
    batches.map((batch) => requestWindows(new URLSearchParams({ models: batch.join(',') }))),
  )
  return results.flat()
}

async function requestWindows(query: URLSearchParams): Promise<ModelWindow[]> {
  try {
    const response = await fetch(`/api/agent/context/windows?${query.toString()}`)
    if (!response.ok) return []
    const data = await response.json()
    const windows = Array.isArray(data?.windows) ? data.windows : []
    return windows
      .map((entry: any) => ({
        model: String(entry?.model || ''),
        window: Number(entry?.window) || 0,
        source: String(entry?.source || ''),
      }))
      .filter((entry: ModelWindow) => entry.model)
  } catch {
    return []
  }
}
