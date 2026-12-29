// Applications screen: the Export CSV button.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Applications from '../screens/Applications'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
const api = (await import('../api')).default

const APP = {
  id: 'a1', job_id: 'j1', status: 'applied', company: 'Acme', company_canonical: 'Acme', title: 'Engineer',
  applied_at: '2026-09-01T00:00:00+00:00', updated_at: '2026-09-01T00:00:00+00:00', status_transitions: [], interviews: [],
}
const mockApi = (applications, exported) => api.get.mockImplementation((path) => {
  if (path === '/applications') return Promise.resolve({ data: { total: applications.length, applications } })
  if (path === '/applications/export.csv') return exported()
  return Promise.resolve({ data: [] })
})
const renderScreen = () => render(<MemoryRouter><Applications /></MemoryRouter>)
const button = () => screen.getByRole('button', { name: 'Export CSV' })
const off = () => button().getAttribute('aria-disabled') === 'true'

describe('Export CSV · Applications', () => {
  let saved
  beforeEach(() => {
    vi.clearAllMocks(); saved = null
    URL.createObjectURL = vi.fn(() => 'blob:csv'); URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { saved = this.download })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('saves the file under the name the server gives', async () => {
    mockApi([APP], () => Promise.resolve({
      data: new Blob(['company']), headers: { 'content-disposition': 'attachment; filename="jobnavigator-applications-20260901.csv"' },
    }))
    renderScreen()
    await waitFor(() => expect(off()).toBe(false))
    fireEvent.click(button())
    await waitFor(() => expect(saved).toBe('jobnavigator-applications-20260901.csv'))
    expect(api.get).toHaveBeenCalledWith('/applications/export.csv', { responseType: 'blob' })
  })

  it('is off when there is nothing to export', async () => {
    mockApi([], () => Promise.reject(new Error('not called')))
    renderScreen()
    await waitFor(() => expect(off()).toBe(true))
  })

  it('says why an export failed, and can be pressed again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockApi([APP], () => Promise.reject({ response: { data: { detail: 'no session' } } }))
    renderScreen()
    await waitFor(() => expect(off()).toBe(false))
    fireEvent.click(button())
    expect(await screen.findByText(/Could not export the applications — no session/)).toBeTruthy()
    expect(off()).toBe(false)
  })
})
