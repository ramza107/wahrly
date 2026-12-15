/** Chat fair-use — Free has 0 cloud chats; Pro is capped. Keys by authenticated userId only. */

import { bumpUsage } from './usage.js'

const MIN_GAP_MS = 800
const HARD_MAX_PER_DAY = 500
const FREE_MAX_PER_DAY = 0
const PRO_MAX_PER_DAY = 400

export function chatDailyCap(isPro: boolean) {
  return isPro ? PRO_MAX_PER_DAY : FREE_MAX_PER_DAY
}

/**
 * Returns null if OK, otherwise an error message.
 * `isPro` must come from server entitlement — never from the request body.
 */
export async function checkChatRateLimit(params: {
  userId: string
  isPro: boolean
}): Promise<string | null> {
  const softCap = chatDailyCap(params.isPro)
  if (!params.isPro || softCap <= 0) {
    return 'Cloud chat is Wahrly Pro — turn on Pro in Settings'
  }
  return bumpUsage(params.userId, 'chat', {
    minGapMs: MIN_GAP_MS,
    softCap,
    hardCap: HARD_MAX_PER_DAY,
  })
}
