import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import { track } from '../telemetry'
import { useFlushBeforeSwitch } from '../accounts'
import { useToasts, ToastStack } from '../Toast'
import ConfirmDialog from '../ConfirmDialog'
import { downloadErrorReason, downloadName } from '../download'
import { useEscape, useSettled, NBSP, DASH } from '../hooks'
import { Button, Card, Check, CopyGlyph, DashedAdd, Dot, FooterRow, GlyphBadge, Heading, HeaderRow, Helper, IconButton, Input, Label, Link, Menu, MenuItem, ModalPanel, Mono, PageTitle, Pill, Row, SectionHead, Segmented, Spinner, Textarea } from '../ui'
import { PICK_KEY, clickMods, clickSelection, pruneSelection } from './rowSelect'
import { useApifyBoards, apifySourceLabel } from '../apifyBoards'
import '../theme.css'

// ── helpers ──────────────────────────────────────────────────────────────────
// Demo build: a plain /api link would load the SPA, so fetch the snapshot and open it as a page.
async function openDemoSnapshot(jobId) {
  const w = window.open('', '_blank')
  try {
    const { data } = await api.get(`/jobs/${jobId}/cached-page`, { responseType: 'text', transformResponse: (r) => r })
    if (w) w.location.href = URL.createObjectURL(new Blob([data], { type: 'text/html' }))
  } catch { if (w) w.close() }
}

