import { i18n } from '@0kay/host'

const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {})

export function friendlyError(e: any): string {
  const text = String(e?.message || e || '')
  if (/connection refused|Unavailable|actively refused|dial tcp|ECONNREFUSED|LIFE is unavailable|life unavailable|502|503/i.test(text)) {
    return t('life.kit.notReady')
  }
  return text || t('life.kit.actionFailed')
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const FLASH_MS = 3200

export async function lifeAct(action: string, payload: any = {}): Promise<any> {
  let last: any = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch('/api/life/companion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      })
      if (!r.ok) throw Error((await r.text()) || String(r.status))
      return await r.json().catch(() => ({}))
    } catch (e: any) {
      last = e
      const transient = /connection refused|Unavailable|actively refused|dial tcp|ECONNREFUSED|502|503|life unavailable/i.test(String(e?.message || e))
      if (attempt < 2 && transient) { await sleep(1200); continue }
      throw e
    }
  }
  throw last
}

export async function lifeGet(path = '/api/life/companion'): Promise<any> {
  const r = await fetch(path)
  if (!r.ok) throw Error((await r.text()) || String(r.status))
  return r.json()
}

export async function readSection(id: string): Promise<Record<string, any>> {
  const r = await fetch(`/api/settings/${encodeURIComponent(id)}`)
  if (!r.ok) throw Error(String(r.status))
  const body = await r.json().catch(() => ({}))
  return body.values || {}
}

