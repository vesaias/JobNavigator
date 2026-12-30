import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import { track } from '../telemetry'
import { useToasts, ToastStack } from '../Toast'
import ConfirmDialog from '../ConfirmDialog'
import CopyFrom from '../CopyFrom'
import { useSettled, useWarm, NBSP, DASH } from '../hooks'
import { Button, Card, Check, CopyGlyph, Dot, FlaskGlyph, FooterRow, HeaderRow, Heading, Helper, IconButton, Input, Label, Link, Menu, MenuItem, ModalPanel, PageTitle, Pill, Rule, Segmented, Select, Spinner, TableHead, Tag } from '../ui'
import { BLOCKED_BADGE, MODE_BLOCKS, MODE_TERMS, SOURCE_BLOCKS } from '../sourceBlocks'
import { useApifyBoards, boardLabel, testCost, usd } from '../apifyBoards'
import { MODE_OPTIONS, defaultSources, isExtensionMode, isTestable, modeBadge, needsQuery, needsTerm } from '../searchModes'
import '../theme.css'

// ── helpers ──────────────────────────────────────────────────────────────────
const ago = (iso) => {
  if (!iso) return 'never'
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}
const until = (iso) => {
  if (!iso) return null
  const m = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
  if (m <= 0) return 'due now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}
const short = (u, n = 52) => {
  const s = (u || '').replace(/^https?:\/\//, '')
  return s.length > n ? s.slice(0, n) + '…' : s
}
// FastAPI sends `detail` as a string for HTTPException but as an ARRAY of
// {loc,msg,type} objects for a 422 — stringifying that array gives the user
// "[object Object]", so unpack it here.
const errText = (e, fallback) => {
  const d = e?.response?.data?.detail
  if (typeof d === 'string' && d) return d
  if (Array.isArray(d) && d.length) return d.map((x) => x?.msg || JSON.stringify(x)).join('; ')
  return fallback
}

// Labels, badges, the Mode list and which modes are built in, testable or need a query
// come from src/searchModes.js (the backend's table is backend/scraper/search_modes.py).

// /monitor/active carries every background job; only POST /searches/{id}/run
// tags its run with job_type 'search_run' (routes_searches.py) — filter on that.
const isSearchRun = (r) => r?.job_type === 'search_run'
const isExt = isExtensionMode
// Keyword sources have no account-based "recommended" feed, so a term or a pre-filtered URL is
// what there is to search for. Run/Test are blocked until one is set, rather than launching a
// run that quietly finds nothing.
const configError = (s) => {
  const term = `${s.search_term || ''}`.trim()
  if (needsTerm(s.search_mode) && !term) return 'Add a search term before running'
  if (needsQuery(s.search_mode) && !(term || `${s.direct_url || ''}`.trim())) return 'Add a search term or a URL before running'
  return null
}

// A Test run is invisible to the run monitor: `POST /searches/{id}/test` runs the
// keyword modes inline and the slow ones through a bare asyncio task into a
// module-level dict, so `GET /monitor/active` is empty for the whole preview and
// a reload lost both the spinner and the result while the backend was still
// finishing (R4-T2A-07). Registering the run with `job_monitor` is the better fix
// and belongs on the backend; this is the frontend half — park the run in
// sessionStorage keyed by the search, so a refresh picks it back up. One record:
// only one Test may be in flight at a time.
const TEST_KEY = 'jobnavigator_v2_searchtest'
const TEST_TTL = 10 * 60 * 1000     // matches the poller's own 5-minute ceiling, doubled
const readTestRec = () => {
  try {
    const v = JSON.parse(sessionStorage.getItem(TEST_KEY) || 'null')
    return v && typeof v === 'object' && Date.now() - (v.at || 0) < TEST_TTL ? v : null
  } catch { return null }
}
const writeTestRec = (v) => {
  try { if (v) sessionStorage.setItem(TEST_KEY, JSON.stringify({ ...v, at: Date.now() })); else sessionStorage.removeItem(TEST_KEY) } catch { /* private mode / quota: the run just won't survive a reload */ }
}

// `dots` is a COUNT, not a glyph string — Segmented draws that many accent Dots
// before the label; 0 must draw nothing, not an empty span (that shifts centering).
const DEPTHS = [
  { id: 'off', label: 'Off', dots: 0, hint: 'New results arrive unscored — score them by hand from the feed' },
  { id: 'light', label: 'Light', dots: 1, hint: 'Score only. Low cost.' },
  { id: 'full', label: 'Full', dots: 2, hint: 'Score plus the full report with keywords and requirements' },
]
const SOURCES = [['linkedin', 'LinkedIn'], ['indeed', 'Indeed'], ['zip_recruiter', 'ZipRecruiter'], ['google', 'Google Jobs'], ['direct', 'Direct (Playwright)']]
const COLLECTIONS = [['recommended', 'Recommended'], ['top-applicant', 'Top Applicant']]
// backend/scraper/search_modes.py CREATIVE_BOARDS, same order
const CREATIVE_BOARDS = [['behance', 'Behance'], ['hollylist', 'Hollylist'], ['wanacreate', 'Wana Create'], ['dribbble', 'Dribbble'], ['artstation', 'ArtStation'], ['workwithindies', 'Work With Indies']]
const creativeLabel = (k) => (CREATIVE_BOARDS.find(([id]) => id === k) || [k, k])[1]

// note banners reuse the mode-badge palettes (sm-levels green / sm-jobright teal)
const noteFor = (mode) => {
  if (mode === 'keyword') return ['Listings link to the board (LinkedIn, Indeed, ZipRecruiter, Google), not to the company’s own page. The same job found later by a company scrape or the extension is only recognised as a duplicate when company and title match exactly.', 'sm-keyword']
  if (mode === 'levels_fyi') return ['Set your filters on levels.fyi and paste the URL here. The URL contains location, job family, salary and date filters.', 'sm-levels']
  if (mode === 'jobright') return ['Recommendations from your Jobright.ai account. Enter a search term to search instead. Credentials are in Settings › Accounts.', 'sm-jobright']
  if (mode === 'apify') return ['Runs Apify actors with the API key from Settings › Apify. Apify bills your account for each result: Results wanted (at most 200) caps every board on every run, each run carries a spend cap and stops after 15 minutes, and Test fetches 20 jobs per board at most. A new Apify search starts paused: check the boards, then press Paused to resume it.', 'sm-apify']
  if (mode === 'caribbeanjobs') return ['Set the filters on caribbeanjobs.com and paste the search URL, or enter a term. The description of each result is read from its own page; Test reads at most 20 of those pages. A salary in a local currency is kept as text in the description, not as a number.', 'sm-caribbeanjobs']
  if (mode === 'trulyremote') return ['Reads TrulyRemoteWork.com’s full corpus of worldwide-remote roles. Every listing is remote with no location restriction, so you narrow it with the title and company filters below. Each new job’s description is read from its own page; Test reads at most 20 of those pages.', 'sm-trulyremote']
  if (mode === 'creative') return ['Reads the job APIs and feeds of Behance, Hollylist, Wana Create, Dribbble, ArtStation and Work With Indies directly: no login and no Apify key. Remote applies on every board: where a board cannot filter it, the jobs that the posting calls on-site or hybrid are dropped. Location (a city name) applies on Hollylist, Wana Create, Dribbble, ArtStation and Work With Indies (remote jobs stay); Behance ignores it. On Remote searches, Country drops the Behance jobs that are not open to that country. Hollylist members-only offers are skipped, and a salary is stored as a number only in US dollars per year. Test reads at most 20 job pages.', 'sm-creative']
  if (mode === 'thejobsapi') return ['Searches titles in a free daily feed of 500 US jobs. No key or login needed. Only the title query goes to The Jobs API. Set Hours old to 0 to include older postings.', 'sm-thejobsapi']
  if (mode === 'himalayas') return ['Reads the public API of himalayas.app: no login and no key. Every job is remote, so there is no Remote or Location. Country keeps the jobs open to that country, worldwide jobs included. A salary is stored as a number only in US dollars per year.', 'sm-himalayas']
  if (mode === 'eluta') return ['Reads Canadian jobs from employer career sites through the RSS search of eluta.ca: no login and no key. Location is a city with a 50 km radius; empty means all of Canada. Eluta has no remote filter. It allows 10 RSS checks a day from one address, so give each search a run interval of 1440 minutes. One run reads one feed page and at most 6 job pages; the other new jobs wait for the next run.', 'sm-eluta']
  if (mode === 'remote_rocketship') return ['Set the filters on Remote Rocketship (job title, location, minimum salary, remote / hybrid / on-site, visa, industries to exclude, hide ghost jobs) and paste the link of the results page. Every job links to the employer’s own posting (Workday, Greenhouse, Ashby, ...), and its text is read from there: at most 150 new jobs a run, the rest on the next run. The site has no date filter: keep its newest-first order and set Hours old, and the listing stops at the first page older than that.', 'sm-rocketship']
  if (mode === 'hiring_cafe') return ['Set the filters on hiring.cafe (search, places, date posted, seniority, pay) and paste the link of the results page. Every job links to the employer’s own posting (Workday, Greenhouse, Ashby, ...), and its text is read: at most 150 new jobs a run, the rest on the next run. For several titles use hiring.cafe’s Job title box with quotes and OR ("product manager" OR "program manager"); the main search box takes | instead and matches loosely. Use one of hiring.cafe’s own Date posted choices; Hours old filters again on the posting date.', 'sm-hiringcafe']
  if (mode === 'extension') return ['Jobs come from the “Save to Job Feed” button on any website. The filters and auto-score depth below apply to each job as it is saved.', 'sm-levels']
  if (mode === 'linkedin_extension') return ['Jobs are captured while you browse linkedin.com/jobs/collections pages. The filters below are applied on import.', 'sm-levels']
  return null
}

// share of the search's jobs (last 90 days) with a direct link to the employer; said from five jobs on
const directRate = (s) => {
  const r = s.direct_rate
  return r && r.total >= 5 ? ` · ${Math.round((100 * r.direct) / r.total)}% direct links` : ''
}

// one-line summary of what this search does; `boards` names the Apify boards
const summaryOf = (s, boards = []) => {
  const last = s.last_run_at ? ` · last run ${ago(s.last_run_at)}` : ''
  const m = s.search_mode
  if (m === 'linkedin_extension') return 'Passive capture on linkedin.com/jobs/collections/* · title filters apply on import'
  if (m === 'extension') return 'Manual “Save to Job Feed” button on any website'
  if (m === 'keyword') {
    const bits = []
    if (s.search_term) bits.push(`“${s.search_term}”`)
    if (s.location) bits.push(s.location)
    if ((s.sources || []).length) bits.push((s.sources || []).join(', '))
    return bits.join(' · ') + last
  }
  if (m === 'levels_fyi') return `${s.direct_url ? short(s.direct_url) : 'No levels.fyi URL yet'} · ${s.max_pages || 50} pages${last}`
  if (m === 'linkedin_personal') return `Collections: ${((s.sources || []).length ? s.sources : ['recommended', 'top-applicant']).join(', ')} · credentials in Settings${last}`
  if (m === 'jobright') {
    const bits = [s.search_term ? `“${s.search_term}”` : 'AI recommendations', `max ${s.results_wanted || 100}`]
    if (s.require_salary) bits.push('require salary')
    return bits.join(' · ') + last
  }
  if (m === 'freehire') {
    const bits = []
    if (s.search_term) bits.push(`“${s.search_term}”`)
    if (s.direct_url) bits.push(short(s.direct_url))
    return (bits.join(' · ') || 'freehire.me') + last
  }
  if (m === 'apify') {
    const bits = [`“${s.search_term || ''}”`]
    if (s.location) bits.push(s.location)
    bits.push((s.sources || []).map((k) => boardLabel(boards, k)).join(', ') || 'no board')
    return bits.join(' · ') + last
  }
  if (m === 'caribbeanjobs') {
    const bits = []
    if (s.search_term) bits.push(`“${s.search_term}”`)
    if (s.direct_url) bits.push(short(s.direct_url))
    return (bits.join(' · ') || 'caribbeanjobs.com') + last
  }
  if (m === 'trulyremote') return `Worldwide remote · max ${s.results_wanted || 100} new${last}`
  if (m === 'creative') {
    const bits = [`“${s.search_term || ''}”`]
    if (s.location) bits.push(s.location)
    bits.push((s.sources || []).map(creativeLabel).join(', ') || 'no board')
    return bits.join(' · ') + last
  }
  if (m === 'thejobsapi') return `“${s.search_term || ''}” · US${last}`
  if (m === 'himalayas') return `“${s.search_term || ''}” · Remote${s.country ? ` · ${s.country}` : ''}${last}`
  if (m === 'eluta') return `“${s.search_term || ''}” · ${s.location || 'Canada'}${last}`
  if (m === 'remote_rocketship') return `${s.direct_url ? 'Remote Rocketship search' : 'No Remote Rocketship link yet'} · max ${s.results_wanted || 50}${s.hours_old ? ` · ${s.hours_old} h` : ''}${s.require_salary ? ' · require salary' : ''}${last}`
  if (m === 'hiring_cafe') return `${s.direct_url ? 'hiring.cafe search' : 'No hiring.cafe link yet'} · max ${s.results_wanted || 50}${s.require_salary ? ' · require salary' : ''}${last}`
  return `${short(s.direct_url) || 'no URL'}${last}`
}

// Matches backend/countries.py DEFAULT_COUNTRY — jobspy's own alias for the US.
const DEFAULT_COUNTRY = 'usa'

const draftOf = (s) => ({
  name: s.name || '', search_mode: s.search_mode || 'keyword',
  search_term: s.search_term || '', direct_url: s.direct_url || '',
  location: s.location || '', country: s.country || DEFAULT_COUNTRY,
  is_remote: s.is_remote === true ? 'true' : s.is_remote === false ? 'false' : '',
  job_type: s.job_type || 'fulltime', hours_old: s.hours_old ?? 24, results_wanted: s.results_wanted ?? 50,
  max_pages: s.max_pages ?? 50, min_fit_score: s.min_fit_score ?? 0, require_salary: !!s.require_salary,
  sources: [...(s.sources || [])],
  title_include_keywords: (s.title_include_keywords || []).join(', '),
  title_exclude_keywords: (s.title_exclude_keywords || []).join(', '),
  company_filter: (s.company_filter || []).join(', '),
  company_exclude: (s.company_exclude || []).join(', '),
  exclude_active_companies: !!s.exclude_active_companies,
  auto_scoring_depth: s.auto_scoring_depth || 'off',
  run_interval_minutes: s.run_interval_minutes ?? 0,
})
// New search opens on Light, matching the Add-company modal — keeps the one
// control that spends money per scraped job consistent across creation flows.
const NEW_DRAFT = draftOf({ sources: defaultSources('keyword'), title_exclude_keywords: ['intern', 'junior', 'associate'], auto_scoring_depth: 'light' })

// Numeric bounds live in one place so an input's min/max and the payload clamp
// can't drift apart.
const BOUNDS = {
  hours_old: [0, 720],
  results_wanted: [1, 500],
  results_wanted_jobright: [20, 500],
  results_wanted_apify: [1, 200],   // backend/scraper/sources/apify.py MAX_RESULTS (per board)
  max_pages: [1, 50],
  min_fit_score: [0, 100],
  run_interval_minutes: [0, 10080],
}

const toPayload = (d) => {
  const list = (v) => (v || '').split(',').map((x) => x.trim()).filter(Boolean)
  // `parseInt(x) || fallback` turned an explicit 0 into 24 / 50 — a cleared field
  // goes out as null instead; the backend falls back to the column default.
  const num = (v) => { const n = parseInt(v, 10); return Number.isNaN(n) ? null : n }
  // Clamp to the bounds the inputs declare — a label like "20–500" enforces
  // nothing on its own; a cleared field still goes out as null.
  const clamp = (v, key) => { const n = num(v); if (n == null) return null; const [lo, hi] = BOUNDS[key]; return Math.min(hi, Math.max(lo, n)) }
  const rwKey = d.search_mode === 'jobright' ? 'results_wanted_jobright' : d.search_mode === 'apify' ? 'results_wanted_apify' : 'results_wanted'
  const p = {
    name: d.name, search_mode: d.search_mode,
    search_term: d.search_term || null, direct_url: d.direct_url || null,
    is_remote: d.is_remote === 'true' ? true : d.is_remote === 'false' ? false : null,
    job_type: d.job_type, hours_old: clamp(d.hours_old, 'hours_old'),
    results_wanted: clamp(d.results_wanted, rwKey),
    max_pages: clamp(d.max_pages, 'max_pages') ?? 50, min_fit_score: clamp(d.min_fit_score, 'min_fit_score') ?? 0,
    require_salary: !!d.require_salary, sources: d.sources,
    title_include_keywords: list(d.title_include_keywords),
    title_exclude_keywords: list(d.title_exclude_keywords),
    company_filter: list(d.company_filter), company_exclude: list(d.company_exclude),
    exclude_active_companies: !!d.exclude_active_companies,
    auto_scoring_depth: d.auto_scoring_depth,
    run_interval_minutes: clamp(d.run_interval_minutes, 'run_interval_minutes') ?? 0,
  }
  // location and country are keyword- and Apify-search fields only — sending them
  // for levels_fyi / jobright / freehire / extension searches means nothing.
  if (d.search_mode === 'keyword' || d.search_mode === 'apify') {
    p.location = d.location || ''
    p.country = d.country || DEFAULT_COUNTRY
  }
  // Creative boards and Eluta take a city name; Himalayas and Behance read Country.
  if (d.search_mode === 'creative' || d.search_mode === 'himalayas' || d.search_mode === 'eluta') {
    p.location = d.location || ''
    p.country = d.country || DEFAULT_COUNTRY
  }
  return p
}

// The country list belongs to the jobspy library, so the backend serves it and
// this screen keeps no copy. It never changes while the page is open — one fetch
// per page load, shared by the new-search form and every edit form.
let countryCache = null

function useCountries() {
  const [list, setList] = useState(countryCache || [])
  useEffect(() => {
    if (countryCache) return
    api.get('/searches/countries')
      .then(({ data }) => { countryCache = (data || []).map((c) => [c.value, c.label]); setList(countryCache) })
      .catch(() => { /* silent — the Select shows its placeholder and the stored value stays untouched */ })
  }, [])
  return list
}

// ── small pieces ─────────────────────────────────────────────────────────────
function Cell({ label, value, onChange, mono, placeholder, span, sub, disabled, options, type, min, max }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, gridColumn: span ? `span ${span}` : undefined, minWidth: 0 }}>
      <Label>{label}</Label>
      {options
        ? <Select value={value} options={options} onPick={onChange} disabled={disabled} mono={mono}
            ariaLabel={label} style={{ flex: '0 0 auto', width: '100%' }} />
        : <Input type={type || 'text'} value={value} disabled={disabled} placeholder={placeholder} min={min} max={max}
            mono={mono} ariaLabel={label} onChange={onChange} />}
      {sub && <Helper size="xs" style={{ textWrap: 'pretty' }}>{sub}</Helper>}
    </div>
  )
}
const Chip = ({ on, label, badge, onClick }) => (
  <Pill size="sm" on={on} onClick={onClick}>
    <span>{on ? '✓' : '○'}</span>{label}
    {badge && <Tag tone="warn">{badge}</Tag>}
  </Pill>
)
// The two call sites live inside the edit form, whose own wrapper already calls
// stopPropagation on the clickable card behind it, so the cells need none.
const DepthPills = ({ value, onPick }) => (
  <Segmented size="sm" ariaLabel="Auto-scoring depth" value={value} onChange={onPick}
    options={DEPTHS.map((d) => ({ value: d.id, label: d.label, hint: d.hint, dots: d.dots }))}
    style={{ height: 31 }} />
)

