import { getSupabase } from '@wa-directory/shared'
import type { ResultCard } from '@wa-directory/shared'

export interface ChatSessionData {
  // WhatsApp admin: the ids behind the last `requests` list, so `approve req 2`
  // acts on what the admin actually saw.
  pendingReqs?: string[]
  // Same ids, filtered to category requests: *connect req 1 <category>* reads
  // from this list so a city/area number cannot be connected by mistake.
  pendingCategoryReqs?: string[]
  // Set after the connect list showed exactly one request: the next plain
  // reply is the existing category to connect it to.
  connectReqId?: string
  name?: string
  whatsapp_username?: string
  phone?: string
  country_code?: string
  category?: string
  // Multi-category support (the listing form fills up to 4).
  categories?: string[]
  description?: string
  city?: string
  area?: string
  // Optional listing details carried through registration (mostly empty;
  // the webapp form supports far more fields than the chat flow asks for).
  website?: string
  address?: string
  // Optional email captured from a pasted paragraph/card. Never asked for.
  email?: string
  // Separate calls/hotline number captured during registration. It belongs to
  // the same owner as the WhatsApp number, so shelf photos and edits from it
  // must resolve to this listing too.
  calls?: string
  phone_type?: 'whatsapp' | 'voice'
  price_range?: string
  whole_country?: boolean
  // Living form state for the paragraph intake flow (step 'list_form').
  list?: import('./listing-intake.js').ListingFormState
  // Guided wizard: index of the current question in LIST_WIZARD_STEPS.
  // -1 (or missing) = review/legacy free-text mode on the same form state.
  wizard?: number
  // Personal contact draft (step 'reg_contact'): name + phone + optional
  // city and up to 3 social links.
  contact?: { name: string; phone: string; city: string | null; socials?: string[] }
  // Step 'admin_add_business': an admin is keying in the number that will own
  // a listing added for someone else.
  addingBusiness?: boolean
  // Step 'admin_confirm_owner': the owner number just keyed in, read back
  // before the first registration question is asked.
  pendingOwner?: string
  // Step 'admin_edit': which listing and which field the admin is changing,
  // so `edit <business> website` can simply ask for the new value.
  editBizId?: string
  editField?: string
  websiteRemoveBizId?: string
  websiteRemoveBizName?: string
  // A photo sent before the owner number was known. It is read as soon as the
  // number arrives, so an agent does not have to send it twice.
  pendingAgentMedia?: { id: string; caption?: string; messageId?: string }
  // A photo an owner sent with no clear intent. Held while they pick whether
  // it stocks their shop shelf or is a directory search.
  pendingOwnerMedia?: { id: string; caption?: string; messageId?: string } | { id: string; caption?: string; messageId?: string }[]
  pendingOwnerShops?: Array<{ id: string; name: string; slug: string | null }>
  choicePrompted?: boolean
  lastPhotoAt?: number
  batchToken?: string
  // Interactive category tree (admin): guided connect inputs and the
  // connection picked from the ✂️ disconnect list. `treeLink` is resolved from
  // `treeLinks` the moment a row is tapped, so an expired list cannot act on
  // the wrong branch.
  treeConnectChild?: string
  treeConnectParent?: string
  treeLinks?: Array<{ raw: string; child: string; parent: string }>
  treeLink?: { raw: string; child: string; parent: string }
  rating_pending?: string
  // ── Bot search flow ────────────────────────────────────────────────
  // Term typed by the user while waiting for a town ("Which town?").
  pending_search_term?: string
  // Town captured first, waiting for the search term ("What do you need in X?").
  pending_city?: string
  // Shared location ("Near me" flow): the user's point, used as the origin
  // for km-ranked nearby searches.
  origin_lat?: number
  origin_lng?: number
  // Render-ready numbered results currently on screen (taps + typed picks
  // route through the same order).
  results?: ResultCard[]
  // What the user is currently looking at, for ⬅ Back routing.
  lastScreen?: 'list' | 'detail'
  // The products printed on the open shop card, in the same order, so a bare
  // number can add that product to the cart instead of re-opening the card.
  detailItems?: { id: string; name: string; price: number | null }[]
  // Supplier is typing an optional note for a buyer on a confirmed order.
  order_note_id?: number
  order_note_token?: string
  // Supplier is typing a counter-price for that order.
  order_counter_id?: number
  // Supplier asked the buyer for a product photo on this order.
  order_photo_request_id?: number
  // Where the search originated, so Back can restore the previous prompt.
  origin?: 'search_loc' | 'search_term' | 'free'
  // Search label of the current results, for Back re-rendering.
  lastTerm?: string
  lastCity?: string | null
  // True when the on-screen list is the nearest-towns tier.
  nearby?: boolean
  // 0-based page of the results list (9 businesses per page).
  page?: number
  // Tappable alternatives offered when a search found nothing, kept so the
  // button id resolves to the exact term the person was shown.
  suggestions?: { id: string; term: string; title: string }[]
  // ── Bot pay flow ─────────────────────────────────────────────────────
  // Candidate businesses from a pay search (rows pay1..payN map by index).
  pay_candidates?: { id: string; name: string }[]
  // The business currently being paid (public WA-XXXXXX id + display name).
  pay_business?: { id: string; name: string }
  // Plan chosen at the pay_plan step.
  pay_plan?: '1m' | '6m' | '12m'
  // Amount override for special pricing (personal contacts bill the
  // PERSONAL_PLAN_CONFIG rates, not the business plan). Carried into
  // createListingPayment as amountOverride.
  pay_amount?: number
  // Edit token of a just-created contact/listing; after the EcoCash prompt
  // completes, the success outro hands the user their edit link.
  pay_token?: string
  // ── Need intake (S16 matchmaking) ──────────────────────────────────
  // Living need draft: what, how many, budget hint, town.
  need?: { item: string; qty: string; budget: string; city: string }
  // ── Admin commands over WhatsApp ──────────────────────────────────
  // Last `pending` listing: business ids in display order for verify N.
  pendingBiz?: string[]
  // Fuzzy-match suggestions: op + day-grant carried through the pick.
  pendingOp?: 'verify' | 'unverify' | 'trial'
  pendingDays?: number
  // Pending product photo (item_photo flow): uploaded URL awaiting name+price.
  pendingItemImage?: string
  pendingItemBiz?: { id: string; name: string }
  // Seller shelf upload batch (step 'item_batch'): up to 5 photos are
  // recognised first, then each unpriced item is asked for a price.
  itemBatch?: ItemBatch
  // Broadcast draft (admin_cast step): segment + filter + body + optional
  // release time, waiting on the ✅/⏰ confirm tap.
  castSpec?: import('@wa-directory/shared').CastSpec
  // ── Typed customer order (S18.2) ─────────────────────────────────────
  // Draft of the order being verified: parsed "2 bread 1 cake" matched
  // against shelves, grouped per supplier. Committed on the ✅ tap.
  pendingOrder?: PendingOrder
  // Last business whose detail card was opened — lets a bare `order …` line
  // prefer that shop's shelf first.
  lastBizId?: string
  // ── Direction change (intent pivot) ─────────────────────────────────
  // The flow the user was mid-way through when they said something that
  // opened a different one ("shopping → actually, register my business").
  // Set aside rather than deleted, so *resume* can restore it.
  paused?: PausedDraft
  // ── Human takeover (handoff) ─────────────────────────────────────────
  // Set when an admin holds this user for a live takeover: their messages
  // are relayed to admin WhatsApp instead of driving flows. `notified`
  // flips once the user has been told a human is in the loop (bot-command
  // holds notify immediately; dashboard-only holds defer to the first
  // inbound message). Cleared explicitly (`held: undefined`) on release.
  held?: { at: string; notified?: boolean }
  // ── Goal-word ask (two-way: search vs menu action) ───────────────────
  // A menu word ("pay", "register", "order") that ALSO matched businesses:
  // the prompt waiting on the 🔍 / flow picker tap.
  goal_ask?: { kind: 'register' | 'pay' | 'order'; word: string }
  // ── Cross-business cart (item browsing flow) ────────────────────────
  // Persistent cart across searches, grouped by supplier at checkout.
  cart?: CartItem[]
  // Optional note attached to the whole cart (delivery instructions, etc.).
  cartNote?: string
  // Current item-browsing context: which business + page we're viewing.
  browseBizId?: string
  browsePage?: number
}

