// The tailor dialogs' notes field: a labelled box capped at the backend's limit that reports what is typed.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import TailorNotes, { TAILOR_NOTES_MAX } from '../screens/TailorNotes'

describe('tailor notes', () => {
  it('is a labelled box capped at the backend limit', () => {
    render(<TailorNotes value="" onChange={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: 'Notes for this tailor' })
    expect(box.getAttribute('maxlength')).toBe(String(TAILOR_NOTES_MAX))
    expect(TAILOR_NOTES_MAX).toBe(2000)
  })

  it('reports what is typed', () => {
    const onChange = vi.fn()
    render(<TailorNotes value="" onChange={onChange} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes for this tailor' }), { target: { value: 'KYC for banks' } })
    expect(onChange).toHaveBeenCalledWith('KYC for banks', expect.anything())
  })
})
