// Every search mode the dashboard knows, in one place. The backend's table is
// backend/scraper/search_modes.py; backend/tests/test_search_modes.py fails when the two
// differ (keys and order, labels, extension, needsQuery, needsTerm, sources defaults), so change both.
// One mode per line, plain literals: the test reads this file with a regex.
export const SEARCH_MODES = [
  { key: 'keyword', label: 'Keyword (JobSpy)', badge: 'JOBSPY', cls: 'sm-keyword', extension: false, needsQuery: false, needsTerm: false, sources: ['linkedin', 'indeed', 'zip_recruiter', 'google'] },
  { key: 'levels_fyi', label: 'Levels.fyi', badge: 'LEVELS.FYI', cls: 'sm-levels', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'linkedin_personal', label: 'LinkedIn Personal', badge: 'LINKEDIN PERSONAL', cls: 'sm-lipersonal', extension: false, needsQuery: false, needsTerm: false, sources: ['recommended', 'top-applicant'] },
  { key: 'jobright', label: 'Jobright.ai', badge: 'JOBRIGHT.AI', cls: 'sm-jobright', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'freehire', label: 'freehire.me', badge: 'FREEHIRE.ME', cls: 'sm-freehire', extension: false, needsQuery: true, needsTerm: false, sources: [] },
  { key: 'apify', label: 'Apify', badge: 'APIFY', cls: 'sm-apify', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'caribbeanjobs', label: 'CaribbeanJobs.com', badge: 'CARIBBEANJOBS.COM', cls: 'sm-caribbeanjobs', extension: false, needsQuery: true, needsTerm: false, sources: [] },
  { key: 'trulyremote', label: 'TrulyRemoteWork.com', badge: 'TRULYREMOTEWORK.COM', cls: 'sm-trulyremote', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'creative', label: 'Creative boards', badge: 'CREATIVE', cls: 'sm-creative', extension: false, needsQuery: false, needsTerm: true, sources: ['behance', 'hollylist', 'wanacreate', 'dribbble', 'artstation', 'workwithindies'] },
  { key: 'thejobsapi', label: 'The Jobs API', badge: 'JOBS API', cls: 'sm-thejobsapi', extension: false, needsQuery: false, needsTerm: true, sources: [] },
  { key: 'himalayas', label: 'Himalayas', badge: 'HIMALAYAS', cls: 'sm-himalayas', extension: false, needsQuery: false, needsTerm: true, sources: [] },
  { key: 'eluta', label: 'Eluta', badge: 'ELUTA', cls: 'sm-eluta', extension: false, needsQuery: false, needsTerm: true, sources: [] },
  { key: 'hiring_cafe', label: 'hiring.cafe', badge: 'HIRING.CAFE', cls: 'sm-hiringcafe', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'remote_rocketship', label: 'Remote Rocketship', badge: 'ROCKETSHIP', cls: 'sm-rocketship', extension: false, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'linkedin_extension', label: 'LinkedIn Extension', badge: 'EXTENSION', cls: 'sm-extension', extension: true, needsQuery: false, needsTerm: false, sources: [] },
  { key: 'extension', label: 'Extension', badge: 'EXTENSION', cls: 'sm-extension', extension: true, needsQuery: false, needsTerm: false, sources: [] },
]

const BY_KEY = Object.fromEntries(SEARCH_MODES.map((m) => [m.key, m]))

export const modeOf = (key) => BY_KEY[key || 'keyword'] || null
// [key, label] for the Mode select: every mode a user can create (not the built-in extension ones).
export const MODE_OPTIONS = SEARCH_MODES.filter((m) => !m.extension).map((m) => [m.key, m.label])
export const isExtensionMode = (key) => !!modeOf(key)?.extension
// Every mode with a scraper has a Test.
export const isTestable = (key) => !!modeOf(key) && !modeOf(key).extension
export const needsQuery = (key) => !!modeOf(key)?.needsQuery
export const needsTerm = (key) => !!modeOf(key)?.needsTerm
// [badge label, badge class]; an unknown mode shows its own key.
export const modeBadge = (key) => {
  const m = modeOf(key)
  return m ? [m.badge, m.cls] : [String(key || '?').toUpperCase(), 'sm-extension']
}
// `sources` a search gets when it switches to this mode (Apify's first board comes from the API).
export const defaultSources = (key) => [...(modeOf(key)?.sources || [])]
