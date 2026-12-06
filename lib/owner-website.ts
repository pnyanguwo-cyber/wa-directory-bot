/**
 * "Can u make mey own website" is a listing question, not a search.
 *
 * Every live listing already has an auto-generated website at /site/<slug>.
 * Before this, the phrase fell through to the search flow, which answered
 * "Which town are you in?" — and answered the next ask the same way, so the
 * owner kept repeating himself and never received the link he was asking for.
 *
 * Three answers, in order of who is asking:
 *  1. the number owns a live, generated site → the link(s), ready to use
 *  2. the number owns a listing that is not live yet → "it goes live with
 *     your listing", so registering again would be wrong advice
 *  3. nobody matching → the pitch: a site is included with a listing, tap
 *     Register. Still not a search: the word "website" is not a product the
 *     directory sells, so "which town?" answered a question nobody asked.
 *
 * Supplier searches ("website designer in bulawayo") are excluded outright and
 * keep the normal search.
 */
import {
  getSupabase,
  getBotSetting,
  logBotMessage,
  sendWhatsAppMessage,
  sendInteractiveButtons,
  SITE_URL,
  digitsOnly,
} from '@wa-directory/shared'
import { saveSession, clearSession } from './chat-session.js'

export interface OwnedSite {
  id: string
  name: string
  slug: string | null
  username: string | null
  short_url: string | null
  verified: boolean | null
  payment_status: string | null
  generate_site: boolean | null
}

// The words people actually use. "site" alone is too loose ("site foreman",
// "building site"), so it only counts with a possessive or in "site link".
const WEBSITE_NOUN =
  /\b(?:web\s?site|web\s?page|webpage|home\s?page|homepage|landing\s?page|(?:my|our|own|the)\s+site|site\s+link|link\s+(?:to|for)\s+(?:my|our)\s+site|domain\s+name|url)\b/i

// "a website designer" is a supplier search, not a request for their own site.
const PROVIDER_SEARCH =
  /\b(?:website|web)\s+(?:designers?|developers?|companies|company|firms?|agenc(?:y|ies)|hosting|hosts?|experts?|specialists?|builders?)\b/i

/** True when the message asks for "a website" / "my site" / "my link". */
export function isWebsiteRequest(text: string): boolean {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (!t || t.length > 300) return false
  if (PROVIDER_SEARCH.test(t)) return false
  return WEBSITE_NOUN.test(t)
}

function live(s: OwnedSite): boolean {
  // /site/<slug> 404s unless the listing is active with a generated site, so
  // only these rows can honestly be called "already live".
  return s.verified === true && s.payment_status === 'active' && s.generate_site === true
}

async function sitesFor(phone: string): Promise<OwnedSite[]> {
  const digits = digitsOnly(phone)
  if (digits.length < 9) return []
  const variants = [digits]
  if (digits.startsWith('263')) variants.push('0' + digits.slice(3))
  else if (digits.startsWith('0')) variants.push('263' + digits.slice(1))

  const { data, error } = await getSupabase()
    .from('businesses')
    .select('id, name, slug, username, short_url, verified, payment_status, generate_site')
    .in('phone', variants)
    .limit(3)
  if (error) return []
  return (data || []) as OwnedSite[]
}

function renderSites(sites: OwnedSite[]): string {
  const single = sites.length === 1
  const lines = [
    single ? '🌐 *Your website is already live*' : '🌐 *Your websites are already live*',
    '',
  ]
  for (const s of sites) {
    const slug = s.slug || s.id
    const profile = (s.short_url || '').trim() || (s.username ? `${SITE_URL}/u/${s.username}` : `${SITE_URL}/business/${s.username || slug}`)
    lines.push(
      `*${s.name}*`,
      `🌐 ${SITE_URL}/site/${slug}`,
      `🏢 ${profile}`,
      ''
    )
  }
  lines.push(
    `${single ? 'It is' : 'They are'} built from your listing — name, town, category and photos — with a *Chat on WhatsApp* button that comes straight to this number. No domain or hosting to buy.`,
    '',
    'Tell me what to change (photos, services, prices or wording) and I will update it. Type *person* any time you want a human.'
  )
  return lines.join('\n')
}

/** Owns a listing, but its site is not live yet — do not tell them to register twice. */
function renderPending(sites: OwnedSite[]): string {
  const names = sites.map(s => `*${s.name}*`).join(', ')
  return [
    `⏳ *${names} — your website is not live yet*`,
    '',
    'The site is created from your listing, so it opens at the same moment the listing goes live: approved, and payment active.',
    'Nothing extra to build, design or host — it is part of the listing.',
    '',
    'Type *person* if you want an admin to check where your listing is in that process.'
  ].join('\n')
}

/**
 * No listing under this number: the site is the offer, so answer with the
 * offer. Admins can replace the wording in Admin → Settings → Website
 * requests, so a copy change no longer needs a redeploy.
 */