const ts = (iso) => (iso ? new Date(iso).getTime() : 0)
const daysSince = (iso) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)) : 0)
const ago = (iso) => {
  if (!iso) return ''
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 60) return `${Math.max(1, m)}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}
// interview slot: "Tue 9 Sep, 14:00" — locale-formatted from the stored UTC instant
const fmtWhen = (iso) => {
  if (!iso) return ''
  const dt = new Date(iso)
  if (isNaN(dt)) return ''
  return dt.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
const fmtSalary = (lo, hi) => {
  const k = (v) => `$${Math.round(v / 1000)}K`
  if (lo && hi && lo !== hi) return `${k(lo)}–${k(hi)}`
  return lo || hi ? k(lo || hi) : ''
}

// `boards` (useApifyBoards) names the `apify_<board>` sources.
const srcLabel = (v, boards = []) => apifySourceLabel(boards, v, ' via Apify') || ({
  direct: 'a company scrape', manual: 'the Log application form', jobright: 'Jobright.ai', levels_fyi: 'Levels.fyi',
  linkedin_personal: 'LinkedIn Personal', linkedin_extension: 'the LinkedIn extension',
  extension: 'the extension', freehire: 'freehire.me', caribbeanjobs: 'caribbeanjobs.com', trulyremote: 'trulyremotework.com',
  behance: 'Behance', hollylist: 'hollylist.com', wanacreate: 'wanacreate.art', himalayas: 'himalayas.app', eluta: 'eluta.ca', hiring_cafe: 'hiring.cafe', remote_rocketship: 'remoterocketship.com', dribbble: 'Dribbble', artstation: 'ArtStation', workwithindies: 'workwithindies.com',
}[v] || (v ? v.replace(/^jobspy_/, '').replace(/_/g, ' ') : 'the Job Feed'))

// Dots read the shared --stage-* tokens (theme.css), not generic --warn/--good/--bad,
// so a stage is the same colour here, in the Stats funnel, and on the Sankey nodes.
const STAGES = [
  { id: 'applied', label: 'Applied', dot: 'var(--stage-applied)', hint: 'Waiting on a first response' },
  { id: 'interview', label: 'Interview', dot: 'var(--stage-interview)', hint: 'Interviewing' },
  { id: 'offer', label: 'Offer', dot: 'var(--stage-offer)', hint: 'Offer received' },
  { id: 'rejected', label: 'Rejected', dot: 'var(--stage-rejected)', hint: 'Closed — kept in Stats' },
]
const STAGE = Object.fromEntries(STAGES.map((s) => [s.id, s]))
// a status outside the four stages is closed, so it lists under Rejected
const groupOf = (status) => (STAGE[status] ? status : 'rejected')
// The Log modal writes one of two rows. `new`/`saved` are Job.status values and go to
// POST /jobs/manual as a feed job with no application; the rest are Application.status
// stages and go to POST /applications, which writes the job too.
const LOG_JOB_STATUSES = ['new', 'saved']
const LOG_STATUSES = [
  { id: 'new', label: 'New', hint: 'Feed only — decide later' },
  { id: 'saved', label: 'Saved', hint: 'Feed only — shortlisted' },
  ...STAGES.filter((s) => s.id !== 'rejected'),
]
const SORTS = [['recent', 'Recent activity'], ['oldest', 'Waiting longest'], ['company', 'Company name']]
const isStale = (a) => daysSince(a.updated_at) > 7 && ['applied', 'interview'].includes(a.status)

// where a popover sits; how it looks is `Menu`'s.
const POPOVER = { position: 'absolute', top: '100%', zIndex: 40 }
// ui: keep — the bulk bar's on-rail controls: --rail-ink on an --on-rail-line
// hairline, drawn over the dark --rail bar. Pill and Button paint for light
// surfaces, so these keep their own look. The same object as the Feed's
// (JobFeed.jsx, `RAIL_BTN`) — the two bulk bars are one control set, and the
// constant is duplicated rather than hoisted because it is not a primitive.
const RAIL_BTN = {
  height: 27, padding: '0 11px', border: '1px solid var(--on-rail-line)', borderRadius: 'var(--radius-control)',
  // --ctl-line, not the v2-ctl 1: at 1 the line box is the em and Plex's ink rides high in a centred box (see Select)
  display: 'flex', alignItems: 'center', fontSize: 11.5, lineHeight: 'var(--ctl-line)', color: 'var(--rail-ink)', cursor: 'pointer',
}
// (round 9: ACT_BTN is gone — the three header actions it painted are now
// `Button variant="secondary"` / `IconButton`, see the detail header below.)
// FastAPI's `detail` is a plain string for HTTPException; append it when present.
const errSuffix = (e) => (typeof e?.response?.data?.detail === 'string' ? ' — ' + e.response.data.detail : '')

// ── main ─────────────────────────────────────────────────────────────────────
export default function Applications() {
  const navigate = useNavigate()
  const apifyBoards = useApifyBoards()
  const [apps, setApps] = useState([])
  // null (not 0) until the first fetch lands, so the empty state doesn't flash before data arrives;
  // a failed fetch must not read as "you have no applications" either.
  const [total, setTotal] = useState(null)
  const [loadErr, setLoadErr] = useState(null)
  const [sel, setSel] = useState(null)
  const [query, setQuery] = useState('')
  const [companies, setCompanies] = useState([])
  const [sortBy, setSortBy] = useState('recent')
  const [openFlt, setOpenFlt] = useState(null)     // null | 'company' | 'sort'
  const [closed, setClosed] = useState({ rejected: true })
  const [menuOpen, setMenuOpen] = useState(false)
  const [intForm, setIntForm] = useState(false)
  const [intWhat, setIntWhat] = useState(''); const [intWhen, setIntWhen] = useState('')
  const [intBusy, setIntBusy] = useState(false)   // one POST at a time
  const [intWhere, setIntWhere] = useState(''); const [intPrep, setIntPrep] = useState('')
  // Reschedule reuses the same PATCH the status chip uses (it takes every field),
  // so editing reopens the same four-field form.
  const [editIv, setEditIv] = useState(null)      // interview id being edited
  const [ivDraft, setIvDraft] = useState({ what: '', when: '', where: '', prep: '' })
  const [prep, setPrep] = useState(null)           // {text} | 'loading'
  const [copied, setCopied] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  // bulk selection — the Feed's mechanics: ⌘/Ctrl picks, ⇧ ranges from the last
  // anchor in LIST order, a plain click focuses one row and drops the selection.
  const [checked, setChecked] = useState(() => new Set())
  const lastIdx = useRef(null)
  const [bulkBusy, setBulkBusy] = useState(false)   // one bulk write at a time
  const [exporting, setExporting] = useState(false)
  const timers = useRef([])
  const notesTimer = useRef(null)
  const notesPending = useRef(null)
  useEffect(() => () => { timers.current.forEach(clearTimeout); clearTimeout(notesTimer.current) }, [])
  // load() sequence guard: a slow full-list reload landing after a newer one must not
  // stomp the newer response. patchSeq is the same idea per-row, for `patch()` below.
  const loadSeq = useRef(0)
  const patchSeq = useRef({})
  const { toasts, push: pushToast, dismiss: dismissToast } = useToasts()
  const [confirm, setConfirm] = useState(null)   // shared destructive-confirm dialog state

  // `forceId` selects a specific row regardless of the current selection — used only where
  // that is the deliberate outcome (opening a just-logged application). Every other caller
  // passes nothing: the current selection is kept as long as it still exists in the fresh
  // list, so a response landing after the user has clicked a different row never drags the
  // pane back (a stage PATCH's reload used to do exactly that — clobbering a newer click).
  const load = useCallback(async (forceId) => {
    const seq = ++loadSeq.current
    try {
      const { data } = await api.get('/applications', { params: { limit: 2000 } })
      if (seq !== loadSeq.current) return   // a newer load has already started or landed — this response is stale
      setTotal(typeof data?.total === 'number' ? data.total : null)   // header counts what the server has, not what fits in one page
      const list = data.applications || []
      setApps(list); setLoadErr(null)
      // A background refresh keeps the bulk selection — only rows the server has
      // stopped sending (deleted elsewhere) drop out of it.
      setChecked((cur) => pruneSelection(cur, list.map((a) => a.id)))
      setSel((cur) => {
        if (forceId != null && list.some((a) => a.id === forceId)) return forceId
        if (cur != null && list.some((a) => a.id === cur)) return cur
        return list[0]?.id ?? null
      })
    } catch (e) {
      if (seq !== loadSeq.current) return
      console.error(e)
      setLoadErr(e?.response?.status ? `The server returned error ${e.response.status}. Try again.${errSuffix(e)}` : (e.message || 'Network error'))
      pushToast({ kind: 'error', msg: 'Could not load applications' + errSuffix(e) })
    }
  }, [pushToast])
  // waits for the one request before drawing anything (an empty pane, never a spinner), via the shared hook.
  const { ready: loaded } = useSettled([() => load()])
  // the interview draft belongs to the application it was opened on —
  // carrying it to the next row posted it against the wrong application
  useEffect(() => { setIntForm(false); setIntWhat(''); setIntWhen(''); setIntWhere(''); setIntPrep(''); setEditIv(null) }, [sel])

  const closeAll = () => { setOpenFlt(null); setMenuOpen(false) }

  // Every application, whatever the list is filtered to. Through axios, not a bare link,
  // so the install key in the header works as well as the session cookie.
  const exportCsv = async () => {
    setExporting(true)
    try {
      const r = await api.get('/applications/export.csv', { responseType: 'blob' })
      const url = URL.createObjectURL(r.data)
      const a = document.createElement('a')
      a.href = url; a.download = downloadName(r.headers?.['content-disposition'], 'applications.csv')
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      console.error(e)
      const reason = await downloadErrorReason(e)
      pushToast({ kind: 'error', msg: 'Could not export the applications' + (reason ? ` — ${reason}` : '.') })
    } finally { setExporting(false) }
  }
  const logDirty = useRef(false)   // typed fields survive a stray Escape
  // styled dialog, not the browser's; every handler here is a setter or ref,
  // so the once-registered Escape effect below keeps working.
  const dropLog = () => { logDirty.current = false; setLogOpen(false) }
  const closeLog = () => {
    if (!logDirty.current) { dropLog(); return }
    setConfirm({ title: 'Discard this draft?', body: 'Everything typed will be lost.', label: 'Discard', danger: true, onConfirm: () => { setConfirm(null); dropLog() } })
  }
  useEffect(() => {
    const onDoc = () => closeAll()
    document.addEventListener('click', onDoc)
    return () => document.removeEventListener('click', onDoc)
  }, [])
  // Escape closes filter menus, prep, interview edit and Log (its dirty-discard confirm still fires) via the shared hook, which claims the event.
  // Gated on !confirm so ConfirmDialog's own Escape wins while open; closeLog() is gated on logOpen so a stale dirty flag can't fire the discard confirm with no form open.
  // The selection is the LAST thing Escape takes: with a menu, the prep sheet, an
  // interview editor or the Log form open, that key is closing the overlay, and
  // clearing a bulk selection under it would be a second, unasked-for undo.
  useEscape(() => {
    const overlay = !!openFlt || menuOpen || !!prep || !!editIv || intForm || logOpen
    closeAll(); setPrep(null); setEditIv(null); setIntForm(false); if (logOpen) closeLog()
    if (!overlay) setChecked(new Set())
  }, !confirm)

  // ── derived ──
  const nInterview = apps.filter((a) => a.status === 'interview').length
  const nOffer = apps.filter((a) => a.status === 'offer').length
  const nStale = apps.filter(isStale).length
  const shown = total ?? apps.length
  // Three states, never "0" by accident: NBSP holds the line's box while the one
  // request is in flight, an em dash says the load failed, numbers mean numbers.
  const countLine = !loaded ? NBSP : loadErr ? DASH
    : `${shown} application${shown === 1 ? '' : 's'} · ${nInterview} interviewing · ${nOffer} offer${nOffer === 1 ? '' : 's'}`
      + (nStale ? ` · ${nStale} with no reply for 7+ days` : '')
      + (total > apps.length ? ` · showing ${apps.length}` : '')

  const companyOf = (a) => a.company_canonical || a.company || 'Unknown Company'
  // live companies (≥1 non-rejected application) first, then a rule, then the closed ones
  const companyOpts = useMemo(() => {
    const m = new Map()
    apps.forEach((a) => {
      const c = companyOf(a)
      const e = m.get(c) || { n: 0, live: false }
      e.n += 1; if (a.status !== 'rejected') e.live = true
      m.set(c, e)
    })
    const byName = (x, y) => x[0].localeCompare(y[0])
    const all = [...m.entries()]
    return {
      live: all.filter(([, e]) => e.live).sort(byName),
      closed: all.filter(([, e]) => !e.live).sort(byName),
    }
  }, [apps])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    let out = apps.filter((a) => {
      if (companies.length && !companies.includes(companyOf(a))) return false
      if (!q) return true
      return `${a.title || ''} ${companyOf(a)}`.toLowerCase().includes(q)
    })
    const byName = (x, y) => (x.title || '').localeCompare(y.title || '')
    const cmp = {
      recent: (x, y) => ts(y.updated_at) - ts(x.updated_at) || byName(x, y),   // whole-day buckets tied every row touched today
      oldest: (x, y) => ts(x.updated_at) - ts(y.updated_at) || byName(x, y),
      company: (x, y) => companyOf(x).localeCompare(companyOf(y)) || byName(x, y),
    }[sortBy]
    return [...out].sort(cmp)
  }, [apps, query, companies, sortBy])

  const d = apps.find((a) => a.id === sel) || null

  // The rows as PAINTED — stage groups in order, a collapsed group left out
  // entirely. This, not `visible`, is the list order a ⇧-range walks, so a range
  // can never reach through a group the user has folded away.
  const flatIds = useMemo(() => STAGES.flatMap((st) => (closed[st.id] ? []
    : visible.filter((a) => groupOf(a.status) === st.id).map((a) => a.id))), [visible, closed])
  const rowIndex = useMemo(() => new Map(flatIds.map((id, i) => [id, i])), [flatIds])

  // ── actions ──
  // Patches only the row it belongs to — never a full reload — and never touches `sel`, so a
  // response landing after the user has already selected a different row can't move the pane.
  // patchSeq guards against a slower earlier PATCH on the SAME row winning over a later one
  // (e.g. two quick stage clicks on one application).
  const patch = async (id, body) => {
    const seq = (patchSeq.current[id] = (patchSeq.current[id] || 0) + 1)
    const before = apps.find((a) => a.id === id)?.status
    setApps((p) => p.map((a) => (a.id === id ? { ...a, ...body } : a)))   // optimistic
    try {
      const { data } = await api.patch(`/applications/${id}`, body)
      if (body.status && body.status !== before) track('status_changed', { from: before, to: body.status })
      if (patchSeq.current[id] !== seq) return   // a newer PATCH on this row is already in flight or has landed
      setApps((p) => p.map((a) => (a.id === id ? { ...a, ...data } : a)))   // merge the server's canonical row (status_transitions, updated_at, …)
    } catch (e) {
      if (patchSeq.current[id] !== seq) return
      console.error(e); pushToast({ kind: 'error', msg: 'Could not save that change' + errSuffix(e) }); load()
    }
  }
  // autosave: debounce while typing, flush immediately on blur
  const saveNotes = useCallback((id, value, now) => {
    clearTimeout(notesTimer.current)
    notesPending.current = null
    const run = () => {
      notesPending.current = null
      const seq = (patchSeq.current[id] = (patchSeq.current[id] || 0) + 1)
      setApps((p) => p.map((a) => (a.id === id ? { ...a, notes: value } : a)))
      api.patch(`/applications/${id}`, { notes: value })
        .then(({ data }) => { if (patchSeq.current[id] === seq) setApps((p) => p.map((a) => (a.id === id ? { ...a, ...data } : a))) })   // the row's age follows the server's updated_at
        .catch((e) => { console.error(e); pushToast({ kind: 'error', msg: 'Could not save notes' + errSuffix(e) }) })
    }
    if (now) run(); else { notesPending.current = run; notesTimer.current = setTimeout(run, 700) }
  }, [pushToast])
  // QA F7 / R6-01: a switch writes the notes still waiting on the timer first
  // (api.js then waits for that PATCH to answer before the cookie moves)
  useFlushBeforeSwitch(() => {
    const run = notesPending.current
    if (!run) return
    clearTimeout(notesTimer.current)
    run()
  })

  const remove = (a) => {
    setMenuOpen(false)
    // styled dialog: deleting an application is the most destructive action on this screen.
    setConfirm({
      title: `Delete the application for “${a.title}”?`,
      body: 'The job goes back to Saved in the feed. This cannot be undone.',
      label: 'Delete', danger: true,
      onConfirm: async () => {
        setConfirm(null)
        try { await api.delete(`/applications/${a.id}`); setSel(null); load(null); pushToast({ kind: 'success', msg: 'Application deleted' }); window.dispatchEvent(new CustomEvent('jn:counts-changed')) }
        catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Could not delete this application' + errSuffix(e) }) }
      },
    })
  }
  // ── bulk selection ──
  // The Feed's rowClick, over the painted row order (`flatIds`): ⌘/Ctrl toggles,
  // ⇧ ranges from the anchor, a plain click opens the row in the detail pane and
  // drops whatever was selected.
  const rowClick = (e, a) => {
    const index = rowIndex.get(a.id) ?? -1
    const { pick, range } = clickMods(e)
    // `focused` is the row in the detail pane: as on the Feed, the first ⌘ or ⇧
    // click takes it along, so picking a second row never silently loses the one
    // the user was already looking at.
    const next = clickSelection({ checked, ids: flatIds, index, anchor: lastIdx.current, pick, range, focused: rowIndex.get(sel) ?? null })
    lastIdx.current = next.anchor
    // as on the Feed: a plain click opens the row and leaves the selection alone (✕ or Esc clears)
    if (next.focus) { closeAll(); setSel(a.id); return }
    setChecked(next.checked)
  }
  const selectedRows = useMemo(() => apps.filter((a) => checked.has(a.id)), [apps, checked])
  // one bulk write per (previous status) group — the rows in a batch can have come
  // from different stages, and each goes back to its own.
  // The stepper's own undo: the toast reverses the move, and the server drops the
  // transition it reverses (undo: true) so a misclick never reaches the Stats funnel.
  const stageWithUndo = (app, status) => {
    const prev = app.status
    if (!prev || prev === status) return
    patch(app.id, { status })
    pushToast({ kind: 'undo', msg: `Moved to ${STAGE[status]?.label || status}.`, action: 'Undo',
      onAction: () => patch(app.id, { status: prev, undo: true }) })
  }
  const bulkUndo = async (prev) => {
    if (!prev.length) return
    const groups = new Map()
    prev.forEach((p) => { if (!groups.has(p.status)) groups.set(p.status, []); groups.get(p.status).push(p.id) })
    try {
      for (const [status, ids] of groups) await api.post('/applications/bulk-update', { ids, status, undo: true })
      load(); window.dispatchEvent(new CustomEvent('jn:counts-changed'))
      pushToast({ kind: 'success', msg: `Restored ${prev.length} application${prev.length === 1 ? '' : 's'}.` })
    } catch (e) { console.error(e); pushToast({ kind: 'error', msg: `Could not undo ${prev.length} application${prev.length === 1 ? '' : 's'}` + errSuffix(e) }); load() }
  }
  const bulkStatus = async (status) => {
    const moving = selectedRows.filter((a) => a.status !== status)
    if (!moving.length || bulkBusy) return
    const ids = moving.map((a) => a.id)
    const prev = moving.map((a) => ({ id: a.id, status: a.status }))   // snapshot before the write
    setBulkBusy(true); setChecked(new Set())
    // Optimistic, and each row's patchSeq is bumped first: a single-row PATCH still
    // in flight on one of these rows must not land afterwards and win.
    ids.forEach((id) => { patchSeq.current[id] = (patchSeq.current[id] || 0) + 1 })
    setApps((p) => p.map((a) => (ids.includes(a.id) ? { ...a, status, updated_at: new Date().toISOString() } : a)))
    try {
      await api.post('/applications/bulk-update', { ids, status })
      load(); window.dispatchEvent(new CustomEvent('jn:counts-changed'))
      pushToast({ kind: 'undo', msg: `Moved ${ids.length} to ${STAGE[status].label}.`, action: 'Undo', onAction: () => bulkUndo(prev) })
    } catch (e) {
      console.error(e); pushToast({ kind: 'error', msg: `Could not move ${ids.length} application${ids.length === 1 ? '' : 's'}` + errSuffix(e) }); load()
    } finally { setBulkBusy(false) }
  }

  const canAddInterview = !intBusy && (!!intWhat.trim() || !!intWhen)   // a blank form adds nothing
  const addInterview = async () => {
    if (!d || !canAddInterview) return
    setIntBusy(true)
    try {
      await api.post(`/applications/${d.id}/interviews`, {
        // datetime-local is wall-clock in the viewer's zone; send an instant so the server's UTC store round-trips
        what: intWhat.trim() || 'Interview', when_at: intWhen ? new Date(intWhen).toISOString() : null,
        where_text: intWhere.trim() || null, status: 'scheduled', prep: intPrep.trim() || null,
      })
      setIntForm(false); setIntWhat(''); setIntWhen(''); setIntWhere(''); setIntPrep('')
      load()   // refresh interviews without forcing selection — the interview endpoints don't return the parent application
    } catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Could not add the interview' + errSuffix(e) }) }
    finally { setIntBusy(false) }
  }
  const delInterview = async (iv) => {
    try {
      await api.delete(`/applications/interviews/${iv.id}`); load()
      // no confirm — an undo toast re-creates the interview from the row we still hold
      pushToast({ kind: 'undo', msg: `Removed “${iv.what || 'Interview'}”`, action: 'Undo', onAction: async () => {
        try { await api.post(`/applications/${d.id}/interviews`, { what: iv.what, when_at: iv.when_at, where_text: iv.where_text, status: iv.status || 'scheduled', prep: iv.prep }); load() }
        catch (e) { pushToast({ kind: 'error', msg: 'Could not restore the interview' + errSuffix(e) }) }
      } })
    }
    catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Could not remove the interview' + errSuffix(e) }) }
  }
  // ISO instant → the wall-clock string <input type="datetime-local"> wants,
  // in the viewer's own zone — the mirror of what addInterview sends.
  const toLocalInput = (iso) => {
    if (!iso) return ''
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return ''
    const p = (n) => String(n).padStart(2, '0')
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`
  }
  const openIvEdit = (iv) => {
    setIntForm(false)
    setEditIv(iv.id)
    setIvDraft({ what: iv.what || '', when: toLocalInput(iv.when_at), where: iv.where_text || '', prep: iv.prep || '' })
  }
  const saveInterview = async () => {
    if (!d || !editIv || intBusy) return
    setIntBusy(true)
    try {
      await api.patch(`/applications/interviews/${editIv}`, {
        what: ivDraft.what.trim() || 'Interview',
        when_at: ivDraft.when ? new Date(ivDraft.when).toISOString() : null,
        where_text: ivDraft.where.trim() || null,
        prep: ivDraft.prep.trim() || null,
      })
      setEditIv(null); load()
    } catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Could not save the interview' + errSuffix(e) }) }
    finally { setIntBusy(false) }
  }
  const toggleInterview = async (iv) => {
    try { await api.patch(`/applications/interviews/${iv.id}`, { status: iv.status === 'done' ? 'scheduled' : 'done' }); load() }
    catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Could not update the interview' + errSuffix(e) }) }
  }
  const openPrep = async () => {
    if (!d) return
    closeAll(); setPrep('loading'); setCopied(false)
    try { const { data } = await api.get(`/applications/${d.id}/prep`); setPrep({ text: data.text }) }
    catch (e) {
      console.error(e)
      setPrep({ text: `Could not build the prep handover: ${e.message}${errSuffix(e)}`, failed: true })
      pushToast({ kind: 'error', msg: 'Could not build the prep handover' + errSuffix(e) })
    }
  }
  // "Copied ✓" only after the write actually resolved; nothing to copy
  // while the bundle is still loading or after it failed
  const copyPrep = async () => {
    if (prep === 'loading' || prep?.failed) return
    try {
      await navigator.clipboard.writeText(prep?.text || '')
      setCopied(true); timers.current.push(setTimeout(() => setCopied(false), 1800))
    } catch (e) {
      console.error(e)
      pushToast({ kind: 'error', msg: 'Could not copy — select the text and copy it manually' })
    }
  }

  // history from real status_transitions + the Gmail timestamp
  const history = useMemo(() => {
    if (!d) return []
    const h = (d.status_transitions || []).map((t) => ({
      what: `Moved to ${STAGE[t.to]?.label || t.to}`, at: t.at,
      dot: STAGE[t.to]?.dot || 'var(--line-strong)',
    }))
    if (d.last_email_received) h.push({ what: 'Reply detected in Gmail', at: d.last_email_received, dot: 'var(--line-strong)' })
    if (d.applied_at) h.push({ what: `Applied with ${d.tailored_resume_name || d.cv_version_used || d.best_cv || 'unknown résumé'}`, at: d.applied_at, dot: 'var(--line-strong)' })
    if (d.discovered_at) h.push({ what: `Discovered via ${srcLabel(d.source, apifyBoards)}`, at: d.discovered_at, dot: 'var(--line-strong)' })
    return h.sort((a, b) => new Date(b.at) - new Date(a.at))
  }, [d])

  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* header */}
      <HeaderRow as="header" pad="22px 30px 16px 24px" line="none" align="flex-end" style={{ gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <PageTitle>Applications</PageTitle>
          {/* integer line-height: at the inherited 1.5 this span is 19.5px, which
              lands the whole list pane on a half pixel and every row on x.25 */}
          {/* ui: keep — the count line is 13/20px, off the 11.5 helper step; integer line-height keeps the pane on whole pixels */}
          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{countLine}</span>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          {!__DEMO__ && <Button variant="secondary" onClick={exportCsv} busy={exporting} disabled={!apps.length}
            title="Download all applications as a CSV file">Export CSV</Button>}
          <Button onClick={() => { closeAll(); setLogOpen(true) }}>+ Log application</Button>
        </div>
      </HeaderRow>

      {/* toolbar */}
      <HeaderRow pad="0 30px 14px 24px" align="center" style={{ gap: 8 }}>
        {/* ui: keep — search field wrapper (Input role), not a pill; h32 tracks ui.jsx's boxed SearchInput so the two read as one control */}
        <div className="v2-fieldwrap" style={{ flex: '0 1 210px', minWidth: 0, height: 32, padding: '0 12px', border: '1px solid var(--edge)', background: 'var(--surface)', borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', gap: 7 }}>
          {/* ui: keep — the search field's own ⌕ glyph, on the control's icon scale (like the ▾ carets), not a helper sub-line */}
          <span style={{ flex: '0 0 auto', fontSize: 11, color: 'var(--muted)' }}>⌕</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title or company…"
            style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', outline: 'none', fontFamily: 'var(--sans)', fontSize: 12, color: 'var(--text)' }} />
        </div>

        <span style={{ position: 'relative', flex: '0 0 auto', display: 'flex' }} onClick={(e) => e.stopPropagation()}>
          <Pill on={openFlt === 'company' || !!companies.length} ariaExpanded={openFlt === 'company'} ariaHaspopup="menu"
            onClick={() => setOpenFlt(openFlt === 'company' ? null : 'company')}>
            Company{companies.length ? ` · ${companies.length}` : ''}<span style={{ fontSize: 10, opacity: 0.6 }}>▾</span>
          </Pill>
          {openFlt === 'company' && (
            <Menu ariaLabel="Filter by company" className="v2-scroll" onDismiss={() => setOpenFlt(null)} style={{ ...POPOVER, left: 0, marginTop: 5, width: 240, maxHeight: 340, overflow: 'auto' }}>
              {['live', 'closed'].map((band) => companyOpts[band].map(([name, e], i) => {
                const on = companies.includes(name)
                const first = band === 'closed' && i === 0 && companyOpts.live.length > 0
                return (
                  <MenuItem key={name} ellipsis hint={e.n} hintMono divider={first}
                    title={band === 'closed' ? 'Every application here is rejected' : undefined}
                    onClick={() => setCompanies((p) => on ? p.filter((x) => x !== name) : [...p, name])}
                    style={{ ...(band === 'closed' ? { color: 'var(--muted)' } : null), ...(first ? { marginTop: 5, paddingTop: 10 } : null) }}
                    icon={<Check checked={on} />}>
                    {name}
                  </MenuItem>
                )
              }))}
            </Menu>
          )}
        </span>

        {/* the Feed's head-row hint, over the list column: this list has no head row
            of its own, so it rides along with the filters */}
        <span style={{ flex: '0 0 auto', fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: '.02em', color: 'var(--muted)', whiteSpace: 'nowrap' }}>⇧ range · {PICK_KEY} pick</span>

        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {visible.length !== apps.length && <Helper style={{ whiteSpace: 'nowrap' }}>{visible.length} of {apps.length} shown</Helper>}
          <span style={{ position: 'relative', display: 'flex' }} onClick={(e) => e.stopPropagation()}>
            {/* ui: keep — a menu disclosure trigger (muted 12.5 + value + caret), not a link: opens the Sort menu, carries the trigger's own hover */}
            <div onClick={() => setOpenFlt(openFlt === 'sort' ? null : 'sort')} className="v2-hover-accent-text" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'var(--muted)', cursor: 'pointer' }}>
              Sort<span style={{ color: 'var(--text-2)', fontWeight: 500 }}>{SORTS.find((s) => s[0] === sortBy)?.[1]}</span><span style={{ fontSize: 10 }}>▾</span>
            </div>
            {openFlt === 'sort' && (
              <Menu ariaLabel="Sort applications" onDismiss={() => setOpenFlt(null)} style={{ ...POPOVER, right: 0, marginTop: 8, width: 190 }}>
                {SORTS.map(([id, label]) => {
                  const on = sortBy === id
                  return (
                    <MenuItem key={id} selected={on} hint={on ? '✓' : null}
                      onClick={() => { setSortBy(id); setOpenFlt(null) }}>{label}</MenuItem>
                  )
                })}
              </Menu>
            )}
          </span>
        </span>
      </HeaderRow>

      {/* split body */}
      {/* position:relative — the bulk bar below floats over the list column, and the
          list column is itself the scroller (a bar inside it would scroll away) */}
      <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
        {/* list */}
        {/* --list-well: transparent everywhere but win98, where the list column is a
            sunken #dfdfdf well (round-6 addendum) — same hook as the Feed's. */}
        {/* userSelect:none — ⇧-click is a row range here, not a text range */}
        <div className="v2-scroll" style={{ flex: '0 0 472px', borderRight: '1px solid var(--line)', background: 'var(--list-well)', overflow: 'auto', padding: '6px 14px 14px 22px', display: 'flex', flexDirection: 'column', minHeight: 0, userSelect: 'none', WebkitUserSelect: 'none' }}>
          {/* Nothing about the list is drawn before /applications settles: the four
              stage headers would otherwise paint with NBSP counts under a title that
              already says how many there are, and the row groups would fill in one
              at a time. The shell around this scroller (title, count line, toolbar)
              holds its own boxes, so only this pane waits. `loaded` goes true on a
              FAILED load too (`load()` catches and resolves), which is what hands the
              error state below its turn. */}
          {!loaded ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '34px 8px' }}><Spinner /></div>
          ) : STAGES.map((st) => {
            const rows = visible.filter((a) => groupOf(a.status) === st.id)
            const shut = !!closed[st.id]
            return (
              <React.Fragment key={st.id}>
                {/* collapsible headers wash to --surface-2 on hover (theme.css .v2-hover-accent) */}
                <SectionHead boxed caret="pin" open={!shut} onToggle={() => setClosed((p) => ({ ...p, [st.id]: !p[st.id] }))}
                  style={{ gap: 8, padding: '12px 8px 5px', lineHeight: '16px' }}>
                  <Dot style={{ background: st.dot }} />
                  <Label>{st.label}</Label>
                  <Mono tone="faint">{!loaded ? NBSP : loadErr ? DASH : rows.length}</Mono>
                </SectionHead>
                {!shut && rows.map((a) => {
                  const stale = isStale(a)
                  const unknownTitle = !a.title || a.title === 'Unknown Role'
                  const on = checked.has(a.id)   // in the bulk selection, which has no Row state of its own
                  // selection is `Row selected` and nothing else — a background wash, no
                  // accent bar and no left-pad compensation, so text stays on the same axis.
                  // A bulk-picked row borrows the same wash (the Feed's `--row-selected` tint).
                  return (
                    <Row key={a.id} selected={sel === a.id} onClick={(e) => rowClick(e, a)} className="v2-arow"
                      style={{ position: 'relative', gap: 8, flex: '0 0 46px', marginBottom: 3, ...(on ? { backgroundColor: 'var(--row-selected)' } : null) }}>
                      {/* ui: keep — the Feed's bulk tick, at the same -4/-3 offsets. With no
                          score ring (or any other leading element) to hang off, it pins to the
                          row's own top-left corner, and the 2px --surface knock-out ring is what
                          lifts it off both the row and the gutter it half sits in. */}
                      {on && <GlyphBadge style={{ position: 'absolute', left: -4, top: -3, border: '2px solid var(--surface)', fontSize: 'var(--t-9)' }}>✓</GlyphBadge>}
                      {/* lineHeight:normal — the design is authored at the browser default;
                          Tailwind's preflight sets 1.5 on <html>, which would inflate the block */}
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 'normal' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
                          {/* S5 / P1: `v2-rowink` lets a SELECTED row's --row-selected-ink
                              reach its text (theme.css, the opaque-selection gate — it
                              matches nothing in the default theme). The ✉ opts in only
                              when it is actually showing: it HIDES itself with
                              `color:transparent`, so forcing the selection ink onto it
                              unconditionally would reveal a glyph that means "no reply". */}
                          <span title={a.title || 'Unknown Role'} className="v2-rowink" style={{ flex: '0 1 auto', minWidth: 0, fontSize: 12.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: unknownTitle || a.status === 'rejected' ? 'var(--muted)' : 'var(--text)' }}>{a.title || 'Unknown Role'}</span>
                          {/* lineHeight 1: with the row's inherited `normal` this 10px
                              glyph box was 12px under Public Sans and 11px under Inter */}
                          <span title="Reply detected in Gmail" className={(a.last_email_received || a.last_email_snippet) ? 'v2-rowink' : undefined} style={{ flex: '0 0 auto', fontSize: 10, lineHeight: 1, color: (a.last_email_received || a.last_email_snippet) ? 'var(--accent)' : 'transparent' }}>✉</span>
                        </div>
                        <Helper title={companyOf(a)} className="v2-rowink" style={{ color: companyOf(a) === 'Unknown Company' ? 'var(--edge)' : 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{companyOf(a)}</Helper>
                      </div>
                      <Helper size="xs" mono className="v2-rowink" title={stale ? `No movement for ${daysSince(a.updated_at)} days` : `Last activity ${daysSince(a.updated_at)}d ago`}
                        style={{ flex: '0 0 30px', textAlign: 'right', color: stale ? 'var(--warn)' : 'var(--muted)' }}>{daysSince(a.updated_at)}d</Helper>
                    </Row>
                  )
                })}
              </React.Fragment>
            )
          })}
          {loaded && visible.length === 0 && (loadErr ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '34px 8px' }}>
              {/* ui: keep — the empty-state's 13px --bad headline, off the helper step */}
              <span style={{ fontSize: 13, color: 'var(--bad)' }}>Couldn’t load your applications</span>
              <Helper style={{ textAlign: 'center' }}>{loadErr}</Helper>
              <Link onClick={() => load()} style={{ paddingTop: 2 }}>Try again</Link>
            </div>
          ) : (
            <div style={{ padding: '34px 8px', textAlign: 'center', fontSize: 12.5, color: 'var(--muted)' }}>
              {apps.length === 0 ? 'No applications yet — mark a job applied in the Feed, or log one here.' : 'Nothing matches those filters.'}
            </div>
          ))}
        </div>

        {/* detail */}
        {d ? <Detail d={d} history={history} menuOpen={menuOpen} setMenuOpen={setMenuOpen}
          onStage={(s) => stageWithUndo(d, s)} onNotes={(v, now) => saveNotes(d.id, v, now)}
          onDelete={() => remove(d)} navigate={navigate}
          intForm={intForm} setIntForm={setIntForm} intWhat={intWhat} setIntWhat={setIntWhat}
          intWhen={intWhen} setIntWhen={setIntWhen} intWhere={intWhere} setIntWhere={setIntWhere}
          intPrep={intPrep} setIntPrep={setIntPrep} intBusy={intBusy}
          editIv={editIv} setEditIv={setEditIv} ivDraft={ivDraft} setIvDraft={setIvDraft}
          openIvEdit={openIvEdit} saveInterview={saveInterview}
          addInterview={addInterview} canAddInterview={canAddInterview} delInterview={delInterview} toggleInterview={toggleInterview} openPrep={openPrep} />
          /* "Select an application." is a verdict about a list that has loaded; while
             it is still loading the same box holds a Spinner instead. Identical box
             either way, so the settled frame does not move. */
          : <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--surface)', color: 'var(--muted)', fontSize: 13 }}>{loaded ? 'Select an application.' : <Spinner />}</div>}

        {/* Bulk bar — the Feed's, over the list column. It is the split body's LAST
            child on purpose: the list scroller's next sibling has to stay the detail
            pane (tests/e2e/case_apps_select.py finds the pane that way), so the bar is
            positioned over the 472px list column instead of sitting next to it. */}
        {checked.size > 0 && (
          <div style={{ position: 'absolute', left: 0, bottom: 14, width: 472, zIndex: 25, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
            {/* ui: keep — floating bulk bar is a pill-shaped *bar* on --rail with --shadow-pop; no primitive owns a bar */}
            <div className="v2-bulkbar" style={{ pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 6, padding: '7px 8px 7px 14px', background: 'var(--rail)', borderRadius: 'var(--radius-control)', boxShadow: 'var(--shadow-pop)' }}>
              <span style={{ fontSize: 12, color: 'var(--rail-ink)', fontWeight: 600, whiteSpace: 'nowrap' }}>{checked.size} selected</span>
              <div className="v2-bulksep" style={{ width: 1, height: 16, background: 'var(--on-rail-sep)', margin: '0 3px' }} />
              {STAGES.map((st) => {
                // a stage every picked row is already in has nothing to do: dimmed and inert,
                // rather than gone — the four stages are one row of controls and must not reflow.
                const n = selectedRows.filter((a) => a.status !== st.id).length
                const done = n === 0
                // ui: keep — RAIL_BTN controls (--rail-ink on --on-rail-line); the Pill tokens are for light surfaces
                return (
                  <div key={st.id} onClick={done ? undefined : () => bulkStatus(st.id)} className={done ? undefined : 'v2-onrail v2-ctl'}
                    title={done ? `All selected are already in ${st.label}` : `Move ${n} to ${st.label}`}
                    style={{ ...RAIL_BTN, ...(done ? { opacity: 0.4, cursor: 'default' } : null) }}>{st.label}</div>
                )
              })}
              <div onClick={() => setChecked(new Set())} className="v2-onrail" title="Clear the selection" style={{ width: 27, height: 27, borderRadius: 'var(--radius-control)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--on-rail-dim)', cursor: 'pointer' }}>✕</div>
            </div>
          </div>
        )}
      </div>

      {prep && <PrepModal prep={prep} company={d ? companyOf(d) : ''} copied={copied} onCopy={copyPrep} onClose={() => setPrep(null)} />}
      {/* dropLog(), not a bare setLogOpen(false): a save unmounts the form, so the dirty flag
          must go with it or the next Escape offers to discard a form that no longer exists. */}
      {/* the first load(id) forces open the just-logged application (nothing else could be
          selected yet); the 5s follow-up (picking up a still-processing score) must NOT
          force it again — the user may have moved on by then — so it's a plain load(). */}
      {logOpen && <LogModal onClose={closeLog} onDirty={(v) => { logDirty.current = v }} onSaved={(id) => { dropLog(); load(id); setTimeout(() => load(), 5000); window.dispatchEvent(new CustomEvent('jn:counts-changed')) }}
        // a feed job has no row on this screen — hand it to the Feed, where its status lives
        onJobSaved={(jobId, existing) => { dropLog(); pushToast({ kind: 'progress', msg: existing ? 'Already in the Job Feed — opened it.' : 'Added to the Job Feed.' }); window.dispatchEvent(new CustomEvent('jn:counts-changed')); navigate(`/feed?job=${jobId}`) }}
        pushToast={pushToast} />}
      {confirm && <ConfirmDialog {...confirm} onCancel={() => setConfirm(null)} />}
      <ToastStack toasts={toasts} onClose={dismissToast} />
    </div>
  )
}