// One recognised photo in a seller's shelf-upload batch.
export interface ShelfBatchItem {
  name: string
  price: number | null
  description?: string
  imageUrl: string
  // True when the AI did not identify a usable product name; the seller is
  // asked for the name before the price.
  nameUnknown?: boolean
  // True once the seller has skipped the price question for this item.
  priceSkipped?: boolean
}

// Seller shelf-upload batch: photos are recognised as they arrive but the
// bot stays quiet for 5 seconds after the last one, then lists the items and
// asks their prices one at a time.
export interface ItemBatch {
  businessId: string
  businessName: string
  items: ShelfBatchItem[]
  // Photos received in this batch (one photo may yield several items).
  imageCount?: number
  // 'collecting' = waiting for more photos / the settle timer;
  // 'pricing' = the settle window closed and prices are being asked.
  phase?: 'collecting' | 'pricing'
  // Identifies the newest upload; an older timer request backs off when a
  // newer photo has arrived.
  lastPhotoAt?: number
  batchToken?: string
  // Index of the item whose price is currently being asked.
  asking?: number
  // True when the current question is for the item's name, not its price.
  askingName?: boolean
}

// One item in the cross-business chat cart.
export interface CartItem {
  businessId: string
  businessName: string
  itemId: string
  itemName: string
  price: number
  qty: number
  imageUrl?: string
}