function renderPitch(custom = ''): string {
  const override = custom.trim()
  if (override) return override
  return [
    '🌐 *Yes — a website comes with your listing*',
    '',
    `List your business on WA Directory and you get a site at ${SITE_URL}/site/<your-name>, built from the listing: your name, town, category, photos, and a *Chat on WhatsApp* button that comes straight to your number. Nothing to design, host or renew separately.`,
    '',
    'It takes about 3 minutes — tap *Register business* below and answer the questions.',
    'Already listed under another number? Reply *person* and an admin will link it to this chat.'
  ].join('\n')
}

/**
 * Answer a website request in whichever of the three ways fits the sender.
 * Returns true when it replied — the caller then clears the conversation
 * session so a stale "which town?" question cannot swallow the next message.
 */
export async function replyToWebsiteAsk(phone: string, text: string): Promise<boolean> {
  if (!isWebsiteRequest(text)) return false

  // Admin switches from the portal (bot_settings). Off means the phrase goes
  // back to the normal search flow; a saved pitch replaces the built-in copy.
  const [enabled, savedPitch] = await Promise.all([
    getBotSetting('website_reply_enabled').catch(() => ''),
    getBotSetting('website_pitch_text').catch(() => ''),
  ])
  if ((enabled || 'on').trim().toLowerCase() === 'off') return false

  let sites: OwnedSite[] = []
  try {
    sites = await sitesFor(phone)
  } catch {
    return false
  }

  const digits = digitsOnly(phone)
  const liveSites = sites.filter(live)
  const body = liveSites.length
    ? renderSites(liveSites)
    : sites.length
      ? renderPending(sites)
      : renderPitch(savedPitch)

  try {
    if (liveSites.length || sites.length) {
      await sendWhatsAppMessage(digits, body)
    } else {
      // The pitch is the only reply that asks for an action, so it carries the button.
      await sendInteractiveButtons(digits, body, [
        { id: 'menu_register', title: '✎ Register business' },
        { id: 'cancel', title: '✖ No thanks' },
      ])
    }
  } catch {
    return false
  }
  await logBotMessage(digits, 'out', 'text', body).catch(() => {})
  return true
}

// ── Website removal (turn off) flow ────────────────────────────────────────
// Phrases like "I don't need a website", "turn off my website", "remove
// website" etc. We never silently flip generate_site; we confirm first.
const REMOVAL_PHRASE =
  /\b(remove|delete|turn\s*off|disable|shut\s*(down|off)|switch\s*off|take\s*down|hide|no\s*longer\s*(need|want)|don'?t\s*need|do\s*not\s*need|don'?t\s*want|do\s*not\s*want|i\s*need\s*no|not\s*needed|stop\s*(showing|displaying))\b/i

export function isWebsiteRemovalRequest(text: string): boolean {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (!t || t.length > 200) return false
  if (!REMOVAL_PHRASE.test(t)) return false
  return /\b(website|site|web\s*page|webpage|web)\b/i.test(t)
}

export async function requestWebsiteRemoval(phone: string): Promise<boolean> {
  const digits = digitsOnly(phone)
  if (digits.length < 9) return false
  let sites: OwnedSite[] = []
  try {
    sites = await sitesFor(phone)
  } catch {
    return false
  }
  const liveSites = sites.filter(live)
  if (!liveSites.length) {
    const body = sites.length
      ? '⏳ Your listing is not live yet, so there is no website to turn off. It will appear automatically once your listing is approved and active.'
      : 'You do not have a live website on WA Directory to turn off. If you are listed under another number, reply *person* and an admin will help.'
    try {
      await sendWhatsAppMessage(digits, body)
      await logBotMessage(digits, 'out', 'text', body).catch(() => {})
    } catch {
      return false
    }
    return true
  }
  const site = liveSites[0]
  const name = site.name
  const body = `⚠️ *Turn off your website?*\n\nAre you sure you want to turn off the website for *${name}*?\n\nOnce turned off, customers will no longer be able to view your WA Directory website. You can turn it back on at any time from your portal or by asking us.`
  try {
    await saveSession(digits, 'website_remove_confirm', { websiteRemoveBizId: site.id, websiteRemoveBizName: name })
    await sendInteractiveButtons(digits, body, [
      { id: 'website_remove_yes', title: '✅ Yes, turn off' },
      { id: 'website_remove_no', title: '❌ No, keep it' },
    ])
    await logBotMessage(digits, 'out', 'text', body).catch(() => {})
  } catch {
    return false
  }
  return true
}

export async function confirmWebsiteRemoval(phone: string, bizId: string): Promise<void> {
  const digits = digitsOnly(phone)
  try {
    await getSupabase().from('businesses').update({ generate_site: false }).eq('id', bizId)
  } catch {
    // best-effort
  }
  const body = '✅ Your website has been turned off. Customers will no longer see it. You can turn it back on anytime from your portal or by messaging us.'
  try {
    await sendWhatsAppMessage(digits, body)
    await logBotMessage(digits, 'out', 'text', body).catch(() => {})
  } catch {
    // ignore
  }
}

export async function cancelWebsiteRemoval(phone: string): Promise<void> {
  const digits = digitsOnly(phone)
  const body = '👍 No changes made. Your website is still live.'
  try {
    await sendWhatsAppMessage(digits, body)
    await logBotMessage(digits, 'out', 'text', body).catch(() => {})
  } catch {
    // ignore
  }
}