// ── detail pane ──────────────────────────────────────────────────────────────
function Detail({ d, history, menuOpen, setMenuOpen, onStage, onNotes, onDelete, navigate,
                  intForm, setIntForm, intWhat, setIntWhat, intWhen, setIntWhen,
                  intWhere, setIntWhere, intPrep, setIntPrep, intBusy,
                  // interview editor state lives in the parent (its Escape handler clears it); Detail is a
                  // separate closure, so each of these arrives as a prop, like canAddInterview.
                  editIv, setEditIv, ivDraft, setIvDraft, openIvEdit, saveInterview,
                  addInterview, canAddInterview, delInterview, toggleInterview, openPrep }) {
  const meta = [fmtSalary(d.salary_min, d.salary_max), d.location].filter(Boolean).join(' · ') || 'No posting details captured'
  const cv = d.tailored_resume_name || d.cv_version_used || d.best_cv || 'unknown résumé'
  const ivs = d.interviews || []

  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)', minHeight: 0 }}>
      {/* header block */}
      <HeaderRow align="stretch" pad="16px 26px 14px" style={{ flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Label>
              {d.short_id ? `#${d.short_id} · ` : ''}{d.company_canonical || d.company}
            </Label>
            {/* ui: keep — serif 23/26px: the detail title's own step, between Heading's 22 and the 30px page title */}
            <span style={{ fontFamily: 'var(--serif)', fontSize: 23, fontWeight: 400, letterSpacing: '-.02em', lineHeight: '26px', textWrap: 'pretty' }}>
              {d.title || 'Unknown Role'}
              {(d.last_email_received || d.last_email_snippet) &&
                <span title="Reply detected in Gmail" style={{ marginLeft: 8, fontSize: 13, color: 'var(--accent)', verticalAlign: 'middle' }}>✉</span>}
            </span>
            {/* ui: keep — a 12.5/18px sentence, and the résumé link inside it inherits that run; Link's 11.5/500/17px would break the line */}
            <span style={{ fontSize: 12.5, lineHeight: '18px', color: 'var(--muted)' }}>
              {meta} · applied with <span onClick={() => d.tailored_resume_id && navigate(`/resumes/${d.tailored_resume_id}`)}
                title={d.tailored_resume_id ? 'Open the tailored résumé' : 'No tailored résumé for this job'}
                style={{ color: d.tailored_resume_id ? 'var(--accent)' : 'var(--text-2)', fontWeight: d.tailored_resume_id ? 500 : 400, cursor: d.tailored_resume_id ? 'pointer' : 'default' }}>{cv}{d.tailored_resume_id ? ' ↗' : ''}</span>
            </span>
          </div>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 4, position: 'relative' }} onClick={(e) => e.stopPropagation()}>
            {/* Round 9: the three header actions are primitives. The two anchors
                were hand-drawn only because "Button renders a div" — `Button href`
                (round 9) renders the real <a>, so ⌘/middle-click still opens the
                posting — and the ⋯ is IconButton's bordered small size, whose
                --pill-on-* trio is exactly what the open state drew by
                hand. Height is the one override (this header's 30, not sm's 33);
                the padding is now sm's 15px rather than ACT_BTN's 14. */}
            {d.has_cached_page && <Button variant="secondary" size="sm"
              {...(__DEMO__ ? { onClick: () => openDemoSnapshot(d.job_id) } : { href: `/api/jobs/${d.job_id}/cached-page`, target: '_blank' })}
              title="Snapshot of the posting from application day" style={{ height: 30 }}>Cached</Button>}
            {d.url && <Button variant="secondary" size="sm" href={d.url} target="_blank"
              title="Open the live posting" style={{ height: 30 }}>Live ↗</Button>}
            <IconButton size={25} on={menuOpen} hover="v2-bd" title="More actions"
              onClick={() => setMenuOpen((v) => !v)} style={{ width: 30, height: 30 }}>⋯</IconButton>
            {menuOpen && (
              <Menu ariaLabel="Application actions" onDismiss={() => setMenuOpen(false)} style={{ ...POPOVER, right: 0, marginTop: 4, width: 226, textAlign: 'left' }}>
                {[['☰', 'View job in feed', () => navigate(`/feed?job=${d.job_id}`)],
                  ...(d.has_cover_letter ? [['✎', 'Open cover letter', () => navigate(`/cover-letters?job=${d.job_id}`)]] : [])].map(([g, label, act]) => (
                  <MenuItem key={label} icon={g} onClick={() => { setMenuOpen(false); act() }}>{label}</MenuItem>
                ))}
                <MenuItem danger icon="✕" onClick={onDelete}>Delete application</MenuItem>
              </Menu>
            )}
          </div>
        </div>

        {/* stage stepper: Segmented lg cells (h34) with per-stage dot as dotColor; Rejected closes in `bad` tone */}
        <Segmented size="lg" gap={6} ariaLabel="Application stage" value={d.status} onChange={onStage}
          options={STAGES.map((s) => ({ value: s.id, label: s.label, hint: s.hint, dotColor: s.dot, tone: s.id === 'rejected' ? 'bad' : 'accent' }))} />
      </HeaderRow>

      {/* body */}
      <div className="v2-scroll" style={{ flex: 1, overflow: 'auto', padding: '18px 26px', display: 'flex', flexWrap: 'wrap', gap: 24, minHeight: 0 }}>
        <div style={{ flex: '1.2 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 15 }}>

          {(d.last_email_received || d.last_email_snippet) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <Label>Last email · Gmail detection</Label>
              <div style={{ padding: '10px 12px', borderLeft: '2px solid var(--accent)', background: 'var(--bg)', borderRadius: '0 8px 8px 0', fontSize: 12.5, fontStyle: 'italic', lineHeight: '19px', color: 'var(--text-2)', textWrap: 'pretty' }}>{d.last_email_snippet ? `“${d.last_email_snippet}”` : 'A reply was detected, but no snippet was stored.'}</div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Label>Interviews · {ivs.length}</Label>
              <Pill size="sm" onClick={openPrep} style={{ marginLeft: 'auto' }}
                title="Builds one text block with the role, your résumé, the posting and the questions to ask, to paste into any AI chat">
                <CopyGlyph />Generate prep handover for AI
              </Pill>
            </div>
            {ivs.map((iv) => (
              <Card key={iv.id} style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: editIv === iv.id ? 8 : 3, ...(editIv === iv.id ? { borderColor: 'var(--accent)' } : { background: 'var(--bg)' }) }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {/* row text opens the editor; the status chip and ✕ keep their own click behavior */}
                  <span onClick={() => (editIv === iv.id ? setEditIv(null) : openIvEdit(iv))} title={editIv === iv.id ? 'Close without saving' : 'Edit this interview'} style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer' }}>{iv.what}</span>
                  {/* ui: keep — an uppercase status badge with a background + r99: the `Tag` role, not a Label */}
                  <span onClick={() => toggleInterview(iv)} title="Toggle scheduled / done" style={{ fontSize: 9.5, letterSpacing: '.06em', textTransform: 'uppercase', padding: '2px 7px', borderRadius: 'var(--radius-control)', cursor: 'pointer', background: iv.status === 'scheduled' ? 'var(--accent-soft)' : 'var(--surface-2)', color: iv.status === 'scheduled' ? 'var(--good)' : 'var(--text-2)' }}>{iv.status}</span>
                  {/* ui: keep — a ✕ with a padded, rounded hover target so the --hover-bad wash reads as a box; RemoveX draws no box */}
                  <span onClick={() => delInterview(iv)} title="Remove this interview" className="v2-hover-bad" style={{ fontSize: 11, color: 'var(--muted)', cursor: 'pointer', padding: 2, borderRadius: 'var(--radius-inline)' }}>✕</span>
                </div>
                {editIv === iv.id ? (
                  <>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <Label>What</Label>
                      <Input autoFocus value={ivDraft.what} onChange={(t) => setIvDraft((v) => ({ ...v, what: t }))} placeholder="e.g. System design round" ariaLabel="What" />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                        <Label>When</Label>
                        <Input type="datetime-local" value={ivDraft.when} onChange={(t) => setIvDraft((v) => ({ ...v, when: t }))} ariaLabel="When" style={{ minWidth: 0 }} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                        <Label>Where</Label>
                        <Input value={ivDraft.where} onChange={(t) => setIvDraft((v) => ({ ...v, where: t }))} placeholder="Zoom · Onsite — London" ariaLabel="Where" style={{ minWidth: 0 }} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <Label>Prep note · optional</Label>
                      <Input value={ivDraft.prep} onChange={(t) => setIvDraft((v) => ({ ...v, prep: t }))} placeholder="Who I'm meeting, what to revise…" ariaLabel="Prep note" />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <Helper>Escape cancels</Helper>
                      <Button variant="secondary" size="xs" onClick={() => setEditIv(null)} style={{ marginLeft: 'auto' }}>Cancel</Button>
                      <Button size="xs" onClick={saveInterview} busy={intBusy}>{intBusy ? 'Saving…' : 'Save'}</Button>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Helper's onClick (with kb()) replaces a hand-written span here */}
                    <Helper size="xs" mono onClick={() => openIvEdit(iv)} title="Edit this interview">
                      {[fmtWhen(iv.when_at), iv.where_text].filter(Boolean).join(' · ') || 'Unscheduled'}
                    </Helper>
                    {iv.prep && <span onClick={() => openIvEdit(iv)} style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--text-2)', textWrap: 'pretty', cursor: 'pointer' }}>{iv.prep}</span>}
                  </>
                )}
              </Card>
            ))}
            {intForm ? (
              <Card style={{ display: 'flex', flexDirection: 'column', gap: 8, borderColor: 'var(--accent)', padding: '10px 12px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Label>What</Label>
                  <Input value={intWhat} onChange={setIntWhat} placeholder="e.g. System design round" ariaLabel="What" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                    <Label>When</Label>
                    <Input type="datetime-local" value={intWhen} onChange={setIntWhen} ariaLabel="When" style={{ minWidth: 0 }} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                    <Label>Where</Label>
                    <Input value={intWhere} onChange={setIntWhere} placeholder="Zoom · Onsite — London" ariaLabel="Where" style={{ minWidth: 0 }} />
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Label>Prep note · optional</Label>
                  <Input value={intPrep} onChange={setIntPrep} placeholder="Who I'm meeting, what to revise…" ariaLabel="Prep note" />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7 }}>
                  <Button variant="secondary" size="xs" onClick={() => { setIntForm(false); setIntWhat(''); setIntWhen(''); setIntWhere(''); setIntPrep('') }}>Cancel</Button>
                  <Button size="xs" onClick={addInterview} disabled={!canAddInterview}>Add interview</Button>
                </div>
              </Card>
            ) : (
              <DashedAdd big onClick={() => setIntForm(true)} style={{ gap: 7 }}>+ Add interview</DashedAdd>
            )}
          </div>


          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <Label>Notes · autosaves</Label>
            {/* rows={2} keeps the intrinsic height (2×19+13=51) under the 64px floor, so minHeight is what renders.
                At rows={3} the intrinsic height wins and the floor becomes dead code. */}
            <Textarea key={d.id} defaultValue={d.notes || ''} onChange={(t) => onNotes(t)}
              onBlur={(e) => onNotes(e.target.value, true)} placeholder="Notes…" ariaLabel="Notes"
              rows={2} style={{ minHeight: 64 }} />
          </div>
        </div>

        {/* history rail */}
        <div style={{ flex: '1 0 250px', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 6 }}>   {/* wraps under the content when the pane is narrow */}
          <Label>History</Label>
          {history.map((h, i) => (
            <div key={i} style={{ display: 'flex', gap: 10 }}>
              <div style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <Dot size={8} style={{ background: h.dot, marginTop: 4 }} />
                {i < history.length - 1 && <span style={{ width: 1, flex: 1, background: 'var(--line)' }} />}
              </div>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, paddingBottom: 12 }}>
                <span style={{ fontSize: 12.5, lineHeight: '18px', color: 'var(--text)' }}>{h.what}</span>
                <Helper size="xs" mono>{ago(h.at)}</Helper>
              </div>
            </div>
          ))}
          {/* ui: keep — the empty rail sits on the history entries' own 12/18px line rhythm (matching 12.5/18px event lines), not the helper step */}
          {history.length === 0 && <span style={{ fontSize: 12, lineHeight: '18px', color: 'var(--muted)' }}>No history recorded yet.</span>}
        </div>
      </div>
    </div>
  )
}

