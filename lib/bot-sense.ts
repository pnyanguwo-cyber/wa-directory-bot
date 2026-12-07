import { callGeminiParts, type GeminiPart, getBotSetting, setBotSetting } from '@wa-directory/shared'

// Bot perception: download a WhatsApp voice note or photo, then have Gemini
// turn it into a search query or, mid-registration, form fields. Best-effort
// everywhere — failures return null and callers reply with a text fallback.

const WA_GRAPH = 'https://graph.facebook.com/v18.0'
const MAX_MEDIA_BYTES = 20 * 1024 * 1024
// Gemini inline payloads are base64-expanded (×1.37) — keep raw bytes under
// this so the request stays inside the inline limit.
const MAX_ANALYZE_BYTES = 13 * 1024 * 1024

// ── Rate limit: AI media recognitions per phone per hour ───────────────
// Raised from 10 to 30 so a seller stocking their shop shelf (or a customer
// sending several product photos) is not blocked mid-upload. Registration
// business-card reads run before this check and are governed by the shared AI
// budget.
//
// Stored in bot_settings (one row per phone) instead of an in-memory Map so
// the limit survives across serverless instances and can be cleared by the
// admin `reset` command.
const RATE_LIMIT = 30
const RATE_WINDOW_MS = 60 * 60 * 1000

function normalizeRatePhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('263')) return digits
  if (digits.startsWith('0')) return '263' + digits.slice(1)
  if (digits.length === 9) return '263' + digits
  return digits
}

function rateKeys(phone: string): string[] {
  const keys = new Set<string>()
  const norm = normalizeRatePhone(phone)
  if (norm) keys.add(`media_rate:${norm}`)
  const digits = String(phone || '').replace(/\D/g, '')
  if (digits) keys.add(`media_rate:${digits}`)
  if (norm.startsWith('263')) keys.add(`media_rate:0${norm.slice(3)}`)
  return [...keys]
}

export async function resetMediaRateLimit(phone: string): Promise<void> {
  for (const key of rateKeys(phone)) {
    try {
      await setBotSetting(key, '[]')
    } catch {
      // best-effort
    }
  }
}

export async function mediaRateOk(phone: string): Promise<boolean> {
  const key = `media_rate:${normalizeRatePhone(phone) || String(phone || '').replace(/\D/g, '')}`
  const now = Date.now()
  let hits: number[] = []
  try {
    const raw = await getBotSetting(key)
    const parsed = JSON.parse(raw || '[]')
    if (Array.isArray(parsed)) {
      hits = parsed.filter((t: unknown) => typeof t === 'number' && now - (t as number) < RATE_WINDOW_MS)
    }
  } catch {
    hits = []
  }
  if (hits.length >= RATE_LIMIT) {
    try {
      await setBotSetting(key, JSON.stringify(hits))
    } catch {
      // best-effort
    }
    return false
  }
  hits.push(now)
  try {
    await setBotSetting(key, JSON.stringify(hits))
  } catch {
    // best-effort
  }
  return true
}

export type MediaKind = 'audio' | 'image'

