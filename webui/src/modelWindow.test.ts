import { describe, expect, it } from 'vitest'
import { formatWindow, isEstimatedSource } from './composables/modelWindow'

// The provider panel renders this column for 243 models on this machine, so the format
// has to stay narrow and glide over three scales without a weird decimal appearing.
describe('formatWindow', () => {
  it('prints millions without a pointless .0', () => {
    expect(formatWindow(1_048_576)).toBe('1M')
    expect(formatWindow(1_000_000)).toBe('1M')
    expect(formatWindow(2_000_000)).toBe('2M')
  })

  it('keeps one decimal when the value is not round', () => {
    expect(formatWindow(1_500_000)).toBe('1.5M')
  })

  it('prints thousands without a pointless .0', () => {
    expect(formatWindow(128_000)).toBe('128K')
    expect(formatWindow(131_072)).toBe('131.1K')
  })

  it('falls back to a dash rather than 0 or NaN', () => {
    expect(formatWindow(0)).toBe('—')
    expect(formatWindow(undefined)).toBe('—')
    expect(formatWindow(Number.NaN)).toBe('—')
  })

  it('prints small counts exactly', () => {
    expect(formatWindow(999)).toBe('999')
  })
})

// Which sources are facts and which are estimates. A configured value and a provider
// report are answers; the catalogue and the name table are inferences.
describe('isEstimatedSource', () => {
  it('treats the two facts as facts', () => {
    expect(isEstimatedSource('configured')).toBe(false)
    expect(isEstimatedSource('provider')).toBe(false)
  })

  it('treats an inference and the global default as estimates', () => {
    expect(isEstimatedSource('inferred')).toBe(true)
    expect(isEstimatedSource('default')).toBe(true)
  })

  it('treats an unrecognised source as an estimate, not as a fact', () => {
    // A future source that this build does not know must not silently read as measured.
    expect(isEstimatedSource('')).toBe(true)
    expect(isEstimatedSource('something-new')).toBe(true)
  })
})