// ── prep modal ───────────────────────────────────────────────────────────────
function PrepModal({ prep, company, copied, onCopy, onClose }) {
  const busy = prep === 'loading' || prep?.failed === true
  return (
    // escape={false}: this screen closes every overlay from one handler that stands down while
    // a ConfirmDialog is up; a second listener here would close this modal under that confirm.
    <ModalPanel width={640} title={`Prep handover — ${company}`} onClose={onClose} escape={false} zIndex={60} style={{ maxHeight: 640, overflow: 'hidden' }}>
        <HeaderRow variant="compact" align="center" style={{ gap: 10 }}>
          <Heading className="v2-dialogtitle">Prep handover — {company}</Heading>
          <Helper>paste into the AI of your choice</Helper>
          <IconButton onClick={onClose} title="Close" style={{ marginLeft: 'auto' }}>✕</IconButton>
        </HeaderRow>
        <div className="v2-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0, padding: '14px 22px', background: 'var(--bg)' }}>
          <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '18px', color: 'var(--text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {prep === 'loading' ? 'Building the prep handover…' : prep.text}
          </pre>
        </div>
        <FooterRow variant="compact" bg="page">
          <Helper>Edit the questions added at the end in Settings → AI</Helper>
          <Button variant="secondary" size="sm" onClick={onClose} style={{ marginLeft: 'auto' }}>Close</Button>
          <Button size="sm" onClick={onCopy} busy={busy}>
            <CopyGlyph />{copied ? 'Copied ✓' : 'Copy to clipboard'}
          </Button>
        </FooterRow>
    </ModalPanel>
  )
}