export async function fetchWhatsAppMedia(
  mediaId: string
): Promise<{ buffer: Buffer; mime: string } | null> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  if (!mediaId || !token) {
    console.warn(`[bot-sense] media fetch skipped: ${!mediaId ? 'missing mediaId' : 'missing WHATSAPP_ACCESS_TOKEN'}`)
    return null
  }
  try {
    // Two-step Graph API: metadata (includes the CDN url), then the bytes.
    const res = await fetch(`${WA_GRAPH}/${mediaId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      console.warn(`[bot-sense] media metadata ${res.status} for ${mediaId}`)
      return null
    }
    const meta = (await res.json()) as { url?: string; mime_type?: string }
    const url = meta?.url
    if (!url || typeof url !== 'string') {
      console.warn(`[bot-sense] media metadata missing url for ${mediaId}`)
      return null
    }

    const bin = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!bin.ok) {
      console.warn(`[bot-sense] media download ${bin.status} for ${mediaId}`)
      return null
    }
    const ab = await bin.arrayBuffer()
    if (ab.byteLength === 0 || ab.byteLength > MAX_MEDIA_BYTES) {
      console.warn(`[bot-sense] media size ${ab.byteLength} out of range for ${mediaId}`)
      return null
    }
    return {
      buffer: Buffer.from(ab),
      mime: typeof meta.mime_type === 'string' ? meta.mime_type : '',
    }
  } catch (err) {
    console.warn(`[bot-sense] media fetch error for ${mediaId}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

export interface ShelfRecognition {
  name: string
  price: number | null
  description: string
  nameUnknown?: boolean
}


/** Money with either separator style: "1,500" and "1.500" are 1500,
 * "1,5" and "1.5" are 1.5, "1,500.50" is 1500.5. */
export function parseMoney(raw: string): number | null {
  let s = raw.trim().replace(/[.,]+$/, '')
  if (!/^\d/.test(s)) return null
  const hasComma = s.includes(',')
  const hasDot = s.includes('.')
  if (hasComma && hasDot) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '')
  } else if (hasComma) {
    s = /^\d{1,3}(?:,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.')
  } else if (hasDot && /^\d{1,3}(?:\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '')
  }
  const value = Number(s)
  return Number.isFinite(value) && value > 0 ? value : null
}

// A caption carries a price when it is a standalone amount ("50") or is
// explicitly marked: "$50", "50$", "50 usd", "usd 50", "price 50". A number
// inside descriptive text ("stove black 50", "500 ml") stays text because it
// could be a size or model, not the price.
const AMOUNT = String.raw`\d[\d.,]*`
// An amount that opens the message ("100 usd including installation") is the
// answer to a price question: sellers lead with it. The rest of the line is
// detail for the description, never a second price.
const LEADING_PRICE = new RegExp(
  String.raw`^\s*(?:price\s*(?:is)?\s*:?\s*)?(?:\$\s*|usd\s*|us\$\s*)?(${AMOUNT})\s*(?:usd|us\$|dollars?|bucks?|\$|each)?(?=$|[^\d.,])`,
  'i'
)
const CAPTION_PRICE_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^\s*(${AMOUNT})\s*$`),
  new RegExp(String.raw`\$\s*(${AMOUNT})`, 'i'),
  new RegExp(String.raw`(${AMOUNT})\s*\$`),
  new RegExp(String.raw`\b(?:usd|us\$)\s*(${AMOUNT})`, 'i'),
  new RegExp(String.raw`(${AMOUNT})\s*(?:usd|dollars?|bucks?|each)\b`, 'i'),
  new RegExp(String.raw`\bprice(?:\s*is|\s*:)?\s*\$?\s*(${AMOUNT})`, 'i'),
]

function captionPriceMatch(caption: string): RegExpExecArray | null {
  if (!caption) return null
  for (const pattern of CAPTION_PRICE_PATTERNS) {
    const match = pattern.exec(caption)
    if (match) return match
  }
  return null
}

/** "100", "100usd", "100 / 100 usd", "$100", "usd 100", "price 100"
 * followed by anything at all: the amount is the price and the rest of the line
 * is description ("100 usd including installation"). */
export function parseLeadingPrice(text: string): { value: number; rest: string } | null {
  const m = LEADING_PRICE.exec(text || '')
  if (!m) return null
  const value = parseMoney(m[1] || '')
  if (value == null) return null
  const rest = text.slice(m.index + m[0].length).trim()
  // "2 for 100" / "1 x 50": the opening number is a quantity, not the price.
  const rate = rest.match(/^(?:for|x|×|@)\s*\$?\s*(\d[\d.,]*)/i)
  if (rate) {
    const rateValue = parseMoney(rate[1] || '')
    if (rateValue != null) {
      return { value: rateValue, rest: rest.slice(rate[0].length).trim() }
    }
  }
  return { value, rest }
}

/** The price written in a caption, or null when no price is marked or led. */
export function priceFromCaption(caption: string): number | null {
  const lead = parseLeadingPrice(caption)
  if (lead) return lead.value
  const m = captionPriceMatch(caption)
  if (!m) return null
  return parseMoney(m[1] || '')
}

/** Caption text with the explicit price bit removed, so it can be kept as a
 * description ("black 4 plate stove $50" → "black 4 plate stove"). */
export function stripPriceFromCaption(caption: string): string {
  const lead = parseLeadingPrice(caption)
  if (lead) {
    return lead.rest
      .replace(/\$\s*\d[\d.,]*|\d[\d.,]*\s*\$/g, ' ')
      .replace(/\b\d[\d.,]*\s*(?:usd|us\$|dollars?|bucks?)\b/gi, ' ')
      .replace(/(^|[\s/|,;:=+\-])\d[\d.,]*(?=$|[\s/|,;:=+\-])/g, '$1')
      .replace(/\b(?:usd|us\$|dollars?|bucks?|each|price|cost)\b\s*[:=-]?/gi, ' ')
      .replace(/^[\s/|,;:.=+-]+|[\s/|,;:.=+-]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
  }
  const m = captionPriceMatch(caption)
  if (!m) return caption.trim()
  return `${caption.slice(0, m.index)} ${caption.slice(m.index + m[0].length)}`
    // A $ match can leave "price" or "US" behind when the caption said
    // "price: $50" or "US$50".
    .replace(/\b(?:price|usd|us|dollars?|bucks?)\b\s*[:=-]?/gi, ' ')
    .replace(/\s*[,;]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '')
    .trim()
}

/** Identify the product(s) in one photo for a seller's shop shelf. One photo
 * can hold several recognisable items (a bed, chair and stove in a room).
 * Best-effort: null means the caller should fall back to asking for a name. */
export async function recognizeShelfItems(
  buffer: Buffer,
  mime: string,
  caption?: string
): Promise<ShelfRecognition[] | null> {
  if (buffer.length === 0 || buffer.length > MAX_ANALYZE_BYTES) return null
  const dataMime = inlineMime('image', mime)
  if (!dataMime) return null

  const captionLine = caption ? `\nThe seller's caption: "${caption}".` : ''
  const instruction =
    `This is a product photo a Zimbabwe shop owner is adding to their online shelf.${captionLine}\n\n` +
    `Identify every distinct product the seller is offering in the photo. ` +
    `The name is the product noun only, 1-4 plain English words, with no colour, size or condition (e.g. "stove", "office chair", "wooden bed"). ` +
    `If the photo shows one product, return one item. If it clearly shows several products, return each one.\n` +
    `The description is the visible detail buyers would search for: colour, material, size, plates, condition, etc. ` +
    `Write it as short comma-separated attributes, e.g. a black four-plate stove is name "stove" with description "black, 4 plate". ` +
    `Add the seller's own caption details (delivery, customisation, condition) when present, but never repeat the price there.\n` +
    `PRICE RULE: a price is allowed ONLY when the caption is just a number, has an explicit $, usd, or "price" marker, or a price is clearly written on the item. ` +
    `A number inside descriptive caption text (e.g. "stove black 50" or "500 ml") stays in the description, not the price.\n` +
    `Reply ONLY with a JSON object: {"items":[{"name":"<product name>","price":<number or null>,"description":"<short comma-separated description or empty>"}]}. No markdown.`

  const parts: GeminiPart[] = [
    { text: instruction },
    { inline_data: { mime_type: dataMime, data: buffer.toString('base64') } },
  ]

  const raw = await callGeminiParts(parts)
  if (!raw) return null
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as { items?: unknown }
    const list = Array.isArray(parsed.items) ? parsed.items : []
    const out: ShelfRecognition[] = []
    const captionPrice = priceFromCaption(caption || '')
    for (const entry of list.slice(0, 6)) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      const str = (k: string) =>
        typeof row[k] === 'string' ? (row[k] as string).trim().slice(0, 300) : ''
      const rawPrice = Number(row.price)
      let price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null
      // Enforce the seller rule in code too: a caption without an explicit
      // price marker cannot be a price, even if the model guessed one.
      if (caption && caption.trim() && captionPrice == null) price = null
      if (captionPrice != null) price = captionPrice
      const aiName = str('name')
      const nameUnknown = !aiName || /^item(?:\s*\d+)?$/i.test(aiName)
      out.push({
        name: (nameUnknown ? 'Unnamed item' : aiName).slice(0, 80),
        price,
        nameUnknown,
        // The model sometimes echoes the price into the description; a
        // description must never look like a second price.
        description: str('description')
          .replace(/\$\s*\d[\d.,]*/g, '')
          .replace(/\b\d[\d.,]*\s*(?:usd|dollars?|bucks?)\b/gi, '')
          .replace(/\s*,\s*$/, '')
          .trim(),
      })
    }
    return out.length ? out : null
  } catch {
    return null
  }
}

