// A Persona's resume_content has no `header` once it has been imported (the backend keeps the header
// in `contact`), and setField() never invents a missing branch — typing a name used to save nothing.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { makeMutators, SectionEditor } from '../screens/ResumeSections'

function renderHeader(data) {
  const onData = vi.fn()
  const { mutate, setField } = makeMutators(data, onData)
  render(<SectionEditor name="Header" data={data} setField={setField} mutate={mutate} />)
  return onData
}

describe('Header editor on data without a header', () => {
  const imported = { summary: 's', experience: [], skills: {} }

  it('Full name creates the header and keeps the other sections', () => {
    const onData = renderHeader(imported)
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Ada Lovelace' } })
    expect(onData).toHaveBeenCalledTimes(1)
    expect(onData.mock.calls[0][0]).toEqual({ ...imported, header: { name: 'Ada Lovelace', contact_items: [] } })
  })

  it('Title creates the header too', () => {
    const onData = renderHeader(imported)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Engineer' } })
    expect(onData.mock.calls[0][0].header).toEqual({ title: 'Engineer', contact_items: [] })
  })

  it('replaces a header that is not an object', () => {
    const onData = renderHeader({ header: null, summary: 's' })
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Ada' } })
    expect(onData.mock.calls[0][0].header).toEqual({ name: 'Ada', contact_items: [] })
  })

  it('keeps an existing header\'s contact items and title', () => {
    const header = { name: '', title: 'PM', contact_items: [{ text: 'a@b.co', url: 'mailto:a@b.co' }] }
    const onData = renderHeader({ header })
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Ada' } })
    expect(onData.mock.calls[0][0].header).toEqual({ ...header, name: 'Ada' })
  })
})