// One shelved flow: the step it was on plus the data it had collected.
export interface PausedDraft {
  step: string
  data: ChatSessionData
  at: string
}

// How long a shelved flow stays resumable before it is ignored (and then
// dropped by the next save).
export const PAUSE_TTL_MS = 24 * 60 * 60 * 1000

// One supplier slice of a pending order.
export interface PendingGroup {
  businessId: string
  businessName: string
  supplierDigits: string
  city?: string
  lines: { name: string; qty: number; price: number | null }[]
}

export interface PendingOrder {
  groups: PendingGroup[]
  clearable?: string[]
  // Buyer photos attached to the whole order (max 3). Public URLs so they can
  // ride along in the supplier's WhatsApp message.
  photos?: string[]
}

export interface ChatSession {
  phone: string
  step: string
  data: ChatSessionData
}

export async function getSession(phone: string): Promise<ChatSession | null> {
  try {
    const { data } = await getSupabase()
      .from('chat_sessions')
      .select('phone, step, data')
      .eq('phone', phone)
      .maybeSingle()

    if (!data) return null
    return { phone: data.phone, step: data.step, data: data.data || {} }
  } catch {
    return null
  }
}

export async function saveSession(phone: string, step: string, data: ChatSessionData) {
  try {
    const supabase = getSupabase()
    let out = data
    // A flow shelved by an intent pivot survives every later save unless the
    // caller explicitly drops it (`paused: undefined`), so moving to another
    // flow never silently throws the half-finished one away. An admin hold
    // (`held`) is likewise sticky until an explicit `held: undefined` —
    // normal flow saves must never silently end a takeover.
    // The cart is sticky for the same reason: searching for a second item must
    // not empty what the buyer already picked. Only an explicit `cart: []`
    // (checkout, clear) removes it.
    if (!('paused' in data) || !('held' in data) || !('cart' in data)) {
      const { data: row } = await supabase
        .from('chat_sessions')
        .select('data')
        .eq('phone', phone)
        .maybeSingle()
      if (!('paused' in data)) {
        const paused = row?.data?.paused as PausedDraft | undefined
        if (paused?.step && Date.now() - Date.parse(paused.at || '') < PAUSE_TTL_MS) {
          out = { ...out, paused }
        }
      }
      if (!('held' in data)) {
        const held = row?.data?.held as ChatSessionData['held'] | undefined
        if (held) out = { ...out, held }
      }
      if (!('cart' in data)) {
        const cart = row?.data?.cart as ChatSessionData['cart'] | undefined
        if (Array.isArray(cart) && cart.length > 0) out = { ...out, cart }
      }
    }
    await supabase
      .from('chat_sessions')
      .upsert({ phone, step, data: out, updated_at: new Date().toISOString() }, { onConflict: 'phone' })
  } catch (err) {
    console.error('[chat-session] save failed:', err)
  }
}

