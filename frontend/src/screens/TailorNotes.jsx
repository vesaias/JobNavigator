import React from 'react'
import { Helper, Label, Textarea } from '../ui'

// The backend's cap (routes_resumes.TAILOR_NOTES_MAX).
export const TAILOR_NOTES_MAX = 2000

// Notes for one tailor run: facts about the user's experience the résumé does not
// spell out, and what to stress. The model treats them as true and may use them
// in the bullets; it is told not to invent numbers from them.
export default function TailorNotes({ value, onChange }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <Label>Notes for this tailor · optional</Label>
      <Textarea value={value} onChange={onChange} rows={3} maxLength={TAILOR_NOTES_MAX} ariaLabel="Notes for this tailor"
        placeholder="Facts the résumé leaves out and what to stress, e.g. “The onboarding I built included KYC and identity checks for wealth and banking clients.”" />
      <Helper size="xs">Used as true facts about you. Numbers are never made up from them.</Helper>
    </div>
  )
}
