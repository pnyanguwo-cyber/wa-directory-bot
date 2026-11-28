/**
 * The verification trail, written from the WhatsApp side.
 *
 * The dashboard has recorded approvals since migration 044, but the bot — where
 * most approvals happen — recorded nothing at all, so an approve tap left no
 * trace of who did it. Every decision here now writes one row with the acting
 * admin's number, the exact message sent, and (once Meta's receipt arrives)
 * whether that message was actually delivered.
 *
 * Best-effort by design: a logging failure must never undo an approval.
 */
import { getSupabase, digitsOnly } from '@wa-directory/shared'

export type VerificationAction =
  | 'approved'
  | 'trial_activated'
  | 'paid_activated'
  | 'unverified'
  | 'rejected'

export type DeliveryStatus = 'unknown' | 'accepted' | 'delivered' | 'read' | 'failed'

export interface VerificationEntry {
  businessId?: string | null
  businessName: string
  phone?: string | null
  action: VerificationAction
  actor?: 'dashboard' | 'bot' | 'payment' | 'system'
  actorPhone?: string | null
  reason?: string | null
  channel?: 'text' | 'template' | 'none' | 'unknown'
  ok?: boolean
  to?: string | null
  body?: string | null
  error?: string | null
  trialExpiresAt?: string | null
}

export async function recordVerification(entry: VerificationEntry): Promise<void> {
  try {
    const channel = entry.channel || 'none'
    const sent = channel === 'text' || channel === 'template'
    await getSupabase()
      .from('verification_log')
      .insert({
        business_id: entry.businessId || null,
        business_name: (entry.businessName || '').slice(0, 200),
        phone: digitsOnly(entry.phone || '').slice(0, 40),
        action: entry.action,
        actor: entry.actor || 'bot',
        actor_phone: digitsOnly(entry.actorPhone || '').slice(0, 40),
        reason: (entry.reason || '').slice(0, 1000),
        notify_channel: channel,
        notify_ok: entry.ok === true,
        notify_to: digitsOnly(entry.to || '').slice(0, 40),
        notify_body: (entry.body || '').slice(0, 3500),
        notify_error: (entry.error || '').slice(0, 1000),
        delivery_status: !sent ? 'unknown' : entry.ok === true ? 'accepted' : 'failed',
        delivery_error: sent && entry.ok !== true ? (entry.error || 'Send failed').slice(0, 1000) : '',
        trial_expires_at: entry.trialExpiresAt || null,
      })
  } catch (e) {
    console.error('[verification-log] could not record:', e)
  }
}

export interface UndeliveredRow {
  id: number
  business_id: string | null
  business_name: string
  phone: string
  action: string
  notify_to: string
  notify_body: string
  notify_error: string
  delivery_status: string
  delivery_error: string
  created_at: string
}

/**
 * Apply a Meta delivery receipt. Receipts carry the recipient number, so the
 * newest row for that number that is not already final is the message in
 * question. Only the last hour is considered: a late receipt must never rewrite
 * an old verification.
 */
export async function markDelivery(
  to: string,
  status: Exclude<DeliveryStatus, 'unknown' | 'accepted'>,
  error = ''
): Promise<UndeliveredRow | null> {
  const digits = digitsOnly(to)
  if (!digits) return null
  try {
    const supabase = getSupabase()
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { data } = await supabase
      .from('verification_log')
      .select('id, business_id, business_name, phone, action, notify_to, notify_body, notify_error, delivery_status, delivery_error, created_at')
      .eq('notify_to', digits)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(5)
    const row = (data || []).find(
      r => r.delivery_status !== 'delivered' && r.delivery_status !== 'read'
    ) as UndeliveredRow | undefined
    if (!row) return null
    await supabase
      .from('verification_log')
      .update({
        delivery_status: status,
        delivery_at: new Date().toISOString(),
        delivery_error: (error || '').slice(0, 1000),
      })
      .eq('id', row.id)
    return { ...row, delivery_status: status, delivery_error: error }
  } catch (e) {
    console.error('[verification-log] could not apply receipt:', e)
    return null
  }
}

/** Verification messages the owner never got — the relay queue. */
export async function undeliveredVerifications(limit = 8): Promise<UndeliveredRow[]> {
  try {
    const { data } = await getSupabase()
      .from('verification_log')
      .select('id, business_id, business_name, phone, action, notify_to, notify_body, notify_error, delivery_status, delivery_error, created_at')
      .eq('delivery_status', 'failed')
      .order('created_at', { ascending: false })
      .limit(limit)
    return (data as UndeliveredRow[] | null) || []
  } catch {
    return []
  }
}

export interface AdminActionEntry {
  action: string
  businessId?: string | null
  businessName?: string
  detail?: string
  actorPhone?: string | null
}

/** Listing edits and other admin work that is not a verification decision. */
export async function logAdminAction(entry: AdminActionEntry): Promise<void> {
  try {
    await getSupabase()
      .from('admin_audit_log')
      .insert({
        actor: 'bot',
        actor_phone: digitsOnly(entry.actorPhone || '').slice(0, 40),
        channel: 'whatsapp',
        action: entry.action,
        business_id: entry.businessId || null,
        business_name: (entry.businessName || '').slice(0, 200),
        detail: (entry.detail || '').slice(0, 2000),
      })
  } catch (e) {
    console.error('[admin-audit] could not record:', e)
  }
}