export async function writeSection(id: string, values: Record<string, any>): Promise<void> {
  const r = await fetch(`/api/settings/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values }),
  })
  if (!r.ok) throw Error((await r.text()) || String(r.status))
}

export function cssEscape(value: string): string {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, '_')
}

export function lifeKitCss(rootClass: string): string {
  const r = `.${rootClass}`
  return `
${r}{
  --r-xs:var(--md-shape-medium); --r-sm:var(--md-shape-large); --r-md:var(--md-shape-large-increased); --r-lg:var(--md-shape-xl); --r-xl:var(--md-shape-xl-increased);
  --spring:var(--md-spring-soft);
  height:100%;overflow-y:auto;padding:var(--space-xl) var(--space-xl) 96px;
  background:var(--md-surface);color:var(--md-on-surface);
  max-width:1240px;margin:0 auto;
}
${r} h1,${r} h2,${r} h3,${r} h4{margin:0;letter-spacing:-.01em}
${r} .eyebrow{margin:0 0 8px;color:var(--md-primary);font:var(--md-type-body-small-font);letter-spacing:.18em;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
${r} .eyebrow b{font:var(--md-type-label-small-font);letter-spacing:var(--md-type-label-small-tracking)}

/* Hero */
${r} .hero{position:relative;border-radius:var(--r-xl);padding:28px 28px 22px;margin-bottom:22px;
  background:linear-gradient(135deg,var(--md-primary-container),var(--md-surface-container-high) 70%);
  color:var(--md-on-surface);box-shadow:var(--shadow-1);overflow:hidden}
${r} .hero::after{content:'';position:absolute;right:-60px;top:-60px;width:220px;height:220px;border-radius:var(--md-shape-full);
  background:radial-gradient(circle,color-mix(in srgb,var(--md-primary) 34%,transparent),transparent 68%);pointer-events:none}
${r} .hero-main{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;align-items:flex-start;position:relative;z-index:1}
${r} .hero-copy h1{font-size:clamp(24px,3.4vw,38px);font-weight:700}
${r} .sub{margin:8px 0 0;max-width:620px;font:var(--md-type-body-medium-font);line-height:1.6;color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-medium-tracking)}
${r} .hero-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
${r} .fab{height:52px;padding:0 22px;border:0;border-radius:var(--md-shape-large-increased);background:var(--md-primary);color:var(--md-on-primary,#fff);
  font:var(--md-type-label-large-emphasized-font);display:inline-flex;align-items:center;gap:10px;cursor:pointer;box-shadow:0 6px 18px color-mix(in srgb,var(--md-primary) 34%,transparent);
  transition:transform var(--spring-spatial),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);font-family:inherit}
@media (hover: hover) and (pointer: fine){${r} .fab:hover:not(:disabled){transform:translateY(-2px) scale(1.02)}}
${r} .fab:disabled{opacity:.6;cursor:not-allowed}
${r} .fab-ic{font:var(--md-type-body-large-font);font-weight:700;letter-spacing:var(--md-type-body-large-tracking)}
${r} .state-row{position:relative;z-index:1;display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;align-items:center}
${r} .pill{padding:6px 14px;border-radius:var(--md-shape-full);background:color-mix(in srgb,var(--md-surface-container-lowest) 70%,transparent);font:var(--md-type-label-medium-emphasized-font);font-weight:700;letter-spacing:var(--md-type-label-medium-emphasized-tracking)}
${r} .pill.soft{font-weight:500;color:var(--md-on-surface-variant)}
${r} .pill.bad{background:var(--md-warning-container);color:var(--md-on-warning-container)}

${r} .banner{padding:12px 16px;border-radius:var(--r-sm);font:var(--md-type-body-medium-font);margin:0 0 16px;letter-spacing:var(--md-type-body-medium-tracking)}
${r} .banner.err{background:var(--md-error-container);color:var(--md-on-error-container)}
${r} .banner.ok{background:var(--md-primary-container);color:var(--md-on-primary-container)}

/* Tabs */
${r} .tabs{display:flex;gap:8px;overflow-x:auto;padding:6px 4px 14px;margin-bottom:6px;scrollbar-width:thin}
${r} .tab{flex:0 0 auto;display:inline-flex;align-items:center;gap:8px;height:44px;padding:0 18px;border:1px solid var(--md-outline-variant);
  border-radius:var(--md-shape-full);background:var(--md-surface-container-low);color:var(--md-on-surface-variant);font:var(--md-type-label-medium-emphasized-font);cursor:pointer;
  transition:background var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),transform var(--spring-spatial);font-family:inherit}
${r} .tab i{font-style:normal;font:var(--md-type-label-medium-emphasized-font);opacity:.6;font-family:ui-monospace,monospace}
${r} .tab-ic{font:var(--md-type-label-large-emphasized-font);letter-spacing:var(--md-type-label-large-emphasized-tracking)}
${r} .tab:hover{background:var(--md-surface-container-high)}
${r} .tab.active{background:var(--md-primary);color:var(--md-on-primary,#fff);border-color:transparent;transform:translateY(-1px);
  box-shadow:0 6px 16px color-mix(in srgb,var(--md-primary) 30%,transparent)}
${r} .tab.active i{opacity:.85}

${r} .panel{animation:fade var(--spring-spatial)}
@keyframes fade{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
/* The v-show panels are permanently mounted, so the entrance animation only
   plays on first paint. A page that switches tabs replays it by toggling this
   class (distinct keyframes, otherwise re-adding the same computed animation
   would not restart it). See CompanionPage replayPanel(). */
${r} .panel-replay{animation:fadeReplay var(--spring-spatial)}
@keyframes fadeReplay{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
${r} .section-head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;margin:8px 0 18px}
${r} .section-head h2{font:var(--md-type-title-large-font);font-weight: 700;letter-spacing:var(--md-type-title-large-tracking)}
${r} .desc{margin:6px 0 0;font:var(--md-type-body-medium-font);color:var(--md-on-surface-variant);max-width:720px;line-height:1.55;letter-spacing:var(--md-type-body-medium-tracking)}
${r} .head-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}

/* Buttons */
${r} .btn{height:40px;padding:0 16px;border:1px solid transparent;border-radius:var(--md-shape-full);font:var(--md-type-label-medium-emphasized-font);cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:transform var(--spring-spatial),background var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);font-family:inherit}
${r} .btn.sm{height:34px;padding:0 14px;font:var(--md-type-label-medium-emphasized-font);letter-spacing:var(--md-type-label-medium-emphasized-tracking)}
${r} .btn:disabled{opacity:.5;cursor:not-allowed}
@media (hover: hover) and (pointer: fine){${r} .btn:hover:not(:disabled){transform:translateY(-1px)}}
${r} .btn.filled{background:var(--md-primary);color:var(--md-on-primary,#fff)}
${r} .btn.tonic{background:var(--md-secondary-container);color:var(--md-on-secondary-container)}
${r} .btn.text{background:transparent;color:var(--md-primary)}
${r} .btn.danger{background:var(--md-error-container);color:var(--md-on-error-container)}
${r} .link{border:0;background:transparent;color:var(--md-primary);font:var(--md-type-label-medium-emphasized-font);cursor:pointer;padding:4px;font-family:inherit}

/* Cards */
${r} .card{background:var(--md-surface-container-lowest);border:1px solid var(--md-outline-variant);border-radius:var(--r-lg);padding:20px;margin-bottom:16px}
${r} .card > h3{font:var(--md-type-title-medium-emphasized-font);font-weight: 700;margin-bottom:14px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;letter-spacing:var(--md-type-title-medium-emphasized-tracking)}
${r} .card.sub{padding:16px;margin-bottom:0}
/* minmax(0, 1fr) rather than 1fr: a bare 1fr track has an auto minimum, so one
   child with a large min-content width (a long model id, a URL) blows the track
   past the container instead of shrinking. */
${r} .grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
${r} .grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;align-items:start}
${r} .sub-label{margin:16px 0 8px;font:var(--md-type-body-small-font);font-weight: 700;letter-spacing:.08em;text-transform:uppercase;color:var(--md-on-surface-variant)}
${r} .hint{font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);line-height:1.55;margin:6px 0;letter-spacing:var(--md-type-body-small-tracking)}
${r} .meta{font:var(--md-type-body-small-font);color:var(--md-on-surface-variant);line-height:1.5;overflow-wrap:anywhere;letter-spacing:var(--md-type-body-small-tracking)}
${r} .empty{padding:14px;text-align:center;font:var(--md-type-body-medium-font);color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-medium-tracking)}

