/** Voice abuse guards for /api/ai/transcribe — keyed by authenticated userId only. */

import { bumpUsage } from './usage.js'

const MAX_AUDIO_BYTES = 2 * 1024 * 1024
const MIN_GAP_MS = 8_000
const MAX_PER_DAY = 200
const PRO_VOICE_PER_DAY = 200

export function voiceUploadLimits() {
  return { fileSize: MAX_AUDIO_BYTES }
}

export function assertVoicePayloadSize(bytes: number): void {
  if (bytes > MAX_AUDIO_BYTES) {
    throw new Error(`Audio too long — keep under ~60 seconds (max ${MAX_AUDIO_BYTES} bytes)`)
  }
  if (bytes < 200) {
    throw new Error('Empty recording — hold Mic a second longer')
  }
}

export function voiceDailyCap(isPro: boolean) {
  return isPro ? PRO_VOICE_PER_DAY : 0
}

/** Returns null if OK, otherwise an error message. */
export async function checkVoiceRateLimit(params: {
  userId: string
  isPro: boolean
}): Promise<string | null> {
  if (!params.isPro) {
    return 'Voice is Wahrly Pro — turn on Pro in Settings'
  }
  return bumpUsage(params.userId, 'voice', {
    minGapMs: MIN_GAP_MS,
    softCap: MAX_PER_DAY,
    hardCap: MAX_PER_DAY,
  })
}
