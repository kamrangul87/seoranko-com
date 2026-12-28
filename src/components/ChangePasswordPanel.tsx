'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input } from '@/components/ui/Field'
import { Notice } from '@/components/ui/Notice'
import { createClient } from '@/lib/supabase/client'
import { isValidPassword } from '@/lib/auth/password-recovery'

/**
 * Signed-in account password change (Settings).
 * Uses supabase.auth.updateUser — no email round-trip required.
 */
export function ChangePasswordPanel() {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [ok, setOk] = useState(false)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setOk(false)

    if (!isValidPassword(password)) {
      setError('Password must be at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }

    setLoading(true)
    const supabase = createClient()
    const { error: updateError } = await supabase.auth.updateUser({ password })
    setLoading(false)
    if (updateError) {
      setError(updateError.message)
      return
    }
    setPassword('')
    setConfirm('')
    setOk(true)
  }

  return (
    <Card title="Change password" data-testid="change-password">
      <form onSubmit={handleSubmit} className="max-w-md space-y-4">
        <Field label="New password" help="At least 8 characters.">
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="new-password"
            minLength={8}
          />
        </Field>
        <Field label="Confirm password">
          <Input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            autoComplete="new-password"
            minLength={8}
          />
        </Field>
        {error && (
          <Notice status="needs" role="alert">
            <p>{error}</p>
          </Notice>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={loading}>
            {loading ? 'Saving…' : 'Change password'}
          </Button>
          {ok && (
            <p className="text-reading font-medium" role="status">
              Password updated.
            </p>
          )}
        </div>
      </form>
    </Card>
  )
}