/* Fields */
${r} .field{width:100%;height:48px;padding:0 16px;border:1px solid var(--md-outline-variant);border-radius:var(--r-sm);
  background:var(--md-surface-container-high);color:var(--md-on-surface);font:var(--md-type-body-medium-font);outline:none;transition:border-color var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat),box-shadow var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat);font-family:inherit}
${r} .field:focus{border-color:var(--md-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--md-primary) 14%,transparent)}
${r} .field.tiny{width:104px;height:38px;padding:0 12px;font:var(--md-type-body-medium-font);letter-spacing:var(--md-type-body-medium-tracking)}
${r} .switches{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0}
${r} .sw{display:inline-flex;align-items:center;gap:8px;font:var(--md-type-body-medium-font);color:var(--md-on-surface-variant);cursor:pointer;letter-spacing:var(--md-type-body-medium-tracking)}
${r} .sw input{width:18px;height:18px;accent-color:var(--md-primary)}
${r} .settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
${r} .settings-grid label{display:flex;flex-direction:column;gap:4px;font:var(--md-type-body-small-emphasized-font);font-weight: 500;color:var(--md-on-surface-variant);letter-spacing:var(--md-type-body-small-emphasized-tracking)}
${r} .settings-grid .field{height:40px}
${r} .fld{display:flex;flex-direction:column;gap:4px;font:var(--md-type-body-small-emphasized-font);font-weight: 500;color:var(--md-on-surface-variant);min-width:180px;letter-spacing:var(--md-type-body-small-emphasized-tracking)}