// ── the shared config form (new + edit) ──────────────────────────────────────
function ConfigForm({ d, set }) {
  const m = d.search_mode
  const ext = isExt(m)
  const countries = useCountries()
  const apifyBoards = useApifyBoards()
  // The board list can land after the user picks the Apify mode: a board-less Apify draft gets the default then.
  // Keyed on the list only, so a board the user unticks later stays unticked.
  useEffect(() => {
    if (m === 'apify' && apifyBoards.length && !d.sources.length) set({ sources: [apifyBoards[0].value] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apifyBoards])
  const toggleSrc = (id) => set({ sources: d.sources.includes(id) ? d.sources.filter((x) => x !== id) : [...d.sources, id] })
  const note = noteFor(m)

  const fields = []
  fields.push(<Cell key="name" label="Name" value={d.name} onChange={(v) => set({ name: v })} placeholder="e.g. TPM roles — Tier 1" />)
  if (ext) {
    fields.push(<Cell key="mode" label="Mode" span={2} disabled
      value={m === 'extension' ? 'Extension (manual Save-to-Feed)' : 'LinkedIn Extension (passive capture)'} onChange={() => {}} />)
  } else {
    fields.push(<Cell key="mode" label="Mode" value={m} options={MODE_OPTIONS} onChange={(v) => {
      const patch = { search_mode: v }
      patch.sources = v === 'apify' ? apifyBoards.slice(0, 1).map((b) => b.value) : defaultSources(v)
      set(patch)
    }} />)
  }
  if (m === 'keyword') {
    fields.push(
      <Cell key="term" label="Search term" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. technical program manager" />,
      <Cell key="loc" label="Location" value={d.location} onChange={(v) => set({ location: v })} placeholder="e.g. Toronto"
        sub="A city or a region. Country adds the country. For remote work set Remote and leave this empty." />,
      <Cell key="ctry" label="Country" value={d.country} options={countries} onChange={(v) => set({ country: v })}
        sub="The only country source. Every board receives it." />,
      <Cell key="rem" label="Remote" value={d.is_remote} options={[['', 'Any'], ['true', 'Remote only'], ['false', 'On-site only']]} onChange={(v) => set({ is_remote: v })}
        sub="Indeed, Glassdoor and Google apply it. LinkedIn ignores it without login, so LinkedIn rows can be on-site." />,
      <Cell key="jt" label="Job type" value={d.job_type} options={[['fulltime', 'Full-time'], ['parttime', 'Part-time'], ['contract', 'Contract']]} onChange={(v) => set({ job_type: v })} />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })} />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'levels_fyi') {
    fields.push(
      <Cell key="mp" label="Max pages · 1–50" mono type="number" min={BOUNDS.max_pages[0]} max={BOUNDS.max_pages[1]} value={d.max_pages} onChange={(v) => set({ max_pages: v })} />,
      <Cell key="url" label="Levels.fyi URL · filters applied" mono span={3} value={d.direct_url} onChange={(v) => set({ direct_url: v })}
        placeholder="https://www.levels.fyi/jobs/location/united-states?jobFamilySlugs=software-engineer" />,
    )
  } else if (m === 'jobright') {
    fields.push(
      <Cell key="term" label="Search term · optional" value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="Leave empty for AI recommendations" />,
      <Cell key="rw" label="Results wanted · 20–500" mono type="number" min={BOUNDS.results_wanted_jobright[0]} max={BOUNDS.results_wanted_jobright[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
      <Cell key="ms" label="Min score · 0–100" mono type="number" min={BOUNDS.min_fit_score[0]} max={BOUNDS.min_fit_score[1]} value={d.min_fit_score} onChange={(v) => set({ min_fit_score: v })} placeholder="0 = no filter" />,
    )
  } else if (m === 'freehire') {
    fields.push(
      <Cell key="term" label="Search term · required without a URL" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. golang backend"
        sub="Added to the URL filters. Must appear in the posting text." />,
      <Cell key="url" label="freehire.me URL · required without a term" mono span={2} value={d.direct_url} onChange={(v) => set({ direct_url: v })}
        placeholder="https://freehire.me/?role=backend&seniority=senior&countries=us"
        sub="Role, seniority, countries and posting age are taken from the URL as is" />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'apify') {
    fields.push(
      <Cell key="term" label="Search term · required" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. technical program manager" />,
      <Cell key="loc" label="Location" value={d.location} onChange={(v) => set({ location: v })} placeholder="e.g. Austin"
        sub="A city or a region. Empty = the whole country." />,
      <Cell key="ctry" label="Country" value={d.country} options={countries} onChange={(v) => set({ country: v })} />,
      <Cell key="rem" label="Remote" value={d.is_remote} options={[['', 'Any'], ['true', 'Remote only']]} onChange={(v) => set({ is_remote: v })}
        sub="LinkedIn ignores it without login. On LinkedIn, Remote only drops the postings that say hybrid or on-site." />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })}
        sub="Rounded up to the steps of each board (see Boards)" />,
      <Cell key="rw" label="Results wanted · 1–200 per board" mono type="number" min={BOUNDS.results_wanted_apify[0]} max={BOUNDS.results_wanted_apify[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'caribbeanjobs') {
    fields.push(
      <Cell key="term" label="Search term · required without a URL" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. software engineer, developer"
        sub="Comma-separated alternatives are searched separately and merged. The board ANDs bare words, so keep each term short." />,
      <Cell key="url" label="caribbeanjobs.com URL · required without a term" mono span={2} value={d.direct_url} onChange={(v) => set({ direct_url: v })}
        placeholder="https://www.caribbeanjobs.com/ShowResults.aspx?Keywords=engineer&Location=123"
        sub="Keywords, Location, Category and job type are taken from the URL as is" />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'creative') {
    fields.push(
      <Cell key="term" label="Search term · required" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. illustrator" />,
      <Cell key="loc" label="Location" value={d.location} onChange={(v) => set({ location: v })} placeholder="e.g. Vancouver"
        sub="One city name. Behance ignores it." />,
      <Cell key="ctry" label="Country" value={d.country} options={countries} onChange={(v) => set({ country: v })}
        sub="Behance on Remote searches: jobs open to this country, worldwide jobs included." />,
      <Cell key="rem" label="Remote" value={d.is_remote} options={[['', 'Any'], ['true', 'Remote only']]} onChange={(v) => set({ is_remote: v })} />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })}
        sub="0 = no age limit. Behance freelance briefs carry no date." />,
      <Cell key="rw" label="Results wanted · 1–500 per board" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'himalayas' || m === 'thejobsapi') {
    fields.push(
      <Cell key="term" label="Search term · required" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. designer" />,
      m === 'himalayas' && <Cell key="ctry" label="Country" value={d.country} options={countries} onChange={(v) => set({ country: v })}
        sub="Jobs open to this country, worldwide jobs included." />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })} sub="0 = no age limit" />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })} />,
    )
  } else if (m === 'eluta') {
    fields.push(
      <Cell key="term" label="Search term · required" mono value={d.search_term} onChange={(v) => set({ search_term: v })} placeholder="e.g. designer" />,
      <Cell key="loc" label="Location" value={d.location} onChange={(v) => set({ location: v })} placeholder="e.g. Vancouver"
        sub="A city, 50 km around it. Empty = all of Canada." />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })} sub="0 = no age limit" />,
    )
  } else if (m === 'remote_rocketship') {
    fields.push(
      <Cell key="url" label="Remote Rocketship link · required" mono span={3} value={d.direct_url} onChange={(v) => set({ direct_url: v })}
        placeholder="https://www.remoterocketship.com/remote-jobs/?jobTitle=..." sub="The link of the results page, with the filters set on Remote Rocketship" />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })} sub="The site has no date filter; 0 = no age limit" />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })}
        sub="20 results a page" />,
    )
  } else if (m === 'hiring_cafe') {
    fields.push(
      <Cell key="url" label="hiring.cafe link · required" mono span={3} value={d.direct_url} onChange={(v) => set({ direct_url: v })}
        placeholder="https://hiring.cafe/?searchState=..." sub="The link of the results page, with the filters set on hiring.cafe" />,
      <Cell key="ho" label="Hours old · 0–720" mono type="number" min={BOUNDS.hours_old[0]} max={BOUNDS.hours_old[1]} value={d.hours_old} onChange={(v) => set({ hours_old: v })} sub="0 = no age limit" />,
      <Cell key="rw" label="Results wanted · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })}
        sub="40 results a page" />,
    )
  } else if (m === 'trulyremote') {
    // The whole board is read on every run; this caps the new jobs whose pages one run opens.
    fields.push(
      <Cell key="rw" label="New jobs per run · 1–500" mono type="number" min={BOUNDS.results_wanted[0]} max={BOUNDS.results_wanted[1]} value={d.results_wanted} onChange={(v) => set({ results_wanted: v })}
        sub="The whole board is read; this caps how many new jobs’ pages one run opens" />,
    )
  }

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: 10 }}>{fields}</div>

      {note && (
        <div className={note[1]} style={{ padding: '9px 12px', borderRadius: 'var(--radius-cell)', fontSize: 11.5, lineHeight: '17px', textWrap: 'pretty' }}>{note[0]}</div>
      )}
      {/* Visible text, like the keyword boards' blocked note: the site's block and its terms. */}
      {(MODE_BLOCKS[m] || MODE_TERMS[m]) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {MODE_BLOCKS[m] && <Helper>{BLOCKED_BADGE}: {MODE_BLOCKS[m]}</Helper>}
          {MODE_TERMS[m] && <Helper style={{ color: 'var(--warn)' }}>{MODE_TERMS[m]}</Helper>}
        </div>
      )}

      {m === 'keyword' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <Label style={{ marginRight: 3 }}>Sources</Label>
          {SOURCES.map(([id, label]) => <Chip key={id} on={d.sources.includes(id)} label={label} badge={SOURCE_BLOCKS[id] && BLOCKED_BADGE} onClick={() => toggleSrc(id)} />)}
          {/* Visible text, not a hover title, so keyboard and screen-reader users get the reason too. */}
          <Helper style={{ flexBasis: '100%' }}>{BLOCKED_BADGE}: {Object.values(SOURCE_BLOCKS).join(' ')}</Helper>
        </div>
      )}
      {m === 'apify' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <Label style={{ marginRight: 3 }}>Boards</Label>
          {apifyBoards.map((b) => <Chip key={b.value} on={d.sources.includes(b.value)} label={b.label} onClick={() => toggleSrc(b.value)} />)}
          <Helper>Each board is a separate Apify run</Helper>
          {apifyBoards.filter((b) => d.sources.includes(b.value)).map((b) => <Helper key={b.value} size="xs" style={{ flexBasis: '100%' }}>{b.label}: {b.hint}</Helper>)}
        </div>
      )}
      {m === 'creative' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <Label style={{ marginRight: 3 }}>Boards</Label>
          {CREATIVE_BOARDS.map(([id, label]) => <Chip key={id} on={d.sources.includes(id)} label={label} onClick={() => toggleSrc(id)} />)}
          <Helper>Free; Apify has paid Behance and Hollylist boards as a fallback</Helper>
        </div>
      )}
      {m === 'linkedin_personal' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <Label style={{ marginRight: 3 }}>Collections</Label>
          {COLLECTIONS.map(([id, label]) => <Chip key={id} on={d.sources.includes(id)} label={label} onClick={() => toggleSrc(id)} />)}
          <Helper>Credentials are in Settings › Accounts</Helper>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <Cell label="Title include · comma-separated" mono value={d.title_include_keywords} onChange={(v) => set({ title_include_keywords: v })} placeholder="e.g. backend, platform" />
        <Cell label="Title exclude" mono value={d.title_exclude_keywords} onChange={(v) => set({ title_exclude_keywords: v })} placeholder="intern, junior, associate" />
        <Cell label="Company include · exact" value={d.company_filter} onChange={(v) => set({ company_filter: v })} placeholder="Any" />
        <Cell label="Company exclude · exact" value={d.company_exclude} onChange={(v) => set({ company_exclude: v })} placeholder="e.g. Walmart, CommScope" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: 10 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Label>Auto-scoring</Label>
          <DepthPills value={d.auto_scoring_depth} onPick={(v) => set({ auto_scoring_depth: v })} />
          <Helper size="xs">How deeply new results are scored as they arrive</Helper>
        </div>
        {!ext ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <Label>Run interval · min</Label>
            <Input type="number" min={BOUNDS.run_interval_minutes[0]} max={BOUNDS.run_interval_minutes[1]} mono
              value={d.run_interval_minutes} onChange={(v) => set({ run_interval_minutes: v })}
              ariaLabel="Run interval in minutes" style={{ width: 110 }} />
            <Helper size="xs">0 follows the global schedule from Settings</Helper>
          </div>
        ) : <div />}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Label>Import rules</Label>
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6, minHeight: 31 }}>
            <Check checked={d.exclude_active_companies} label="Skip my active companies"
              title="Leaves out jobs from companies you scrape (active in Companies, aliases included): their own careers page already brings those in"
              onChange={(v) => set({ exclude_active_companies: v })} />
            {m === 'jobright' && <Check checked={d.require_salary} label="Require salary" title="Drop results without a listed salary"
              onChange={(v) => set({ require_salary: v })} />}
          </div>
        </div>
      </div>
    </>
  )
}

