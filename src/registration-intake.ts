/**
 * Image-first registration intake: read a business card/sign with the fast
 * vision pass, fall back to the structured extractor, ask for anything still
 * missing, and show the ready-to-publish review card.
 *
 * Extracted from src/webhook.ts so the routing file stays about routing. The
 * caller passes its transcript-logging senders; everything else is imported.
 */
import {
  REGISTRATION_BUTTONS,
  getConversationState,
  setConversationState,
  analyseBusinessMaterial,
  categories as sharedCategories,
  logOnboarding,
  maskPhone,
  matchCategoryAgainst,
  digitsOnly,
} from '@wa-directory/shared'
import type { PlanType } from '@wa-directory/shared'
import type { InteractiveButton } from '@wa-directory/shared'
import { extractBusinessCardFast, hasRequiredCardField, type FastCardFields } from '../lib/card-ocr.js'
import { registrationField, registrationReviewLines } from '../lib/registration-review.js'
import { normalizeOwnerPhone, findBusinessesByPhone } from '../lib/agents.js'

const REGISTRATION_REQUIRED = ['business_name', 'category', 'phone', 'city', 'description'] as const
const REGISTRATION_FIELD_LABELS: Record<(typeof REGISTRATION_REQUIRED)[number], string> = {
  business_name: 'Business name',
  category: 'Category',
  phone: 'WhatsApp / phone number',
  city: 'City or town',
  description: 'What your business offers',
}

function registrationPromptForField(field: string): string {
  switch (field) {
    case 'business_name':
      return 'What is your business name?'
    case 'category':
      return 'Which category best describes your business? (e.g. Food & Restaurant, Hardware, Clothing & Fashion)'
    case 'phone':
      return 'Which phone number should customers use on WhatsApp?'
    case 'city':
      return '📍 Which city or town is your business in?'
    case 'description':
      return 'In a few words, what products or services does your business offer?'
    default:
      return `Please provide: ${field}`
  }
}

function registrationExtractedField(value: string, confidence = 0.7) {
  return {
    value,
    confidence,
    source: 'uploaded_material' as const,
    evidence: 'fast_card_read',
    needs_confirmation: false,
    status: 'suggested' as const,
  }
}

/** 0771234567, +263 77 123 4567 -> 771234567. Empty for anything that is not
 * a Zimbabwean mobile (a landline printed on a card is not an owner number). */
function mobileNational(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  const national = digits.startsWith('263')
    ? digits.slice(3)
    : digits.startsWith('0')
      ? digits.slice(1)
      : digits
  return /^7\d{8}$/.test(national) ? national : ''
}

function fieldsFromFastCard(fast: FastCardFields) {
  const fields: Record<string, ReturnType<typeof registrationExtractedField>> = {}
  const add = (key: string, value: string) => {
    if (value) fields[key] = registrationExtractedField(value)
  }

  add('business_name', fast.business_name)
  const rawCategory = fast.category
  if (rawCategory) {
    // Use the in-code category list here: the fast path must not wait on a
    // Supabase lookup after the vision call.
    const mapped = matchCategoryAgainst(rawCategory, sharedCategories)
    if (mapped && mapped !== 'Other') add('category', mapped)
    else {
      // Keep the owner's wording so a human can confirm the category rather
      // than filing the listing under a guess.
      add('category', rawCategory)
      fields.requested_category = registrationExtractedField(rawCategory)
    }
  }
  add('phone', fast.phone)
  add('city', fast.city)
  add('description', fast.description)
  add('website', fast.website)
  add('address', fast.address)
  add('area', fast.area)
  add('price_range', fast.price_range)
  return fields
}

export function registrationOwnerContext(context: any): {
  onBehalfOf?: string
  regForSelf?: boolean
  anotherBusiness?: boolean
  trustedRegistrar?: boolean
} {
  const owner =
    typeof context?.onBehalfOf === 'string' ? normalizeOwnerPhone(context.onBehalfOf) : ''
  return {
    ...(owner ? { onBehalfOf: owner } : {}),
    ...(context?.regForSelf === true ? { regForSelf: true } : {}),
    ...(context?.anotherBusiness === true ? { anotherBusiness: true } : {}),
    ...(context?.trustedRegistrar === true ? { trustedRegistrar: true } : {}),
  }
}

