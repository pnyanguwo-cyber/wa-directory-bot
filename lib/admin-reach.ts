/**
 * Getting a message *to the admin* when the admin has been quiet for a day.
 *
 * WhatsApp only allows free-form messages (text, buttons, media) inside the
 * 24-hour customer-service window — that window opens when the admin messages
 * the bot and closes 24h later. Outside it Meta rejects the send and the admin
 * simply never hears about a new listing. Only an approved template gets
 * through, so this module checks the window first and picks the right channel
 * instead of firing a message that is guaranteed to fail.
 *
 * Set WHATSAPP_ADMIN_TEMPLATE to the name of a Utility template whose body is
 * one variable, e.g. "Admin alert: {{1}}". Without it the fallback is skipped
 * and the portal bell is the reliable signal — which is why the portal chimes.
 */
import {
  getSupabase,
  sendInteractiveButtons,
  sendWhatsAppMessage,
  sendWhatsAppTemplate,
  digitsOnly,
  type InteractiveButton,
} from '@wa-directory/shared'

export type AdminReach = 'text' | 'template' | 'none'

export const WINDOW_MS = 24 * 60 * 60 * 1000

/** "23h 41m", "9m", "8d 1h" — the countdown an admin wants at a glance. */
export function formatLeft(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60000)
  if (mins < 60) return `${mins}m`
  if (mins < 1440) {
    const hours = Math.floor(mins / 60)
    const rest = mins % 60
    return rest ? `${hours}h ${rest}m` : `${hours}h`
  }
  const days = Math.floor(mins / 1440)
  const rest = Math.floor((mins % 1440) / 60)
  return rest ? `${days}d ${rest}h` : `${days}d`
}

export interface AdminWindow {
  /** The line alerts are sent to (env ADMIN_WHATSAPP). */
  target: string
  open: boolean
  /** Newest inbound message from the target — what opened the window. */
  lastAt: string | null
  lastAgeMs: number | null
  /** The inbound before that: answers "was I reachable until now?". */
  previousAt: string | null
  previousAgeMs: number | null
  /** Time left on the window right now (0 when closed). */
  msLeft: number
  /** How a notice would get through if one arrived next. */
  alertVia: AdminReach
  /** Name of WHATSAPP_ADMIN_TEMPLATE, '' when unset. */
  template: string
}

/**
 * The state of the customer-service window for the admin line.
 * A `dir='in'` row in bot_messages is the only proof Meta accepts that the
 * admin talked to us, so that is what the countdown is measured from.
 */
export async function adminWindow(target?: string): Promise<AdminWindow> {
  const admin = digitsOnly(target || process.env.ADMIN_WHATSAPP || '')
  const empty: AdminWindow = {
    target: admin,
    open: false,
    lastAt: null,
    lastAgeMs: null,
    previousAt: null,
    previousAgeMs: null,
    msLeft: 0,
    alertVia: 'none',
    template: (process.env.WHATSAPP_ADMIN_TEMPLATE || '').trim(),
  }
  if (!admin) return empty

  let rows: { created_at: string }[] = []
  try {
    const { data } = await getSupabase()
      .from('bot_messages')
      .select('created_at')
      .eq('phone', admin)
      .eq('dir', 'in')
      .order('created_at', { ascending: false })
      .limit(3)
    rows = (data as { created_at: string }[] | null) || []
  } catch {
    return empty
  }

  const now = Date.now()
  const ageOf = (at?: string | null) => {
    const ms = at ? now - Date.parse(at) : NaN
    return Number.isFinite(ms) ? ms : null
  }
  const lastAt = rows[0]?.created_at || null
  const lastAgeMs = ageOf(lastAt)
  const previousAt = rows[1]?.created_at || null
  const msLeft = lastAgeMs != null && lastAgeMs < WINDOW_MS ? WINDOW_MS - lastAgeMs : 0
  const open = msLeft > 0
  const template = (process.env.WHATSAPP_ADMIN_TEMPLATE || '').trim()

  return {
    target: admin,
    open,
    lastAt,
    lastAgeMs,
    previousAt,
    previousAgeMs: ageOf(previousAt),
    msLeft,
    alertVia: open ? 'text' : template ? 'template' : 'none',
    template,
  }
}

/** True when the admin sent us anything in the last 24 hours. */
async function windowOpen(admin: string): Promise<boolean> {
  return (await adminWindow(admin)).open
}

export async function reachAdmin(body: string, buttons: InteractiveButton[] = []): Promise<AdminReach> {
  const admin = digitsOnly(process.env.ADMIN_WHATSAPP || '')
  const text = (body || '').trim()
  if (!admin || !text) return 'none'

  const open = await windowOpen(admin)

  if (open) {
    try {
      if (buttons.length) await sendInteractiveButtons(admin, text, buttons)
      else await sendWhatsAppMessage(admin, text)
      return 'text'
    } catch (err) {
      console.error('[admin-reach] free-form notice failed:', err)
    }
  }

  const template = (process.env.WHATSAPP_ADMIN_TEMPLATE || '').trim()
  if (!template) {
    if (!open) console.warn('[admin-reach] admin window closed and no WHATSAPP_ADMIN_TEMPLATE set')
    return open ? 'text' : 'none'
  }

  // One body variable: templates are short, so strip blank lines and keep the
  // actionable head of the notice (name, ID, number).
  const compact = text.replace(/\n{2,}/g, '\n').slice(0, 900)
  try {
    return (await sendWhatsAppTemplate(admin, template, [compact])) ? 'template' : 'none'
  } catch (err) {
    console.error('[admin-reach] admin template failed:', err)
    return 'none'
  }
}
