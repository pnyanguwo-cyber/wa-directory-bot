// Off-topic guard.
//
// Anything that is not a menu word falls through to the search funnel, so a
// buyer saying "good morning", a dictated paragraph, or a run-together speech
// transcript used to become a search: an admin "Buyer searching" alert, a
// logged bot_search row, and "No matches found". This layer recognises the
// clearly-not-a-search message and answers it politely instead.
//
// Rules are deliberately narrow. A swallowed search costs a sale, while a
// wrong nudge only costs the buyer one rephrase, so every rule demands a
// strong signal: a phone number inside prose, a run-together word, a personal
// remark, or a first-person sentence with no search verb at all.

export type OffTopicKind = 'greeting' | 'personal' | 'garbled'

export interface OffTopicReply {
  kind: OffTopicKind
  body: string
}

// Words that make a message a request for something rather than chatter.
// Their presence clears the narrative rule below.
const SEARCH_VERBS = [
  'need', 'want', 'find', 'looking', 'look', 'searching', 'search', 'buy',
  'price', 'prices', 'cost', 'sell', 'selling', 'order', 'book', 'hire',
  'fix', 'repair', 'deliver', 'delivery', 'available', 'quote', 'rent',
  'install', 'supply', 'where', 'which', 'how much', 'recommend',
  'have', 'has', 'stock', 'stocked', 'get', 'any',
  'ndinoda', 'ndoda', 'nditsvage', 'kutsvaga', 'tsvaga', 'ndipe', 'ndipei',
  'ngifuna', 'ngidinga', 'funa', 'dinga',
]

const SEARCH_VERB_RE = new RegExp(
  `\\b(?:${SEARCH_VERBS.map(v => v.replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
)

const PERSON_WORDS = new Set([
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'u',
  'we', 'us', 'our', 'ours', 'ourselves',
])

// "good morning", "morning", "good night" with nothing else worth searching.
const GREETING_RE =
  /^(?:good\s+)?(?:morning|afternoon|evening|night|day)(?:\s+(?:to\s+you|all|everyone|sir|madam|boss|bro|sisi))?$/

const PERSONAL_RES: RegExp[] = [
  // Affection, flirting, insults aimed at the bot.
  /\b(?:i|we)\s+(?:really\s+|just\s+|so\s+)?(?:love|like|miss|hate|adore)\s+(?:you|u)\b/,
  /\b(?:you|u)\s+(?:are|r)\s+(?:so\s+|very\s+|really\s+)?(?:cute|beautiful|pretty|handsome|smart|funny|kind|annoying|stupid|dumb|boring|useless|wrong)\b/,
  /\b(?:marry|marriage|girlfriend|boyfriend|wife|husband|valentine|sex|love\s+letter|date\s+me)\b/,
  // Identity questions about the assistant itself.
  /\b(?:are|r)\s+(?:you|u)\s+(?:a\s+|an\s+)?(?:bot|robot|human|real|person|machine|ai)\b/,
  /\b(?:who|what)\s+(?:are|is)\s+(?:you|this)\b/,
  /\b(?:what|whats|what's)\s+(?:is\s+)?your\s+name\b/,
  /\b(?:how\s+old\s+are\s+you|where\s+are\s+you\s+(?:from|located)|do\s+you\s+(?:sleep|eat|dream))\b/,
  // "how are you" but not "how are your prices".
  /^how\s+are\s+(?:you|u|things)\b/,
  /^(?:howzit|wakawaka|makadii|masikati)$/,
  // Dictation of a self-introduction.
  /\b(?:my|the)\s+name\s+is\b/,
  /\b(?:i\s+am|i'm|im)\s+(?:so\s+|just\s+|really\s+)?(?:bored|lonely|tired|sad|happy|angry|hungry|okay|fine|good|here|done)\b/,
]

function normalise(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function wordList(text: string): string[] {
  return normalise(text).split(' ').filter(Boolean)
}

/**
 * A phone number typed or dictated inside a sentence. Buyers never need to
 * give their number to search — the bot already has it — so one sitting among
 * other words means someone is narrating, not searching.
 */
function hasNumberInProse(text: string): boolean {
  const runs = text.match(/(?:\+?\d[\s\-().]*){9,}/g) || []
  if (!runs.length) return false
  const words = wordList(text).filter(w => !/^\d+$/.test(w))
  return words.length >= 2
}

/**
 * A word long enough to be two or three words run together by dictation
 * ("mynamebenvolencemarange"). Product names in the directory are far shorter.
 */
function hasRunTogetherWord(words: string[]): boolean {
  return words.some(w => w.replace(/\d/g, '').length >= 15)
}

function isSpeechyRamble(words: string[]): boolean {
  // First-person narration with no request in it: "i love you so much my friend",
  // "we were just talking about you". Needs both several words and more than
  // one person word, so "i need bread for my shop" still searches.
  if (words.length < 5) return false
  const people = new Set(words.filter(w => PERSON_WORDS.has(w)))
  if (people.size < 2) return false
  return !SEARCH_VERB_RE.test(words.join(' '))
}

export function classifyOffTopic(text: string): OffTopicKind | null {
  const raw = (text || '').trim()
  if (!raw) return null

  const words = wordList(raw)
  // Emoji, punctuation or a single symbol: nothing to search for.
  if (!words.length) return raw.length <= 8 ? 'garbled' : null

  const sentence = words.join(' ')

  if (GREETING_RE.test(sentence)) return 'greeting'

  // A number inside prose and a run-together word both say "dictation", which
  // is stronger evidence than any single phrase below.
  if (hasNumberInProse(raw)) return 'garbled'

  if (hasRunTogetherWord(words)) return 'garbled'

  if (PERSONAL_RES.some(re => re.test(sentence))) return 'personal'

  // "myself" and friends never belong in a product query; in a longer message
  // they mark someone talking about themselves.
  if (words.length >= 4 && /\b(?:myself|yourself|himself|herself|ourselves|themselves)\b/.test(sentence)) {
    return 'personal'
  }

  if (isSpeechyRamble(words)) return 'personal'

  return null
}

export function renderOffTopicReply(kind: OffTopicKind): OffTopicReply {
  if (kind === 'greeting') {
    return {
      kind,
      body: [
        'Hello! 👋 Hope your day is going well.',
        '',
        'I am the WA Directory assistant — tell me what you are looking for and your town and I will find it, e.g. *plumber harare*.',
        'Type *menu* to see everything else I can do.',
      ].join('\n'),
    }
  }

  if (kind === 'personal') {
    return {
      kind,
      body: [
        'That is kind of you 🙂 — but finding businesses and products is the one thing I am good at.',
        '',
        'Send what you need plus your town, e.g. *plumber harare*, or type *menu* for everything I can do.',
      ].join('\n'),
    }
  }

  return {
    kind,
    body: [
      'Sorry, I did not quite catch that 🙈',
      '',
      'I am the WA Directory assistant. Send what you are looking for plus your town, e.g. *plumber harare*, and I will find it.',
      'Type *menu* to see everything I can do.',
    ].join('\n'),
  }
}
