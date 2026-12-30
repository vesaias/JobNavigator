import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import api from '../api'
import { useToasts, ToastStack } from '../Toast'
import ConfirmDialog from '../ConfirmDialog'
import { useEscape, useSettled, useSingleOpen, useWarm, NBSP, DASH } from '../hooks'
import { LINK_KINDS, closedTag, linkKindParam, linkTag, openLink } from '../linkKinds'
import { isShortcut, track } from '../telemetry'
import { Button, Card, Check as UICheck, CheckGlyph, CopyGlyph, CrossGlyph, Dot, FooterRow, GlyphBadge, HeaderRow, Heading, Helper, IconButton, Input, kb, Label, Link, Menu, MenuItem, Meter, ModalPanel, NavLink, PageTitle, Pill, Row, Rule, ScoreRing, SearchInput, SectionHead, Segmented, Spinner, TableHead, TableRow, Tag, ZOOM_MAX, ZOOM_MIN, ZoomFloater } from '../ui'
import TailorNotes from './TailorNotes'
import { ANALYZE, NO_BASES_HINT, SCORE_RESUME, TAILOR, activityText, noScoreSource,feedActivity, flightDetail, flightTypes, ghostTabs, tabBusy, tabBusyHint, tailorMarkTitle } from './feedActivity'
import { PICK_KEY, clickMods, clickSelection } from './rowSelect'
import { useApifyBoards, apifySourceLabel } from '../apifyBoards'

const FILTERS_KEY = 'v2_feed_filters'
const SORT_KEY = 'v2_feed_sort'
const UI_KEY = 'v2_feed_ui'   // persisted panel open/collapse prefs
const loadUI = () => { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {} } catch { return {} } }
// A grab-line above the detail header folds the whole right-side top (metadata header + score/report band) away.
// Its own key, deliberately not part of UI_KEY — survives reloads and job selection.
// The server's reason for a refused start (409 already running, 400 nothing to score with…), when it gave one.
const detailSuffix = (e) => (typeof e?.response?.data?.detail === 'string' ? ' — ' + e.response.data.detail : '')
const ANA_KEY = 'jn_feed_analysis_collapsed'
const loadAnaCollapsed = () => { try { return localStorage.getItem(ANA_KEY) === '1' } catch { return false } }
// Per-host frame-check cache ({host: 1 embeddable | 0 blocked}). A known host answers instantly;
// an unknown host renders the live frame optimistically and swaps to the blocked panel if the probe fails.
const FRAME_KEY = 'v2_feed_frameable'
const FRAME_CACHE_MAX = 300
// How long the live frame may stay under the loading cover before the pane gives up and shows the blocked panel.
const FRAME_LOAD_MS = 8000
// The grab-line fold runs at .12s (theme.css `.v2-fold`, the board's own timing);
// this is that travel plus slack, the window the wrapper clips for.
const FOLD_MS = 200
const loadFrameCache = () => { try { return JSON.parse(localStorage.getItem(FRAME_KEY)) || {} } catch { return {} } }
// Posting zoom: one level for every posting, per browser (not per job) — set it
// once and every frame opens at that size. 50–200 in 10-point steps; anything
// else in storage is clamped and snapped on read, so a hand-edited value can't
// put the pane at a size the floater can't step out of.
const ZOOM_KEY = 'jobnavigator_post_zoom'
const clampZoom = (v) => {
  const n = Math.round(Number(v) / 10) * 10
  return Number.isFinite(n) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n)) : 100
}
const loadZoom = () => { try { const v = localStorage.getItem(ZOOM_KEY); return v == null || v === '' ? 100 : clampZoom(v) } catch { return 100 } }
const hostOf = (u) => { try { return new URL(u, window.location.origin).host } catch { return '' } }

// ── helpers ──────────────────────────────────────────────────────────────
const timeAgo = (s) => {
  if (!s) return ''
  const diff = Date.now() - new Date(s).getTime()
  const h = Math.floor(diff / 3600000)
  if (h < 1) return 'just now'
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}
const isToday = (s) => s && (Date.now() - new Date(s).getTime()) < 86400000
const scoreEntries = (j) => Object.entries(j.cv_scores || {}).filter(([, v]) => typeof v === 'number')
const bestScore = (j) => { const e = scoreEntries(j); return e.length ? Math.max(...e.map(([, v]) => v)) : 0 }
const scoredCount = (j) => scoreEntries(j).length
const isTailoredName = (n) => n === 'Tailored'
const fmtSalary = (min, max) => {
  if (!min && !max) return null
  const f = (v) => `$${Math.round(v / 1000)}K`
  return min && max && min !== max ? `${f(min)} - ${f(max)}` : f(min || max)
}
const H1B = {
  likely: { label: 'H-1B Likely', c: 'var(--good)' },
  possible: { label: 'H-1B Possible', c: 'var(--muted)' },
  unlikely: { label: 'H-1B Unlikely', c: 'var(--warn)' },
  unknown: { label: 'H-1B Unknown', c: 'var(--muted)' },
}
// A posting carries a set, so it may show more than one. Nothing is drawn when
// no source resolved it — an absent badge means "unknown", never "on-site".
const ARRANGEMENT = [
  ['remote', 'Remote', 'var(--good)'],
  ['hybrid', 'Hybrid', 'var(--accent)'],
  ['onsite', 'On-site', 'var(--muted)'],
]
const arrangementsOf = (j) => ARRANGEMENT.filter(([key]) => j[`arr_${key}`])
const ARRANGEMENT_LABEL = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site', unknown: 'Not stated' }

const BADGE = {
  applied: { label: 'Applied', bd: 'var(--accent)', bg: 'var(--accent-soft)', fg: 'var(--accent)' },
  saved: { label: 'Saved', bd: 'var(--warn)', bg: 'var(--warn-soft)', fg: 'var(--warn)' },
  skip: { label: 'Skipped', bd: 'var(--line)', bg: 'transparent', fg: 'var(--muted)' },
  ignored: { label: 'Ignored', bd: 'var(--line)', bg: 'transparent', fg: 'var(--muted)' },
}
// ui: keep — the bulk bar's on-rail controls: --rail-ink on an --on-rail-line
// hairline, drawn over the dark --rail bar. Pill and Button paint for light
// surfaces, so these keep their own look — one object so they cannot drift.
const RAIL_BTN = {
  height: 27, padding: '0 11px', border: '1px solid var(--on-rail-line)', borderRadius: 'var(--radius-control)',
  // --ctl-line, not the v2-ctl 1: at 1 the line box is the em and Plex's ink rides high in a centred box (see Select)
  display: 'flex', alignItems: 'center', fontSize: 11.5, lineHeight: 'var(--ctl-line)', color: 'var(--rail-ink)', cursor: 'pointer',
}
const SOURCE_LABELS = {
  direct: 'Direct', extension: 'Extension', jobspy_linkedin: 'LinkedIn', jobspy_indeed: 'Indeed',
  jobspy_zip_recruiter: 'ZipRecruiter', jobspy_google: 'Google', levels_fyi: 'Levels', linkedin_personal: 'LinkedIn Personal',
  linkedin_extension: 'LinkedIn Extension', jobright: 'Jobright', freehire: 'FreeHire', caribbeanjobs: 'CaribbeanJobs', trulyremote: 'TrulyRemoteWork', behance: 'Behance', hollylist: 'Hollylist', wanacreate: 'Wana Create', thejobsapi: 'The Jobs API', himalayas: 'Himalayas', eluta: 'Eluta', hiring_cafe: 'hiring.cafe', remote_rocketship: 'Remote Rocketship', dribbble: 'Dribbble', artstation: 'ArtStation', workwithindies: 'Work With Indies', playwright_url: 'Company careers', playwright_direct: 'Career page',
}
// `boards` (useApifyBoards) names the `apify_<board>` sources.
const srcLabel = (s, boards = []) => SOURCE_LABELS[s] || apifySourceLabel(boards, s) || s || ''
// `duplicate`: a copy of a posting the feed already has (posting_links.py); the posting lists it under "Also on".
const STATUS_OPTS = [['new', 'New'], ['saved', 'Saved'], ['applied', 'Applied'], ['skip', 'Skip'], ['ignored', 'Ignored']]
const SORT_OPTS = [['score', 'Top score'], ['date', 'Newest first'], ['salary', 'Salary, high to low'], ['company', 'Company A–Z']]
// "45 minutes", "1 hour", "2 hours 30 minutes" — the scrape interval in the never-scraped empty state
const everyText = (min) => {
  const m = Math.round(min), h = Math.floor(m / 60), r = m % 60
  const part = (n, u) => `${n} ${u}${n === 1 ? '' : 's'}`
  if (!h) return part(r, 'minute')
  return r ? `${part(h, 'hour')} ${part(r, 'minute')}` : part(h, 'hour')
}
const DEFAULTS = { status: ['new'], company: [], source: [], h1b_verdict: [], location: [], arrangement: [], link_kind: [], open_state: [], min_score: '', min_salary: '', max_salary: '' }

// small dropdown shell (trigger pill + panel + backdrop). Flips to right-align
// when the panel would overflow the viewport's right edge.
//
// `inset` wraps field-row popups (Score, Salary) in the same 11px gutter list-menu items get from MenuItem's padding,
// so all six popups share one inner content edge (17px in from the panel border).
function Drop({ label, active, open, onToggle, children, width = 216, trigger, onClear, inset }) {
  const ref = useRef(null)
  const [pos, setPos] = useState(null)
  useLayoutEffect(() => {
    if (!open || !ref.current) { setPos(null); return }
    const r = ref.current.getBoundingClientRect()
    // fixed positioning escapes the list/detail clip; flip left when it would
    // overflow the right edge, and keep it on-screen
    const left = (r.left + width > window.innerWidth - 12) ? Math.max(8, r.right - width) : r.left
    setPos({ left, top: r.bottom + 5 })
  }, [open, width])
  return (
    <div ref={ref} style={{ position: 'relative', flex: '0 0 auto' }}>
      {trigger ? trigger(onToggle) : (
        <Pill on={active} onClick={onToggle} ariaExpanded={open} ariaHaspopup="menu">
          {label}
          {active && onClear
            ? <span onClick={(e) => { e.stopPropagation(); onClear() }} title="Clear" style={{ fontSize: 11, opacity: 0.7 }}>✕</span>
            : <span style={{ fontSize: 10, opacity: 0.6 }}>▾</span>}
        </Pill>
      )}
      {open && pos && (
        <>
          <div onClick={onToggle} style={{ position: 'fixed', inset: 0, zIndex: 44 }} />
          <Menu className="v2-scroll" style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 45, width, maxHeight: 360, overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box' }}>
            {inset ? <div style={{ padding: '6px 11px' }}>{children}</div> : children}
          </Menu>
        </>
      )}
    </div>
  )
}
function Check({ on, label, count, onClick }) {
  return (
    <MenuItem ellipsis onClick={onClick} hint={count} hintMono
      icon={<UICheck checked={on} />}>
      {label}
    </MenuItem>
  )
}

// pick modifier: ⌘ on macOS, Ctrl elsewhere (matches rowClick's metaKey||ctrlKey).
// Shared with the Applications list, which carries the same selection gestures.
const SHORTCUTS = [['j / f / ↓', 'Next job'], ['k / g / ↑', 'Previous job'], ['s', 'Save / unsave'], ['x', 'Skip'], ['a', 'Mark applied'], ['e / o', 'Open posting'], ['r', 'Rescore'], ['t', 'Tailor résumé'], ['c', 'Cover letter'], ['Esc', 'Close menus'], [`${PICK_KEY}-click`, 'Select'], ['Shift-click', 'Select range']]

