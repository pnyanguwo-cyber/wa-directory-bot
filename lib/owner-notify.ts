/**
 * Go-live notification for a business owner — the message sent when an admin
 * approves/verifies a listing.
 *
 * Replaces the shared notifyBusinessLive() for the bot. That helper addressed
 * the owner as '+263…'; WhatsApp's Cloud API only accepts a recipient as
 * digits (E.164 without the '+'). An owner who had never messaged the bot also
 * has no 24h customer-service window, so free-form text is refused — which
 * left both the text and the template fallback failing and the owner hearing
 * nothing at all. Recipients are normalised to digits here.
 */
import {
  getSupabase,
  getBotSetting,
  sendWhatsAppMessage,
  sendWhatsAppTemplate,
  SITE_URL,
  digitsOnly,
} from '@wa-directory/shared'
import { reachAdmin } from './admin-reach.js'
import { recordVerification, type VerificationAction } from './verification-log.js'

export interface LiveBusiness {
  id: string
  name: string
  phone: string | null
  slug: string | null
  username?: string | null
  short_url?: string | null
}

/**
 * text      — full details delivered directly (owner's window was open)
 * template  — approved template delivered; portal links still need `welcome`
 * admin     — owner unreachable, the admin got the details to forward
 * none      — no usable number on file
 */
export type OwnerNotifyResult = 'text' | 'template' | 'admin' | 'none'

// A WhatsApp-registered business never chose a password, so hand over the
// account-setup link when no portal account exists yet.
async function portalAccessLines(biz: {
  id: string
  username?: string | null
}): Promise<string[]> {
  const login = biz.username
    ? `🔑 Portal: ${SITE_URL}/portal (log in with @${biz.username})`
    : `🔑 Portal: ${SITE_URL}/portal`
  try {
    const supabase = getSupabase()
    const { data: account } = await supabase
      .from('business_accounts')
      .select('id')
      .eq('business_id', biz.id)
      .maybeSingle()
    if (account) return [login]
    const { data: row } = await supabase
      .from('businesses')
      .select('edit_token')
      .eq('id', biz.id)
      .maybeSingle()
    const token = (row as { edit_token?: string | null } | null)?.edit_token || ''
    if (!token) return [login]
    return [
      `🔐 Create your portal password: ${SITE_URL}/account-setup?token=${token}`,
      `✏️ Edit your listing: ${SITE_URL}/edit?token=${token}`,
    ]
  } catch {
    return [login]
  }
}

// The channel is where live buyer needs are posted, so a freshly approved
// shop is exactly who should be told about it. Approvals run from WhatsApp
// used to skip the invite entirely, while only the registration flow sent it.
const DEFAULT_CHANNEL_LINK = 'https://whatsapp.com/channel/0029Vb90F2B60eBcE52vnk1S'

async function channelInviteLines(): Promise<string[]> {
  let link = ''
  try {
    link = (await getBotSetting('channel_link')).trim()
  } catch {
    // Settings unavailable — fall through to env, then the known channel.
  }
  if (!link) link = (process.env.CHANNEL_LINK || '').trim()
  if (!link) link = DEFAULT_CHANNEL_LINK
  return [
    '',
    '📣 *Free buyer leads*',
    'Join our WhatsApp channel for live buyer needs like "50 bags cement Harare":',
    link,
  ]
}

function liveDetails(
  biz: LiveBusiness,
  portalLines: string[],
  slug: string,
  channelLines: string[],
  profileUrl: string
): string {
  return [
    '🎉 *You are live on WA Directory!*',
    '',
    `${biz.name} is approved${biz.username ? ` (@${biz.username})` : ''} - customers can find you and your products in search now.`,
    '',
    `🏢 Profile: ${profileUrl}`,
    `🌐 Website: ${SITE_URL}/site/${slug}`,
    ...portalLines,
    '',
    '*How to add products to your online shop*',
    '📸 Send a product photo, then reply or caption it with *name and price* (e.g. *bread $2*) - it lands on your website shop shelf.',
    ...channelLines,
    '',
    'Reply *help* anytime.',
  ].join('\n')
}

/**
 * Write the decision into the trail, once per go-live message. This is the
 * bot's half of "who approved this, and did the owner actually get the
 * message?" — the dashboard writes the other half.
 */