// ── main screen ──────────────────────────────────────────────────────────────
export default function Searches() {
  const navigate = useNavigate()
  const apifyBoards = useApifyBoards()
  const [searches, setSearches] = useState([])
  const [downMap, setDownMap] = useState({})
  const [running, setRunning] = useState({})
  const [editing, setEditing] = useState(null)
  const [menuFor, setMenuFor] = useState(null)
  const [draft, setDraft] = useState(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newDraft, setNewDraft] = useState(NEW_DRAFT)
  const [nextRun, setNextRun] = useState(null)
  const [test, setTest] = useState(null)       // {name, data} | {name, error}
  const [testingId, setTestingId] = useState(null)
  const [confirm, setConfirm] = useState(null)   // the shared destructive-confirm dialog
  const [busy, setBusy] = useState(null)      // 'new' | search id while a POST/PATCH is in flight
  const [testTab, setTestTab] = useState('all')
  const [reload, setReload] = useState(0)   // "Try again" re-arms the settle below
  const [loadErr, setLoadErr] = useState(null)
  const { toasts, push: pushToast, dismiss: dismissToast } = useToasts()
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/searches')
      setSearches(data); setLoadErr(null)
    } catch (e) {
      console.error(e); setLoadErr(errText(e, 'Could not load your searches'))
      pushToast({ kind: 'error', msg: errText(e, 'Could not load your searches') })
    }
  }, [pushToast])
  // Health + the schedule are re-read after every mutation and whenever a run
  // finishes, not only on mount; failures stay silent and keep the last value.
  const loadAux = useCallback(() => Promise.all([
    api.get('/health/entities').then(({ data }) => { const m = {}; (data.searches || []).forEach((s) => { m[s.id] = s.reason }); setDownMap(m) }).catch(() => { /* silent — a failure leaves the last verdict in place */ }),
    api.get('/scheduler/jobs').then(({ data }) => {
      const j = (data || []).find((x) => x.id === 'scrape_all')
      if (j?.next_run) setNextRun(j.next_run)
    }).catch(() => { /* silent — the “next run” hint keeps its last value */ }),
  ]), [])
  // Cards, health verdicts, next-sweep time and the running set settle together —
  // otherwise cards render before verdicts, growing amber edges a beat later.
  const { ready } = useSettled([
    () => load(),
    () => loadAux(),
    () => api.get('/monitor/active').then(({ data }) => { const m = {}; (data || []).filter(isSearchRun).forEach((r) => { if (r.scope_key) m[r.scope_key] = r.waiting ? 'waiting' : true }); setRunning(m) }).catch(() => { /* silent: poller — the interval below retries */ }),
  ], reload)

  // One interval for the life of the screen — state and callbacks are read via
  // refs so a fresh `running`/`load` value each tick doesn't tear it down.
  const runningRef = useRef(running)
  const cbRef = useRef({ load, loadAux })
  useEffect(() => { runningRef.current = running }, [running])
  useEffect(() => { cbRef.current = { load, loadAux } }, [load, loadAux])
  useEffect(() => {
    const h = setInterval(async () => {
      if (!Object.keys(runningRef.current).length) return
      try {
        const { data } = await api.get('/monitor/active')
        if (!mounted.current) return
        const m = {}; (data || []).filter(isSearchRun).forEach((r) => { if (r.scope_key) m[r.scope_key] = r.waiting ? 'waiting' : true })
        setRunning((prev) => {
          const pk = Object.keys(prev)
          if (pk.some((k) => !m[k])) { cbRef.current.load(); cbRef.current.loadAux() }
          // keep the same object when nothing changed - otherwise every tick
          // re-rendered the whole list for nothing
          return (pk.length === Object.keys(m).length && pk.every((k) => m[k] === prev[k])) ? prev : m
        })
      } catch { /* retry */ }
    }, 3000)
    return () => clearInterval(h)
  }, [])

  // Relative times ("last run 3d ago", the countdown) are computed at render, so
  // without this tick they'd freeze until some other state changed.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const h = setInterval(() => setTick((t) => t + 1), 60000)
    return () => clearInterval(h)
  }, [])

  useEffect(() => {
    const onDoc = () => setMenuFor(null)
    // Test modal is the top layer — Escape closes it alone; otherwise Escape closes
    // whichever editor is open, resetting the New-search draft like Cancel does.
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      setMenuFor(null)
      if (test) { setTest(null); writeTestRec(null); return }   // dismissed on purpose — don't restore it on the next load
      if (editing) setEditing(null)
      if (newOpen) { setNewOpen(false); setNewDraft(NEW_DRAFT) }
    }
    document.addEventListener('click', onDoc); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey) }
  }, [test, editing, newOpen])

  const nActive = searches.filter((s) => s.active).length
  // A hard-failed source is the most specific verdict, so it outranks the generic
  // ones below — otherwise "9 seen, +0 new" reads like a quiet day.
  const sourceWarnOf = (s) => {
    const errs = s.last_source_errors || []
    if (!errs.length) return null
    return `${errs.map((e) => `${e.label || e.source} failed (${e.error})`).join(' · ')} on the last run`
  }
  // a failed source wins; then an error; then health's 3-run verdict; then a
  // single clean-but-empty run
  const warnTextOf = (s) => sourceWarnOf(s) || s.last_error || downMap[s.id]
    || (s.last_run_warning ? 'Last run finished cleanly but returned no jobs' : null)
  // A paused search or an acknowledged warning is muted on the card ("paused"),
  // not driving the ▲/amber/header/rail — the backend re-raises it once a newer run fails.
  const warnMuted = (s) => !s.active || !!s.warning_acknowledged
  const warnOf = (s) => { const t = warnTextOf(s); return t && !warnMuted(s) ? t : null }
  const mutedWarnOf = (s) => {
    const t = warnTextOf(s)
    if (!t || !warnMuted(s)) return null
    return `${t} · ${s.active ? `acknowledged ${ago(s.warning_acknowledged_at)}` : 'paused'}`
  }
  // Header count uses health's verdict alone — same source as the rail's “N need
  // attention”; the row ▲ and drawer banner keep the broader warnOf() predicate.
  const nWarn = searches.filter((s) => s.active && downMap[s.id]).length
  // Warm start: counts and next-sweep time match the pre-refresh frame (the
  // countdown recomputes from the cached timestamp), then reconcile on settle.
  // `!loadErr`: a settled-but-failed load carries zeroes, and neither the cache
  // nor the subtitle may claim them (R4-T2A-08 / R4-T2B-03).
  const { warm: sub, style: subStyle } = useWarm('searches', ready
    ? { n: searches.length, active: nActive, warn: nWarn, next: nextRun }
    : null, ready, !loadErr)
  const countLine = useMemo(() => {
    if (!sub) return loadErr ? DASH : NBSP
    const nxt = until(sub.next)
    return [
      `${sub.n} config${sub.n === 1 ? '' : 's'}`,
      `${sub.active} active`,
      ...(sub.warn ? [`${sub.warn} need attention`] : []),
      ...(nxt ? [nxt === 'due now' ? 'next scheduled run due now' : `next scheduled run in ${nxt}`] : []),
    ].join(' · ')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sub && sub.n, sub && sub.active, sub && sub.warn, sub && sub.next, tick, loadErr])

  const openEdit = (s) => { setMenuFor(null); if (editing === s.id) { setEditing(null); return } setEditing(s.id); setDraft(draftOf(s)) }
  const fail = (e, fallback) => { console.error(e); pushToast({ kind: 'error', msg: errText(e, fallback) }) }
  // The shell re-reads its rail badges on this event — every mutation that
  // changes how many searches exist fires it.
  const bumpCounts = () => window.dispatchEvent(new CustomEvent('jn:counts-changed'))
  // The backend starts a new (or newly switched) Apify search paused, since every run bills
  // the Apify account; say so, or the card's "Paused" would look like a glitch.
  const notePaused = (row, verb) => {
    if (row?.search_mode === 'apify' && row.active === false) pushToast({ kind: 'success', msg: `“${row.name}” ${verb} paused. Apify bills every run, so resume it once the boards and Results wanted look right` })
  }
  const save = async (s) => {
    if (busy) return
    setBusy(s.id)
    try {
      const { data } = await api.patch(`/searches/${s.id}`, toPayload(draft)); setEditing(null); load(); loadAux()
      if (s.search_mode !== 'apify' && data?.search_mode === 'apify' && s.active) { bumpCounts(); notePaused(data, 'is') }
    } catch (e) { fail(e, 'Could not save this search') }
    finally { if (mounted.current) setBusy(null) }
  }
  const create = async () => {
    if (busy) return
    if (!newDraft.name.trim()) { pushToast({ kind: 'error', msg: 'Name is required' }); return }
    setBusy('new')
    try { const { data } = await api.post('/searches', toPayload(newDraft)); track('search_created', { mode: newDraft.search_mode }); setNewOpen(false); setNewDraft(NEW_DRAFT); load(); loadAux(); bumpCounts(); notePaused(data, 'created') }
    catch (e) { fail(e, 'Could not create this search') }
    finally { if (mounted.current) setBusy(null) }
  }
  const toggleActive = async (s) => {
    setMenuFor(null)
    // pausing/resuming changes what /health/entities counts, so the rail dot is
    // re-read too — loadAux() alone only updates this screen's own badge.
    try { await api.patch(`/searches/${s.id}`, { active: !s.active }); load(); loadAux(); bumpCounts() }
    catch (e) { fail(e, `Could not ${s.active ? 'pause' : 'resume'} “${s.name}”`) }
  }
  // “I have seen this, stop shouting” — the warning stays on the card, muted,
  // and /health/entities re-raises it by itself once a newer run fails.
  const acknowledge = async (s) => {
    try {
      await api.post(`/searches/${s.id}/acknowledge`)
      load(); loadAux(); bumpCounts()
      pushToast({ kind: 'success', msg: `“${s.name}” acknowledged — it stops counting until a later run fails` })
    } catch (e) { fail(e, `Could not acknowledge “${s.name}”`) }
  }
  const runNow = async (s) => {
    if (running[s.id] || configError(s)) return
    setRunning((m) => ({ ...m, [s.id]: true }))
    try { await api.post(`/searches/${s.id}/run`); track('search_run', { mode: s.search_mode }) } catch (e) {
      // The scheduled scrape is running: nothing was started, so drop the spinner.
      if (e.response?.data?.detail === 'scheduled_scrape_running') {
        pushToast({ kind: 'error', msg: 'The scheduled scrape is running — try again when it finishes' })
        setRunning((m) => { const n = { ...m }; delete n[s.id]; return n })
        return
      }
      // A paid Apify Test of this search is still running: nothing was started.
      if (e.response?.data?.detail === 'test_running') {
        pushToast({ kind: 'error', msg: e.response.data.message || `A Test of “${s.name}” is still running` })
        setRunning((m) => { const n = { ...m }; delete n[s.id]; return n })
        return
      }
      // 409 means the run is genuinely in flight — keep the spinner, the
      // /monitor/active poll clears it when the run finishes.
      if (e.response?.status === 409) { pushToast({ kind: 'progress', msg: `“${s.name}” is already running` }); return }
      fail(e, `Could not start “${s.name}”`)
      setRunning((m) => { const n = { ...m }; delete n[s.id]; return n })
    }
  }
  // The styled dialog every other v2 destructive action uses.
  const remove = (s) => {
    setMenuFor(null)
    setConfirm({
      title: `Delete “${s.name}”?`, body: 'Jobs this search already found are kept.', label: 'Delete', danger: true,
      onConfirm: async () => {
        setConfirm(null)
        try { await api.delete(`/searches/${s.id}`); load(); loadAux(); bumpCounts(); pushToast({ kind: 'success', msg: `“${s.name}” deleted` }) } catch (e) { fail(e, `Could not delete “${s.name}”`) }
      },
    })
  }
  const duplicate = async (s) => {
    setMenuFor(null)
    try { const { data } = await api.post('/searches', { ...toPayload(draftOf(s)), name: `${s.name} (copy)` }); load(); loadAux(); bumpCounts(); notePaused(data, 'created') } catch (e) { fail(e, `Could not duplicate “${s.name}”`) }
  }

  // Every landing point goes through here, so the outcome is both shown and parked.
  const landTest = useCallback((id, t) => { setTest(t); writeTestRec({ id, ...t }) }, [])
  // Every preview path reports failure as {"error": …} with HTTP 200 — without this
  // the modal renders the data branch and claims "No results returned." on a real error.
  const settleTest = useCallback((id, name, data) => landTest(id, data?.error ? { name, error: data.error } : { name, data }), [landTest])
  const pollTest = useCallback(async (id, name, runId) => {
    for (let i = 0; i < 100; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 3000))
      if (!mounted.current) return
      try {
        // eslint-disable-next-line no-await-in-loop
        const p = await api.get(`/searches/test-result/${runId}`, { timeout: 10000 })
        if (p.status === 200) { settleTest(id, name, p.data); setTestingId(null); return }
      } catch (err) {
        if (err.response?.status === 404) { landTest(id, { name, error: 'Test run expired or not found' }); setTestingId(null); return }
      }
    }
    landTest(id, { name, error: 'Test timed out after 5 minutes — check Stats › Run History' })
    if (mounted.current) setTestingId(null)
  }, [landTest, settleTest])

  // On mount, pick a Test back up: its result if it already landed, its poll if
  // the backend is still working on it.
  useEffect(() => {
    const rec = readTestRec()
    if (!rec) return
    if (rec.data || rec.error) { setTest({ name: rec.name, data: rec.data, error: rec.error }); return }
    if (rec.runId && rec.id) { setTestingId(rec.id); setTestTab('all'); pollTest(rec.id, rec.name, rec.runId) }
  }, [pollTest])

  // An Apify Test is a paid run: name the cost and ask first (the other modes test for free).
  const askTest = (s) => {
    if (testingId) return
    if (s.search_mode !== 'apify') { runTest(s); return }
    setMenuFor(null)
    const keys = (s.sources || []).filter((k) => apifyBoards.some((b) => b.value === k))
    const { est, max } = testCost(apifyBoards, keys)
    const per = (apifyBoards[0] && apifyBoards[0].preview_limit) || 20
    const names = keys.map((k) => boardLabel(apifyBoards, k)).join(', ')
    setConfirm({
      title: `Run a paid test of “${s.name}”?`,
      body: max > 0
        ? `Apify bills this test: up to ${per} jobs from each of ${keys.length} board${keys.length === 1 ? '' : 's'} (${names}). Estimated cost ${usd(est)}; each run carries a spend cap, ${usd(max)} at most in all. Nothing is saved.`
        : `Apify bills this test: up to ${per} jobs from each board. Nothing is saved.`,
      label: 'Run paid test',
      onConfirm: () => { setConfirm(null); runTest(s) },
    })
  }
  const runTest = async (s) => {
    if (testingId || configError(s)) return               // one Test at a time
    setMenuFor(null); setTestingId(s.id); setTestTab('all')
    track('search_tested', { mode: s.search_mode })
    writeTestRec({ id: s.id, name: s.name })    // in flight, no run id yet (the inline modes never get one)
    try {
      const res = await api.post(`/searches/${s.id}/test`, null, { timeout: 30000 })
      if (res.status === 202 && res.data?.run_id) {
        writeTestRec({ id: s.id, name: s.name, runId: res.data.run_id })
        await pollTest(s.id, s.name, res.data.run_id)
        return
      }
      settleTest(s.id, s.name, res.data)
    } catch (e) {
      // This search's Test is already running (another tab, a double click): the backend
      // hands back that run instead of starting a second (for Apify, paid) one — follow it.
      const busy = e.response?.status === 409 && e.response.data?.detail === 'test_running' && e.response.data.run_id
      if (busy) {
        writeTestRec({ id: s.id, name: s.name, runId: busy })
        await pollTest(s.id, s.name, busy)
        return
      }
      landTest(s.id, { name: s.name, error: e.response?.data?.message || errText(e, e.message) })
    }
    if (mounted.current) setTestingId(null)
  }

  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* header */}
      <HeaderRow as="header" variant="screen" line="none" align="flex-end" style={{ gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <PageTitle>Searches</PageTitle>
          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', ...subStyle }}>{countLine}</span>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          <CopyFrom kind="searches" pushToast={pushToast} onCloned={async (row) => {
            await load(); loadAux(); bumpCounts(); notePaused(row, 'was copied')   // R30 I-04
            setNewOpen(false); setMenuFor(null); setEditing(row.id); setDraft(draftOf(row))
          }} />
          <Button onClick={() => { setNewOpen((v) => !v); setEditing(null); setMenuFor(null) }}>+ New search</Button>
        </div>
      </HeaderRow>
      {/* the design draws the rule inset by 30px on both sides, not full-bleed */}
      <Rule tone="line" style={{ flex: '0 0 auto', margin: '0 30px' }} />

      {/* body */}
      <div className="v2-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0, padding: '14px 30px 24px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {/* new search card */}
        {newOpen && (
          <Card style={{ padding: 0, borderColor: 'var(--accent)', display: 'flex', flexDirection: 'column' }}>
            <HeaderRow pad="11px 16px" soft align="center" style={{ gap: 10 }}>
              <Heading strong size={15.5}>New search</Heading>
              <Helper>pick a mode — the fields below follow it</Helper>
            </HeaderRow>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', background: 'var(--recessed)', borderBottomLeftRadius: 8, borderBottomRightRadius: 8 }}>
              <ConfigForm d={newDraft} set={(p) => setNewDraft((x) => ({ ...x, ...p }))} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 12, borderTop: '1px solid var(--line-soft)' }}>
                <Helper>{newDraft.search_mode === 'apify' ? 'Starts paused: resume it on its card when the boards look right' : 'Runs at the next scheduled scrape after you create it'}</Helper>
                <Button variant="secondary" size="sm" onClick={() => { setNewOpen(false); setNewDraft(NEW_DRAFT) }} style={{ marginLeft: 'auto' }}>Cancel</Button>
                <Button size="sm" onClick={create} busy={busy === 'new'}>{busy === 'new' ? 'Creating…' : 'Create search'}</Button>
              </div>
            </div>
          </Card>
        )}

        {/* cards */}
        {searches.map((s) => {
          const warn = warnOf(s)
          const ext = isExt(s.search_mode)
          const spin = !!running[s.id]
          const [badge, badgeCls] = modeBadge(s.search_mode)
          const depth = s.auto_scoring_depth || 'off'
          const dep = DEPTHS.find((x) => x.id === depth)
          const isOpen = editing === s.id
          const testBlocked = !!testingId && testingId !== s.id
          const mutedWarn = mutedWarnOf(s)
          const cfgErr = configError(s)
          const summary = spin ? 'running now. Results appear in the Job Feed as they are found.' : (cfgErr || warn || mutedWarn || summaryOf(s, apifyBoards) + directRate(s))
          const summaryFg = spin ? 'var(--accent)' : (cfgErr || warn) ? 'var(--warn)' : 'var(--muted)'
          return (
            /* Same card hover as Résumés/Cover Letters, suppressed while open; a warned
               card keeps its amber edge — .v2-bd-warn comes later in theme.css so it wins over .v2-card. */
            <Card key={s.id} className={isOpen ? undefined : warn ? 'v2-card v2-bd-warn' : 'v2-card'}
              style={{ padding: 0, ...(warn ? { borderColor: 'var(--warn-line)' } : isOpen ? { borderColor: 'var(--accent)' } : null), display: 'flex', flexDirection: 'column' }}>
              {/* summary row */}
              <div onClick={() => openEdit(s)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px', cursor: 'pointer' }}>
                {warn && <span title={`Needs attention — ${warn}`} style={{ flex: '0 0 auto', fontSize: 11, color: 'var(--warn)' }}>▲</span>}
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    {/* Card's integer height comes from `Heading strong`'s own pinned line-height. */}
                    {/* the name is the only thing that may yield: `0 1 auto` +
                        minWidth 0 is what a flex item with overflow:hidden already
                        resolves to, written out so a wider face (Plex) cannot push
                        the badge instead of ellipsing the name — same geometry in
                        the default theme, the pattern Companies' name cell uses. */}
                    <Heading strong size={15.5} style={{ flex: '0 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</Heading>
                    <span className={badgeCls} style={{ flex: '0 0 auto', fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '.05em', padding: '2px 8px', borderRadius: 'var(--radius-control)', whiteSpace: 'nowrap' }}>{badge}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <span title={summary} style={{ flex: '0 1 auto', minWidth: 0, fontSize: 11.5, lineHeight: '17px', color: summaryFg, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{summary}</span>
                    {warn && !ext && (
                      /* ui: keep — muted 11 inline action, not the Link signature (accent 11.5/500); matches the summary line's 17px row rhythm. */
                      <span onClick={(e) => { e.stopPropagation(); acknowledge(s) }} className="v2-hover-accent-text"
                        title="Stop counting this search as needing attention. The warning stays here; a run that fails after this raises it again."
                        style={{ flex: '0 0 auto', fontSize: 11, lineHeight: '17px', color: 'var(--muted)', cursor: 'pointer' }}>Acknowledge</span>
                    )}
                  </div>
                </div>
                {depth !== 'off' && (
                  <Label title={depth === 'full'
                    ? 'Full — every new result gets a score plus the full report with keywords and requirements'
                    : 'Light: each new job gets a score. Open the job to generate a full report.'}
                    style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 5, cursor: 'help' }}>
                    {/* the same discs the Segmented cells draw — DEPTHS.dots is a count */}
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      {Array.from({ length: dep?.dots || 0 }, (_, k) => <Dot key={k} tone="seg-on" size={6} />)}
                    </span>{dep?.label}
                  </Label>
                )}
                {/* fixed width so Active matches Paused and both sit on one vertical axis */}
                {/* round 7 #16: `xs`, matching Run/Test in the same row */}
                <Pill size="xs" on={s.active} onClick={(e) => { e.stopPropagation(); toggleActive(s) }}
                  title={ext ? (s.active ? 'Pause — captured jobs stop importing' : 'Resume importing captured jobs') : (s.active ? 'Pause. Removed from the schedule, settings kept.' : 'Resume the schedule')}
                  style={{ flex: '0 0 62px' }}>
                  {s.active ? 'Active' : 'Paused'}
                </Pill>
                {ext ? (
                  <span title="Jobs arrive from the browser extension — there is nothing to run or test"
                    style={{ flex: '0 0 169px', marginLeft: -11, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap', cursor: 'help' }}>extension • passive capture</span>
                ) : (
                  <span style={{ flex: '0 0 169px', marginLeft: -11, display: 'flex', justifyContent: 'flex-end', gap: 3, position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                    {/* ui: keep — running-state box: these 25px pills are padded 0 9, and the running "Running" pill was measured at that width; canonical 0 10 would widen it 2px. */}
                    <Pill size="xs" line="inherit" disabled={!!cfgErr} onClick={() => runNow(s)}
                      title={cfgErr || (running[s.id] === 'waiting' ? 'Queued: another scrape is running, this one starts when it finishes' : spin ? 'Run in progress — the summary line updates when it finishes' : `Run ${s.name} now, outside the schedule`)}
                      style={{ padding: '0 9px', ...(spin ? { color: 'var(--pill-busy-ink)' } : null) }}>
                      {spin ? <Spinner /> : <span style={{ fontSize: 11 }}>↻</span>}
                      {running[s.id] === 'waiting' ? 'Waiting' : spin ? 'Running' : 'Run'}
                    </Pill>
                    {/* ui: keep — running-state box: 0 9 like its twin above, so the spinner branch keeps the width it was measured at. */}
                    {isTestable(s.search_mode) && (
                      <Pill size="xs" line="inherit" disabled={testBlocked || !!cfgErr} onClick={() => askTest(s)}
                        title={cfgErr || (testBlocked ? 'A test is already running' : 'Preview run. Shows results and why each job was kept or filtered. Saves nothing.')}
                        style={{ padding: '0 9px' }}>
                        {testingId === s.id ? <Spinner /> : <FlaskGlyph size={11} />}Test
                      </Pill>
                    )}
                    <IconButton size={25} line="inherit" on={menuFor === s.id}
                      onClick={() => setMenuFor(menuFor === s.id ? null : s.id)}
                      title="More actions" ariaExpanded={menuFor === s.id} ariaHaspopup="menu">⋯</IconButton>
                    {menuFor === s.id && (
                      <Menu ariaLabel={`${s.name} actions`} onDismiss={() => setMenuFor(null)} style={{ position: 'absolute', top: '100%', right: 0, zIndex: 40, marginTop: 4, width: 236, textAlign: 'left' }}>
                        {[['✎', 'Edit search', () => openEdit(s)],
                          ['☰', 'View results in feed', () => navigate(`/feed?search=${s.id}`)],
                          [<CopyGlyph key="dup" />, 'Duplicate', () => duplicate(s)]].map(([g, label, act]) => (
                          <MenuItem key={label} icon={g} onClick={act}>{label}</MenuItem>
                        ))}
                        <MenuItem danger icon="✕" onClick={() => remove(s)}>Delete search</MenuItem>
                      </Menu>
                    )}
                  </span>
                )}
              </div>

              {/* inline edit form */}
              {isOpen && draft && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px', borderTop: '1px solid var(--line-soft)', background: 'var(--recessed)', borderBottomLeftRadius: 8, borderBottomRightRadius: 8 }} onClick={(e) => e.stopPropagation()}>
                  <ConfigForm d={draft} set={(p) => setDraft((x) => ({ ...x, ...p }))} />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 12, borderTop: '1px solid var(--line-soft)' }}>
                    <Helper>Changes apply from the next run</Helper>
                    <Button variant="secondary" size="sm" onClick={() => setEditing(null)} style={{ marginLeft: 'auto' }}>Cancel</Button>
                    <Button size="sm" onClick={() => save(s)} busy={busy === s.id}>{busy === s.id ? 'Saving…' : 'Save changes'}</Button>
                  </div>
                </div>
              )}
            </Card>
          )
        })}

        {/* Error state is shown separately, or a failed GET reads as an empty
            database and the empty state flashes before the first response lands. */}
        {/* No "Loading searches…" row — the scroller keeps its box and cards draw
            once with warning edges already on. */}
        {ready && loadErr && searches.length === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '44px 30px' }}>
            <span style={{ fontSize: 13, color: 'var(--bad)' }}>Couldn’t load your searches</span>
            <Helper>{loadErr}</Helper>
            <Link onClick={() => setReload((n) => n + 1)} style={{ paddingTop: 2 }}>Try again</Link>
          </div>
        )}
        {ready && !loadErr && searches.length === 0 && !newOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '44px 30px' }}>
            <span style={{ fontSize: 13, color: 'var(--text-2)' }}>No searches yet</span>
            <Helper>Create one to add jobs to the Job Feed on a schedule.</Helper>
            <Link onClick={() => setNewOpen(true)} style={{ paddingTop: 2 }}>+ New search</Link>
          </div>
        )}
      </div>

      {test && <TestModal test={test} tab={testTab} setTab={setTestTab} onClose={() => { setTest(null); writeTestRec(null) }} />}
      {confirm && <ConfirmDialog {...confirm} onCancel={() => setConfirm(null)} />}
      <ToastStack toasts={toasts} onClose={dismissToast} />
    </div>
  )
}

