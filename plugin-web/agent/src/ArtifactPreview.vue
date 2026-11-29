<script setup lang="ts">
/**
 * The artifacts a turn produced, as a list.
 *
 * This used to render each one in place: SVG inlined into the document, HTML in a sandboxed
 * iframe, images in a frame. That made the transcript a viewer — a turn's artifacts could push
 * the conversation down by hundreds of pixels, and the diagram tool's HTML wrapper (zoom, fit,
 * download) rendered its own toolbar in the middle of the chat. The artifacts belong to the turn,
 * but they are not the conversation; the list says what was produced and the side panel shows it.
 *
 * Clicking a row opens it in that panel, where a full-size view belongs.
 */
import { i18n } from '@0kay/host'

export interface ArtifactItem {
  path: string
  description: string
}

const props = defineProps<{
  items: ArtifactItem[]
  /** Builds the authenticated raw URL for one path. Kept for callers that pass it. */
  rawUrl: (path: string) => string
  /** Opens the file in the side preview panel. */
  onOpen: (path: string) => void
}>()

const t = (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params || {})

function name(path: string): string {
  // Both separators: the agent reports Windows paths as often as POSIX ones, and splitting on
  // '/' alone printed the whole absolute path in the row.
  const parts = path.split(String.fromCharCode(92)).join('/').split('/')
  return parts[parts.length - 1] || path
}

function ext(path: string): string {
  const file = name(path)
  const dot = file.lastIndexOf('.')
  return dot < 0 ? '' : file.slice(dot + 1).toUpperCase()
}
</script>

<template>
  <div v-if="props.items.length" class="artifacts">
    <strong class="artifacts-title">{{ t('agent.page.artifacts') }}</strong>
    <ul class="artifact-list">
      <li v-for="item in props.items" :key="item.path">
        <button type="button" class="artifact-row" :title="item.path" @click="onOpen(item.path)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 3v5h5" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>
          <span class="artifact-name">{{ name(item.path) }}</span>
          <span v-if="item.description" class="artifact-desc">{{ item.description }}</span>
          <span v-if="ext(item.path)" class="artifact-ext">{{ ext(item.path) }}</span>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.artifacts{margin:10px 0 2px;display:flex;flex-direction:column;gap:6px}
.artifacts-title{font-size:var(--md-type-label-medium-size);font-weight: 500;letter-spacing:.02em;color:var(--md-on-surface-variant)}
.artifact-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
/* One row per artifact. The whole row is the target; the name wraps rather than clipping,
   because two artifacts from one tool often share a prefix and a truncated name cannot tell
   them apart. */
.artifact-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:var(--md-shape-small);background:transparent;color:var(--md-on-surface);font:inherit;font-size:var(--md-type-label-medium-size);text-align:left;cursor:pointer;transition:background var(--duration-short) var(--ease-out)}
.artifact-row svg{flex:none;color:var(--md-primary)}
.artifact-name{flex:none;font-family:var(--code-font);font-size:var(--md-type-label-medium-size);word-break:break-all}
.artifact-desc{flex:1;min-width:0;color:var(--md-on-surface-variant);font-size:var(--md-type-label-medium-size);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.artifact-ext{flex:none;margin-left:auto;padding:1px 6px;border-radius:var(--md-shape-full);background:var(--md-surface-container-high);color:var(--md-on-surface-variant);font-size:var(--md-type-label-small-size);font-weight:700;letter-spacing:.04em}
@media (hover:hover){.artifact-row:hover{background:var(--md-surface-container-high)}}
.artifact-row:focus-visible{outline:2px solid var(--md-primary);outline-offset:1px}
</style>