// ── log-application modal ────────────────────────────────────────────────────
function LogModal({ onClose, onSaved, onJobSaved, pushToast, onDirty }) {
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [company, setCompany] = useState('')
  const [resumes, setResumes] = useState([])
  const [cv, setCv] = useState('')                  // a résumé id: the API takes the name, the tailor call the id
  const [status, setStatus] = useState('applied')
  const [when, setWhen] = useState(() => { const t = new Date(), p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}` })   // local date, not UTC
  const [notes, setNotes] = useState('')
  useEffect(() => { onDirty?.(!!(url.trim() || title.trim() || company.trim() || notes.trim())) }, [url, title, company, notes])
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const isApp = !LOG_JOB_STATUSES.includes(status)
  const cvName = resumes.find((r) => r.id === cv)?.name || ''

  // The chips are the modal's only way to attach a résumé; an empty list must not read as
  // "you have no résumés" when the user is just here to log an application.
  useEffect(() => { api.get('/resumes', { params: { is_base: true } }).then(({ data }) => setResumes(data || [])).catch((e) => { console.error(e); pushToast({ kind: 'error', msg: 'Could not load your résumés — log it now and attach one later.' }) }) }, [pushToast])

  // title/company captured in readUrl's closure at call time were often still empty, so a late
  // response overwrote what the user had typed; read the live draft off a ref, and drop stale responses.
  const draftRef = useRef({ title: '', company: '' })
  draftRef.current = { title, company }
  const urlRef = useRef('')

  // paste a URL → read title + company off the posting
  const readUrl = async (u) => {
    const target = u.trim()
    if (!target.startsWith('http')) return
    urlRef.current = target
    setReading(true)
    try {
      const { data } = await api.post('/applications/extract', { url: target })
      if (urlRef.current !== target) return                                  // a newer URL is in the field
      if (data.title && !draftRef.current.title.trim()) setTitle(data.title)
      if (data.company && !draftRef.current.company.trim()) setCompany(data.company)
      // an empty field after a refused read is the site's doing, not a parser miss
      if (data.blocked && !(data.title && data.company)) pushToast({ kind: 'progress', spin: false, msg: 'This site blocks automatic reading. Type the title and company.' })
    } catch (e) {
      if (urlRef.current !== target) return
      console.error(e); pushToast({ kind: 'error', msg: 'Could not read job details from that URL' + errSuffix(e) })
    } finally {
      if (urlRef.current === target) setReading(false)
    }
  }

  // Writes the row and reports {jobId, done}: `done` is what the screen does with it —
  // select the new application, or open the feed at the new job.
  const persist = async (attached) => {
    const body = { url: url.trim(), title: title.trim(), company: company.trim() }
    if (!isApp) {
      const { data } = await api.post('/jobs/manual', { ...body, status })
      return { jobId: data.id, done: () => onJobSaved(data.id, !data.created) }
    }
    const { data } = await api.post('/applications', {
      ...body,
      cv_version_used: attached || null, notes: notes.trim() || null,
      status, applied_at: when ? new Date(when + 'T12:00:00').toISOString() : null,   // local noon, never the previous UTC day
    })
    return { jobId: data.job_id, done: () => onSaved(data.id) }
  }

  // `tailorFrom` is a base résumé row {id, name}, or null for a plain save. The row is
  // saved first either way, because tailoring needs the job id.
  const submit = async (tailorFrom) => {
    if (!title.trim() || !company.trim() || !url.trim()) {
      pushToast({ kind: 'error', msg: !url.trim() ? 'The posting URL is required — it identifies the job' : 'Title and company are required' })
      const first = [url, title, company].findIndex((v) => !v.trim()); document.querySelectorAll('input[placeholder]')[first]?.focus()
      return
    }
    setBusy(true)
    try {
      const { jobId, done } = await persist(tailorFrom?.name || cvName)
      if (tailorFrom && jobId) {
        // A failed tailor must not lose the row that is already saved — report it and go on.
        try {
          await api.post('/resumes/tailor', { base_resume_id: tailorFrom.id, job_id: jobId })
          pushToast({ kind: 'progress', msg: `Tailoring ${tailorFrom.name} for "${title.trim()}"…` })
        } catch (e) { console.error(e); pushToast({ kind: 'error', msg: 'Saved, but tailoring could not start' + errSuffix(e) }) }
      }
      done()
    } catch (e) {
      const existing = e.response?.status === 409 ? e.response?.data?.detail?.application_id : null
      if (existing) { pushToast({ kind: 'progress', msg: 'Already logged — opened the existing application.' }); onSaved(existing); return }
      pushToast({ kind: 'error', msg: `Could not save this ${isApp ? 'application' : 'job'}` + errSuffix(e) }); setBusy(false)
    }
  }

  return (
    // escape={false}: as PrepModal — the screen owns Escape for its overlays.
    <ModalPanel width={520} title={isApp ? 'Log application' : 'Add job to feed'} onClose={onClose} escape={false} zIndex={60} style={{ overflow: 'hidden' }}>
        <HeaderRow align="stretch" style={{ flexDirection: 'column', gap: 3 }}>
          <Heading className="v2-dialogtitle">{isApp ? 'Log application' : 'Add job to feed'}</Heading>
          <Helper style={{ textWrap: 'pretty' }}>{isApp
            ? 'For applications made outside the app. Jobs marked Applied in the Feed are logged automatically.'
            : 'Adds the posting to the Job Feed at this status. No application, date or notes are stored.'}</Helper>
        </HeaderRow>
        <div className="v2-scroll" style={{ padding: '15px 22px', display: 'flex', flexDirection: 'column', gap: 12, maxHeight: 470, overflow: 'auto' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <Label>Posting URL{reading ? ' · reading…' : ''}</Label>
            <Input value={url} onChange={setUrl} onBlur={(e) => readUrl(e.target.value)} mono
              placeholder="Paste the job URL — title and company are read from it" ariaLabel="Posting URL" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
              <Label>Title</Label>
              <Input value={title} onChange={setTitle} placeholder="Senior Backend Engineer" ariaLabel="Title" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
              <Label>Company</Label>
              <Input value={company} onChange={setCompany} placeholder="Acme" ariaLabel="Company" />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Label>{isApp ? 'Applied with' : 'Tailor from'}</Label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
              {resumes.map((r) => {
                const on = cv === r.id
                return (
                  <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                    <Pill size="sm" on={on} onClick={() => setCv(on ? '' : r.id)}>{r.name}</Pill>
                    {/* the trigger sits opposite its résumé and saves first, since tailoring needs the job id */}
                    <Pill size="sm" disabled={busy} onClick={() => { setCv(r.id); submit(r) }}
                      title={`Save, then tailor a copy of ${r.name} for this job`}>
                      <span style={{ color: 'var(--ai)' }}>✦</span>Tailor
                    </Pill>
                  </div>
                )
              })}
            </div>
            <Helper>✦ saves the row first, then tailors a copy of that résumé in the background.</Helper>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <Label>Status</Label>
            <Segmented value={status} onChange={setStatus} ariaLabel="Status"
              options={LOG_STATUSES.map((s) => ({ value: s.id, label: s.label, hint: s.hint }))} />
          </div>
          {/* a feed job holds neither of these — the Job row has no date and no notes column */}
          {isApp && (<>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
              <Label>Applied on</Label>
              <Input type="date" value={when} onChange={setWhen} ariaLabel="Applied on" />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <Label>Notes</Label>
            <Textarea value={notes} onChange={setNotes} placeholder="Optional — referral, recruiter contact…"
              ariaLabel="Notes" rows={2} style={{ minHeight: 52 }} />
          </div>
          </>)}
        </div>
        <FooterRow bg="page">
          <Helper>A copy of the posting is saved with the {isApp ? 'application' : 'job'}</Helper>
          <Button variant="secondary" size="sm" onClick={onClose} style={{ marginLeft: 'auto' }}>Cancel</Button>
          <Button size="sm" onClick={() => submit(null)} busy={busy}>{busy ? 'Saving…' : (isApp ? 'Save application' : 'Save job')}</Button>
        </FooterRow>
    </ModalPanel>
  )
}