// ── component ────────────────────────────────────────────────────────────
export default function V2JobFeed() {
  const apifyBoards = useApifyBoards()
  const [jobs, setJobs] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [firstLoaded, setFirstLoaded] = useState(false)   // the first /jobs page has answered
  const [loadError, setLoadError] = useState(false)   // a failed list is not an empty one
  const [filters, setFilters] = useState(() => {
    let f = DEFAULTS
    try { const s = JSON.parse(localStorage.getItem(FILTERS_KEY)); if (s) f = { ...DEFAULTS, ...s } } catch {}
    // ?company=<name> scopes the feed to one company (from Companies → View in feed)
    try { const c = new URLSearchParams(window.location.search).get('company'); if (c) f = { ...f, company: [c] } } catch {}
    return f
  })
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem(SORT_KEY) || 'score' } catch { return 'score' } })
  useEffect(() => { try { localStorage.setItem(FILTERS_KEY, JSON.stringify(filters)) } catch {} }, [filters])
  useEffect(() => { try { localStorage.setItem(SORT_KEY, sortBy) } catch {} }, [sortBy])
  const [search, setSearch] = useState('')
  const [dSearch, setDSearch] = useState('')
  const [menu, setMenu] = useState(null)
  const [companyQuery, setCompanyQuery] = useState('')
  useEffect(() => { if (menu !== 'company') setCompanyQuery('') }, [menu])
  const [locationQuery, setLocationQuery] = useState('')
  useEffect(() => { if (menu !== 'location') setLocationQuery('') }, [menu])
  // app-wide single-open, same registry Select uses: the filter bar already
  // keeps its own Drops mutually exclusive via this one `menu` var, but opening
  // any of them should also close a Select or picker open on another screen's
  // leftover state (rare, but the registry makes it free), and vice versa.
  useSingleOpen(menu !== null, () => setMenu(null))

  const [sel, setSel] = useState(0)
  const [detail, setDetail] = useState(null)
  const [confirm, setConfirm] = useState(null)   // the shared destructive-confirm dialog
  const [headOpen, setHeadOpen] = useState(() => loadUI().headOpen ?? true)
  // whole-top collapse (header + score/report band). Its own key, its own effect:
  // the board persists it on its own, outside the panel-prefs blob.
  const [anaCollapsed, setAnaCollapsed] = useState(loadAnaCollapsed)
  useEffect(() => { try { localStorage.setItem(ANA_KEY, anaCollapsed ? '1' : '0') } catch {} }, [anaCollapsed])
  // The fold animates (theme.css `.v2-fold`), so the wrapper clips only for the travel duration —
  // left clipping always, it would cut the header's ⋯ menu, which hangs below the header on top:100%.
  const [folding, setFolding] = useState(false)
  const toggleAna = useCallback(() => { setFolding(true); setAnaCollapsed((v) => !v) }, [])
  useEffect(() => {
    if (!folding) return
    const t = setTimeout(() => setFolding(false), FOLD_MS)
    return () => clearTimeout(t)
  }, [folding, anaCollapsed])
  const [reportOpen, setReportOpen] = useState(() => loadUI().reportOpen ?? false)
  const [reportTab, setReportTab] = useState(0)   // per-job: reports differ per résumé, so this resets
  const [reqFilter, setReqFilter] = useState(() => loadUI().reqFilter ?? 'all')
  const [showMatched, setShowMatched] = useState(() => loadUI().showMatched ?? false)
  const [breakdownOpen, setBreakdownOpen] = useState(() => loadUI().breakdownOpen ?? true)
  const [keywordOpen, setKeywordOpen] = useState(() => loadUI().keywordOpen ?? true)
  const [reqOpen, setReqOpen] = useState(() => loadUI().reqOpen ?? true)
  useEffect(() => { try { localStorage.setItem(UI_KEY, JSON.stringify({ headOpen, reportOpen, breakdownOpen, keywordOpen, reqOpen, reqFilter, showMatched })) } catch {} }, [headOpen, reportOpen, breakdownOpen, keywordOpen, reqOpen, reqFilter, showMatched])
  const [viewCached, setViewCached] = useState(__DEMO__)
  const [cachedHtml, setCachedHtml] = useState(null)
  // Posting zoom. `postZoom` is what the frames render at whether or not the
  // floater is shown — turning the control off hides the affordance, it does not
  // resize what is already on screen; `feed_zoom_floater` only gates the pill.
  const [postZoom, setPostZoom] = useState(loadZoom)
  const [zoomFloater, setZoomFloater] = useState(true)
  const [frameOk, setFrameOk] = useState(true)          // true=render the live frame, false=known-blocked (extension off)
  // The frame is remounted per job (key) so switching jobs doesn't show the previous posting mid-load.
  // frameLoadId: its frame is still loading (cover up). frameDeadId: it never fired load within FRAME_LOAD_MS, so falls through to the blocked panel.
  const [frameLoadId, setFrameLoadId] = useState(null)
  const [frameDeadId, setFrameDeadId] = useState(null)
  const frameDoneRef = useRef(false)                    // did the mounted frame settle (load or error)?
  const frameCache = useRef(loadFrameCache())
  // what to show the moment a job is selected: the fallback panel only for a host
  // we have already measured as blocked; everything else tries the frame at once
  const frameGuess = useCallback((url) => frameCache.current[hostOf(url)] !== 0, [])
  // The Navigator extension marks the page (data-jn-ext) once its content script
  // runs; its declarativeNetRequest rules strip X-Frame-Options so postings embed.
  // Without it, cross-origin postings (Ashby, Workday, …) return "refused to connect".
  const [extActive, setExtActive] = useState(() => { try { return !!document.documentElement.getAttribute('data-jn-ext') } catch { return false } })
  useEffect(() => {
    if (extActive) return
    let n = 0
    const id = setInterval(() => {
      try { if (document.documentElement.getAttribute('data-jn-ext')) { setExtActive(true); clearInterval(id) } } catch {}
      if (++n > 10) clearInterval(id)   // stop after ~2s; content script sets it at document_idle
    }, 200)
    return () => clearInterval(id)
  }, [extActive])

  const [companyList, setCompanyList] = useState([])
  const [locationList, setLocationList] = useState([])   // [{key, name, count, level}] — coarse to fine
  const [arrangementCounts, setArrangementCounts] = useState({})
  const [sourceList, setSourceList] = useState([])
  const [sourceCounts, setSourceCounts] = useState({}); const [verdictCounts, setVerdictCounts] = useState({})
  const [verdictList, setVerdictList] = useState([])
  const [openCounts, setOpenCounts] = useState({})        // {open, closed}: the Posting menu (still_open.py)
  const [linkKindCounts, setLinkKindCounts] = useState({})   // {direct|board|easy_apply: n}, own filter lifted
  const [statusCounts, setStatusCounts] = useState({})   // {status: n} — counted with the Status filter itself lifted
  const [facetsOk, setFacetsOk] = useState(false)        // the facets answered at least once (T7-08)
  const [scrapeEvery, setScrapeEvery] = useState(null)   // scrape_interval_minutes, for the never-scraped empty state
  const [scoreBands, setScoreBands] = useState({})       // {"70": n, …} — what each Score preset would leave
  const [resumes, setResumes] = useState([])
  const [resumesLoaded, setResumesLoaded] = useState(false)   // V-05: the base list answered
  const [stats, setStats] = useState({ arrived_today: 0, unscored: 0 })
  const [picker, setPicker] = useState(null)      // {mode, jobs:[...]} — opens the Create-copy modal
  const [cvMode, setCvMode] = useState('tailor')  // 'tailor' | 'copy' method toggle
  const [cvBase, setCvBase] = useState(null)      // selected base résumé id (or 'persona')
  const [cvNotes, setCvNotes] = useState('')      // notes for this tailor (facts and emphasis)
  const [rowMenu, setRowMenu] = useState(null)
  const [headMenu, setHeadMenu] = useState(false)
  const [checked, setChecked] = useState(() => new Set())
  const lastIdx = useRef(null)

  const [personaAvailable, setPersonaAvailable] = useState(false)
  const [personaLoaded, setPersonaLoaded] = useState(false)
  // V-05: nothing to score against (no base résumé, empty Persona) — the score
  // actions are disabled with a hint instead of opening an empty picker.
  const cannotScore = noScoreSource({ basesLoaded: resumesLoaded, bases: resumes, personaLoaded, personaHasContent: personaAvailable })
  // Default depth for no-choice paths (one-click SCORE pill etc); the r / ⋯ → Rescore picker is separate.
  // Light until Settings says otherwise.
  const [defaultDepth, setDefaultDepth] = useState('light')
  const [watchExtra, setWatchExtra] = useState([])   // ids of jobs pruned from view but still processing
  const [hasMore, setHasMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [rescoreJob, setRescoreJob] = useState(null)
  const [rescoreOpts, setRescoreOpts] = useState([])
  const [rescoreSel, setRescoreSel] = useState([])
  const [rescoreDepth, setRescoreDepth] = useState('full')
  const scoreWatchRef = useRef([])
  const pendingRef = useRef({})   // {jobId:{title,company}} → completion toast
  const seenActiveRef = useRef(new Map())   // jobId → Set(op types) confirmed in-flight (avoids first-tick false completion)
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  // ?search=<id> scopes the feed to one saved search (from Searches → View results in feed)
  const [searchId, setSearchId] = useState(() => { try { return new URLSearchParams(window.location.search).get('search') || '' } catch { return '' } })
  const [searchName, setSearchName] = useState('')
  useEffect(() => {
    if (!searchId) { setSearchName(''); return }
    api.get('/searches').then(({ data }) => setSearchName((data || []).find((s) => String(s.id) === String(searchId))?.name || 'search')).catch(() => setSearchName('search'))
  }, [searchId])
  const PAGE = 40

  const { toasts, push: pushToast, dismiss: dismissToast } = useToasts()

  const listRef = useRef(null)
  const jobsRef = useRef(jobs); useEffect(() => { jobsRef.current = jobs }, [jobs])
  const selRef = useRef(sel); useEffect(() => { selRef.current = sel }, [sel])
  const detailRef = useRef(detail); useEffect(() => { detailRef.current = detail }, [detail])
  const pinnedRef = useRef(null)   // job id opened via ?job=, held until the user picks from the list
  const deadPinRef = useRef(false) // a ?job= id that 404s: keep the panel empty instead of focusing an unrelated job

  useEffect(() => { const t = setTimeout(() => setDSearch(search), 400); return () => clearTimeout(t) }, [search])
  // the Score / Salary boxes commit 400 ms after the last keystroke, like the title search
  const [numDraft, setNumDraft] = useState({ min_score: filters.min_score, min_salary: filters.min_salary, max_salary: filters.max_salary })
  useEffect(() => { setNumDraft({ min_score: filters.min_score, min_salary: filters.min_salary, max_salary: filters.max_salary }) }, [filters.min_score, filters.min_salary, filters.max_salary])
  const numTimer = useRef(null)
  const setNum = (key, v) => { setNumDraft((p) => ({ ...p, [key]: v })); clearTimeout(numTimer.current); numTimer.current = setTimeout(() => setF({ [key]: v }), 400) }
  // The one filter set the list and every filter menu share. The default view is the
  // OPEN set (new + saved); skipped/applied/ignored need an explicit Status filter.
  const facetParams = useMemo(() => {
    const p = {}
    if (filters.status.length) p.status = filters.status.join(',')   // nothing picked = every status; the first-run default is New (DEFAULTS)
    if (filters.company.length) p.company = filters.company.join(',')
    if (filters.source.length) p.source = filters.source.join(',')
    if (filters.h1b_verdict.length) p.h1b_verdict = filters.h1b_verdict.join(',')
    if (filters.location.length) p.location = filters.location.join(',')
    if (filters.arrangement.length) p.arrangement = filters.arrangement.join(',')
    if (filters.link_kind.length) p.link_kind = linkKindParam(filters.link_kind)
    if (filters.open_state.length === 1) p.open_state = filters.open_state[0]   // both = no filter
    if (filters.min_score !== '') p.min_score = filters.min_score
    if (filters.min_salary) p.min_salary = Number(filters.min_salary) * 1000
    if (filters.max_salary) p.max_salary = Number(filters.max_salary) * 1000
    if (dSearch) p.title_search = dSearch
    if (searchId) p.search_id = searchId
    return p
  }, [filters, dSearch, searchId])
  // Read through a ref so `loadFacets` keeps one identity: it is a useSettled loader
  // and an effect dependency, and a new function each render would re-run both.
  const facetParamsRef = useRef(facetParams); facetParamsRef.current = facetParams
  // One request for every menu. The backend counts each dimension over the jobs that
  // match all the OTHER active filters but not its own, so the menus narrow each other
  // (Status = New leaves only the companies/sources New jobs actually have) while a
  // selected company can still be swapped for another. A selected value that no longer
  // matches comes back at 0 rather than vanishing.
  const loadFacets = useCallback(() => api.get('/jobs/facets', { params: facetParamsRef.current }).then(({ data }) => {
    const named = (rows) => (rows || []).filter((x) => x && x.name != null)
    setCompanyList(named(data.companies))
    setLocationList((data.locations || []).filter((x) => x && x.key))
    setArrangementCounts(Object.fromEntries((data.arrangements || []).map((x) => [x.name, x.count])))
    setSourceList(named(data.sources).map((x) => x.name))
    setSourceCounts(Object.fromEntries(named(data.sources).map((x) => [x.name, x.count])))
    setVerdictList(named(data.h1b_verdicts).map((x) => x.name))
    setVerdictCounts(Object.fromEntries(named(data.h1b_verdicts).map((x) => [x.name, x.count])))
    setStatusCounts(Object.fromEntries(named(data.statuses).map((x) => [x.name, x.count])))
    setLinkKindCounts(Object.fromEntries(named(data.link_kinds).map((x) => [x.name, x.count])))
    setOpenCounts(Object.fromEntries(named(data.open_states).map((x) => [x.name, x.count])))
    setFacetsOk(true)
    setScoreBands(Object.fromEntries(named(data.score_bands).map((x) => [x.name, x.count])))
  }).catch(() => { /* silent: the filter menus; the list itself shows its own error state */ }), [])
  // The screen-level facets settle as one, so the header doesn't flash "0 open roles" before each answers.
  const { ready: facetsReady } = useSettled([
    loadFacets,
    () => api.get('/resumes?is_base=true').then(({ data }) => { setResumes(data || []); setResumesLoaded(true) }).catch(() => { /* silent: only names the résumés in the score modal; scoring reports its own failures */ }),
    () => api.get('/jobs/feed-stats').then(({ data }) => setStats(data)).catch(() => { /* silent: the header counters; refreshStats re-runs them after every action */ }),
  ])
  // One trailing timer shared by both callers (a filter change and a triage refresh),
  // so a burst of j/s/x costs one recount rather than one per row.
  const facetTimer = useRef(null)
  const reloadFacets = useCallback(() => { clearTimeout(facetTimer.current); facetTimer.current = setTimeout(loadFacets, 200) }, [loadFacets])
  useEffect(() => () => clearTimeout(facetTimer.current), [])
  // Re-count the menus whenever the filters move, alongside the list request behind
  // it (the title/score/salary boxes already commit on their own 400 ms timer).
  // The mount load belongs to useSettled above, so the first run is skipped.
  const facetKey = JSON.stringify(facetParams)
  const facetsFirst = useRef(true)
  useEffect(() => {
    if (facetsFirst.current) { facetsFirst.current = false; return }
    reloadFacets()
  }, [facetKey, reloadFacets])
  // Triage moves rows between statuses, so the menus are restated alongside the counters.
  // every feed action ends here, so the rail's Jobs count follows saves, skips, applies and ignores too
  const refreshStats = useCallback(() => { reloadFacets(); window.dispatchEvent(new CustomEvent('jn:counts-changed')); api.get('/jobs/feed-stats').then(({ data }) => setStats(data)).catch(() => { /* silent: the header counters; re-fetched after every action anyway */ }) }, [reloadFacets])

  // Warm start: header counters and facet lists paint from cache, then reconcile (rail's .15s fade)
  // once facets and the first page of jobs have both answered.
  const headReady = facetsReady && firstLoaded
  // `!loadError`: a settled-but-failed load carries `total: 0`, and neither the
  // warm cache nor the subtitle may claim it (R4-T2A-08 / R4-T2B-03).
  const { warm: head, style: headStyle } = useWarm('feed', headReady
    ? { total, arrived: stats.arrived_today, unscored: stats.unscored, sources: sourceList, sourceCounts, verdicts: verdictList, verdictCounts }
    : null, headReady, !loadError)
  const facetSources = (head && head.sources) || []
  const facetSourceCounts = (head && head.sourceCounts) || {}
  const facetVerdicts = (head && head.verdicts) || []
  const facetVerdictCounts = (head && head.verdictCounts) || {}

  // the list asks for exactly what the facet menus were counted over, plus paging and sort
  const buildParams = useCallback((off) => {
    const p = { ...facetParams, limit: PAGE, offset: off }
    if (sortBy !== 'date') p.sort_by = sortBy
    return p
  }, [facetParams, sortBy])

  // Every list load belongs to a generation; a filter or sort change starts a new one.
  // A response from an older generation is dropped, so a slow unfiltered page cannot
  // overwrite a faster filtered one, and a page requested just before a filter change
  // cannot be appended under the new filter (R5: company filter + scroll showed other companies).
  const loadGenRef = useRef(0)
  const loadingMoreRef = useRef(false)
  const firstPageRef = useRef(false)   // a first page is in flight: the held rows belong to the old filter
  // Rows taken off the list because they left the view (skipped, applied, ignored, a hidden
  // company). A page asked for before their PATCH lands still holds them, so the next pages
  // never put them back; a fresh first page (filter change, undo, reload) starts it over.
  const goneRef = useRef(new Set())
  const fetchJobs = useCallback(async () => {
    const gen = ++loadGenRef.current
    loadingMoreRef.current = false   // an older page load no longer owns the list
    firstPageRef.current = true
    setLoading(true)
    try {
      const { data } = await api.get('/jobs', { params: buildParams(0) })
      if (gen !== loadGenRef.current) return
      const rows = data.jobs || []
      goneRef.current = new Set()
      jobsRef.current = rows   // loadMore reads the held rows before the next render
      setJobs(rows)
      setTotal(data.total || 0)
      setHasMore(rows.length < (data.total || 0))
      setLoadError(false)
    } catch (e) {
      if (gen !== loadGenRef.current) return
      console.error('v2 feed load failed', e)
      setLoadError(true)
      if (e?.response?.status !== 401) pushToast({ kind: 'error', msg: "Couldn't load jobs" })   // a 401 opens the shell's login modal instead
    } finally {
      if (gen === loadGenRef.current) firstPageRef.current = false
    }
    setLoading(false)
    setFirstLoaded(true)   // the header's `total` is real from here on
  }, [buildParams, pushToast])
  useEffect(() => { fetchJobs() }, [fetchJobs])

  // append next page (infinite scroll + refill after triage drains the list)
  const hasMoreRef = useRef(hasMore); useEffect(() => { hasMoreRef.current = hasMore }, [hasMore])
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current || firstPageRef.current) return
    const gen = loadGenRef.current
    loadingMoreRef.current = true; setLoadingMore(true)
    try {
      // The next page starts after the rows we hold. Every held row still matches the
      // filter on the server, and rows that left the view (skip, apply, ...) are no longer
      // held, so the server's list has shrunk by exactly those: counting the rows we
      // fetched instead skipped one job per triaged row, and ended the list early.
      // A page can still overlap what we hold (a PATCH not landed yet, jobs scraped in
      // above): those rows are dropped and the next page is asked for, up to six pages.
      let off = jobsRef.current.length
      const seen = new Set([...jobsRef.current.map((j) => j.id), ...goneRef.current])
      let added = 0
      let more = true
      for (let page = 0; page < 6 && added === 0 && more; page += 1) {
        // eslint-disable-next-line no-await-in-loop
        const { data } = await api.get('/jobs', { params: buildParams(off) })
        if (gen !== loadGenRef.current) return   // the filter changed while this page was in flight
        const fetched = data.jobs || []
        const grand = data.total || 0
        setTotal(grand)
        off += fetched.length
        const fresh = fetched.filter((j) => !seen.has(j.id))
        fresh.forEach((j) => seen.add(j.id))
        if (fresh.length) {
          added += fresh.length
          jobsRef.current = [...jobsRef.current, ...fresh]
          setJobs((prev) => [...prev, ...fresh])
        }
        more = fetched.length > 0 && off < grand
      }
      hasMoreRef.current = more
      setHasMore(more)
    } catch (e) { console.error('load more failed', e) }
    finally { if (gen === loadGenRef.current) { loadingMoreRef.current = false }; setLoadingMore(false) }
  }, [buildParams])
  const nearEnd = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 320
  const onListScroll = useCallback((e) => { if (nearEnd(e.currentTarget)) loadMore() }, [loadMore])
  // A scroll event only fires when the list can scroll: after triage empties the pane, or a
  // page whose rows were all known already, a list that ends inside the pane would wait for
  // a scroll that cannot happen. Ask for the next page whenever the end is in view. Keyed on
  // the row count, so a load that added nothing does not ask again in a loop.
  useEffect(() => {
    const el = listRef.current
    if (!loading && hasMore && el && nearEnd(el)) loadMore()
  }, [jobs.length, hasMore, loading, loadMore])

  // open one job in the detail panel. `idx` is its row index in the list that is
  // (or is about to be) on screen — the advance after a triage action passes the
  // index the row will have once the acted-on rows are gone.
  const focusJob = useCallback((j, idx) => {
    pinnedRef.current = null                 // picking from the list releases a ?job= pin
    deadPinRef.current = false
    setSel(idx); lastIdx.current = idx
    setDetail(j); setReportTab(0); setViewCached(__DEMO__); setCachedHtml(null); setFrameOk(frameGuess(openLink(j))); setFrameDeadId(null)
    api.get(`/jobs/${j.id}`).then(({ data }) => setDetail((c) => (c && c.id === data.id ? data : c))).catch(() => { /* silent: a background refresh of an already-rendered panel — the row data stays */ })
  }, [frameGuess])
  const focusAt = useCallback((idx) => {
    const list = jobsRef.current
    if (idx < 0 || idx >= list.length) return
    focusJob(list[idx], idx)
  }, [focusJob])
  useEffect(() => {
    if (loading) return
    if (jobs.length === 0) { setDetail(null); return }
    // keep the current/deep-linked detail if it's still in the list (align focus);
    // otherwise focus the top of the (re)loaded list
    const curId = detailRef.current?.id
    const idx = curId ? jobs.findIndex((j) => j.id === curId) : -1
    if (idx >= 0) setSel(idx)
    // a ?job= permalink owns the panel until the user picks from the list — it stays
    // open even when that job isn't in the list (applied/skipped jobs are filtered
    // out of the default feed), and holds while its fetch is still in flight
    else if (pinnedRef.current || deadPinRef.current) setSel(-1)
    else focusAt(Math.min(sel, jobs.length - 1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, loading])

  // an empty status filter means "the open feed" (new + saved), so skipping or
  // applying a job drops it from the list + counts, same as under an explicit filter
  const openStatusRef = useRef(filters.status)
  useEffect(() => { openStatusRef.current = filters.status }, [filters.status])
  const leavesView = useCallback((status) => {
    if (!status) return false
    const openSet = openStatusRef.current.length ? openStatusRef.current : ['new', 'saved']
    return !openSet.includes(status)
  }, [])
  // One local write for one row or a whole bulk set. Rows leaving the current view are removed at once, and if the
  // open job was one of them the panel moves to the next surviving row in the same tick (the `s`/`x` advance).
  const patchLocalMany = useCallback((ids, changes) => {
    const idSet = new Set(ids)
    if (leavesView(changes.status)) {
      const list = jobsRef.current
      const gone = list.filter((j) => idSet.has(j.id)).length
      const remaining = list.filter((j) => !idSet.has(j.id))
      ids.forEach((id) => goneRef.current.add(id))
      jobsRef.current = remaining   // the loadMore below pages from what is left
      setJobs((prev) => prev.filter((j) => !idSet.has(j.id)))
      setTotal((t) => Math.max(0, t - gone))
      if (remaining.length < 12) loadMore()
      const cur = detailRef.current
      if (cur && idSet.has(cur.id)) {
        const i = list.findIndex((j) => j.id === cur.id)
        const next = list.slice(i + 1).find((j) => !idSet.has(j.id))
          || [...list.slice(0, Math.max(0, i))].reverse().find((j) => !idSet.has(j.id))
          || null
        if (next) focusJob(next, remaining.findIndex((j) => j.id === next.id))
        else { pinnedRef.current = null; deadPinRef.current = false; setSel(-1); setDetail(null) }
      }
      return
    }
    setJobs((prev) => prev.map((j) => (idSet.has(j.id) ? { ...j, ...changes } : j)))
    setDetail((d) => (d && idSet.has(d.id) ? { ...d, ...changes } : d))
  }, [leavesView, loadMore, focusJob])
  const patchLocal = useCallback((id, changes) => patchLocalMany([id], changes), [patchLocalMany])
  const patchRemote = useCallback(async (job, changes) => {
    patchLocal(job.id, changes)
    // Report the outcome so callers only announce success once the PATCH lands; the body is handed back too —
    // an "applied" PATCH reports the Application/Company it created, which Undo needs.
    try { const { data } = await api.patch(`/jobs/${job.id}`, changes); refreshStats(); return data || true }
    catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Couldn't update "${job.title}"` }); fetchJobs(); return false }
  }, [patchLocal, fetchJobs, refreshStats, pushToast])
  const watchForScore = useCallback((id) => {
    if (id && !scoreWatchRef.current.some((w) => w.id === id)) scoreWatchRef.current = [...scoreWatchRef.current, { id, until: Date.now() + 90000 }]
  }, [])
  // "Applied" is compound — the PATCH also creates an Application and, for an unknown company, a Company row.
  // `created` carries those ids so Undo can delete them; an already-applied/known-company job reports nothing.
  const showUndo = useCallback((job, prevStatus, prevSaved, msg, created) => {
    pushToast({ kind: 'undo', msg, action: 'Undo', onAction: async () => {
      try {
        // the application first: DELETE releases its job back to `saved`, so the
        // status PATCH has to be the last word on the job's status
        if (created?.appId) await api.delete(`/applications/${created.appId}`)
        if (created?.coId) await api.delete(`/companies/${created.coId}`)
        await api.patch(`/jobs/${job.id}`, { status: prevStatus, saved: prevSaved })
        fetchJobs(); refreshStats()
        if (created?.appId || created?.coId) {
          pushToast({ kind: 'success', msg: 'Application removed' })
          window.dispatchEvent(new CustomEvent('jn:counts-changed'))
        }
      } catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Couldn't undo that — "${job.title}" is unchanged` }); fetchJobs() }
    } })
  }, [pushToast, fetchJobs, refreshStats])
  const saveJob = async (j) => { const willSave = !j.saved, ps = j.status, pv = j.saved; if (willSave && scoredCount(j) === 0) watchForScore(j.id); if (await patchRemote(j, { saved: willSave, status: willSave ? 'saved' : 'new' })) { showUndo(j, ps, pv, `${willSave ? 'Saved' : 'Unsaved'} "${j.title}"`); if (willSave) track('job_saved') } }
  const skipJob = async (j) => { const ps = j.status, pv = j.saved; if (await patchRemote(j, { status: 'skip' })) { showUndo(j, ps, pv, `Skipped "${j.title}"`); track('job_skipped') } }
  const opened = (j) => track('job_opened', { link_kind: j?.link_kind || 'none' })
  const applyJob = async (j) => {
    const ps = j.status, pv = j.saved
    const res = await patchRemote(j, { status: 'applied' })
    if (!res) return
    // only ids this very PATCH created — never a pre-existing row
    const created = { appId: res.created_application_id || null, coId: res.created_company_id || null }
    if (created.appId || created.coId) window.dispatchEvent(new CustomEvent('jn:counts-changed'))
    showUndo(j, ps, pv, `Applied to "${j.title}"`, created)
  }
  // "Ignore {company} everywhere" — add to the global company-exclude setting
  // (matches classic ignoreCompany) and drop every job from that company now.
  const ignoreCompany = useCallback(async (job) => {
    const name = (job.company || '').trim()
    if (!name) return                    // nothing to exclude, and nothing to hide
    const n = jobsRef.current.filter((x) => (x.company || '').toLowerCase() === name.toLowerCase()).length
    // edits a global scraper setting, so confirm first with the styled dialog (not window.confirm) and say what happened
    setConfirm({
      title: `Ignore “${name}” everywhere?`,
      body: `This hides ${n} job${n === 1 ? '' : 's'} and skips the company in all future scrapes. You can undo this in Settings → Global exclude.`,
      label: 'Ignore everywhere', danger: true,
      onConfirm: () => { setConfirm(null); doIgnoreCompany(name, n) },
    })
  }, [])
  const doIgnoreCompany = useCallback(async (name, n) => {
    const hidden = jobsRef.current.filter((x) => (x.company || '').toLowerCase() === name.toLowerCase())
    hidden.forEach((x) => goneRef.current.add(x.id))
    jobsRef.current = jobsRef.current.filter((x) => !hidden.includes(x))
    setJobs((prev) => prev.filter((x) => (x.company || '').toLowerCase() !== name.toLowerCase()))
    setDetail((dd) => (dd && (dd.company || '').toLowerCase() === name.toLowerCase() ? null : dd))
    try {
      const { data: settings } = await api.get('/settings')
      const cur = Array.isArray(settings.company_exclude_global) ? settings.company_exclude_global : []
      if (!cur.some((c) => c.toLowerCase() === name.toLowerCase())) {
        await api.patch('/settings', { company_exclude_global: [...cur, name] })
      }
      pushToast({ kind: 'success', msg: `Ignoring "${name}" — ${n} job${n === 1 ? '' : 's'} hidden` })
    } catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Couldn't ignore "${name}"` }); fetchJobs() }
  }, [fetchJobs, pushToast])
  // One optimistic write for "this job now has a run in flight": both the plain
  // in_flight list the card reads and the in_flight_detail the band and tabs
  // read, on the row AND on the open detail, plus the watch that polls it.
  // `meta` is what the picker just sent — the poll replaces it with the
  // backend's own on the next tick.
  const markFlight = useCallback((jobId, jobType, meta) => {
    const add = (o) => ({
      ...o,
      in_flight: [...new Set([...(o.in_flight || []), jobType])],
      in_flight_detail: [...(o.in_flight_detail || []).filter((x) => x && x.job_type !== jobType), { job_type: jobType, meta: meta || null }],
    })
    setJobs((prev) => prev.map((x) => (x.id === jobId ? add(x) : x)))
    setDetail((cur) => (cur && cur.id === jobId ? add(cur) : cur))
    setWatchExtra((prev) => (prev.includes(jobId) ? prev : [...prev, jobId]))
  }, [])
  const scoreJob = useCallback((job) => {
    pendingRef.current[job.id] = { title: job.title, company: job.company }
    pushToast({ kind: 'progress', msg: `Scoring "${job.title}"…` })
    // the one-click path sends no cv_ids, so the run covers every base résumé
    api.post(`/analyze/${job.id}?depth=${defaultDepth}`, {}).then(() => {
      markFlight(job.id, ANALYZE, { resume_names: resumes.map((r) => r.name).filter(Boolean), depth: defaultDepth })
    }).catch((e) => { delete pendingRef.current[job.id]; pushToast({ kind: 'error', msg: `Scoring failed for "${job.title}"${detailSuffix(e)}` }); console.error(e) })
  }, [pushToast, defaultDepth, resumes, markFlight])

  // rescoreJob holds { label, jobs:[...] } — one job or a bulk set
  // `preferDepth` is for the one caller that is asking for a specific depth (the
  // report band's "Full report" — a Light score has nothing to open)
  const loadRescoreOpts = useCallback(async (preferDepth) => {
    setRescoreDepth(preferDepth || defaultDepth)
    try {
      const [rz, st] = await Promise.all([api.get('/resumes?is_base=true'), api.get('/settings')])
      const opts = (rz.data || []).map((r) => ({ id: r.id, name: r.name, note: 'base' }))
      if (personaAvailable) opts.push({ id: 'persona', name: 'Persona', note: 'from Persona' })
      setRescoreOpts(opts)
      const def = st.data?.default_resume_id
      setRescoreSel(def && opts.some((o) => o.id === def) ? [def] : opts.map((o) => o.id))
      const depth = st.data?.scoring_default_depth === 'full' ? 'full' : 'light'
      setDefaultDepth(depth)
      setRescoreDepth(preferDepth || depth)
    // this list IS the modal — an empty body with a dead Score button would explain nothing
    } catch (e) { console.error(e); setRescoreOpts([]); setRescoreSel([]); pushToast({ kind: 'error', msg: 'Could not load your résumés — nothing to score against.' }) }
  }, [personaAvailable, defaultDepth, pushToast])
  const openRescore = useCallback((job, preferDepth) => { setRescoreJob({ verb: scoredCount(job) > 0 ? 'Rescore' : 'Score', title: job.title, company: job.company, jobs: [job] }); loadRescoreOpts(preferDepth) }, [loadRescoreOpts])
  const runRescore = useCallback(async () => {
    const target = rescoreJob
    if (!target || !rescoreSel.length) return
    const list = target.jobs || []
    setRescoreJob(null)
    if (list.length > 1) pushToast({ kind: 'progress', msg: `Scoring ${list.length} jobs…` })
    // the names the picker just ticked — the future cv_scores keys, so the band
    // can say "Scoring 2 résumés" and the tabs can ghost the ones with no report
    const names = rescoreOpts.filter((o) => rescoreSel.includes(o.id)).map((o) => o.name).filter(Boolean)
    for (const job of list) {
      if (list.length === 1) { pendingRef.current[job.id] = { title: job.title, company: job.company }; pushToast({ kind: 'progress', msg: `Scoring "${job.title}"…` }) }
      try {
        await api.post(`/analyze/${job.id}?depth=${rescoreDepth}`, { cv_ids: rescoreSel })
        markFlight(job.id, ANALYZE, { resume_names: names, depth: rescoreDepth })
      } catch (e) { delete pendingRef.current[job.id]; console.error(e) }
    }
  }, [rescoreJob, rescoreSel, rescoreOpts, rescoreDepth, pushToast, markFlight])

  const runResume = useCallback(async (mode, list, baseId, notes) => {
    setPicker(null)
    // the picker's own base list, read off `resumes` (cvBases is the same list
    // plus the Persona entry, and is declared below this callback)
    const baseName = baseId === 'persona' ? 'Persona' : ((resumes.find((r) => r.id === baseId) || {}).name || '')
    for (const job of list) {
      try {
        if (mode === 'copy') { const { data } = await api.post('/resumes/copy', { base_resume_id: baseId, job_id: job.id }); if (list.length === 1) navigate(`/resumes/${data.id}`) }
        else {
          pendingRef.current[job.id] = { title: job.title, company: job.company, op: 'tailor' }
          pushToast({ kind: 'progress', msg: `Tailoring for "${job.title}"…` })
          await api.post('/resumes/tailor', { base_resume_id: baseId, job_id: job.id, notes: notes?.trim() || undefined })
          markFlight(job.id, TAILOR, { base_name: baseName, replaces: !!job.tailored_resume_id })
        }
      } catch (e) { delete pendingRef.current[job.id]; pushToast({ kind: 'error', msg: `${mode === 'copy' ? 'Copy' : 'Tailor'} failed for "${job.title}"${detailSuffix(e)}` }); console.error(`${mode} failed`, e.response?.data?.detail || e.message) }
    }
    setChecked(new Set())
  }, [pushToast, resumes, markFlight, navigate])
  const openTailored = useCallback(async (job) => {
    if (job.tailored_resume_id) { navigate(`/resumes/${job.tailored_resume_id}`); return }
    try { const { data } = await api.get('/resumes'); const copy = (data || []).find((r) => !r.is_base && r.job_id === job.id); if (copy) { navigate(`/resumes/${copy.id}`); return } } catch {}
    setPicker({ mode: 'tailor', jobs: [job] })
  }, [navigate])

  // Create-copy modal: seed method + default base when it opens
  useEffect(() => {
    if (!picker) return
    setCvMode(picker.mode || 'tailor')
    setCvBase(resumes[0]?.id ?? null)
    setCvNotes('')
  }, [picker, resumes])
  // 'Copy with tracers' can't use the Persona base — fall back to a real base
  const pickMethod = useCallback((m) => {
    setCvMode(m)
    if (m === 'copy') setCvBase((b) => (b === 'persona' ? (resumes[0]?.id ?? null) : b))
  }, [resumes])
  const cvBases = useMemo(() => {
    const list = resumes.map((r) => ({ id: r.id, name: r.name }))
    if (cvMode === 'tailor' && personaAvailable) list.push({ id: 'persona', name: 'Persona' })
    return list
  }, [resumes, cvMode, personaAvailable])

  const openRescoreBulk = useCallback(async () => {
    loadRescoreOpts()
    try {
      const { data } = await api.get('/jobs/unscored-ids')
      const ids = data.ids || []
      if (!ids.length) return
      setRescoreJob({ verb: 'Score', title: `${ids.length} unscored job${ids.length === 1 ? '' : 's'}`, company: '', jobs: ids.map((id) => ({ id })) })
    } catch (e) { console.error(e) }
  }, [loadRescoreOpts])

  // selection
  const rowClick = (e, i, job) => {
    const { pick, range } = clickMods(e)
    const r = clickSelection({ checked, ids: jobs.map((j) => j.id), index: i, anchor: lastIdx.current, pick, range, focused: sel })
    lastIdx.current = r.anchor
    if (!r.focus) { setChecked(r.checked); return }
    focusAt(i)
  }
  // restore a whole batch: rows can have had different prior statuses, so group them and
  // send one bulk-update per (status, saved) pair — the same endpoint the forward path used.
  const bulkUndo = async (prev) => {
    if (!prev.length) return
    const groups = new Map()
    prev.forEach((p) => {
      const key = `${p.status}|${p.saved}`
      if (!groups.has(key)) groups.set(key, { updates: { status: p.status, saved: p.saved }, ids: [] })
      groups.get(key).ids.push(p.id)
    })
    try {
      for (const g of groups.values()) await api.post('/jobs/bulk-update', { job_ids: g.ids, updates: g.updates })
      fetchJobs(); refreshStats()
      pushToast({ kind: 'success', msg: `Restored ${prev.length} job${prev.length === 1 ? '' : 's'}.` })
    } catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Could not undo ${prev.length} job${prev.length === 1 ? '' : 's'}` }) }
  }
  const bulkStatus = async (status) => {
    const ids = [...checked]; if (!ids.length) return
    // snapshot before the write — after fetchJobs() the rows are gone from the list
    const idSet = new Set(ids)
    const prev = jobs.filter((j) => idSet.has(j.id)).map((j) => ({ id: j.id, status: j.status, saved: !!j.saved }))
    const updates = status === 'saved' ? { saved: true, status: 'saved' } : { status }
    // write the rows locally first so the list doesn't blank into "Loading…" for the round trip;
    // the server response only reconciles now, a failure reloads.
    setChecked(new Set())
    patchLocalMany(ids, updates)
    try { await api.post('/jobs/bulk-update', { job_ids: ids, updates }); refreshStats(); pushToast({ kind: 'undo', msg: `${status === 'saved' ? 'Saved' : 'Skipped'} ${ids.length} job${ids.length === 1 ? '' : 's'}.`, action: 'Undo', onAction: () => bulkUndo(prev) }) }
    catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Could not update ${ids.length} job${ids.length === 1 ? '' : 's'}${e?.response?.data?.detail ? ' — ' + e.response.data.detail : ''}` }); fetchJobs() }   // the optimistic write did not stick — take the server's list back
  }
  // the bulk bar's Score opens the same résumé + depth picker as `r`; scored rows in the
  // selection are rescored too, and the title says how many so nothing is re-run blind
  const bulkScore = () => {
    const list = jobs.filter((j) => checked.has(j.id))
    if (!list.length) return
    const scored = list.filter((j) => scoredCount(j) > 0).length
    const n = list.length
    setRescoreJob({ verb: scored === n ? 'Rescore' : 'Score', title: `${n} selected job${n === 1 ? '' : 's'}`, company: scored && scored < n ? `${scored} already scored` : '', jobs: list })
    loadRescoreOpts()
    setChecked(new Set())
  }

  // Gated on `!confirm` so a dialog's own useEscape owns the key while one is open,
  // and on there actually being something to close: an always-on listener claims the
  // key with preventDefault() even when it closes nothing, and the global Welcome /
  // sign-in overlays above the shell then never see it (R4-E2E-01).
  // No INPUT guard here, so Escape still works from inside a filter menu's search box.
  const escOpen = menu != null || rowMenu != null || headMenu || shortcutsOpen || picker != null || rescoreJob != null
  useEscape(() => { setMenu(null); setRowMenu(null); setHeadMenu(false); setShortcutsOpen(false); setPicker(null); setRescoreJob(null) }, !confirm && escOpen)

  // keyboard
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') return   // owned by the useEscape above
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
      if (e.ctrlKey || e.metaKey || e.altKey) return  // let browser shortcuts (Ctrl+Shift+R etc.) through
      const list = jobsRef.current, idx = selRef.current, job = list[idx]
      if (isShortcut(e.key)) track('feed_shortcut', { key: e.key })
      switch (e.key) {
        case 'f': case 'j': case 'ArrowDown': e.preventDefault(); focusAt(Math.min(idx + 1, list.length - 1)); break
        case 'g': case 'k': case 'ArrowUp': e.preventDefault(); focusAt(Math.max(idx - 1, 0)); break
        // patchLocalMany handles the advance when a row leaves the view; only a row that STAYS
        // (e.g. saving while the Status filter still shows "saved") needs the key to step on by hand.
        case 's': if (job) { const nextStatus = job.saved ? 'new' : 'saved'; saveJob(job); if (!leavesView(nextStatus)) focusAt(Math.min(idx + 1, list.length - 1)) } break
        case 'x': if (job) { skipJob(job); if (!leavesView('skip')) focusAt(Math.min(idx + 1, list.length - 1)) } break
        case 'a': if (job) applyJob(job); break
        case 'e': case 'o': if (openLink(job)) { opened(job); window.open(openLink(job), '_blank', 'noopener,noreferrer') } break
        case 'r': if (job) openRescore(job); break
        case 't': if (job) setPicker({ mode: 'tailor', jobs: [job] }); break   // the ⋯ menus hint t
        case 'c': if (job) navigate(`/cover-letters?job=${job.id}`); break   // and c
        default: break
      }
    }
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusAt])
  useEffect(() => { const el = listRef.current?.querySelector(`[data-row="${sel}"]`); if (el) el.scrollIntoView({ block: 'nearest' }) }, [sel])

  // cached page fetch when toggled on
  useEffect(() => {
    if (!detail || !viewCached || cachedHtml) return
    // The endpoint returns a complete reader HTML document (text/html), not JSON —
    // mirror v1's iframe, but fetch via axios so the X-API-Key header is sent, then
    // render the document string through srcDoc.
    const id = detail.id
    api.get(`/jobs/${id}/cached-page`, { responseType: 'text', transformResponse: (r) => r })
      .then(({ data }) => setCachedHtml(typeof data === 'string' && data.trim() ? data : '<p style="padding:16px;font-family:sans-serif">No cached snapshot.</p>'))
      .catch(() => setCachedHtml('<p style="padding:16px;font-family:sans-serif">No cached snapshot.</p>'))
  }, [detail, viewCached, cachedHtml])

  // Extension off: probe whether the posting will embed (X-Frame-Options / CSP frame-ancestors).
  // Always try the live iframe first — only a confident block routes to the extension message; the probe runs once per host and is cached.
  useEffect(() => {
    if (!detail || !openLink(detail) || viewCached || extActive) return
    const host = hostOf(openLink(detail))
    if (!host || frameCache.current[host] !== undefined) return
    const id = detail.id
    api.get(`/jobs/${id}/frame-check`).then(({ data }) => {
      const ok = data?.embeddable !== false
      const next = { ...frameCache.current, [host]: ok ? 1 : 0 }
      const keys = Object.keys(next)
      if (keys.length > FRAME_CACHE_MAX) keys.slice(0, keys.length - FRAME_CACHE_MAX).forEach((k) => { delete next[k] })
      frameCache.current = next
      try { localStorage.setItem(FRAME_KEY, JSON.stringify(next)) } catch {}
      if (detailRef.current?.id === id) setFrameOk(ok)
    }).catch(() => { /* unknown — leave the optimistic frame up */ })
  }, [detail, viewCached, extActive])

  // The src the live posting frame gets. Any route away from it (cached snapshot, confirmed block,
  // a load that never arrived) makes it null, and the pane renders the cached or fallback branch.
  const cachedAvail = __DEMO__ ? !!detail : !!(detail && detail.status === 'applied' && detail.has_cached_page)
  const frameJobId = detail?.id || null
  const frameSrc = (openLink(detail) && !(viewCached && cachedAvail) && (extActive || frameOk !== false) && frameDeadId !== detail.id) ? openLink(detail) : null
  // Cover goes up when a frame mounts/src changes, down on load/error or the safety timeout (closed-over id
  // guards a stale timer). Layout effect so the cover paints with the frame's first frame, not one paint late.
  useLayoutEffect(() => {
    if (!frameSrc) { setFrameLoadId(null); return }
    const id = frameJobId
    frameDoneRef.current = false
    setFrameLoadId(id)
    const t = setTimeout(() => {
      setFrameLoadId((c) => (c === id ? null : c))
      if (!frameDoneRef.current) setFrameDeadId(id)
    }, FRAME_LOAD_MS)
    return () => clearTimeout(t)
  }, [frameSrc, frameJobId])
  const settleFrame = useCallback((id) => {
    frameDoneRef.current = true
    setFrameLoadId((c) => (c === id ? null : c))
  }, [])

  // Zoom is the ELEMENT's transform, not anything inside the document — that is
  // the only lever a cross-origin frame gives us, and scaling the box while
  // growing it by the inverse makes the page reflow to the new width instead of
  // being cropped. The wrapper clips, so the pane's box never moves.
  const zoomTo = useCallback((v) => {
    const z = clampZoom(v)
    setPostZoom(z)
    try { localStorage.setItem(ZOOM_KEY, String(z)) } catch { /* private mode: the level is just not remembered */ }
  }, [])
  const zoomStyle = useMemo(() => ({
    transform: `scale(${postZoom / 100})`, transformOrigin: '0 0',
    width: `${10000 / postZoom}%`, height: `${10000 / postZoom}%`,
  }), [postZoom])

  // persona availability (adds a "Persona" option to score/tailor)
  useEffect(() => { api.get('/persona').then(({ data }) => { setPersonaAvailable(Object.keys(data?.resume_content || {}).length > 0); setPersonaLoaded(true) }).catch(() => { /* silent: Persona is one optional entry in the score modal */ }) }, [])
  // `scoring_default_depth` is the setting the scorer itself falls back to; the Feed's one-click path reads it too.
  // `feed_zoom_floater` rides along: same call, and the default is ON, so only an explicit false hides the pill.
  useEffect(() => {
    api.get('/settings').then(({ data }) => {
      setDefaultDepth(data?.scoring_default_depth === 'full' ? 'full' : 'light')
      setZoomFloater(!(data?.feed_zoom_floater === false || data?.feed_zoom_floater === 'false'))
      const every = Number(data?.scrape_interval_minutes)
      setScrapeEvery(Number.isFinite(every) ? every : null)
    }).catch(() => { /* silent: the light default already applies */ })
  }, [])

  // Is the posting still open: checked when a job is opened, the answer kept a day (still_open.py).
  // Paging through jobs quickly asks nothing: the check waits 400 ms on a job.
  const detailId = detail?.id
  const [recheck, setRecheck] = useState(0)   // a click on Closed checks again, ignoring the day-old answer
  useEffect(() => {
    if (!detailId || __DEMO__) return undefined
    let gone = false
    const t = setTimeout(() => {
      api.post(`/jobs/${detailId}/open-check`, null, { params: recheck ? { force: 1 } : {} }).then(({ data }) => {
        if (gone) return
        setDetail((d) => (d && d.id === detailId ? { ...d, ...data } : d))
        setJobs((js) => js.map((x) => (x.id === detailId ? { ...x, ...data } : x)))
      }).catch(() => { /* silent: the Closed marker is a hint; nothing shows when the check fails */ })
    }, recheck ? 0 : 400)
    return () => { gone = true; clearTimeout(t) }
  }, [detailId, recheck])

  // ?job=<id> is the job permalink — open that job's detail. The param is kept in
  // the URL (and re-synced below) so the link survives a refresh or a copy-paste.
  useEffect(() => {
    const jid = searchParams.get('job')
    if (!jid || jid === detailRef.current?.id) return
    pinnedRef.current = jid
    api.get(`/jobs/${jid}`).then(({ data }) => {
      if (pinnedRef.current !== jid) return
      setDetail(data); setReportTab(0); setViewCached(__DEMO__); setCachedHtml(null); setFrameOk(frameGuess(openLink(data))); setFrameDeadId(null)
    }).catch(() => {
      if (pinnedRef.current !== jid) return
      pinnedRef.current = null; deadPinRef.current = true   // don't fall through to an unrelated job
      setSel(-1); setDetail(null)                           // the sync effect below then drops ?job= from the URL
      pushToast({ kind: 'error', msg: 'That job no longer exists' })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // keep ?job= pointing at whatever is open, without disturbing ?search=
  useEffect(() => {
    const id = detail?.id || null
    if (id === (searchParams.get('job') || null)) return
    setSearchParams((p) => {
      const n = new URLSearchParams(p)
      if (id) n.set('job', id); else n.delete('job')
      return n
    }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id])

  // Selected values used to be pruned when they fell out of the facet lists, which
  // silently un-set a filter the moment another menu narrowed past it. /jobs/facets
  // now returns a picked-but-empty value at count 0 instead, so the pick stays
  // visible (and clearable) and nothing is dropped behind the user's back.

  // score-watch: save-triggered scoring runs untracked, so poll /jobs/{id} until it lands
  useEffect(() => {
    const tick = async () => {
      const w = scoreWatchRef.current
      if (!w.length) return
      const now = Date.now(); const keep = []
      for (const it of w) {
        if (now > it.until) continue
        try {
          const { data } = await api.get(`/jobs/${it.id}`)
          if (data.cv_scores && Object.keys(data.cv_scores).length) { setJobs((prev) => prev.map((j) => j.id === it.id ? data : j)); setDetail((d) => (d && d.id === it.id ? data : d)) }
          else keep.push(it)
        } catch { keep.push(it) }
      }
      scoreWatchRef.current = keep
    }
    const h = setInterval(tick, 3000)
    return () => clearInterval(h)
  }, [])

  // in-flight poll: tracked tailor/analyze ops → refetch + completion toast when they finish
  useEffect(() => {
    const activeIds = jobs.filter((j) => (j.in_flight || []).length).map((j) => j.id)
    const ids = [...new Set([...activeIds, ...watchExtra])]
    if (!ids.length) return
    let cancelled = false
    const tick = async () => {
      try {
        // detail=1 answers [{job_type, meta}] instead of ["job_type"]; the two
        // shapes normalise in flightTypes/flightDetail, so an older backend that
        // ignores the flag still drives the plain spinner states.
        const { data } = await api.get('/monitor/in-flight', { params: { job_ids: ids.join(','), detail: 1 } })
        if (cancelled) return
        // completion is per OPERATION, not per job: a tailor chains a scoring run
        // behind it, and the copy (the ✦ mark, the toast's Open link) exists as
        // soon as tailor_resume leaves the list, a minute before the score does
        const done = []   // [id, Set(types that just finished)]
        for (const id of ids) {
          const now = new Set(flightTypes(data[id]))
          const before = seenActiveRef.current.get(id) || new Set()
          const gone = [...before].filter((t) => !now.has(t))
          if (gone.length) done.push([id, new Set(gone)])
          if (now.size) seenActiveRef.current.set(id, now); else seenActiveRef.current.delete(id)
        }
        if (done.length) {
          // resolve OK vs failed from the run's actual status, not just "it left in-flight"
          const status = {}   // `${id}:${job_type}` → status
          try {
            const { data: fin } = await api.get('/monitor/finished', { params: { job_ids: done.map(([id]) => id).join(','), since: Math.floor(Date.now() - 20000) } })
            ;(fin || []).forEach((r) => { const k = `${r.target_job_id}:${r.job_type}`; if (!(k in status)) status[k] = r.status })
          } catch { /* status unknown — assume ok */ }
          for (const [id, gone] of done) {
            let fresh = null
            try { const { data: jd } = await api.get(`/jobs/${id}`); fresh = jd; setJobs((prev) => prev.map((j) => j.id === id ? jd : j)); setDetail((d) => (d && d.id === id ? jd : d)) } catch {}
            const meta = pendingRef.current[id]
            // the toast waits for ITS op: a pending tailor ignores the chained score finishing
            const mine = meta && (meta.op === 'tailor' ? gone.has(TAILOR) : (gone.has(ANALYZE) || gone.has(SCORE_RESUME)))
            if (mine) {
              const ok = !([...gone].some((t) => status[`${id}:${t}`] === 'failed'))
              // a finished tailor has a résumé to show; a finished score doesn't
              const rid = ok && meta.op === 'tailor' ? fresh?.tailored_resume_id : null
              pushToast({
                kind: ok ? 'success' : 'error',
                msg: `${meta.op === 'tailor' ? (ok ? 'Tailored' : 'Tailoring failed for') : (ok ? 'Scored' : 'Scoring failed for')} "${meta.title}"${meta.company ? ` at ${meta.company}` : ''}`,
                ...(rid ? { action: 'Open ↗', onAction: () => navigate(`/resumes/${rid}`) } : {}),
              })
              delete pendingRef.current[id]
            }
          }
          const idle = done.map(([id]) => id).filter((id) => !seenActiveRef.current.has(id))
          if (idle.length) setWatchExtra((prev) => prev.filter((id) => !idle.includes(id)))
          refreshStats()
        }
        // both fields move together — the card reads in_flight, the band and the
        // report tabs read in_flight_detail, and a half-written job would show a
        // spinner with nothing to say
        setJobs((prev) => prev.map((j) => (data[j.id] ? { ...j, in_flight: flightTypes(data[j.id]), in_flight_detail: flightDetail(data[j.id]) } : j)))
        setDetail((cur) => (cur && data[cur.id] ? { ...cur, in_flight: flightTypes(data[cur.id]), in_flight_detail: flightDetail(data[cur.id]) } : cur))
      } catch { /* retry next tick */ }
    }
    const h = setInterval(tick, 3000); tick()
    return () => { cancelled = true; clearInterval(h) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs.map((j) => ((j.in_flight || []).length ? j.id : null)).filter(Boolean).join(','), watchExtra.join(',')])

  const setF = (patch) => { setFilters((f) => ({ ...f, ...patch })); setSel(0) }
  const togF = (key, val) => setF({ [key]: filters[key].includes(val) ? filters[key].filter((x) => x !== val) : [...filters[key], val] })
  // the list head's select-all cell: `all` is every shown row picked, `some` is any
  const allChecked = jobs.length > 0 && checked.size === jobs.length
  const someChecked = checked.size > 0

  const d = detail
  // the verdict is the fact the line carries; the LCA count is the evidence
  // behind it, so it moves into the title instead of a second clause
  const visaText = d && d.h1b_verdict && d.h1b_verdict !== 'unknown' ? (H1B[d.h1b_verdict] || H1B.unknown).label : ''
  const visaTitle = d ? (d.h1b_company_lca_count ? `Based on ${d.h1b_company_lca_count} H-1B filings` : 'No H-1B filings on record') : ''
  const visaCol = d ? (d.h1b_verdict === 'likely' ? 'var(--good)' : d.h1b_verdict === 'unlikely' ? 'var(--warn)' : 'var(--muted)') : ''

  // ── detail report derivation ──
  const reports = d ? scoreEntries(d).map(([name, score]) => ({ name, score, tailored: isTailoredName(name), rpt: (d.scoring_report || {})[name] })).sort((a, b) => b.score - a.score) : []
  const best = reports[0]
  const active = reports[Math.min(reportTab, Math.max(0, reports.length - 1))]
  const rpt = active?.rpt
  const reqRows = rpt?.requirement_mapping || []
  const reqMet = reqRows.filter((r) => r.matched).length
  const coverage = rpt?.keyword_coverage_pct
  // the collapsed band header is one résumé's story — the best one
  const bandReq = best?.rpt?.requirement_mapping || []
  const bandMet = bandReq.filter((r) => r.matched).length
  const bandCov = best?.rpt?.keyword_coverage_pct
  // What is in flight for the open job, and what it is working on (feedActivity.js).
  // The rule: a report that EXISTS is never hidden by a run — a scored job keeps
  // its band, its tabs and its ring while it is scored again, and the run shows
  // as a trailing item on the band instead of a takeover.
  const dAct = feedActivity(d)
  const running = dAct.running
  const dActText = activityText(dAct)
  const dActInk = dAct.tone === 'ai' ? 'var(--ai)' : 'var(--accent)'
  const dScored = reports.length > 0
  // résumés in the run that have no tab yet — dashed placeholders in the tab strip
  const dGhosts = dScored ? ghostTabs(dAct, reports, d.company) : []
  // a Light score has a number but no report; `reportOpen` is a persisted preference, so the panel
  // can only be open where there is a report to read (never an empty report over the posting).
  const hasReport = reports.some((r) => !!r.rpt)
  const reportShown = reportOpen && hasReport
  // The report only *covers* the posting while the top is standing. Collapsed, the whole band is
  // display:none, so a still-set `reportOpen` must not keep hiding the posting too.
  const reportCovers = reportShown && !anaCollapsed
  const anaHint = anaCollapsed ? 'Show job details & analysis' : 'Hide job details & analysis — posting only'
  const dCached = cachedAvail   // hoisted above the frame effects, which need it too
  // T7-08: no job in any status under the other (default, empty) filters = never scraped into
  const neverScraped = facetsOk && !dSearch && !searchId
    && ['company', 'source', 'h1b_verdict', 'location', 'arrangement', 'link_kind', 'open_state'].every((k) => !(filters[k] || []).length)
    && filters.min_score === '' && !filters.min_salary && !filters.max_salary
    && Object.values(statusCounts).reduce((a, n) => a + (Number(n) || 0), 0) === 0

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {/* header */}
      <HeaderRow as="header" pad="22px 30px 16px 24px" line="none" align="flex-end" style={{ gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <PageTitle>Jobs</PageTitle>
          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--muted)', ...headStyle }}>{head ? `${head.total} open roles · ${head.arrived} arrived today · ${head.unscored} not yet scored` : loadError ? DASH : NBSP}</span>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          {head && head.unscored > 0 && cannotScore && <Helper style={headStyle}>{NO_BASES_HINT}</Helper>}
          {head && head.unscored > 0 && <Button variant="ai" disabled={cannotScore} onClick={cannotScore ? undefined : openRescoreBulk} title={cannotScore ? NO_BASES_HINT : 'Pick résumés + depth, then score every unscored job'} style={headStyle}>Score {head.unscored} unscored jobs</Button>}
        </div>
      </HeaderRow>

      {/* filter bar */}
      <HeaderRow pad="0 30px 14px 24px" align="center" style={{ flexWrap: 'wrap', gap: 9, rowGap: 8 }}>
        {/* the clear ✕ rides in this relative wrapper, over SearchInput's box */}
        <div style={{ position: 'relative', flex: '0 0 auto', marginRight: 3, display: 'flex', alignItems: 'center' }}>
          <SearchInput width="226px" value={search} onChange={setSearch} placeholder="Search titles…" ariaLabel="Search job titles" />
          {search && <span onClick={() => setSearch('')} title="Clear search" className="v2-x" style={{ position: 'absolute', right: 8, width: 18, height: 18, borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--muted)', cursor: 'pointer' }}>✕</span>}
        </div>
        {searchId && (
          <Pill on onClick={() => { setSearchId(''); setSearchParams({}, { replace: true }) }}
            title="Showing only jobs from this saved search — click to clear">
            from “{searchName}”<span style={{ fontSize: 11, opacity: 0.7 }}>✕</span>
          </Pill>
        )}
        <Drop label={`Source${filters.source.length ? ` · ${filters.source.length}` : ''}`} active={filters.source.length > 0} onClear={() => setF({ source: [] })} open={menu === 'source'} onToggle={() => setMenu(menu === 'source' ? null : 'source')}>
          {/* warm-started: the option list is the cached one until the facets settle,
              so an early click on Source is not an empty menu */}
          {facetSources.length ? facetSources.map((s) => <Check key={s} on={filters.source.includes(s)} label={srcLabel(s, apifyBoards)} count={facetSourceCounts[s]} onClick={() => togF('source', s)} />) : <div style={{ padding: 8, fontSize: 12, color: 'var(--muted)' }}>No sources</div>}
        </Drop>
        <Drop label={`Work${filters.arrangement.length ? ` · ${filters.arrangement.length}` : ''}`} active={filters.arrangement.length > 0} onClear={() => setF({ arrangement: [] })} open={menu === 'arrangement'} onToggle={() => setMenu(menu === 'arrangement' ? null : 'arrangement')} width={214}>
          {['remote', 'hybrid', 'onsite', 'unknown'].map((key) => (
            <Check key={key} on={filters.arrangement.includes(key)} label={ARRANGEMENT_LABEL[key]}
              count={arrangementCounts[key]} onClick={() => togF('arrangement', key)} />
          ))}
          <Helper size="xs" style={{ padding: '6px 8px 2px' }}>A posting offered two ways is counted under both</Helper>
        </Drop>
        <Drop label={`Location${filters.location.length ? ` · ${filters.location.length}` : ''}`} active={filters.location.length > 0} onClear={() => setF({ location: [] })} open={menu === 'location'} onToggle={() => setMenu(menu === 'location' ? null : 'location')} width={262}>
          <Input autoFocus value={locationQuery} onChange={setLocationQuery} ariaLabel="Search places"
            placeholder={`Type to search ${locationList.length} places…`} style={{ margin: '0 6px 6px', width: 'calc(100% - 12px)', paddingLeft: 12 }} />
          {(() => {
            const q = locationQuery.trim().toLowerCase()
            // A search keeps the parents of a matching child, so a city never
            // appears with its country missing above it.
            const hit = (x) => !q || x.name.toLowerCase().includes(q)
            const keep = new Set()
            locationList.forEach((x) => {
              if (!hit(x) && !filters.location.includes(x.key)) return
              const [c, r] = x.key.split(':')
              keep.add(x.key); keep.add(c); if (r) keep.add(`${c}:${r}`)
            })
            const list = locationList.filter((x) => keep.has(x.key))
            return list.length ? (
              <>
                {list.map((x) => (
                  <MenuItem key={x.key} ellipsis onClick={() => togF('location', x.key)} hint={x.count} hintMono
                    style={{ paddingLeft: 11 + x.level * 14 }}
                    icon={<UICheck checked={filters.location.includes(x.key)} size="md" />}>
                    {x.level === 0 ? x.name : x.name.split(',')[0]}
                  </MenuItem>
                ))}
                <Helper size="xs" style={{ padding: '6px 8px 2px' }}>Picking a country or province keeps everything under it</Helper>
              </>
            ) : <div style={{ padding: 8, fontSize: 12, color: 'var(--muted)' }}>No places</div>
          })()}
        </Drop>
        <Drop label={`Company${filters.company.length ? ` · ${filters.company.length}` : ''}`} active={filters.company.length > 0} onClear={() => setF({ company: [] })} open={menu === 'company'} onToggle={() => setMenu(menu === 'company' ? null : 'company')} width={248}>
          <Input autoFocus value={companyQuery} onChange={setCompanyQuery} ariaLabel="Search companies"
            placeholder={`Type to search ${companyList.length} companies…`} style={{ margin: '0 6px 6px', width: 'calc(100% - 12px)', paddingLeft: 12 }} />
          {(() => {
            const q = companyQuery.trim().toLowerCase()
            const list = companyList.filter((c) => filters.company.includes(c.name) || c.name.toLowerCase().includes(q))
            // picked companies pin to the top, keeping the backend's count-desc order within each group
            const sorted = [...list].sort((a, b) => (filters.company.includes(b.name) ? 1 : 0) - (filters.company.includes(a.name) ? 1 : 0)).slice(0, 80)
            return sorted.length ? (
              <>
                {sorted.map((c) => (
                  <MenuItem key={c.name} ellipsis onClick={() => togF('company', c.name)} hint={c.count} hintMono
                    icon={<UICheck checked={filters.company.includes(c.name)} size="md" />}>
                    {c.name}
                  </MenuItem>
                ))}
                <Helper size="xs" style={{ padding: '6px 8px 2px' }}>Top by open roles · picked companies pin to the top</Helper>
              </>
            ) : <div style={{ padding: '6px 8px', fontSize: 12, color: 'var(--muted)' }}>No matches</div>
          })()}
        </Drop>
        <Drop label={`H-1B${filters.h1b_verdict.length ? ` · ${filters.h1b_verdict.length}` : ''}`} active={filters.h1b_verdict.length > 0} onClear={() => setF({ h1b_verdict: [] })} open={menu === 'h1b'} onToggle={() => setMenu(menu === 'h1b' ? null : 'h1b')} width={196}>
          {['likely', 'possible', 'unlikely', 'unknown'].filter((v) => facetVerdicts.includes(v)).map((v) => <Check key={v} on={filters.h1b_verdict.includes(v)} label={H1B[v].label.replace('H-1B ', '')} count={facetVerdictCounts[v]} onClick={() => togF('h1b_verdict', v)} />)}
        </Drop>
        {/* whether the job reaches the employer's own site (linkKinds.js) */}
        <Drop label={`Link${filters.link_kind.length ? ` · ${filters.link_kind.length}` : ''}`} active={filters.link_kind.length > 0} onClear={() => setF({ link_kind: [] })} open={menu === 'link'} onToggle={() => setMenu(menu === 'link' ? null : 'link')} width={196}>
          {LINK_KINDS.map((k) => <Check key={k.key} on={filters.link_kind.includes(k.key)} label={k.label} count={k.kinds.reduce((n, kind) => n + (linkKindCounts[kind] ?? 0), 0)} onClick={() => togF('link_kind', k.key)} />)}
        </Drop>
        <Drop inset label={filters.min_score !== '' ? `Score ≥ ${filters.min_score}` : 'Score ≥'} active={filters.min_score !== ''} onClear={() => setF({ min_score: '' })} open={menu === 'score'} onToggle={() => setMenu(menu === 'score' ? null : 'score')} width={234}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            {/* each preset carries what it would leave, counted over the other active filters */}
            {[70, 80, 90].map((n) => <Pill key={n} size="sm" on={filters.min_score === String(n)} onClick={() => setF({ min_score: String(n) })} style={{ flex: 1 }} title={`${scoreBands[String(n)] ?? 0} job${(scoreBands[String(n)] ?? 0) === 1 ? '' : 's'} score ${n} or better`}>{n}<span style={{ fontSize: 10.5, opacity: 0.55 }}>{scoreBands[String(n)] ?? 0}</span></Pill>)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Helper>or at least</Helper>
            <Input type="number" mono value={numDraft.min_score} onChange={(v) => setNum('min_score', v)}
              ariaLabel="Minimum score" style={{ flex: 1, minWidth: 0 }} />
          </div>
          <Helper size="xs" style={{ marginTop: 8 }}>Also hides unscored jobs</Helper>
        </Drop>
        <Drop inset label={filters.min_salary && filters.max_salary ? `$${filters.min_salary}K–$${filters.max_salary}K` : filters.min_salary ? `Salary ≥ $${filters.min_salary}K` : filters.max_salary ? `Salary ≤ $${filters.max_salary}K` : 'Salary'} active={!!(filters.min_salary || filters.max_salary)} onClear={() => setF({ min_salary: '', max_salary: '' })} open={menu === 'salary'} onToggle={() => setMenu(menu === 'salary' ? null : 'salary')} width={288}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            {[150, 180, 220].map((n) => <Pill key={n} size="sm" on={filters.min_salary === String(n)} onClick={() => setF({ min_salary: String(n) })} style={{ flex: 1 }}>${n}K</Pill>)}
          </div>
          {/* both ends of the range: `max_salary` was already in DEFAULTS, in the
              trigger label and in the query params, but had no field to set it */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Helper>min</Helper>
            <Input type="number" mono placeholder="$K" value={numDraft.min_salary} onChange={(v) => setNum('min_salary', v)}
              ariaLabel="Minimum salary in thousands" style={{ flex: 1, minWidth: 0 }} />
            <Helper>max</Helper>
            <Input type="number" mono placeholder="$K" value={numDraft.max_salary} onChange={(v) => setNum('max_salary', v)}
              ariaLabel="Maximum salary in thousands" style={{ flex: 1, minWidth: 0 }} />
          </div>
          <Helper size="xs" style={{ marginTop: 8 }}>Also hides jobs without a listed salary</Helper>
        </Drop>
        <Drop width={170} active open={menu === 'status'} onToggle={() => setMenu(menu === 'status' ? null : 'status')}
          trigger={(t) => {
            const statusActive = filters.status.length > 0   // like every other filter: a pick is on (green), nothing picked reads "Any" in the plain pill
            return (
              <Pill on={statusActive} onClick={t} ariaExpanded={menu === 'status'} ariaHaspopup="menu">
                Status · {filters.status.map((s) => STATUS_OPTS.find((o) => o[0] === s)?.[1]).join(', ') || 'Any'}
                {statusActive ? <span onClick={(e) => { e.stopPropagation(); setF({ status: [] }) }} style={{ opacity: 0.6 }}>✕</span> : <span style={{ fontSize: 10, opacity: 0.6 }}>▾</span>}
              </Pill>
            )
          }}>
          {STATUS_OPTS.map(([v, label]) => <Check key={v} on={filters.status.includes(v)} label={label} count={statusCounts[v] ?? 0} onClick={() => togF('status', v)} />)}
        </Drop>
        {/* the last menu, once a check has found a closed posting (still_open.py) */}
        {((openCounts.closed ?? 0) > 0 || filters.open_state.length > 0) && (
          <Drop label={`Posting${filters.open_state.length ? ` · ${filters.open_state.length}` : ''}`} active={filters.open_state.length > 0} onClear={() => setF({ open_state: [] })} open={menu === 'posting'} onToggle={() => setMenu(menu === 'posting' ? null : 'posting')} width={170}>
            {[['open', 'Open'], ['closed', 'Closed']].map(([v, label]) => <Check key={v} on={filters.open_state.includes(v)} label={label} count={openCounts[v] ?? 0} onClick={() => togF('open_state', v)} />)}
          </Drop>
        )}
        <div style={{ marginLeft: 'auto', flex: '0 0 auto' }}>
          <Drop width={172} open={menu === 'sort'} onToggle={() => setMenu(menu === 'sort' ? null : 'sort')}
            trigger={(t) => /* ui: keep — the Sort control is a text trigger (muted 12.5 + bold value + caret), not a Pill or a Link */ <div onClick={t} className="v2-hover-accent-text" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'var(--muted)', cursor: 'pointer' }}>Sort<span style={{ color: 'var(--text-2)', fontWeight: 500 }}>{SORT_OPTS.find((o) => o[0] === sortBy)?.[1]}</span><span style={{ fontSize: 10 }}>▾</span></div>}>
            {SORT_OPTS.map(([v, label]) => (
              <MenuItem key={v} selected={sortBy === v} hint={sortBy === v ? '✓' : null}
                onClick={() => { setSortBy(v); setMenu(null); setSel(0) }}>{label}</MenuItem>
            ))}
          </Drop>
        </div>
      </HeaderRow>

      {/* body */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* list */}
        {/* 472 is still the resting width and nothing moves at 1440 (the two bases
            sum to 892, well under the pane), but below ~1100 the list is the column
            that yields: it used to be `0 0 472px`, so every lost pixel came out of
            the detail pane and at 1024 its header actions were cut off the screen
            with no way to scroll to them (R4-T2A-01). The detail's `1 0 420px` basis
            is the width its three header controls need; the list floors at 340. */}
        {/* --list-well is the ground a LIST scroller sits on. `transparent` in every
            theme but win98 — the pane has always shown --bg through here — where 98's
            one grey lighter than the chrome (#dfdfdf) turns the column into a sunken
            well, so the rows have something to lift off on hover (round-6 addendum). */}
        <section style={{ position: 'relative', width: 472, flex: '0 1 472px', minWidth: 340, borderRight: '1px solid var(--line)', background: 'var(--list-well)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ position: 'relative', padding: '12px 14px 8px 24px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
            <UICheck checked={allChecked} indeterminate={someChecked && !allChecked} ariaLabel="Select all shown" title="Select all shown" style={{ flex: '0 0 auto' }}
              onChange={() => setChecked(allChecked ? new Set() : new Set(jobs.map((j) => j.id)))} />
            {/* the count line keeps its box until the first page answers */}
            <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>{!firstLoaded ? NBSP : loadError ? DASH : `${jobs.length} shown · ${total} matching`}</span>
            <div style={{ marginLeft: 'auto', flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: '.02em' }}>⇧ range · {PICK_KEY} pick</span>
              {/* ui: keep — 10px glyph vs the box's 9.5; the paint is the primitive's outline tone (D-14) */}
              <GlyphBadge tone="outline" onClick={() => setShortcutsOpen((v) => !v)} title="Keyboard shortcuts"
                style={{ fontSize: 'var(--t-10)' }}>?</GlyphBadge>
            </div>
            {shortcutsOpen && (
              <>
                <div onClick={() => setShortcutsOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 34 }} />
                <Menu role="group" ariaLabel="Keyboard shortcuts" style={{ position: 'absolute', top: '100%', right: 14, zIndex: 35, marginTop: 4, width: 214, padding: 10, gap: 0 }}>
                  {/* ui: keep — MenuHead role: the head of a <Menu> popover, not a filter-bar eyebrow */}
                  <div style={{ fontSize: 10.5, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 6 }}>Keyboard</div>
                  {SHORTCUTS.map(([k, desc]) => (
                    <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '3px 0', fontSize: 12 }}>
                      <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{k}</span>
                      <span style={{ color: 'var(--muted)' }}>{desc}</span>
                    </div>
                  ))}
                </Menu>
              </>
            )}
          </div>

          {checked.size > 0 && (
            // ui: keep — floating bulk bar is a pill-shaped *bar* on --rail with --shadow-pop; no primitive owns a bar
            <div className="v2-bulkbar" style={{ position: 'absolute', left: '50%', bottom: 14, transform: 'translateX(-50%)', zIndex: 25, display: 'flex', alignItems: 'center', gap: 6, padding: '7px 8px 7px 14px', background: 'var(--rail)', borderRadius: 'var(--radius-control)', boxShadow: 'var(--shadow-pop)' }}>
              <span style={{ fontSize: 12, color: 'var(--rail-ink)', fontWeight: 600, whiteSpace: 'nowrap' }}>{checked.size} selected</span>
              <div className="v2-bulksep" style={{ width: 1, height: 16, background: 'var(--on-rail-sep)', margin: '0 3px' }} />
              {/* the one filled control on the bulk bar: --btn-on-rail-shadow is
                  --btn-shadow everywhere but a theme whose accent IS its rail colour,
                  which prepends an --on-rail-line ring so the button has an edge. */}
              <Button size="xs" onClick={() => bulkStatus('saved')} style={{ boxShadow: 'var(--btn-on-rail-shadow)' }}>Save</Button>
              {/* ui: keep — RAIL_BTN controls (--rail-ink on --on-rail-line); the Pill tokens are for light surfaces */}
              <div onClick={() => bulkStatus('skip')} className="v2-onrail v2-ctl" style={RAIL_BTN}>Skip</div>
              {/* ui: keep — RAIL_BTN, as above */}
              <div onClick={bulkScore} className="v2-onrail v2-ctl" style={RAIL_BTN}>Score</div>
              <div onClick={() => setPicker({ mode: 'tailor', jobs: jobs.filter((j) => checked.has(j.id)) })} className="v2-onrail v2-ctl" style={{ ...RAIL_BTN, gap: 5 }}><span style={{ color: 'var(--rail-accent)' }}>✦</span>Tailor</div>
              <div onClick={() => setChecked(new Set())} className="v2-onrail" style={{ width: 27, height: 27, borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--on-rail-dim)', cursor: 'pointer' }}>✕</div>
            </div>
          )}

          <div ref={listRef} onScroll={onListScroll} className="v2-scroll" style={{ flex: 1, overflow: 'auto', padding: '0 8px 12px', display: 'flex', flexDirection: 'column', userSelect: 'none', WebkitUserSelect: 'none' }}>
            {/* no "Loading…" on the FIRST paint — the list keeps its box and fills in once; a later reload
                (a filter change) is an explicit action and keeps its line. */}
            {loading ? (firstLoaded ? <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Loading…</div> : null)
              // ui: keep — the "Try again" link runs inline inside a 13px sentence; Link's 11.5/500 would break the run
              : loadError ? <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Couldn't load jobs · <span onClick={fetchJobs} style={{ color: 'var(--accent)', cursor: 'pointer' }}>Try again</span></div>
              : jobs.length === 0 ? (
                  (!filters.status.length && !filters.company.length && !filters.source.length && !filters.h1b_verdict.length && !filters.link_kind.length && filters.min_score === '' && !filters.min_salary && !dSearch && !searchId)
                    ? <div style={{ padding: '48px 40px', textAlign: 'center', color: 'var(--muted)', fontSize: 13, lineHeight: '20px' }}>   {/* first-run / nothing open */}
                        <Heading style={{ display: 'block', marginBottom: 6 }}>No open roles yet</Heading>
                        Jobs come from <a href="/searches" onClick={(e) => { e.preventDefault(); navigate('/searches') }}>Searches</a> and <a href="/companies" onClick={(e) => { e.preventDefault(); navigate('/companies') }}>Companies</a>. Activate one, or change the Status filter to include skipped and applied jobs.
                      </div>
                    // T7-08: an account with no jobs at all (a brand-new member) under the default
                    // Status·New filter has nothing to clear — it has not been scraped into yet
                    : (neverScraped
                      ? <div data-empty="never-scraped" style={{ padding: '48px 40px', textAlign: 'center', color: 'var(--muted)', fontSize: 13, lineHeight: '20px' }}>
                          <Heading style={{ display: 'block', marginBottom: 6 }}>Nothing scraped yet</Heading>
                          {scrapeEvery > 0
                            ? `Your first scrape runs within ${everyText(scrapeEvery)}. `
                            : 'Scheduled scraping is off — run a search or a company by hand. '}
                          Jobs come from your <a href="/searches" onClick={(e) => { e.preventDefault(); navigate('/searches') }}>Searches</a> and <a href="/companies" onClick={(e) => { e.preventDefault(); navigate('/companies') }}>Companies</a>.
                        </div>
                      : <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)', fontSize: 13, lineHeight: '20px' }}>No jobs match.<br /><Link onClick={() => { setFilters(DEFAULTS); setSearch(''); setSearchId('') }}>Clear filters</Link></div>))
              : jobs.map((j, i) => {
                const score = bestScore(j), nsc = scoredCount(j)
                const badge = BADGE[j.status]
                // the ring slot is the SCORE slot: only a scoring run spins there, and
                // only while there is no score to show. Tailoring speaks through the ✦
                // mark beside the title instead — the card's one activity state.
                const fa = feedActivity(j)
                const run = fa.running
                const isIgnored = j.status === 'ignored'
                const on = checked.has(j.id)
                const visa = H1B[j.h1b_verdict]
                // the Feed row is a 64px two-column row: the box (radius, divider,
                // hover, cursor) comes from Row, the layout (auto height, stretch,
                // no gap, inner padding) is the caller's. `on` is the bulk-select
                // tint, which has no Row state of its own.
                return (
                  <Row key={j.id} data-row={i} divider selected={i === sel} onClick={(e) => rowClick(e, i, j)}
                    style={{ flex: '0 0 auto', height: 'auto', alignItems: 'stretch', gap: 0, padding: 0, backgroundColor: (on || i === sel) ? 'var(--row-selected)' : 'transparent', backgroundImage: (isIgnored && !on && i !== sel) ? 'repeating-linear-gradient(-45deg, transparent 0 8px, var(--row-stripe) 8px 10px)' : 'none', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 14, padding: '10px 12px', opacity: isIgnored ? 0.55 : 1 }}>
                      {/* ring */}
                      <div style={{ position: 'relative', width: 44, height: 44, flex: '0 0 44px' }}>
                        {nsc > 0 ? (
                          <ScoreRing value={score} size="md">
                            {/* ui: keep — "+N reports" badge pinned to the ring: 16px min-width box on --surface with a --line hairline; Tag has no fixed box */}
                            {/* --ring-count-shift is `-2px` in the base blocks — the literal this
                                line carried — so only win98 moves the counter (round 9 #3: its
                                ascii mark is two short rows, and the badge sat on the bar). */}
                            {nsc > 1 && <div title={`${nsc} résumé reports`} style={{ position: 'absolute', right: -3, bottom: 'var(--ring-count-shift)', minWidth: 16, height: 16, padding: '0 3px', borderRadius: 'var(--radius-control)', background: 'var(--surface)', border: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--mono)', fontSize: 9.5, color: 'var(--text-2)' }}>{nsc}</div>}
                          </ScoreRing>
                        ) : run ? (
                          // the busy state matches the ring it replaces — same 44px box, same 37.5px arc
                          <ScoreRing busy size="md" title="Scoring…">
                            {/* ui: keep — 8px accent ··· marker inside the running ring, not a label */}
                            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 8, letterSpacing: '.07em', textTransform: 'uppercase', color: 'var(--accent)' }}>···</div>
                          </ScoreRing>
                        ) : (
                          /* ui: keep — 8.5px dashed uppercase micro-badge filling the 34px score slot (position:absolute inset 0) */
                          <div className="v2-bdc" onClick={(e) => { e.stopPropagation(); scoreJob(j) }} title={defaultDepth === 'full' ? 'Score this role — full (score + keywords + report)' : 'Score this role — light (score only). Change the default in Settings › Scoring, or press r to pick.'} style={{ position: 'absolute', inset: 0, border: '1px dashed var(--edge)', borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 8.5, fontWeight: 600, letterSpacing: '.09em', textTransform: 'var(--label-case)', color: 'var(--muted)', cursor: 'pointer' }}>Score</div>
                        )}
                        {/* ui: keep — 9px ring underneath, plus a 2px --surface knock-out ring so it reads over the disc */}
                        {on && <GlyphBadge style={{ position: 'absolute', left: -4, top: -3, border: '2px solid var(--surface)', fontSize: 'var(--t-9)' }}>✓</GlyphBadge>}
                      </div>
                      {/* text */}
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, minHeight: 20 }}>
                          {/* the 1.15 ratio is the row's: it keeps the two-line title block at
                              the list row's own rhythm, so it stays with the call site */}
                          {/* `v2-rowink` lets a SELECTED row's --row-selected-ink reach the text (theme.css); it marks
                              reading content only — the status badge keeps its own ground/ink, and doesn't match in the default theme. */}
                          {closedTag(j) && <Dot tone="bad" title={closedTag(j).title} />}
                          <Heading strong size={16} className="v2-rowink" title={j.title} style={{ flex: 1, minWidth: 0, lineHeight: 1.15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textDecoration: isIgnored ? 'line-through' : 'none', textDecorationColor: 'var(--muted)' }}>{j.title}</Heading>
                          {/* the ✦ mark: the same 18px box either way, so a tailor starting
                              swaps the glyph for a spinner without moving the title. Busy is
                              inert — there is nothing to open yet on a first copy, and the
                              copy a re-tailor replaces is about to change under the click. */}
                          {fa.tailoring
                            ? <span title={tailorMarkTitle(fa)} style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, margin: '-2px -2px -2px 0', color: 'var(--ai)' }}><Spinner size={11} color="currentColor" /></span>
                            : !j.tailored_resume_id ? null : <a href={`/resumes/${j.tailored_resume_id}`} className="v2-rowink" onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/resumes/${j.tailored_resume_id}`) }} title="Open tailored résumé" style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, margin: '-2px -2px -2px 0', fontSize: 14, lineHeight: 1, color: 'var(--ai)' }}>✦</a>}
                          {/* ui: keep — status badge with background + border + r99: Tag role, not a Label */}
                          {badge && <span style={{ flex: '0 0 auto', fontSize: 9.5, fontWeight: 600, letterSpacing: '.1em', textTransform: 'uppercase', padding: '2px 7px', lineHeight: '14px', borderRadius: 'var(--radius-control)', border: `1px solid ${badge.bd}`, background: badge.bg, color: badge.fg }}>{badge.label}</span>}
                        </div>
                        <div className="v2-rowink" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, lineHeight: 1.2, fontWeight: 450, color: 'var(--text-2)', minWidth: 0, marginTop: -2 }}>
                          {/* company keeps its width (up to 230px); the location line is what shrinks */}
                          <span title={j.company} style={{ flex: '0 0 auto', minWidth: 0, maxWidth: 230, fontWeight: 500, color: 'var(--ink-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.company}</span>
                          {j.location && <span style={{ flex: '0 0 auto', color: 'var(--line)' }}>|</span>}
                          {j.location && <span title={j.location} style={{ flex: '1 1 0%', minWidth: 40, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.location}</span>}
                        </div>
                        {/* one line, never wrapped: salary · arrangement · H-1B · age; the verdict shrinks away first
                            (it is a facet and in the detail pane), the age at the end is always whole */}
                        <div className="v2-rowink" style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 11, lineHeight: '13px', fontWeight: 450, minWidth: 0, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                          {fmtSalary(j.salary_min, j.salary_max) && <><span style={{ flex: '0 1 auto', minWidth: 0, maxWidth: 170, fontFamily: 'var(--numeral-face)', color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmtSalary(j.salary_min, j.salary_max)}</span><span style={{ color: 'var(--line)' }}>·</span></>}
                          {arrangementsOf(j).map(([key, label, colour]) => (
                            <React.Fragment key={key}>
                              <span style={{ flex: '0 0 auto', letterSpacing: '.04em', color: colour }}>{label}</span>
                              <span style={{ flex: '0 0 auto', color: 'var(--line)' }}>·</span>
                            </React.Fragment>
                          ))}
                          {/* the verdict is the segment that gives way: it shrinks (flex-shrink 2, ahead of the salary) to an
                              ellipsis and then to nothing, so the age at the end always stays whole */}
                          {visa && j.h1b_verdict !== 'unknown' && <><span style={{ flex: '0 2 auto', minWidth: 0, letterSpacing: '.04em', color: visa.c, overflow: 'hidden', textOverflow: 'ellipsis' }} title={visa.label}>{visa.label}</span><span style={{ flex: '0 0 auto', color: 'var(--line)' }}>·</span></>}
                          <span style={{ flex: '0 0 auto', color: 'var(--muted)' }} title={timeAgo(j.discovered_at)}>{timeAgo(j.discovered_at).replace(/ ago$/, '')}</span>
                        </div>
                      </div>
                    </div>
                    {/* action column */}
                    {/* ui: keep — v2-rail-col names the left rule for theme.css's win98 override (round 13); no other theme reads the class */}
                    <div className="v2-rail-col" style={{ position: 'relative', flex: '0 0 27px', display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--line-soft)' }} onClick={(e) => e.stopPropagation()}>
                      {/* ui: keep — v2-rail-cell glyph cells (♥ / ✕ / ⋯); rail text is out of scope for this step */}
                      {/* the heart carries the saved state itself, so the control the user clicked answers immediately */}
                      <div className="v2-rail-save v2-rail-cell" title={j.saved ? 'Unsave (s)' : 'Save (s)'} onClick={() => saveJob(j)} style={{ flex: 1, fontSize: 11, color: j.saved ? 'var(--accent)' : 'var(--text-2)', borderBottom: '1px solid var(--line-soft)' }}>♥</div>
                      <div className="v2-rail-skip v2-rail-cell" title="Skip (x)" onClick={() => skipJob(j)} style={{ flex: 1, fontSize: 11, color: 'var(--muted)', borderBottom: '1px solid var(--line-soft)' }}>✕</div>
                      <div className="v2-rail-copy v2-rail-cell" title="More" onClick={(ev) => {
                        if (rowMenu?.id === j.id) { setRowMenu(null); return }
                        const r = ev.currentTarget.getBoundingClientRect()
                        const up = r.bottom + 236 > window.innerHeight
                        setRowMenu({ id: j.id, left: Math.max(8, r.right - 228), top: up ? undefined : r.bottom + 3, bottom: up ? window.innerHeight - r.top + 3 : undefined })
                      }} style={{ flex: 1, fontSize: 12, color: rowMenu?.id === j.id ? 'var(--text)' : 'var(--muted)', background: rowMenu?.id === j.id ? 'var(--surface-2)' : 'transparent' }}>⋯</div>
                      {rowMenu?.id === j.id && (
                        <>
                          <div onClick={() => setRowMenu(null)} style={{ position: 'fixed', inset: 0, zIndex: 59 }} />
                          <Menu ariaLabel="Job actions" style={{ position: 'fixed', left: rowMenu.left, top: rowMenu.top, bottom: rowMenu.bottom, zIndex: 60, width: 228 }}>
                            {[['Mark applied', 'a', () => applyJob(j)], ['Tailor résumé', 't', () => setPicker({ mode: 'tailor', jobs: [j] })], ['Rescore', 'r', () => openRescore(j)], [__DEMO__ ? 'Open posting ↗ · original may have expired' : 'Open posting ↗', 'e', () => openLink(j) && window.open(openLink(j), '_blank', 'noopener,noreferrer')]].map(([label, key, act]) => (
                              <MenuItem key={label} hint={key} hintMono onClick={() => { setRowMenu(null); act() }}
                                style={label === 'Tailor résumé' ? { fontWeight: 600 } : undefined}>{label}</MenuItem>
                            ))}
                            <MenuItem danger onClick={() => { setRowMenu(null); ignoreCompany(j) }}
                              style={{ display: j.company ? 'flex' : 'none' }}>Ignore {j.company} everywhere</MenuItem>
                          </Menu>
                        </>
                      )}
                    </div>
                  </Row>
                )
              })}
            {loadingMore && <Helper style={{ padding: '14px 0', textAlign: 'center' }}>Loading more…</Helper>}
            {!loadingMore && !hasMore && jobs.length > 0 && <Helper style={{ padding: '14px 0 6px', textAlign: 'center' }}>End of the list · {total} job{total === 1 ? '' : 's'}</Helper>}
          </div>
        </section>

        {/* detail */}
        <section style={{ position: 'relative', flex: '1 0 420px', minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)', minHeight: 0 }}>
          {!d ? <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)', fontSize: 13 }}>Select a job.</div> : (
            <>
              {/* ui: keep — 12px hit area FLOATING over the pane top (absolute, z-20, no bg/border) holding a bare 52x4 handle; not a Row/Button/SectionHead */}
              <div {...kb(toggleAna)} onClick={toggleAna} aria-expanded={!anaCollapsed} title={anaHint} className="v2-grab"
                style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20, height: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
                {/* ui: keep — 52x4 handle: a rounded rule, not a Pill/Rule; its ring/hover/transition are `.v2-grab` rules in theme.css */}
                <span style={{ width: 52, height: 4, borderRadius: 'var(--radius-control)', background: 'var(--edge)' }} />
              </div>

              {/* The fold the grab-line drives: header and score band travel together on one grid row (`.v2-fold`).
                  It carries the flex the report band takes, so an open report still fills the pane. */}
              <div className="v2-fold" data-collapsed={anaCollapsed ? 'true' : 'false'}
                style={{ flex: reportCovers ? '1 1 0%' : '0 0 auto', minHeight: 0 }}>
              <div className="v2-foldbody" style={{ overflow: anaCollapsed || folding ? 'hidden' : 'visible' }}>

              {/* header */}
              <HeaderRow align="stretch" pad={headOpen ? '20px 30px 15px' : '11px 30px 12px'} style={{ flexDirection: 'column', gap: headOpen ? 14 : 10 }}>
                {/* `flexWrap` + the title column's 190px floor: the action block is
                    fixed-width (~248px), so in a 420px pane it left the title column
                    ~117px and the meta line ellipsised down to one letter. Wrapping
                    the actions onto their own line keeps the title readable there and
                    is inert wherever the row still fits — 1440 is pixel-identical
                    (R4-E2E-02). `marginLeft:auto` is likewise a no-op unwrapped: the
                    flex:1 column already pushes the actions right. */}
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 3, marginLeft: -26 }}>
                  {/* ui: keep — bare 19x26 caret cell in the header gutter, no label, so no head row for SectionHead to draw */}
                  <div onClick={() => setHeadOpen((v) => !v)} className="v2-hover-accent" style={{ flex: '0 0 auto', width: 19, height: 26, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: 'var(--muted)', cursor: 'pointer' }}>{headOpen ? '⌄' : '›'}</div>
                  <div onClick={() => setHeadOpen((v) => !v)} style={{ flex: 1, minWidth: 190, display: 'flex', flexDirection: 'column', gap: 6, cursor: 'pointer' }}>
                    {headOpen && <Label style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      {d.company && <><span style={{ maxWidth: 300, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.company}</span><span>·</span></>}<span>{srcLabel(d.source, apifyBoards)}</span><span>·</span><span>{timeAgo(d.discovered_at)}</span>
                    </Label>}
                    {/* ui: keep — the collapsing detail title: serif 26/17, -.025em, line-clamped — outside the 18/19 heading scale */}
                    <h2 title={d.title} style={{ margin: 0, fontFamily: 'var(--serif)', fontSize: headOpen ? 26 : 17, fontWeight: 400, letterSpacing: '-.025em', lineHeight: headOpen ? '30px' : '20px', display: '-webkit-box', WebkitLineClamp: headOpen ? 2 : 1, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{d.title}</h2>
                    {headOpen ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, lineHeight: '20px', color: 'var(--text-2)', flexWrap: 'wrap', rowGap: 3 }}>
                        {[fmtSalary(d.salary_min, d.salary_max) && <span key="sal" style={{ maxWidth: 230, fontFamily: 'var(--numeral-face)', fontSize: 12.5, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmtSalary(d.salary_min, d.salary_max)}</span>,
                          d.location && <span key="loc" style={{ maxWidth: 270, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.location}</span>,
                          visaText && <span key="visa" title={visaTitle} style={{ color: visaCol }}>{visaText}</span>,
                          // where else this posting was found; each copy opens its own listing
                          // a copy from this job's own source is the same posting or role under another
                          // link: named by its city when that differs, else "another link"
                          d.also_on?.length > 0 && <span key="also" style={{ whiteSpace: 'nowrap' }}>Also listed:{' '}
                            {d.also_on.map((a, i) => <React.Fragment key={a.url}>{i ? '; ' : ''}<Link href={a.url} target="_blank" title={a.url} style={{ fontSize: 'inherit', lineHeight: 'inherit' }}>{a.source !== d.source ? srcLabel(a.source, apifyBoards) : (a.location && a.location !== d.location ? a.location : 'another link')}</Link></React.Fragment>)}
                          </span>,
                          // the same role, skipped elsewhere: shown again because this place may fit
                          d.same_role_skipped && <span key="skipped" style={{ whiteSpace: 'nowrap' }}>Skipped in{' '}
                            <Link onClick={() => setSearchParams(p => { p.set('job', d.same_role_skipped.id); return p })} title="The same role, which you skipped in another place" style={{ fontSize: 'inherit', lineHeight: 'inherit' }}>{d.same_role_skipped.location || 'another place'}</Link></span>,
                          // a copy links back to its original (backend posting_links.py: link | city | repost)
                          d.copy_of && <span key="copy" style={{ whiteSpace: 'nowrap' }}><Link onClick={() => setSearchParams((p) => { p.set('job', d.copy_of.id); return p })} title="Open the original posting" style={{ fontSize: 'inherit', lineHeight: 'inherit' }}>{d.copy_kind === 'city' ? `Same role in ${d.copy_of.location || 'another city'}` : d.copy_kind === 'repost' ? 'Reposted: see the earlier posting' : 'Copy of a posting in your feed'} ↗</Link></span>,
                        ].filter(Boolean).flatMap((el, i) => i ? [<span key={`sep${i}`} style={{ color: 'var(--line)' }}>|</span>, el] : [el])}
                      </div>
                    ) : <Helper style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{[d.company, fmtSalary(d.salary_min, d.salary_max), d.location, visaText, srcLabel(d.source, apifyBoards), timeAgo(d.discovered_at)].filter(Boolean).join(' · ')}</Helper>}
                  </div>
                  {/* actions */}
                  <div style={{ flex: '0 0 auto', marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {/* Round 9: `Button href` renders the real anchor this needed
                        (⌘/middle-click still opens the posting) with the secondary
                        button's own paint; the override is the height, which tracks
                        the collapsing detail header (36/30) like the ✦ button beside it. */}
                    {/* the employer's own posting when there is one (linkKinds.js openLink), else the job's link */}
                    {closedTag(d) && <span title={closedTag(d).title} onClick={() => setRecheck((n) => n + 1)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--dot-bad)', cursor: 'pointer' }}><Dot tone="bad" />{closedTag(d).text}</span>}
                    {linkTag(d) && <Tag title={linkTag(d).title}>{linkTag(d).text}</Tag>}
                    {openLink(d) && <Button variant="secondary" size="sm" href={openLink(d)} target="_blank" title={openLink(d)} onClick={() => opened(d)} style={{ height: headOpen ? 36 : 30 }}>Open ↗</Button>}
                    {/* Routed through Button (not hand-drawn) so it reads --btn-shadow/--btn-weight/--btn-primary-bg/-ink
                        and the hover/pressed rules; the style override only restores height/padding/line-height, which track the collapsing header. */}
                    {/* while a tailor runs the button says so and does nothing: `disabled`
                        would repaint it --line on --muted, which reads as "unavailable"
                        rather than "working", so it dims in place at .55 instead. */}
                    <Button variant="ai" size="sm" title={dAct.tailoring ? tailorMarkTitle(dAct) : undefined}
                      onClick={dAct.tailoring ? () => {} : () => d.tailored_resume_id ? openTailored(d) : setPicker({ mode: 'tailor', jobs: [d] })}
                      style={{ height: headOpen ? 36 : 30, padding: '0 19px', lineHeight: 'inherit', opacity: dAct.tailoring ? 0.55 : 1, cursor: dAct.tailoring ? 'default' : undefined }}>{dAct.tailoring ? '✦ Tailoring…' : d.tailored_resume_id ? '✦ Open tailored ↗' : 'Tailor résumé'}</Button>
                    <div style={{ position: 'relative', flex: '0 0 auto' }}>
                      {/* Round 9: IconButton's bordered 36, with a width/height
                          override so the square still tracks the collapsing header
                          (36/30). `on` is the open-menu state, which is the same
                          --pill-on-* trio this row drew by hand. */}
                      <IconButton size={36} on={headMenu} title="More actions" hover="v2-act"
                        onClick={(e) => { e.stopPropagation(); setHeadMenu((v) => !v) }}
                        style={{ width: headOpen ? 36 : 30, height: headOpen ? 36 : 30 }}>⋯</IconButton>
                      {headMenu && (
                        <>
                          <div onClick={() => setHeadMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 44 }} />
                          <Menu ariaLabel="Job actions" style={{ position: 'absolute', top: '100%', right: 0, zIndex: 45, marginTop: 5, width: 236 }}>
                            {[
                              // hidden while a tailor is already running: it would queue a second
                              // run against the copy this one is about to write
                              ...(d.tailored_resume_id && !dAct.tailoring ? [['✦ Re-tailor résumé', 't', () => setPicker({ mode: 'tailor', jobs: [d] }), true]] : []),
                              ['Mark applied', 'a', () => applyJob(d)],
                              ['Rescore', 'r', () => openRescore(d)],
                              ['Cover letter ↗', 'c', () => navigate(`/cover-letters?job=${d.id}`)],
                              ['Copy résumé with tracked links', '', () => setPicker({ mode: 'copy', jobs: [d] })],
                            ].map(([label, key, act, bold]) => (
                              <MenuItem key={label} hint={key} hintMono onClick={() => { setHeadMenu(false); act() }}
                                style={bold ? { color: 'var(--text)', fontWeight: 600 } : undefined}>{label}</MenuItem>
                            ))}
                            <MenuItem danger onClick={() => { setHeadMenu(false); ignoreCompany(d) }}
                              style={{ display: d.company ? 'flex' : 'none' }}>Ignore {d.company} everywhere</MenuItem>
                          </Menu>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </HeaderRow>

              {/* report band — inside the fold with the header: the band line AND the expanded report share the header's display flag */}
              {dScored && (
                <div style={{ position: 'relative', zIndex: 18, flex: reportShown ? '1 1 0%' : '0 0 auto', minHeight: 0, borderBottom: '1px solid var(--line)', background: 'var(--surface-2)', display: 'flex', flexDirection: 'column' }}>
                  {/* ui: keep — report *band* header, not a section head: 19px caret gutter, 34px score ring, résumé tabs, inherited body text size */}
                  <div onClick={hasReport ? () => { setReportOpen((v) => !v); if (!reportOpen && best) setReportTab(Math.max(0, reports.indexOf(best))) } : undefined}
                    className={hasReport ? 'v2-hover-accent' : undefined}
                    style={{ flex: '0 0 auto', padding: '8px 30px 8px 4px', display: 'flex', alignItems: 'center', gap: 9, cursor: hasReport ? 'pointer' : 'default' }}>
                    {/* ui: keep — the band's caret glyph in a fixed 19px gutter, not helper text */}
                    <span style={{ flex: '0 0 auto', width: 19, textAlign: 'center', color: 'var(--muted)', fontSize: 11 }}>{hasReport ? (reportShown ? '⌄' : '›') : ''}</span>
                    <ScoreRing value={best?.score} size="sm" style={{ marginLeft: -4 }} />
                    <span title={best?.name} style={{ flex: '0 1 auto', minWidth: 0, maxWidth: 220, fontSize: 12.5, color: 'var(--text-2)', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{best?.tailored ? '✦ ' : ''}{best?.name}</span>
                    {bandCov != null && <><Rule vertical tone="line" /><span style={{ fontSize: 12.5, color: 'var(--muted)' }}>{bandCov}% keywords</span></>}
                    {bandReq.length > 0 && <><Rule vertical tone="line" /><span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{bandMet} of {bandReq.length} requirements met</span></>}
                    <Rule vertical tone="line" style={{ marginLeft: 'auto' }} />
                    {hasReport
                      ? <span style={{ flex: '0 0 auto', fontSize: 12.5, color: 'var(--muted)' }}>{reports.length} report{reports.length === 1 ? '' : 's'}</span>
                      // a Light score has no report to open — say so on the band line, leave the posting below it
                      : <>
                          <span style={{ flex: '0 0 auto', fontSize: 12.5, color: 'var(--muted)' }}>Score at full depth to see the report</span>
                          <Button variant="ai" size="xs" onClick={(e) => { e.stopPropagation(); openRescore(d, 'full') }} style={{ flex: '0 0 auto' }}>Full report</Button>
                        </>}
                    {/* activity: the run rides at the END of the band the report already owns,
                        behind its own hairline. Accent while scoring (or both), --ai when only
                        a tailor is out. */}
                    {dAct.active && <Rule vertical tone="line" />}
                    {dAct.active && (
                      <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 7, color: dActInk }}>
                        <Spinner size={12} color="currentColor" />
                        <span style={{ fontSize: 12.5, fontWeight: 500 }}>{dActText}</span>
                      </div>
                    )}
                  </div>
                  {reportShown && (
                    <div style={{ borderTop: '2px solid var(--accent)', background: 'var(--surface)', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                      {/* tabs */}
                      <HeaderRow pad="0 30px" align="center" style={{ gap: 0 }}>
                        {reports.map((r, k) => {
                          const onTab = k === Math.min(reportTab, reports.length - 1)
                          // this tab's résumé is itself in the run: it KEEPS its score and gains a spinner
                          const bz = tabBusy(dAct, r)
                          return (
                            <div key={r.name} className="v2-tab" onClick={() => { setReportTab(k); setReqFilter('all') }} title={`${r.name}${tabBusyHint(bz)}`} style={{ padding: '7px 0', marginRight: 22, maxWidth: 230, fontSize: 12.5, color: onTab ? 'var(--text)' : 'var(--muted)', borderBottom: `2px solid ${onTab ? 'var(--accent)' : 'transparent'}`, marginBottom: -1, cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 6 }}>
                              {r.tailored && <span style={{ fontSize: 10, color: 'var(--ai)' }}>✦</span>}
                              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
                              <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, opacity: 0.7 }}>({r.score})</span>
                              {bz && <Spinner size={10} color={bz === 'ai' ? 'var(--ai)' : 'var(--accent)'} />}
                            </div>
                          )
                        })}
                        {/* ghosts: a résumé in the run with no report yet. Dashed and muted so the
                            strip already shows what is coming; the real tab replaces it on landing. */}
                        {dGhosts.map((g) => (
                          <div key={g.key} title={g.tailored ? `Tailoring · ${g.label}` : `${g.label} · scoring`} style={{ padding: '7px 0', marginRight: 22, maxWidth: 230, fontSize: 12.5, color: 'var(--muted)', borderBottom: '2px dashed var(--line)', marginBottom: -1, cursor: 'default', display: 'flex', alignItems: 'baseline', gap: 6 }}>
                            {g.tailored && <span style={{ fontSize: 10, color: 'var(--ai)' }}>✦</span>}
                            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{g.label}</span>
                            <Spinner size={10} color={g.tailored ? 'var(--ai)' : 'var(--accent)'} />
                          </div>
                        ))}
                        <NavLink pad="7px 0" onClick={() => openRescore(d)} style={{ marginLeft: 'auto', color: 'var(--muted)' }}>+ Rescore</NavLink>
                      </HeaderRow>
                      {/* body */}
                      <div className="v2-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 30px 18px', display: 'flex', flexDirection: 'column', gap: 16 }}>
                        {rpt?.summary && <span style={{ fontSize: 13.5, lineHeight: '22px', color: 'var(--text-2)' }}>{rpt.summary}</span>}
                        {(d.fit_strengths || []).length > 0 && !rpt?.summary && <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{(d.fit_strengths || []).map((s, k) => <div key={k} style={{ display: 'flex', gap: 8, fontSize: 12.5, color: 'var(--text-2)' }}><span style={{ flex: '0 0 auto', color: 'var(--good)', display: 'flex', alignItems: 'center' }}><CheckGlyph /></span><span>{s}</span></div>)}</div>}

                        {rpt?.breakdown && Object.keys(rpt.breakdown).length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: breakdownOpen ? 11 : 0 }}>
                            <SectionHead boxed caret="end" open={breakdownOpen} onToggle={() => setBreakdownOpen((v) => !v)}
                              style={{ gap: 8, margin: '-2px -4px' }}>
                              <Label>Score breakdown</Label>
                              <Rule style={{ flex: 1, minWidth: 0 }} />
                            </SectionHead>
                            {breakdownOpen && (
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '11px 30px' }}>
                                {Object.entries(rpt.breakdown).filter(([, v]) => typeof v === 'number').map(([label, val]) => {
                                  const pct = Math.max(0, Math.min(100, Math.round((val / 20) * 100)))
                                  return (
                                    <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                                        <span style={{ fontSize: 12.5, color: 'var(--text-2)', textTransform: 'capitalize' }}>{label}</span>
                                        {/* ui: keep — serif 15 breakdown numeral and its inline 11px "/20" unit: data display, not a heading or helper */}
                                        <span style={{ fontFamily: 'var(--serif)', fontSize: 15 }}>{val}<span style={{ fontSize: 11, color: 'var(--muted)' }}>/20</span></span>
                                      </div>
                                      <Meter value={pct / 100} height={1} radius="0" />
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {coverage != null && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: keywordOpen ? 6 : 0 }}>
                            <SectionHead boxed caret="end" open={keywordOpen} onToggle={() => setKeywordOpen((v) => !v)}
                              style={{ gap: 8, margin: '-2px -4px' }}>
                              <Label>Keyword coverage</Label>
                              <Rule style={{ flex: 1, minWidth: 8 }} />
                              <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: coverage >= 75 ? 'var(--good)' : coverage >= 50 ? 'var(--warn)' : 'var(--bad)' }}>{coverage}%</span>
                            </SectionHead>
                            {keywordOpen && (
                              <>
                                <Meter value={coverage / 100} height={4} tone={coverage >= 75 ? 'good' : coverage >= 50 ? 'warn' : 'bad'} />
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 3 }}>
                                  <Helper>{(rpt.matched_keywords || []).length} matched · {(rpt.missing_keywords || []).length} missing</Helper>
                                  {(rpt.matched_keywords || []).length > 0 && <Link onClick={() => setShowMatched((v) => !v)}>{showMatched ? 'Hide matched' : 'Show matched'}</Link>}
                                </div>
                                {/* ui: keep — mono keyword tags (Tag role), not controls */}
                                {showMatched && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, paddingTop: 2 }}>{(rpt.matched_keywords || []).map((w, k) => <span key={k} style={{ fontFamily: 'var(--mono)', fontSize: 10.5, padding: '3px 7px', borderRadius: 'var(--radius-control)', background: 'var(--accent-soft)', color: 'var(--good)' }}>{w}</span>)}</div>}
                                {/* ui: keep — mono keyword tags (Tag role), not controls */}
                                {(rpt.missing_keywords || []).length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, paddingTop: 2 }}>{(rpt.missing_keywords || []).map((w, k) => <span key={k} style={{ fontFamily: 'var(--mono)', fontSize: 10.5, padding: '3px 7px', borderRadius: 'var(--radius-control)', background: 'var(--bad-soft)', color: 'var(--bad)' }}>{w}</span>)}</div>}
                              </>
                            )}
                          </div>
                        )}

                        {reqRows.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: reqOpen ? 9 : 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                              <SectionHead boxed caret="end" open={reqOpen} onToggle={() => setReqOpen((v) => !v)}
                                style={{ gap: 11, flex: '1 1 auto', minWidth: 0, margin: '-2px -4px' }}>
                                <Label>Requirement mapping</Label>
                                <Helper>{reqMet} of {reqRows.length} met</Helper>
                              </SectionHead>
                              {reqOpen && (
                                // ui: keep — two-cell segmented filter track: one shared border run, overflow hidden, toggle cells not Pills
                                <div style={{ marginLeft: 'auto', display: 'flex', border: '1px solid var(--edge)', borderRadius: 'var(--radius-control)', overflow: 'hidden' }}>
                                  {[['all', `All ${reqRows.length}`], ['gaps', `Gaps ${reqRows.length - reqMet}`]].map(([id, label]) => <div key={id} onClick={() => setReqFilter(id)} style={{ height: 24, padding: '0 11px', display: 'flex', alignItems: 'center', fontSize: 11.5, cursor: 'pointer', background: reqFilter === id ? 'var(--accent)' : 'transparent', color: reqFilter === id ? 'var(--accent-ink)' : 'var(--text-2)' }}>{label}</div>)}
                                </div>
                              )}
                            </div>
                            {reqOpen && (
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                            <TableHead height="auto" pad="0 0 6px" style={{ gap: 14, alignItems: 'flex-start', background: 'transparent' }}>
                              <span style={{ flex: 1.05 }}>Requirement</span><span style={{ flex: 1.1 }}>Résumé match</span><span style={{ flex: '0 0 34px', textAlign: 'center' }}>Status</span>
                            </TableHead>
                            {reqRows.filter((r) => reqFilter === 'all' || !r.matched).map((r, k) => (
                              // `align="normal"`: a wrapped requirement must not centre against its one-line verdict.
                              // `height="auto"`: this row is padded, not fixed.
                              <TableRow key={k} height="auto" pad="8px 0" size="md" align="normal" style={{ gap: 14 }}>
                                <span style={{ flex: 1.05, minWidth: 0 }}>{r.requirement}</span>
                                <span style={{ flex: 1.1, minWidth: 0, color: 'var(--muted)' }}>{r.cv_evidence || r.cv_match || '—'}</span>
                                <span style={{ flex: '0 0 34px', display: 'flex', justifyContent: 'center', color: r.matched ? 'var(--good)' : 'var(--bad)' }}>{r.matched ? <CheckGlyph /> : <CrossGlyph />}</span>
                              </TableRow>
                            ))}
                            </div>
                            )}
                          </div>
                        )}

                        {(rpt?.hard_blockers || []).length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '11px 13px', border: '1px solid var(--bad)', borderRadius: 'var(--radius-cell)' }}>
                            {/* ui: keep — --bad 10/600 uppercase: neither the ink nor the weight Label carries */}
                            <span style={{ fontSize: 10, letterSpacing: '.15em', textTransform: 'uppercase', color: 'var(--bad)', fontWeight: 600 }}>Hard blockers</span>
                            {(rpt.hard_blockers || []).map((b, k) => <div key={k} style={{ display: 'flex', gap: 9, fontSize: 12.5, lineHeight: '18px', color: 'var(--text-2)' }}><span style={{ color: 'var(--bad)' }}>!</span><span>{b}</span></div>)}
                          </div>
                        )}
                        {rpt?.ats_tip && (
                          <Card style={{ display: 'flex', gap: 11, padding: '12px 14px', background: 'var(--surface-2)' }}>
                            <Label style={{ flex: '0 0 auto', paddingTop: 2 }}>ATS tip</Label>
                            <span style={{ flex: 1, fontSize: 12.5, lineHeight: '18px', color: 'var(--text-2)' }}>{rpt.ats_tip}</span>
                          </Card>
                        )}
                        {(d.fit_gaps || []).length > 0 && !reqRows.length && <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{(d.fit_gaps || []).map((g, k) => <div key={k} style={{ display: 'flex', gap: 8, fontSize: 12.5, color: 'var(--text-2)' }}><span style={{ flex: '0 0 auto', color: 'var(--bad)', display: 'flex', alignItems: 'center' }}><CrossGlyph /></span><span>{g}</span></div>)}</div>}
                        {!rpt && !(d.fit_gaps || []).length && !(d.fit_strengths || []).length && <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>This report was scored at Light depth — rescore at Full depth for the keyword and requirement breakdown.</span>}
                      </div>
                    </div>
                  )}
                </div>
              )}
              </div>
              </div>

              {/* unscored band — mirrors the report band's placement + height */}
              {!dScored && !running && !anaCollapsed && (
                <div style={{ flex: '0 0 auto', borderBottom: '1px solid var(--line)', background: 'var(--surface-2)', display: 'flex', alignItems: 'center', gap: 9, padding: '8px 30px 8px 4px' }}>
                  <span style={{ flex: '0 0 auto', width: 19 }} />
                  <ScoreRing value={null} size="sm" label="No fit" style={{ marginLeft: -4 }} />
                  <div style={{ flex: 1, minWidth: 0, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-2)' }}>Not scored yet</span>
                    {cannotScore && <span style={{ color: 'var(--muted)' }}>{' · '}{NO_BASES_HINT}</span>}
                    {!cannotScore && <>
                    <span style={{ color: 'var(--muted)' }}>{' '}Score against your résumés for the </span>
                    <span style={{ color: 'var(--accent)' }}>fit breakdown, requirements and keywords</span>
                    </>}
                  </div>
                  {/* nothing scored yet, but a tailor is out: the same trailing item the
                      report band gets, so activity is never invisible */}
                  {dAct.tailoring && (
                    <>
                      <Rule vertical tone="line" />
                      <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 7, color: dActInk }}>
                        <Spinner size={12} color="currentColor" />
                        <span style={{ fontSize: 12.5, fontWeight: 500 }}>{dActText}</span>
                      </div>
                    </>
                  )}
                  <Button variant="ai" size="xs" disabled={cannotScore} title={cannotScore ? NO_BASES_HINT : undefined} onClick={cannotScore ? undefined : () => openRescore(d)}>Score this role</Button>
                </div>
              )}
              {/* the takeover, and ONLY here: no score at all and a scoring run in flight.
                  A job that already has a report keeps it — the run rides on the band. */}
              {!dScored && running && !anaCollapsed && (
                <div style={{ flex: '0 0 auto', borderBottom: '1px solid var(--line)', background: 'var(--accent-soft)', display: 'flex', alignItems: 'center', gap: 9, padding: '8px 30px 8px 4px' }}>
                  <span style={{ flex: '0 0 auto', width: 19 }} />
                  {/* the band's busy ring is the same primitive as the row's, so the two loading states can't drift apart */}
                  <ScoreRing busy size="sm" style={{ marginLeft: -4 }} />
                  <div style={{ flex: 1, minWidth: 0, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-2)' }}>Scoring in progress</span>
                    <span style={{ color: 'var(--muted)' }}>{' '}This continues in the background if you navigate away.</span>
                  </div>
                </div>
              )}

              {/* posting area — always mounted (display toggled, not unmounted) so the
                  iframe isn't reloaded each time the report is opened/closed */}
              <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: reportCovers ? 'none' : 'flex', flexDirection: 'column' }} className="v2-scroll">
                  {/* live / cached posting — full-bleed iframe */}
                  <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    {dCached && !__DEMO__ && (
                      <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 9, padding: '9px 30px', borderBottom: '1px solid var(--line)', background: 'var(--surface-2)' }}>
                        <span style={{ fontSize: 12, color: viewCached ? 'var(--accent)' : 'var(--muted)' }}>{viewCached ? 'Cached snapshot · captured when you applied' : 'Live posting'}</span>
                        <Segmented variant="inset" ariaLabel="Posting view" value={viewCached ? 'cached' : 'live'}
                          onChange={(v) => setViewCached(v === 'cached')} style={{ marginLeft: 'auto' }}
                          options={[{ value: 'live', label: 'Live' }, { value: 'cached', label: 'Cached' }]} />
                      </div>
                    )}
                    {viewCached && dCached ? (
                      /* stored third-party HTML: no allow-same-origin (a script in here must never
                         reach this origin's storage or API) and no allow-scripts — a cleaned
                         snapshot needs neither. srcdoc carries no response CSP, so the sandbox
                         attribute is the whole control (R4-T5-02). */
                      /* the wrapper is the viewport and the clip: the frame inside it grows by
                         1/zoom and scales back down, so the wrapper's box never moves */
                      <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
                        <iframe title="cached" srcDoc={cachedHtml || '<p style="padding:16px;font-family:sans-serif">Loading cached snapshot…</p>'} sandbox="allow-popups allow-forms" referrerPolicy="no-referrer" style={{ position: 'absolute', top: 0, left: 0, border: 'none', background: 'var(--iframe-bg)', ...zoomStyle }} />
                        {zoomFloater && (
                          <ZoomFloater zoom={postZoom} onIn={() => zoomTo(postZoom + 10)} onOut={() => zoomTo(postZoom - 10)}
                            onReset={() => zoomTo(100)} style={{ position: 'absolute', right: 30, top: 14, zIndex: 6 }} />
                        )}
                      </div>
                    ) : frameSrc ? (
                      /* optimistic: always try the live frame; only a confirmed block swaps it out. `key` remounts
                         per job/src so the previous posting is gone at once; the cover fills the gap until onLoad fires. */
                      <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex' }}>
                        {/* live posting: no allow-same-origin. Measured on 10 real postings —
                            every one that embeds at all (both Greenhouse hosts, github.careers,
                            careers.docusign) renders byte-identically without it; the rest are
                            blocked by their own framing headers either way (R4-T5-02). */}
                        {/* same wrapper-clips-the-scaled-frame pattern as the cached branch */}
                        <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
                          <iframe key={`${frameJobId}|${frameSrc}`} title="posting" src={frameSrc}
                            onLoad={() => settleFrame(frameJobId)} onError={() => settleFrame(frameJobId)}
                            sandbox="allow-scripts allow-popups allow-forms allow-same-origin"
                            style={{ position: 'absolute', top: 0, left: 0, border: 'none', background: 'var(--iframe-bg)', ...zoomStyle }} />
                        </div>
                        {zoomFloater && (
                          <ZoomFloater zoom={postZoom} onIn={() => zoomTo(postZoom + 10)} onOut={() => zoomTo(postZoom - 10)}
                            onReset={() => zoomTo(100)} style={{ position: 'absolute', right: 30, top: 14, zIndex: 6 }} />
                        )}
                        {frameLoadId === frameJobId && (
                          <div style={{ position: 'absolute', inset: 0, background: 'var(--bg)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                            <Spinner size={12} />
                            <Helper>{`Loading ${hostOf(frameSrc).replace(/^www\./, '')} …`}</Helper>
                          </div>
                        )}
                      </div>
                    ) : openLink(d) ? (
                      /* frame-blocked — canonical design panel */
                      <div style={{ flex: '1 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '44px 30px', minHeight: 0 }}>
                        <div style={{ maxWidth: '44ch', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 11, textAlign: 'center' }}>
                          {/* ui: keep — dashed 44px warning glyph, not an add-line */}
                          <div style={{ width: 44, height: 44, border: '1px dashed var(--edge)', borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, color: 'var(--muted)' }}>▲</div>
                          <Heading>This page can't be shown here</Heading>
                          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--text-2)' }}>{d.company} does not allow its page to be shown inside another site. {dCached ? 'You applied to this role, so a cached snapshot is available.' : 'Open it in a new tab, or install the Navigator extension, which removes that restriction.'}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3 }}>
                            {/* round 9: `Button href` renders the real anchor this
                                needed, on the primary button's own paint (which is
                                the --accent / --accent-ink pair it drew by hand) */}
                            <Button size="sm" href={openLink(d)} target="_blank" style={{ height: 34 }}>Open in new tab ↗{__DEMO__ ? ' · original may have expired' : ''}</Button>
                            {/* ui: keep — h34 to match the native anchor it sits beside (which stays inline) */}
                            {dCached && <Button variant="secondary" size="sm" hover="v2-act" onClick={() => setViewCached(true)} style={{ height: 34 }}>View cached snapshot</Button>}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)', fontSize: 13 }}>No posting URL captured for this job.</div>
                    )}
                  </div>
                </div>
            </>
          )}
        </section>
      </div>

      {/* create résumé copy modal — method (tailor / copy) + base pick */}
      {picker && (() => {
        const single = picker.jobs.length === 1 ? picker.jobs[0] : null
        const existing = single?.tailored_resume_id
        return (
          // escape={false}: the Feed closes every overlay from one handler that
          // stands down while a ConfirmDialog is up.
          <ModalPanel width={436} title={`${cvMode === 'tailor' ? 'Tailor résumé' : 'Copy résumé'} — ${single ? single.title : `${picker.jobs.length} selected roles`}`} onClose={() => setPicker(null)} escape={false} zIndex={60} style={{ overflow: 'hidden' }}>
              {/* header */}
              <HeaderRow align="stretch" pad="20px 24px 16px" style={{ flexDirection: 'column', gap: 5 }}>
                <Label>{cvMode === 'tailor' ? 'Tailor résumé' : 'Copy résumé with tracked links'}</Label>
                <Heading size={19} className="v2-dialogtitle">{single ? single.title : `${picker.jobs.length} selected roles`}</Heading>
                {single?.company && <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{single.company}</span>}
              </HeaderRow>
              {/* existing-copy banner */}
              {existing && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 24px', background: 'var(--accent-soft)', borderBottom: '1px solid var(--line)', fontSize: 12.5, color: 'var(--text-2)' }}>
                  <span style={{ flex: '0 0 auto', color: 'var(--ai)' }}>✦</span>
                  <span style={{ flex: 1, minWidth: 0 }}>A tailored copy already exists for this job.</span>
                  <Link onClick={() => { setPicker(null); openTailored(single) }} style={{ flex: '0 0 auto' }}>Open it ↗</Link>
                </div>
              )}
              {/* body */}
              <div style={{ padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <Label>Method</Label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {[['tailor', '✦ Tailor with AI', 'Rewrites bullets to match the posting · uses the LLM', undefined], ['copy', <><CopyGlyph />Copy with tracked links</>, 'Exact duplicate with tracked links · instant', 'tracked links — short links that record when a recruiter opens them']].map(([m, label, help, tip]) => {
                      const on = cvMode === m
                      return (
                        <div key={m} onClick={() => pickMethod(m)} title={tip} style={{ flex: 1, padding: '10px 12px', border: `1px solid ${on ? 'var(--accent)' : 'var(--edge)'}`, background: on ? 'var(--accent-soft)' : 'transparent', borderRadius: 'var(--radius-cell)', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, color: on ? 'var(--accent)' : 'var(--text)' }}>{label}</span>
                          <Helper>{help}</Helper>
                        </div>
                      )
                    })}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <Label>Base résumé</Label>
                  {cvBases.length === 0 ? <span style={{ fontSize: 13, color: 'var(--muted)' }}>No base résumés found.</span>
                    : cvBases.map((r) => {
                      const on = cvBase === r.id
                      return (
                        // ui: keep — a selectable choice card with a radio slot; v2-act is the choice-card hover.
                        <div key={r.id} className="v2-act" onClick={() => setCvBase(r.id)} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '9px 11px', border: `1px solid ${on ? 'var(--accent)' : 'var(--edge)'}`, borderRadius: 'var(--radius-cell)', cursor: 'pointer', fontSize: 13.5 }}>
                          {/* ui: keep — radio indicator, not a status dot */}
                          <span style={{ flex: '0 0 auto', width: 15, height: 15, borderRadius: 'var(--radius-control)', border: `1px solid ${on ? 'var(--accent)' : 'var(--edge)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><span style={{ width: 7, height: 7, borderRadius: 'var(--radius-control)', background: on ? 'var(--accent)' : 'transparent' }} /></span>
                          <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
                          {r.id === 'persona' && <Helper style={{ flex: '0 0 auto' }}>from Persona</Helper>}
                        </div>
                      )
                    })}
                </div>
                {cvMode === 'tailor' && <TailorNotes value={cvNotes} onChange={setCvNotes} />}
              </div>
              {/* footer */}
              <FooterRow variant="wide">
                <Helper>{cvMode === 'tailor' ? 'Runs the LLM on the résumé' : 'Instant · no LLM cost'}</Helper>
                <Button variant="secondary" size="sm" onClick={() => setPicker(null)} style={{ marginLeft: 'auto' }}>Cancel</Button>
                <Button variant={cvMode === 'tailor' ? 'ai' : 'primary'} size="sm" onClick={() => runResume(cvMode, picker.jobs, cvBase, cvMode === 'tailor' ? cvNotes : '')} disabled={cvBase == null}>{cvMode === 'tailor' ? 'Tailor résumé' : 'Create copy'}</Button>
              </FooterRow>
          </ModalPanel>
        )
      })()}

      {/* rescore modal — pick résumés + depth */}
      {rescoreJob && (
        // escape={false}: as the picker above — the screen owns Escape.
        <ModalPanel width={436} title={`${rescoreJob.verb} against résumés — ${rescoreJob.title}`} onClose={() => setRescoreJob(null)} escape={false} zIndex={60} style={{ overflow: 'hidden' }}>
            {/* header */}
            <HeaderRow align="stretch" pad="20px 24px 16px" style={{ flexDirection: 'column', gap: 5 }}>
              <Label>{rescoreJob.verb} against résumés</Label>
              <Heading size={19} className="v2-dialogtitle">{rescoreJob.title}</Heading>
              {rescoreJob.company && <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{rescoreJob.company}</span>}
            </HeaderRow>
            {/* body */}
            <div style={{ padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <Label>Résumés</Label>
                  <Helper style={{ marginLeft: 'auto' }}>{rescoreSel.length} selected</Helper>
                </div>
                {rescoreOpts.length === 0 ? <span style={{ fontSize: 13, color: 'var(--muted)' }}>No résumés available.</span>
                  : rescoreOpts.map((o) => {
                    const on = rescoreSel.includes(o.id)
                    return (
                      // ui: keep — a selectable choice card with a tick slot; v2-act is the choice-card hover.
                      <div key={o.id} className="v2-act" onClick={() => setRescoreSel((prev) => prev.includes(o.id) ? prev.filter((x) => x !== o.id) : [...prev, o.id])}
                        style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '9px 11px', border: `1px solid ${on ? 'var(--accent)' : 'var(--edge)'}`, borderRadius: 'var(--radius-cell)', cursor: 'pointer', fontSize: 13.5 }}>
                        <span style={{ flex: '0 0 auto', width: 17, height: 17, borderRadius: 'var(--radius-mini)', border: on ? 'none' : '1px solid var(--edge)', background: on ? 'var(--accent)' : 'transparent', color: 'var(--accent-ink)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10 }}>{on ? '✓' : ''}</span>
                        <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
                        <Helper style={{ flex: '0 0 auto' }}>{o.note}</Helper>
                      </div>
                    )
                  })}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Label>Depth</Label>
                <div style={{ display: 'flex', gap: 8 }}>
                  {[['light', 'Light', 'Scores only'], ['full', 'Full', 'Report + keywords']].map(([v, label, help]) => {
                    const on = rescoreDepth === v
                    return (
                      <div key={v} onClick={() => setRescoreDepth(v)} style={{ flex: 1, padding: '10px 12px', border: `1px solid ${on ? 'var(--accent)' : 'var(--edge)'}`, background: on ? 'var(--accent-soft)' : 'transparent', borderRadius: 'var(--radius-cell)', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
                        <Helper>{help}</Helper>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
            {/* footer */}
            <FooterRow variant="wide">
              <Helper>Runs in the background</Helper>
              <Button variant="secondary" size="sm" onClick={() => setRescoreJob(null)} style={{ marginLeft: 'auto' }}>Cancel</Button>
              <Button variant="ai" size="sm" onClick={runRescore} disabled={!rescoreSel.length} title={rescoreSel.length ? undefined : 'Pick at least one résumé'}>Run scoring</Button>
            </FooterRow>
        </ModalPanel>
      )}

      {confirm && <ConfirmDialog {...confirm} onCancel={() => setConfirm(null)} />}

      {/* toasts (progress + undo) */}
      <ToastStack toasts={toasts} onClose={dismissToast} />
    </div>
  )
}
