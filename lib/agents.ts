/**
 * Field agents: numbers that add businesses for other people, mostly by
 * photographing street signs. They are NOT admins - they never receive
 * approval/verification notices - and their only job is registration.
 *
 * Stored in bot_settings.agent_allowlist as a JSON array of digits, next to the
 * existing admin_allowlist, so adding or removing one is a WhatsApp command and
 * needs no deploy.
 */
import { getBotSetting, setBotSetting, getSupabase, digitsOnly } from '@wa-directory/shared'

const AGENT_KEY = 'agent_allowlist'

/** Zimbabwe WhatsApp numbers in every spelling: 0771234567, +263 77 123 4567,
 * 263771234567 and the bare 9-digit 771234567 all become 263771234567. This
 * is also what lets portal-entered allowlists match inbound numbers. */
export function normalizeOwnerPhone(raw: string | null | undefined): string {
  const digits = digitsOnly(raw || '')
  if (!digits) return ''
  if (digits.startsWith('00')) return normalizeOwnerPhone(digits.slice(2))
  if (digits.startsWith('263')) return digits
  if (digits.startsWith('0')) return `263${digits.slice(1)}`
  // A bare national number: mobiles start 71/72/73/77/78/79, landlines start
  // with their area code (24 Harare, 29 Bulawayo, 54 Gweru, …). Both are 9
  // digits and become 263…; landlines stay call-only and are never treated as
  // WhatsApp owners.
  if (/^\d{9}$/.test(digits)) return `263${digits}`
  return digits
}

// The allowlist is read on every inbound message, so keep it warm briefly.
// add/remove always force a fresh read and clear this cache.
const CACHE_TTL_MS = 60_000
let cached: { at: number; numbers: string[] } | null = null

async function readAgentList(force = false): Promise<string[]> {
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.numbers
  const raw = await getBotSetting(AGENT_KEY)
  let numbers: string[] = []
  try {
    const parsed = JSON.parse(raw || '[]')
    if (Array.isArray(parsed)) {
      numbers = [...new Set(parsed.map((value) => normalizeOwnerPhone(String(value))).filter(Boolean))]
    }
  } catch {
    numbers = []
  }
  cached = { at: Date.now(), numbers }
  return numbers
}

async function writeAgentList(numbers: string[]): Promise<boolean> {
  const clean = [...new Set(numbers.map(normalizeOwnerPhone).filter(Boolean))].sort()
  const saved = await setBotSetting(AGENT_KEY, JSON.stringify(clean))
  cached = saved ? { at: Date.now(), numbers: clean } : null
  return saved
}

export async function agentNumbers(): Promise<string[]> {
  return readAgentList()
}

export async function isAgent(phone: string): Promise<boolean> {
  const number = normalizeOwnerPhone(phone)
  if (!number) return false
  return (await readAgentList()).includes(number)
}

export async function addAgent(
  phone: string
): Promise<{ ok: boolean; error?: string; number?: string }> {
  const number = normalizeOwnerPhone(phone)
  if (number.length < 10 || number.length > 15) {
    return { ok: false, error: 'Send a full number, e.g. 0771234567 or 263771234567.' }
  }
  const current = await readAgentList(true)
  if (current.includes(number)) {
    return { ok: false, error: `+${number} is already an agent.`, number }
  }
  const saved = await writeAgentList([...current, number])
  if (!saved) return { ok: false, error: 'Could not save the agent. Please try again.' }
  // Read back: a settings write that silently failed must not report success.
  if (!(await readAgentList(true)).includes(number)) {
    return { ok: false, error: 'The agent did not save. Please try again.' }
  }
  return { ok: true, number }
}

export async function removeAgent(
  phone: string
): Promise<{ ok: boolean; error?: string; number?: string }> {
  const number = normalizeOwnerPhone(phone)
  if (!number) return { ok: false, error: 'Send the agent number to remove.' }
  const current = await readAgentList(true)
  if (!current.includes(number)) {
    return { ok: false, error: `+${number} is not an agent.` }
  }
  const saved = await writeAgentList(current.filter((n) => n !== number))
  if (!saved) return { ok: false, error: 'Could not remove the agent. Please try again.' }
  if ((await readAgentList(true)).includes(number)) {
    return { ok: false, error: 'The agent is still on the list. Please try again.' }
  }
  return { ok: true, number }
}

export type ListedBusiness = {
  id: number
  name: string
  business_id: string
  phone: string | null
  voice_phone?: string | null
  category: string[] | null
  created_at: string | null
}

/** Match by the last 9 digits so 0773..., 263773..., +263773... and any
 *  landline-style prefix all resolve to the same owner. */
function phoneTail(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '')
  return digits.length >= 9 ? digits.slice(-9) : digits
}

/**
 * Every live listing already using this number. Personal-contact rows are
 * ignored: a contact card should never block a business listing.
 */
export async function findBusinessesByPhone(phone: string): Promise<ListedBusiness[]> {
  const tail = phoneTail(phone)
  if (!tail) return []
  try {
    const rows: ListedBusiness[] = []
    // Page through the whole directory. A fixed 500-row window silently
    // missed older listings once the directory grew, which made an owner's
    // number look unregistered to duplicate checks.
    for (let start = 0; ; start += 1000) {
      const { data, error } = await getSupabase()
        .from('businesses')
        .select('id, name, business_id, phone, voice_phone, category, created_at')
        .order('created_at', { ascending: true })
        .range(start, start + 999)
      if (error) return []
      rows.push(...((data || []) as ListedBusiness[]))
      if (!data || data.length < 1000) break
    }
    return rows.filter((row) => {
      if ((row.category || []).includes('Personal Contact')) return false
      // A business can be contacted on its WhatsApp number or the separate
      // calls/hotline captured during registration. Both identify the owner.
      return phoneTail(row.phone || '') === tail || phoneTail(row.voice_phone || '') === tail
    })
  } catch {
    return []
  }
}

/** One readable line per existing listing, for the duplicate warning. */
export function duplicateBusinessLines(rows: ListedBusiness[]): string[] {
  return rows.map(
    (row) =>
      `🏪 *${row.name}* · ${row.business_id}` +
      (row.phone ? ` · +${normalizeOwnerPhone(row.phone)}` : '')
  )
}
