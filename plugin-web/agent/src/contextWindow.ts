// Where the context window number came from.
//
// The meter divides used tokens by a window it never measured, and that window
// is resolved from one of four places: a value typed into the provider catalogue,
// one the provider reported at runtime, a guess from the model's name, or the
// global fallback. Only the first two say anything about the model; the last says
// nothing at all and is still a number the reader will treat as measured.
//
// So the panel names the source. This module holds the mapping and the shape the
// two views share, because the same row is rendered in the composer tooltip and in
// the usage panel, and two copies of the rule would drift.

export type WindowSource = 'configured' | 'provider' | 'inferred' | 'default'

export interface ContextUsage {
  tokens?: number
  window?: number
  breakdown?: Record<string, number>
  window_source?: string
  window_model?: string
  compact_tier?: string
}

export interface WindowMatch {
  /** The model the window was matched against, or a placeholder when nothing was known. */
  model: string
  /** The denominator, already formatted. */
  window: string
  /** Which of the four sources produced it, in the reader's language. */
  source: string
  /** True when the number is the global fallback and therefore says nothing about the model. */
  fallback: boolean
}

/**
 * `label` resolves a translation key; the caller owns i18n so this stays pure and
 * testable without mounting a component.
 */
export function windowMatch(usage: ContextUsage | null | undefined, label: (key: string) => string): WindowMatch | null {
  if (!usage) return null
  const raw = String(usage.window_source || '')
  const source = raw === 'configured' ? label('windowConfigured')
    : raw === 'provider' ? label('windowProvider')
      : raw === 'inferred' ? label('windowInferred')
        : raw === 'default' ? label('windowDefault')
          : ''
  const model = String(usage.window_model || '')
  if (!model && !source) return null
  return {
    model: model || label('windowUnknownModel'),
    window: formatTokens(usage.window),
    source: source || label('windowUnknownSource'),
    fallback: raw === 'default',
  }
}

/** Above a million the K form is unreadable: 1048.6K has to be worked out, 1M does not. */
export function formatTokens(value?: number): string {
  const n = Number(value) || 0
  if (n >= 1_000_000) return `${Math.round((n / 1_000_000) * 10) / 10}M`
  return `${Math.round((n / 1000) * 10) / 10}K`
}