async function recordOutcome(
  biz: LiveBusiness,
  opts: NotifyOptions,
  channel: 'text' | 'template' | 'none',
  body: string,
  error = ''
): Promise<void> {
  if (!opts.action) return
  await recordVerification({
    businessId: biz.id,
    businessName: biz.name,
    phone: biz.phone,
    action: opts.action,
    actor: 'bot',
    actorPhone: opts.actorPhone || '',
    reason: opts.reason || '',
    channel,
    ok: channel === 'text' || channel === 'template',
    to: biz.phone,
    body,
    error,
    trialExpiresAt: opts.trialExpiresAt || null,
  })
}

async function alertAdmin(_biz: LiveBusiness, lines: string[]): Promise<void> {
  // reachAdmin retries through an approved template when the admin's own 24h
  // window is closed, so a go-live that could not reach the owner still gets
  // reported instead of vanishing.
  await reachAdmin(lines.join('\n'))
}

export interface NotifyOptions {
  /** Record a verification decision row. Omit for a plain resend. */
  action?: VerificationAction
  /** The admin who made the decision (WhatsApp number). */
  actorPhone?: string | null
  reason?: string | null
  trialExpiresAt?: string | null
}

export async function notifyOwnerLive(
  biz: LiveBusiness,
  opts: NotifyOptions = {}
): Promise<OwnerNotifyResult> {
  const to = digitsOnly(biz.phone || '')
  if (!to || to.length < 10) {
    await recordOutcome(biz, opts, 'none', '', 'No usable phone number on file.')
    return 'none'
  }

  const slug = biz.slug || biz.id
  // Prefer the short link the team pasted onto the listing, then the free
  // /u/<username> shortcut, then the full profile URL.
  let shortUrl = (biz.short_url || '').trim()
  if (!shortUrl) {
    try {
      const { data } = await getSupabase()
        .from('businesses')
        .select('short_url')
        .eq('id', biz.id)
        .maybeSingle()
      shortUrl = String((data as { short_url?: string | null } | null)?.short_url || '').trim()
    } catch {
      // Keep falling back.
    }
  }
  const profileUrl =
    shortUrl || (biz.username ? `${SITE_URL}/u/${biz.username}` : `${SITE_URL}/business/${slug}`)
  const portalLines = await portalAccessLines(biz)
  const channelLines = await channelInviteLines()
  const details = liveDetails(biz, portalLines, slug, channelLines, profileUrl)

  // Free-form first: it carries every link and works whenever the owner has
  // messaged in the last 24h. Digits-only `to` — a '+' is rejected by Meta.
  const sent = await sendWhatsAppMessage(to, details)
  if (sent) {
    await recordOutcome(biz, opts, 'text', details)
    return 'text'
  }

  // Outside the 24h window only an approved template is allowed through.
  const templateName = process.env.WHATSAPP_TEMPLATE_APPROVED || 'you_are_live'
  let templateOk = false
  try {
    templateOk = await sendWhatsAppTemplate(to, templateName, [
      biz.name,
      profileUrl,
    ])
  } catch (e) {
    console.error('[owner-notify] go-live template failed:', e)
  }
  if (templateOk) {
    // The template is short and has no portal links. Once the owner replies,
    // the window opens and `welcome <name>` can deliver the full card.
    await recordOutcome(biz, opts, 'template', details)
    return 'template'
  }

  await recordOutcome(
    biz,
    opts,
    'text',
    details,
    'Free-form text was refused (24h window closed) and the approved template did not send.'
  )

  await alertAdmin(biz, [
    `⚠️ Go-live message could not reach *${biz.name}* (+${to}).`,
    'They have never messaged the bot (24h window closed) and the approved template did not go through.',
    `Ask them to send *hi* to this bot, then run *welcome ${biz.name}* to send these details:`,
    '',
    details,
  ])
  return 'admin'
}

/** One-line follow-up for the admin after a verify/welcome run. */
export function ownerDeliveryLine(result: OwnerNotifyResult, biz: LiveBusiness): string {
  switch (result) {
    case 'text':
      return ''
    case 'template':
      return `📨 *${biz.name}* was notified with the approved template. It has no portal links - once they reply *hi*, run *welcome ${biz.name}* so they get the portal and shop links.`
    case 'admin':
      return `⚠️ *${biz.name}* could not be reached. The go-live details were sent to you above - ask the owner to reply *hi*, then run *welcome ${biz.name}*.`
    default:
      return `⚠️ *${biz.name}* has no usable phone number on file. Set one with *setphone ${biz.name} <number>*, then run *welcome ${biz.name}*.`
  }
}
