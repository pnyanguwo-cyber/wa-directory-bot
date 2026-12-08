/**
 * The admin button menu: one WhatsApp list so staff never have to remember
 * command syntax. Every tap maps back to the typed command it replaces, which
 * keeps the existing handlers as the single source of behaviour.
 */
import type { InteractiveRow } from '@wa-directory/shared'

export const ADMIN_MENU_BUTTON = 'Admin menu'

// WhatsApp lists cap at 10 rows, so this list stays at ten. Edit, test and
// Not delivered earn their slots because they are the owner-facing jobs that
// used to need the portal; `digest`, `emergency list` and `stay` still work
// when typed.
export const ADMIN_MENU_ROWS: InteractiveRow[] = [
  { id: 'adm_pending', title: '⏳ Pending listings', description: 'Verify or reject new submissions' },
  { id: 'adm_requests', title: '📨 Category requests', description: 'Approve, reject or connect a request' },
  { id: 'adm_tree', title: '🌳 Category tree', description: 'Connect or disconnect a branch' },
  { id: 'adm_add', title: '🏪 Add for someone', description: 'Register a business for its owner' },
  { id: 'adm_agents', title: '👥 Agents', description: 'Add or remove field agents' },
  { id: 'adm_listings', title: '🆕 Newest listings', description: 'The last 10 businesses' },
  { id: 'adm_stats', title: '📊 Weekly stats', description: 'Registrations, searches and needs' },
  { id: 'adm_edit', title: '✏️ Edit a listing', description: 'Website, description, town, contact' },
  { id: 'adm_undelivered', title: '⚠️ Not delivered', description: 'Verification messages to relay' },
  // Picks a number first, so different handsets can be tested without typing
  // the command by hand. Its prompt state lives in the admin trigger flow.
  { id: 'adm_testalert', title: '🧪 Test order alert', description: 'Pick a number to send to' },
]

const COMMANDS: Record<string, string> = {
  adm_pending: 'pending',
  adm_requests: 'requests',
  adm_tree: 'category tree',
  adm_add: 'add business',
  adm_agents: 'agents',
  adm_listings: 'listings',
  adm_stats: 'stats',
  adm_edit: 'edit',
  adm_undelivered: 'undelivered',
  adm_stay: 'stay',
}

/** Map a menu tap id to the command it stands for (null when it is not ours). */
export function adminMenuCommand(input: string): string | null {
  return COMMANDS[(input || '').trim()] || null
}

export type AdminTestPromptStep = 'choose_test_number' | 'testalert'

export function adminMenuBody(agentCount: number): string {
  return [
    '🛠️ *Admin menu*',
    '',
    'Tap what you need - the typed commands still work too.',
    'Every command with a one-line description: send *commands*.',
    agentCount > 0
      ? `👥 ${agentCount} field agent${agentCount === 1 ? '' : 's'} can add their own business or one for an owner.`
      : 'No field agents yet. Tap *Agents* to add one.',
    '',
    'Owner asked for a change: *edit <business> <field> = <value>* — website, description, categories, city, areas, price, phone, address, catalogue, logo or name.',
    'Held customer: *reply <number> your message* · *release <number>*',
  ].join('\n')
}
