/**
 * Pure marketplace list logic, shared by the page and its tests.
 *
 * The page has two different searches on purpose:
 *
 *  - **Local filter**: as the user types, the cards already on screen narrow
 *    immediately. This costs nothing and works while offline.
 *  - **Remote search**: Enter / the Search button asks GitHub for repositories
 *    tagged `0kay-plugin` that match the query. Unauthenticated GitHub allows
 *    roughly 60 requests an hour, so this must stay an explicit action rather
 *    than firing on every keystroke.
 *
 * When a remote search has just run, its results are already server-filtered,
 * so the page must not filter them again by the query string: GitHub also
 * matches words in a repository's README that the local filter cannot see.
 */
export interface MarketPluginLike {
  full_name: string
  name: string
  owner: string
  description: string
  topics: string[]
  manifest?: { name?: string; version?: string; description?: string }
}

/** Normalise a repository URL or `owner/repo` string to `owner/repo`. */
export function normalizeRepo(value: string): string {
  return String(value || '')
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/**
 * Case-insensitive local match over the fields a card actually shows.
 *
 * Topics are included because "darkmode" is often only in the topic list, and
 * the description is included because that is what the reader is scanning.
 */
export function filterMarketPlugins<T extends MarketPluginLike>(items: T[], query: string): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return items
  return items.filter((item) => {
    const fields = [
      item.full_name,
      item.name,
      item.owner,
      item.description,
      item.manifest?.name,
      item.manifest?.description,
      ...(item.topics || []),
    ]
    return fields.filter(Boolean).join(' ').toLowerCase().includes(needle)
  })
}