// ── test-run modal ───────────────────────────────────────────────────────────
function TestModal({ test, tab, setTab, onClose }) {
  const apifyBoards = useApifyBoards()
  const d = test.data || {}
  const jobs = d.jobs || []
  const kept = jobs.filter((j) => j.kept)
  const filtered = jobs.filter((j) => !j.kept)
  const rows = tab === 'kept' ? kept : tab === 'filtered' ? filtered : jobs
  const cfg = d.config || {}
  // Footer arithmetic: `body_excluded_count` is the number the run would store as
  // `ignored`; the rest of the drops are the two title/company layers.
  const nRaw = d.raw_count ?? jobs.length
  const nKept = d.after_filter ?? kept.length
  const nBodyExcluded = d.body_excluded_count ?? 0
  const nBodyUnchecked = d.body_unchecked_count ?? 0
  // Global title-exclude list is a third filtering layer the run applies —
  // broken out here the same way Companies does it.
  const nGlobalExcluded = d.global_excluded_count ?? 0
  const nPassSearch = typeof d.after_search_filter === 'number' ? d.after_search_filter : null
  const nTitleFiltered = Math.max(0, nRaw - nKept - nBodyExcluded - nGlobalExcluded)
  const globalOut = (j) => Array.isArray(j.global_excluded_by) && j.global_excluded_by.length > 0
  // a kept row the scan couldn't run on (no description in the preview)
  const needsDesc = (j) => (d.body_phrase_count ?? 0) > 0 && j.body_checked === false && !j.body_excluded_by
  // the backend calls this `source_breakdown` on every preview path
  // (routes_searches.py:391/:621, jobright.py:730, freehire.py:330,
  // linkedin_personal.py:1123); `by_source` never existed.
  const bySource = d.source_breakdown || d.by_source || {}
  // {board: text} for each board that failed; only the keyword preview sends it.
  const srcErrors = Object.entries(d.source_errors || {})
  // Apify boards are keyed `apify_<board>`; the chip names them by their label
  const srcName = (k) => (k.startsWith('apify_') ? boardLabel(apifyBoards, k) : k)
  // per-board chip colours from the design: linkedin blue, indeed plum, zip amber, google red
  const srcChip = (k) => {
    if (k.startsWith('apify_')) return { className: 'sm-apify' }
    if (k === 'linkedin') return { className: 'sm-keyword' }
    if (k === 'indeed') return { className: 'sm-lipersonal' }
    if (k.startsWith('zip')) return { style: { background: 'var(--warn-soft)', color: 'var(--warn)' } }
    if (k === 'google') return { style: { background: 'var(--bad-soft)', color: 'var(--bad)' } }
    return { className: 'sm-extension' }
  }

  // params strip — mode aware (v1 rendered freehire through the keyword branch)
  const params = []
  if (cfg.mode === 'jobright') {
    params.push(cfg.search_term ? `“${cfg.search_term}”` : 'AI recommendations', `${cfg.results_wanted || 100} wanted`)
  } else if (cfg.mode === 'linkedin_personal') {
    params.push(`Collections: ${(cfg.collections || cfg.sources || []).join(', ')}`)
  } else if (cfg.mode === 'levels_fyi') {
    params.push(short(cfg.url || cfg.direct_url, 70))
  } else if (cfg.mode === 'apify') {
    params.push(`Boards: ${(cfg.sources || []).map((k) => boardLabel(apifyBoards, k)).join(', ')}`, `${cfg.results_wanted} per board max`)
  } else if (cfg.mode === 'freehire') {
    if (cfg.search_term) params.push(`“${cfg.search_term}”`)
    if (cfg.direct_url) params.push(short(cfg.direct_url, 60))
    if (cfg.results_wanted) params.push(`${cfg.results_wanted} wanted`)
  } else if (cfg.mode === 'caribbeanjobs') {
    if (cfg.search_term) params.push(`“${cfg.search_term}”`)
    if (cfg.direct_url) params.push(short(cfg.direct_url, 60))
    if (cfg.results_wanted) params.push(`${cfg.results_wanted} wanted`)
  } else if (cfg.mode === 'remote_rocketship') {
    params.push('Remote Rocketship search', `${cfg.results_wanted} wanted`)
  } else if (cfg.mode === 'hiring_cafe') {
    params.push('hiring.cafe search', `${cfg.results_wanted} wanted`)
  } else if (cfg.mode === 'trulyremote') {
    params.push('worldwide remote')
    if (cfg.results_wanted) params.push(`${cfg.results_wanted} new per run`)
  } else if (cfg.mode === 'creative') {
    params.push(`Boards: ${(cfg.sources || []).map(creativeLabel).join(', ')}`, `${cfg.results_wanted} per board max`)
  } else {
    if (cfg.location) params.push(cfg.location)
    if (cfg.is_remote === true) params.push('remote only')
    if (cfg.is_remote === false) params.push('on-site only')
    if (cfg.hours_old) params.push(`${cfg.hours_old}h`)
    if (cfg.results_wanted) params.push(`${cfg.results_wanted} wanted`)
  }

  return (
    // ModalPanel brings Escape handling and pixel-snap; the scrim click already closes it.
    <ModalPanel width={980} title={`Test run — ${test.name}`} onClose={onClose} zIndex={60} style={{ maxHeight: 660, overflow: 'hidden' }}>
        <HeaderRow variant="compact" align="center" style={{ gap: 10 }}>
          <Heading size={18} className="v2-dialogtitle" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Test run — {test.name}</Heading>
          <Helper style={{ flex: '0 0 auto' }}>preview run · saves nothing</Helper>
          <IconButton onClick={onClose} title="Close" style={{ marginLeft: 'auto' }}>✕</IconButton>
        </HeaderRow>

        {test.error ? (
          <div style={{ padding: 22, fontSize: 12.5, color: 'var(--bad)' }}>{test.error}</div>
        ) : (
          <>
            <HeaderRow pad="9px 22px" soft bg="page" align="center" style={{ flexWrap: 'wrap', fontSize: 11, color: 'var(--text-2)' }}>
              {cfg.search_term && cfg.mode !== 'jobright' && cfg.mode !== 'freehire' && cfg.mode !== 'caribbeanjobs' && (
                <span>Term <span style={{ fontFamily: 'var(--mono)', background: 'var(--surface-2)', padding: '1px 5px', borderRadius: 'var(--radius-inline)' }}>“{cfg.search_term}”</span></span>
              )}
              <span>{params.join(' · ')}</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {Object.entries(bySource).map(([k, v]) => {
                  const c = srcChip(k)
                  /* ui: keep — mono source badge on the cc- / sm- hue taxonomy (colour from `c.className`/`c.style`, which an inline Tag tone would beat). */
                  return <span key={k} className={c.className} style={{ fontFamily: 'var(--mono)', fontSize: 10, padding: '1px 7px', borderRadius: 'var(--radius-control)', ...(c.style || {}) }}>{srcName(k)} {v}</span>
                })}
              </span>
            </HeaderRow>

            {srcErrors.length > 0 && (
              <HeaderRow pad="7px 22px" soft align="center" style={{ flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--bad)' }}>
                {srcErrors.map(([k, e]) => (
                  <span key={k}><span style={{ fontFamily: 'var(--mono)' }}>{srcName(k)}</span> failed: {e}</span>
                ))}
              </HeaderRow>
            )}

            {/* A preview that read only some detail pages (caribbeanjobs) says which. */}
            {d.preview_note && (
              <HeaderRow pad="7px 22px" soft align="center">
                <Helper>{d.preview_note}</Helper>
              </HeaderRow>
            )}

            <HeaderRow pad="9px 22px" soft style={{ gap: 6 }}>
              {[['all', `All (${jobs.length})`], ['kept', `Kept (${kept.length})`], ['filtered', `Filtered (${filtered.length})`]].map(([id, label]) => {
                const on = tab === id
                return (
                  <Pill key={id} size="sm" on={on} onClick={() => setTab(id)}>{label}</Pill>
                )
              })}
            </HeaderRow>

            <div className="v2-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
              <TableHead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                <span style={{ flex: '0 0 80px' }}>Source</span>
                <span style={{ flex: 1.3, minWidth: 0 }}>Company</span>
                <span style={{ flex: 2, minWidth: 0 }}>Title</span>
                <span style={{ flex: '0 0 116px' }}>Location</span>
                <span style={{ flex: '0 0 120px', textAlign: 'right' }}>Salary</span>
                <span style={{ flex: '0 0 44px', textAlign: 'center' }} title="Description scraped">Desc</span>
                <span style={{ flex: '0 0 66px', textAlign: 'right' }}>Status</span>
              </TableHead>
              {rows.map((j, i) => {
                const ok = !!j.kept
                const hasDesc = !!(j.desc_length || j.description_length || j.has_description)
                return (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', minHeight: 34, padding: '2px 22px', borderBottom: '1px solid var(--line-soft)', background: ok ? 'transparent' : 'var(--bad-faint)' }}>
                    <Helper size="xs" mono style={{ flex: '0 0 80px' }}>{j.source}</Helper>
                    <span title={j.company} style={{ flex: 1.3, minWidth: 0, fontSize: 12, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: 8 }}>{j.company}</span>
                    {/* A preview row can arrive with url: null — render the title as text, not a dead link. */}
                    {/* Filter reason is the point of the Filtered tab; render it under the title
                        instead of only in the OUT chip's hover tooltip. */}
                    <span style={{ flex: 2, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, paddingRight: 8 }}>
                      {j.url
                        ? <a href={j.url} target="_blank" rel="noopener noreferrer" title={j.title} style={{ minWidth: 0, fontSize: 12, lineHeight: '17px', color: ok ? 'var(--text)' : 'var(--muted)', textDecoration: ok ? 'none' : 'line-through', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.title}</a>
                        : <span title={j.title} style={{ minWidth: 0, fontSize: 12, lineHeight: '17px', color: ok ? 'var(--text-2)' : 'var(--muted)', textDecoration: ok ? 'none' : 'line-through', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'default' }}>{j.title}</span>}
                      {j.reason && <Helper title={j.reason} style={{ minWidth: 0, color: ok ? 'var(--muted)' : 'var(--bad)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.reason}</Helper>}
                      {/* A kept row the body scan couldn't run on isn't a promise — say which
                          check is missing rather than let the run silently mark it `ignored`. */}
                      {ok && needsDesc(j) && <Helper title="The preview had no posting text, so the body exclusion phrases were not checked; a run checks them" style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>posting body text check was skipped</Helper>}
                    </span>
                    <Helper title={j.location} style={{ flex: '0 0 116px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: 8 }}>{j.location}</Helper>
                    <span title={j.salary || ''} style={{ flex: '0 0 120px', textAlign: 'right', fontFamily: 'var(--numeral-face)', fontSize: 9.5, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.salary || '—'}</span>
                    <span style={{ flex: '0 0 44px', textAlign: 'center', fontSize: 11, color: hasDesc ? 'var(--accent)' : 'var(--line-strong)' }}>{hasDesc ? '✓' : '✕'}</span>
                    <span style={{ flex: '0 0 66px', display: 'flex', justifyContent: 'flex-end' }}>
                      {/* A body-phrase drop is stored as `ignored`, not filtered out — label it as what it becomes. */}
                      {/* ui: keep — per-row verdict badge (Tag role), not a control */}
                      {/* A global-list drop reads GLOBAL, not a bare OUT — the row passed this search's own filters. */}
                      <span title={j.reason || 'Passed all filters'} style={{ fontSize: 9.5, letterSpacing: '.06em', textTransform: 'uppercase', padding: '2px 7px', borderRadius: 'var(--radius-control)', background: ok ? 'var(--accent-soft)' : j.body_excluded_by ? 'var(--warn-soft)' : 'var(--bad-soft)', color: ok ? 'var(--good)' : j.body_excluded_by ? 'var(--warn)' : 'var(--bad)', cursor: j.reason ? 'help' : 'default' }}>{ok ? 'Kept' : j.body_excluded_by ? 'Ignored' : globalOut(j) ? 'Global' : 'Out'}</span>
                    </span>
                  </div>
                )
              })}
              {rows.length === 0 && (
                <div style={{ padding: 32, textAlign: 'center', fontSize: 12.5, color: 'var(--muted)' }}>
                  {tab === 'filtered' ? 'Nothing was filtered out.' : tab === 'kept' ? 'Nothing passed the filters.' : 'No results returned.'}
                </div>
              )}
            </div>

            <FooterRow variant="compact" bg="page" style={{ flex: '0 0 auto', fontSize: 11.5, color: 'var(--text-2)' }}>
              {/* Three buckets, not two — a body-phrase drop is stored as `ignored` by
                  the run, distinct from "filtered". */}
              <span>
                <b style={{ color: 'var(--good)' }}>{nKept} kept</b> · <b style={{ color: 'var(--bad)' }}>{nTitleFiltered} title-filtered</b>
                {/* The global list gets its own term, like the Companies footer */}
                {nGlobalExcluded > 0 && (
                  <> · <b style={{ color: 'var(--bad)' }}>{nGlobalExcluded} removed by the global list</b>
                    {nPassSearch != null && <span style={{ color: 'var(--muted)' }}> ({nPassSearch} pass this search’s filters)</span>}
                  </>
                )}
                {nBodyExcluded > 0 && <> · <b style={{ color: 'var(--warn)' }}>{nBodyExcluded} would be ignored (body phrases)</b></>}
                {' · '}{nRaw} found{d.duration != null && <span style={{ color: 'var(--muted)' }}> · {d.duration}s</span>}
                {nBodyUnchecked > 0 && <span style={{ color: 'var(--muted)' }}> · {nBodyUnchecked} with the posting body text check skipped</span>}
              </span>
              <Pill onClick={onClose} style={{ marginLeft: 'auto' }}>Close</Pill>
            </FooterRow>
          </>
        )}
    </ModalPanel>
  )
}