export type RegistrationIntakeDeps = {
  sendText: (to: string, body: string) => Promise<unknown>
  sendButtons: (
    to: string,
    body: string,
    buttons: InteractiveButton[]
  ) => Promise<unknown>
}

export function createRegistrationIntake(deps: RegistrationIntakeDeps) {
  const sendRegistrationReview = async (
    from: string,
    context: any,
    opts: { updated?: string; hint?: string } = {}
  ): Promise<void> => {
    const step = context?.step === 'final_review' ? 'final_review' : 'review_extracted'
    const lines = registrationReviewLines(context)
    const body = [
      opts.updated || '',
      '🏪 *Your listing — Ready to publish*',
      '',
      ...lines,
      '',
      opts.hint || 'Reply `City: Bulawayo` to change a detail (or `edit City: Bulawayo`).',
    ]
      .filter((line, i, all) => line || all[i - 1])
      .join('\n')
    const buttons: InteractiveButton[] =
      step === 'final_review'
        ? [
            { id: 'reg_publish', title: '🚀 Publish listing' },
            { id: 'reg_edit', title: '✏️ Edit details' },
            { id: 'reg_cancel', title: '✖ Cancel' },
          ]
        : [
            { id: 'reg_review_publish', title: '🚀 Publish listing' },
            { id: 'reg_edit', title: '✏️ Edit details' },
          ]
    if (body.length <= 1000) {
      await deps.sendButtons(from, body, buttons)
    } else {
      await deps.sendText(from, body)
      await deps.sendButtons(from, 'Ready to publish?', buttons)
    }
  }

  const applyRegistrationExtraction = async (
    from: string,
    fields: Record<string, any>,
    opts: {
      approvedPlan?: 'trial' | PlanType
      trialRequested: boolean
      draft?: any
      source: string
      onBehalfOf?: string
      regForSelf?: boolean
      anotherBusiness?: boolean
      trustedRegistrar?: boolean
      candidateOwnerPhones?: string[]
    }
  ): Promise<void> => {
    // The owner's number wins over whatever the card says: the listing, its
    // portal account, its orders and its product shelf all key off
    // businesses.phone, so it must be a number that actually chats with the
    // bot - the sender, or the owner an admin/agent named. A number printed on
    // a card is the business line, not proof of ownership: keep it as the
    // calls number instead of handing the listing to whoever the print says.
    const cardPhone = registrationField(fields, 'phone') || registrationField(fields, 'whatsapp')
    // Image-first "another business": no owner was named, so the card's phone
    // becomes the owner number (the agent/admin typed nothing). Only do this
    // when explicitly in another-business mode, so self-registrations keep
    // using the sender's own number.
    let resolvedOnBehalfOf = opts.onBehalfOf || ''
    // An admin/agent is a trusted registrar: when they add a business and the
    // card/manual entry names its primary number, hand the listing to that
    // number. It should not stay owned by the admin/agent who happened to send
    // the registration. A deliberate "My business" choice (regForSelf) is the
    // one exception, so an admin can still register their own second listing.
    if (!resolvedOnBehalfOf && (opts.anotherBusiness || (opts.trustedRegistrar && !opts.regForSelf)) && cardPhone) {
      resolvedOnBehalfOf = cardPhone
    }
    const ownerNumber =
      normalizeOwnerPhone(resolvedOnBehalfOf) || normalizeOwnerPhone(from)
    // Image-first "another business": block duplicates on the resolved owner
    // number, mirroring the typed-owner-number path.
    const ownerFromCard = !opts.onBehalfOf && !!opts.anotherBusiness && !!cardPhone
    if (ownerFromCard && ownerNumber) {
      const existing = await findBusinessesByPhone(ownerNumber)
      if (existing.length) {
        await deps.sendText(
          from,
          [
            '⚠️ *That number is already listed*',
            '',
            ...existing.map((r) => `🏪 *${r.name}* · ${r.business_id}`),
            '',
            'Only the owner can add a second listing on the same number. Ask them to register it themselves from their own WhatsApp.',
            '',
            'If the card shows a different number, send a clearer picture or type the number manually.',
          ].join('\n')
        )
        await setConversationState(from, 'REGISTRATION_AWAITING_IMAGE', {
          step: 'choose_material',
          approvedPlan: opts.approvedPlan,
          trialRequested: opts.trialRequested,
          ...registrationOwnerContext({ anotherBusiness: true }),
        })
        return
      }
    }
    let phoneNote = ''
    if (ownerNumber) {
      const differs = !!cardPhone && mobileNational(cardPhone) !== mobileNational(ownerNumber)
      fields = {
        ...fields,
        phone: registrationExtractedField(ownerNumber, 1),
        ...(differs && !registrationField(fields, 'calls')
          ? { calls: registrationExtractedField(cardPhone) }
          : {}),
      }
      // Never keep a calls number that is identical to the WhatsApp number.
      if (registrationField(fields, 'calls') && digitsOnly(registrationField(fields, 'calls')) === digitsOnly(ownerNumber)) {
        delete (fields as any).calls
      }
      if (differs) {
        phoneNote = [
          `ℹ️ The number on the card (${cardPhone}) is saved as the *calls* number.`,
          `This listing belongs to +${ownerNumber} - the WhatsApp number that registered it - so photos, orders and edits work here.`,
          'Reply `Phone: <number>` if a different number should own it.',
        ].join('\n')
      }
    }
    const missing = REGISTRATION_REQUIRED.filter((key) => !fields?.[key]?.value)
    const draft = opts.draft || {
      fields,
      missing_required_fields: missing,
      next_questions: [],
      warnings: [],
      model: 'fast_card_read',
      analysed_at: new Date().toISOString(),
    }
    const context = {
      step: missing.length ? 'collecting_missing' : 'review_extracted',
      approvedPlan: opts.approvedPlan,
      trialRequested: opts.trialRequested,
      draft,
      fields,
      missing,
      currentMissingIndex: 0,
      ...(resolvedOnBehalfOf ? { onBehalfOf: normalizeOwnerPhone(resolvedOnBehalfOf) } : {}),
      ...(opts.regForSelf ? { regForSelf: true } : {}),
      ...(opts.anotherBusiness ? { anotherBusiness: true } : {}),
      ...(opts.trustedRegistrar ? { trustedRegistrar: true } : {}),
    }

    if (missing.length) {
      const saved = await setConversationState(from, 'REGISTRATION_COLLECTING_FIELDS', context)
      if (!saved) {
        await deps.sendText(
          from,
          '⚠️ Something went wrong saving your listing. Please send the picture again.'
        )
        return
      }
      logOnboarding('registration_image_extracted', {
        phone: maskPhone(from),
        missing: missing.length,
        source: opts.source,
      })
      const found = registrationReviewLines(context)
      const foundBlock = found.length ? `${found.join('\n')}\n\n` : ''
      const missingBlock = missing.map((key) => `○ ${REGISTRATION_FIELD_LABELS[key]}`).join('\n')
      const heading =
        opts.source === 'fast_card'
          ? '🔍 *Quick read of your business information*'
          : '🔍 *We read your business information*'
      await deps.sendText(
        from,
        `${heading}\n\n${foundBlock}${phoneNote ? `${phoneNote}\n\n` : ''}We still need:\n${missingBlock}\n\n${registrationPromptForField(missing[0])}`
      )
      return
    }

    const saved = await setConversationState(from, 'REGISTRATION_REVIEW_EXTRACTED', context)
    if (!saved) {
      await deps.sendText(
        from,
        '⚠️ Something went wrong saving your listing. Please send the picture again.'
      )
      return
    }
    logOnboarding('registration_image_extracted', {
      phone: maskPhone(from),
      missing: 0,
      source: opts.source,
    })
    await sendRegistrationReview(from, context, phoneNote ? { hint: phoneNote } : {})
  }

  const handleImage = async (
    from: string,
    bytes: Uint8Array,
    caption: string
  ): Promise<void> => {
    const previous = await getConversationState(from)
    const approvedPlan = previous?.context?.approvedPlan as 'trial' | PlanType | undefined
    const trialRequested =
      previous?.context?.trialRequested === true || approvedPlan === 'trial'
    const ownerContext = registrationOwnerContext(previous?.context)

    await setConversationState(from, 'REGISTRATION_PROCESSING_IMAGE', {
      step: 'processing',
      approvedPlan,
      trialRequested,
      ...ownerContext,
    })
    logOnboarding('registration_image_received', { phone: maskPhone(from) })
    await deps.sendText(from, '🔍 Reading your business material with AI... Please give us a moment.')

    const started = Date.now()
    let fast: FastCardFields | null = null
    try {
      fast = await extractBusinessCardFast(bytes, caption)
    } catch (err) {
      console.error('[bot-media] fast card read failed:', err)
    }
    const elapsed = Date.now() - started

    if (hasRequiredCardField(fast)) {
      const fields = fieldsFromFastCard(fast!)
      const candidatePhones = (fast!.phones && fast!.phones.length ? fast!.phones : (fast!.phone ? [fast!.phone] : []))
      // Image-first "another business" with more than one number on the card:
      // ask which one owns the listing before proceeding.
      if (ownerContext.anotherBusiness && candidatePhones.length > 1) {
        await setConversationState(from, 'REGISTRATION_AWAITING_IMAGE', {
          step: 'choose_owner_phone',
          approvedPlan,
          trialRequested,
          ...ownerContext,
          candidateOwnerPhones: candidatePhones,
          pendingExtractedFields: fields,
          pendingSource: 'fast_card',
        })
        await deps.sendButtons(
          from,
          '📞 *Which number owns this business?*\n\nTap the number that should receive orders, the portal link and customer replies.',
          candidatePhones.map((p, i) => ({ id: `reg_owner_phone_${i}`, title: p.slice(0, 24) }))
        )
        return
      }
      // Image-first "another business" with no number on the card: fall back to
      // typing the owner number.
      if (ownerContext.anotherBusiness && !fast?.phone) {
        await deps.sendText(
          from,
          'No phone number found on that image. Send the owner\'s WhatsApp number (e.g. 0771234567) or try a clearer picture.'
        )
        await setConversationState(from, 'REGISTRATION_AWAITING_IMAGE', {
          step: 'choose_material',
          approvedPlan,
          trialRequested,
          ...ownerContext,
        })
        return
      }
      await applyRegistrationExtraction(from, fields, {
        approvedPlan,
        trialRequested,
        source: 'fast_card',
        ...ownerContext,
        candidateOwnerPhones: candidatePhones,
      })
      return
    }

    // A quick miss leaves room for the full extractor. A timeout does not: the
    // user would wait another 50s only to be told the same thing.
    if (elapsed < 8_000) {
      try {
        const outcome = await analyseBusinessMaterial(
          [bytes],
          sharedCategories.map((category) => category.name)
        )
        if (outcome.ok) {
          await applyRegistrationExtraction(from, outcome.draft.fields as any, {
            approvedPlan,
            trialRequested,
            draft: outcome.draft,
            source: 'structured',
            ...ownerContext,
          })
          return
        }
      } catch (err) {
        console.error('[bot-media] registration image analysis error:', err)
      }
    }

    await setConversationState(from, 'REGISTRATION_AWAITING_IMAGE', {
      step: 'choose_material',
      approvedPlan,
      trialRequested,
      ...ownerContext,
    })
    logOnboarding('registration_image_failed', {
      phone: maskPhone(from),
      reason: fast ? 'no_fields' : 'fast_timeout',
    })
    await deps.sendButtons(
      from,
      `⚠️ *We couldn't read the information in that image.*\n\n` +
        `You can try another picture or enter your details manually.`,
      [
        { id: REGISTRATION_BUTTONS.upload, title: '📷 Try another picture' },
        { id: REGISTRATION_BUTTONS.skip, title: 'Enter manually' },
      ]
    )
  }

  return { handleImage, sendRegistrationReview, applyRegistrationExtraction }
}