/* Chips / status */
${r} .count-pill{margin-left:auto;flex:0 0 auto;background:var(--md-surface-container-high);color:var(--md-on-surface-variant);border-radius:var(--md-shape-full);padding:3px 10px;font:var(--md-type-label-medium-emphasized-font);font-weight:700;letter-spacing:var(--md-type-label-medium-emphasized-tracking)}
${r} .count-pill.ok{background:var(--md-success-container);color:var(--md-on-success-container,#0d3b1e)}
${r} .actions-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}

/* Feed list (adapters, routes, commitments …) */
${r} .feed{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px}
${r} .feed > li{padding:14px 16px;border-radius:var(--r-md);background:var(--md-surface-container-low);border:1px solid color-mix(in srgb,var(--md-outline-variant) 60%,transparent)}
${r} .feed > li.empty{background:none;border:0}

/* Material 3 Expressive align.
 *
 * Read this block as the source of truth for in-host sizing. These #app-prefixed
 * rules are (1,2,0) and supersede the base layer above, so the base .field
 * height/radius/background, .btn height, .field.tiny height and
 * .settings-grid .field height never render while the page is mounted in the
 * host. The base values are kept on purpose as the standalone fallback for a
 * page rendered without an #app ancestor — they are not dead, just shadowed.
 *
 * (No backticks in these comments: the whole sheet is a JS template literal.) */
#app ${r} .card{border-color:color-mix(in srgb,var(--md-outline-variant) 55%,transparent);background:var(--md-surface-container-low);box-shadow:var(--shadow-1)}
#app ${r} .field{height:52px;border-radius:var(--md-shape-large);border-color:transparent;background:var(--md-surface-container-high)}
#app ${r} .field:focus{border-color:var(--md-primary);background:var(--md-surface-container-lowest);box-shadow:0 0 0 3px color-mix(in srgb,var(--md-primary) 16%,transparent)}
#app ${r} .field.tiny{height:40px}
#app ${r} .settings-grid .field{height:44px}
#app ${r} .btn{height:44px;padding:0 20px}
#app ${r} .btn.sm{height:36px;padding:0 15px}

/* Theme-specific overrides key off html[data-theme] — the darkmode plugin's
   toggle — not prefers-color-scheme, so a manual light/dark choice in Settings
   is honored (the injected CSS is global, so html-level selectors are fine). */
@media (prefers-reduced-motion: reduce){
  ${r} .panel{animation:none}
  ${r} .panel-replay{animation:none}
  ${r} .fab,${r} .btn,${r} .tab{transition:none}
  ${r} .fab:hover:not(:disabled),${r} .btn:hover:not(:disabled),${r} .tab.active{transform:none}
}
html[data-theme="dark"] ${r} .pill.bad{background:#5a2d00;color:#ffd7b0}
@media(max-width:820px){${r} .grid2,${r} .grid3{grid-template-columns:1fr}}
@media(max-width:560px){${r}{padding:var(--space-lg) var(--space-lg) 80px}${r} .hero{padding:20px}${r} .hero-actions{width:100%}}
/* md3-state-layer */
/* Same semantics as the host .md-state-layer (webui/src/styles/theme.css):
   an overlay at --md-state-hover/-focus/-pressed eased with the flat spring pair.
   ::after, not ::before: these elements already use ::before for decoration. */
${r} .btn, ${r} .fab, ${r} .tab, ${r} .link{position:relative;isolation:isolate}
${r} .btn::after, ${r} .fab::after, ${r} .tab::after, ${r} .link::after{content:'';position:absolute;inset:0;border-radius:inherit;background:currentColor;opacity:0;pointer-events:none;transition:opacity var(--md-spring-expressive-default-effects-dur) var(--md-spring-flat)}
${r} .btn:hover::after, ${r} .fab:hover::after, ${r} .tab:hover::after, ${r} .link:hover::after{opacity:var(--md-state-hover)}
${r} .btn:focus-visible::after, ${r} .fab:focus-visible::after, ${r} .tab:focus-visible::after, ${r} .link:focus-visible::after{opacity:var(--md-state-focus)}
${r} .btn:focus-visible:hover::after, ${r} .fab:focus-visible:hover::after, ${r} .tab:focus-visible:hover::after, ${r} .link:focus-visible:hover::after{opacity:calc(var(--md-state-focus) + var(--md-state-hover) * 0.5)}
${r} .btn:active:not(:disabled)::after, ${r} .fab:active:not(:disabled)::after, ${r} .tab:active:not(:disabled)::after, ${r} .link:active:not(:disabled)::after{opacity:max(var(--md-state-pressed), calc(var(--md-state-focus) * 0.5 + var(--md-state-pressed)))}
@media (prefers-reduced-motion: reduce){${r} .btn::after, ${r} .fab::after, ${r} .tab::after, ${r} .link::after{transition:none}}
${r} .btn,${r} .fab,${r} .tab{min-height:48px}
`
}

export function injectStyle(id: string, css: string): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(id)) return
  const el = document.createElement('style')
  el.id = id
  el.textContent = css
  document.head.appendChild(el)
}