export interface MediaSense {
  transcript?: string
  term?: string
  city?: string
  category?: string
  description?: string
  // Signboard / registration extras (photos only, best-effort):
  business_name?: string
  phone?: string
  price_range?: string
  website?: string
  catalog?: string
}

// Meta sends mimes with codec params ("audio/ogg; codecs=opus") — normalize to
// what the Gemini API accepts, and keep to a small whitelist.
function inlineMime(kind: MediaKind, mime: string): string | null {
  const base = (mime.split(';')[0] || '').trim().toLowerCase()
  if (kind === 'image') {
    return ['image/jpeg', 'image/png', 'image/webp'].includes(base) ? base : 'image/jpeg'
  }
  if (['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac'].includes(base)) {
    return base
  }
  // WhatsApp voice notes are opus-in-ogg; octet-stream from the CDN is that.
  return 'audio/ogg'
}

// One Vision/ASR pass over the bytes. Voice notes get a full transcript plus
// the distilled query; photos are described in Zimbabwe-customer terms.
export async function perceiveMedia(
  kind: MediaKind,
  buffer: Buffer,
  mime: string,
  caption?: string
): Promise<MediaSense | null> {
  if (buffer.length === 0 || buffer.length > MAX_ANALYZE_BYTES) return null
  const dataMime = inlineMime(kind, mime)
  if (!dataMime) return null

  const captionLine = caption ? `\nThe attached caption from the customer: "${caption}".` : ''
  const instruction =
    kind === 'audio'
      ? `This is a WhatsApp voice note from a Zimbabwe customer. Transcribe the speech, then distill what product, service or business they are looking for${captionLine}. Reply ONLY with a JSON object: {"transcript":"<full transcription>","term":"<1-3 word search term>","city":"<Zimbabwe town in English, or empty>"}. Ignore greetings and filler. If the note is not asking for something, reply with an empty term. No markdown.`
      : `This is a picture from a Zimbabwe customer on WhatsApp. Guess what product, service or business they are looking for${captionLine}. Also read any registration details visible on signs, boards or labels. Reply ONLY with a JSON object: {"term":"<1-3 word search term>","city":"<Zimbabwe town if identifiable, or empty>","category":"<likely business category, e.g. Plumbing, Bakery, or empty>","description":"<one plain-sentence line describing the business or item>","business_name":"<business name visible on a signboard or label, or empty>","phone":"<phone number visible in the image, or empty>","price_range":"<prices visible, cheapest to most expensive e.g. $5 - $40, or empty>","website":"<website visible, or empty>","catalog":"<WhatsApp catalog link visible, or empty>"} No markdown.`

  const parts: GeminiPart[] = [
    { text: instruction },
    { inline_data: { mime_type: dataMime, data: buffer.toString('base64') } },
  ]

  const raw = await callGeminiParts(parts)
  if (!raw) return null
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>
    const str = (k: string) => (typeof parsed[k] === 'string' ? (parsed[k] as string).trim().slice(0, 400) : '')
    return {
      transcript: str('transcript'),
      term: str('term'),
      city: str('city'),
      category: str('category'),
      description: str('description'),
      business_name: str('business_name'),
      phone: str('phone'),
      price_range: str('price_range'),
      website: str('website'),
      catalog: str('catalog'),
    }
  } catch {
    return null
  }
}
