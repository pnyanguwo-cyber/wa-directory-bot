import { getSupabase } from '@wa-directory/shared'

const ALLOWED = new Set(['sent', 'delivered', 'read', 'failed'])

/**
 * Store a delivery/read receipt against the transcript row that carries its
 * wamid, so the admin chat ticks that exact message instead of the whole
 * conversation. Every outbound send now records Meta's message id on its
 * bot_messages row, which is what makes this match reliable.
 *
 * Fails silently when the migration that adds wamid/delivery_status has not
 * been applied: the transcript must never break because of a tick.
 */
export async function markMessageDelivery(wamid: string, status: string, to: string) {
  if (!wamid) return
  if (!ALLOWED.has(status)) return
  try {
    const supabase = getSupabase()
    const { data, error } = await supabase
      .from('bot_messages')
      .update({ delivery_status: status })
      .eq('wamid', wamid)
      .select('id')
    if (error) return
    if (data?.length) return

    // Older rows (and sends that predate the wamid capture) carry no id. A
    // delivered/read receipt can still be attached to the newest outbound row
    // for that number that is untracked and fresh, so the tick lands on the
    // message it belongs to instead of being lost.
    if (status !== 'delivered' && status !== 'read') return
    const digits = String(to || '').replace(/\D/g, '')
    if (!digits) return
    const since = new Date(Date.now() - 30 * 60_000).toISOString()
    const { data: latest } = await supabase
      .from('bot_messages')
      .select('id')
      .in('phone', [digits, `+${digits}`])
      .eq('dir', 'out')
      .is('wamid', null)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (latest?.id) {
      await supabase
        .from('bot_messages')
        .update({ wamid, delivery_status: status })
        .eq('id', latest.id)
    }
  } catch {
    // Migration not applied — ticks stay at the send state.
  }
}
