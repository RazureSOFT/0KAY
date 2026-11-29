import { describe, expect, it } from 'vitest'
import { windowMatch, formatTokens } from './contextWindow'

// The meter divides used tokens by a window it never measured. These tests pin down
// that the panel is able to say where that number came from, because "128K" printed
// without provenance is indistinguishable from a real measurement of a 1M model.

/** The host stub returns the key itself; strip the prefix so assertions read plainly. */
const label = (key: string) => key

describe('windowMatch', () => {
  it('returns nothing when there is no usage to describe', () => {
    expect(windowMatch(null, label)).toBeNull()
    expect(windowMatch(undefined, label)).toBeNull()
  })

  it('names a configured window as coming from the catalogue', () => {
    const match = windowMatch({ window: 1_000_000, window_source: 'configured', window_model: 'glm-5.3' }, label)
    expect(match).toEqual({
      model: 'glm-5.3',
      window: '1M',
      source: 'windowConfigured',
      fallback: false,
    })
  })

  it('names a provider-reported window as such', () => {
    const match = windowMatch({ window: 131_072, window_source: 'provider', window_model: 'llama-x' }, label)
    expect(match?.source).toBe('windowProvider')
    expect(match?.window).toBe('131.1K')
  })

  it('names a guess from the model name, so a guess is not mistaken for a fact', () => {
    const match = windowMatch({ window: 1_048_576, window_source: 'inferred', window_model: 'kimi-k3' }, label)
    expect(match?.source).toBe('windowInferred')
  })

  it('flags the global fallback, which says nothing about the model', () => {
    const match = windowMatch({ window: 128_000, window_source: 'default', window_model: 'no-such-model' }, label)
    expect(match?.fallback).toBe(true)
    expect(match?.source).toBe('windowDefault')
  })

  it('is not flagged as a fallback for any of the three informed sources', () => {
    for (const source of ['configured', 'provider', 'inferred']) {
      const match = windowMatch({ window: 1_000_000, window_source: source, window_model: 'm' }, label)
      expect(match?.fallback).toBe(false)
    }
  })

  it('shows a placeholder rather than a blank cell when the model is unknown', () => {
    const match = windowMatch({ window: 128_000, window_source: 'default', window_model: '' }, label)
    expect(match?.model).toBe('windowUnknownModel')
  })

  it('still describes the match when the source is a value it does not know', () => {
    const match = windowMatch({ window: 200_000, window_source: 'from-the-future', window_model: 'x' }, label)
    expect(match?.model).toBe('x')
    expect(match?.source).toBe('windowUnknownSource')
    expect(match?.fallback).toBe(false)
  })

  it('returns nothing when the payload carries neither a model nor a source', () => {
    expect(windowMatch({ tokens: 10, window: 1000 }, label)).toBeNull()
  })

  it('keeps a zero window visible instead of hiding the row', () => {
    const match = windowMatch({ window: 0, window_source: 'default', window_model: 'm' }, label)
    expect(match?.window).toBe('0K')
  })
})

describe('formatTokens', () => {
  it('uses K below a million and M above it', () => {
    expect(formatTokens(0)).toBe('0K')
    expect(formatTokens(999_999)).toBe('1000K')
    expect(formatTokens(1_000_000)).toBe('1M')
    expect(formatTokens(1_048_576)).toBe('1M')
  })

  it('treats a missing number as zero rather than NaN', () => {
    expect(formatTokens(undefined)).toBe('0K')
  })
})