export async function clearSession(phone: string) {
  try {
    const supabase = getSupabase()
    // Ending a flow must not throw away work the person was told they could
    // resume. A fresh shelved draft (and an admin hold) survive the clear as an
    // idle row; anything older than the pause TTL is deleted as before.
    const { data: row } = await supabase
      .from('chat_sessions')
      .select('data')
      .eq('phone', phone)
      .maybeSingle()
    const paused = row?.data?.paused as PausedDraft | undefined
    const held = row?.data?.held as ChatSessionData['held'] | undefined
    const freshPause = paused?.step && Date.now() - Date.parse(paused.at || '') < PAUSE_TTL_MS
    if (freshPause || held) {
      await supabase.from('chat_sessions').upsert(
        {
          phone,
          step: 'idle',
          data: { ...(freshPause ? { paused } : {}), ...(held ? { held } : {}) },
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'phone' }
      )
      return
    }
    await supabase.from('chat_sessions').delete().eq('phone', phone)
  } catch (err) {
    console.error('[chat-session] clear failed:', err)
  }
}

// ─── Cart helpers (cross-business, persisted in chat_sessions.data.cart) ───

/** Get the current cart from a session's data object (safe default). */
export function getCart(data: ChatSessionData): CartItem[] {
  return data.cart || []
}

/** Add an item to the cart; merges qty if same business+item already present. */
export function addToCart(data: ChatSessionData, item: CartItem): ChatSessionData {
  const cart = getCart(data)
  const existingIdx = cart.findIndex(
    c => c.businessId === item.businessId && c.itemId === item.itemId
  )
  let newCart: CartItem[]
  if (existingIdx >= 0) {
    newCart = [...cart]
    newCart[existingIdx] = { ...newCart[existingIdx], qty: newCart[existingIdx].qty + item.qty }
  } else {
    newCart = [...cart, item]
  }
  return { ...data, cart: newCart }
}

/** Update quantity for a specific cart item (by businessId + itemId). Removes if qty <= 0. */
export function updateCartQty(
  data: ChatSessionData,
  businessId: string,
  itemId: string,
  qty: number
): ChatSessionData {
  const cart = getCart(data)
  const newCart = cart
    .map(c => (c.businessId === businessId && c.itemId === itemId ? { ...c, qty } : c))
    .filter(c => c.qty > 0)
  return { ...data, cart: newCart }
}

/** Remove a specific item from cart. */
export function removeFromCart(data: ChatSessionData, businessId: string, itemId: string): ChatSessionData {
  const cart = getCart(data).filter(c => !(c.businessId === businessId && c.itemId === itemId))
  return { ...data, cart }
}

/** Clear the entire cart. */
export function clearCart(data: ChatSessionData): ChatSessionData {
  return { ...data, cart: [] }
}

/** Grouped summary for checkout: per-supplier totals and a grand total. */
export function getCartSummary(data: ChatSessionData): {
  groups: { businessId: string; businessName: string; items: CartItem[]; subtotal: number }[]
  totalItems: number
  grandTotal: number
} {
  const cart = getCart(data)
  const byBiz = new Map<string, CartItem[]>()
  for (const item of cart) {
    const arr = byBiz.get(item.businessId) || []
    arr.push(item)
    byBiz.set(item.businessId, arr)
  }
  const groups = [...byBiz.entries()].map(([businessId, items]) => ({
    businessId,
    businessName: items[0].businessName,
    items,
    subtotal: items.reduce((sum, i) => sum + i.price * i.qty, 0),
  }))
  const totalItems = cart.reduce((sum, i) => sum + i.qty, 0)
  const grandTotal = cart.reduce((sum, i) => sum + i.price * i.qty, 0)
  return { groups, totalItems, grandTotal }
}