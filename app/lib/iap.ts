/**
 * Wahrly Pro IAP — StoreKit / Play Billing via expo-iap.
 * Product must exist in App Store Connect / Play Console before purchase works.
 * Until the next native EAS build ships with expo-iap linked, purchase falls back
 * gracefully (web / Expo Go / missing store product).
 */

import { Platform } from 'react-native'
import { apiUrl } from './api'
import { authHeaders } from './authHeaders'
import { useNovaStore } from './store'

/** Monthly Pro subscription SKU (create in App Store Connect + Play Console). */
export const PRO_MONTHLY_SKU = 'com.wahrly.assistant.pro.monthly'

async function serverProActive(): Promise<boolean> {
  const headers = await authHeaders()
  if (!headers.Authorization) return false
  try {
    const res = await fetch(`${apiUrl}/api/pro/status`, { headers })
    if (!res.ok) return false
    const json = (await res.json()) as { active?: boolean }
    return json.active === true
  } catch {
    return false
  }
}

async function claimProOnServer(
  transactionId: string,
  purchaseToken?: string | null,
): Promise<boolean> {
  const headers = await authHeaders()
  if (!headers.Authorization) return false
  try {
    const res = await fetch(`${apiUrl}/api/pro/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        product_id: PRO_MONTHLY_SKU,
        transaction_id: transactionId,
        purchase_token: purchaseToken || undefined,
        source: 'iap',
        platform: Platform.OS,
      }),
    })
    if (!res.ok) return false
    const json = (await res.json()) as { ok?: boolean; active?: boolean }
    if (json.ok !== true && json.active !== true) return false
    return serverProActive()
  } catch {
    return false
  }
}

async function unlockProIfServerAgrees(
  transactionId: string,
  purchaseToken?: string | null,
): Promise<boolean> {
  const claimed = await claimProOnServer(transactionId, purchaseToken)
  if (!claimed) {
    setProUnlocked(false)
    return false
  }
  setProUnlocked(true)
  return true
}

async function clearProOnServer(): Promise<void> {
  const headers = await authHeaders()
  if (!headers.Authorization) return
  await fetch(`${apiUrl}/api/pro/clear`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({}),
  }).catch(() => undefined)
}

function transactionIdFromPurchase(purchase: {
  transactionId?: string | null
  id?: string | null
  purchaseToken?: string | null
}): string {
  return String(purchase.transactionId || purchase.id || purchase.purchaseToken || '')
}

function purchaseTokenFromPurchase(purchase: { purchaseToken?: string | null }): string | null {
  return purchase.purchaseToken ? String(purchase.purchaseToken) : null
}

export type IapResult =
  | { ok: true; source: 'purchase' | 'restore' | 'active' }
  | { ok: false; reason: string }

let connecting: Promise<boolean> | null = null

async function loadIap() {
  if (Platform.OS === 'web') return null
  try {
    return await import('expo-iap')
  } catch {
    return null
  }
}

async function ensureConnected(): Promise<boolean> {
  const iap = await loadIap()
  if (!iap) return false
  if (!connecting) {
    connecting = iap
      .initConnection()
      .then(() => true)
      .catch(() => {
        connecting = null
        return false
      })
  }
  return connecting
}

export function setProUnlocked(unlocked: boolean) {
  useNovaStore.getState().updateSettings({ isPro: unlocked })
}

/**
 * Localized store price for the Pro monthly SKU (varies by region).
 * Falls back to null on web / when the product isn’t in the store yet.
 */
export async function fetchProDisplayPrice(): Promise<string | null> {
  const iap = await loadIap()
  if (!iap) return null
  const ready = await ensureConnected()
  if (!ready) return null
  try {
    const products = await iap.fetchProducts({
      skus: [PRO_MONTHLY_SKU],
      type: 'subs',
    })
    const p = products?.[0] as
      | {
          displayPrice?: string
          localizedPriceIOS?: string | null
          price?: number | string | null
        }
      | undefined
    if (!p) return null
    if (typeof p.displayPrice === 'string' && p.displayPrice.trim()) return p.displayPrice.trim()
    if (typeof p.localizedPriceIOS === 'string' && p.localizedPriceIOS.trim()) {
      return p.localizedPriceIOS.trim()
    }
    if (typeof p.price === 'string' && p.price.trim()) return p.price.trim()
    if (typeof p.price === 'number' && Number.isFinite(p.price)) {
      return `$${p.price.toFixed(2)}`
    }
  } catch {
    /* store catalog unavailable */
  }
  return null
}

/** True when native store IAP module is available (not web / Expo Go stub). */
export async function isIapAvailable(): Promise<boolean> {
  if (Platform.OS === 'web') return false
  return ensureConnected()
}

/**
 * Buy Pro monthly. Listens once for purchase success/error.
 * On web / unavailable store: returns a clear reason (UI can offer Settings).
 */
export async function purchasePro(): Promise<IapResult> {
  const iap = await loadIap()
  if (!iap) {
    return {
      ok: false,
      reason:
        Platform.OS === 'web'
          ? 'Purchases work in the iOS / Android app.'
          : 'In-app purchases need a store build (TestFlight / Play).',
    }
  }
  const ready = await ensureConnected()
  if (!ready) {
    return { ok: false, reason: 'Could not reach the App Store. Try again.' }
  }

  try {
    const products = await iap.fetchProducts({
      skus: [PRO_MONTHLY_SKU],
      type: 'subs',
    })
    if (!products?.length) {
      return {
        ok: false,
        reason: `Product ${PRO_MONTHLY_SKU} is not in the store yet. Add it in App Store Connect / Play Console.`,
      }
    }
  } catch {
    // Some stores throw on empty catalog — still attempt purchase sheet.
  }

  return new Promise<IapResult>((resolve) => {
    let settled = false
    const finish = (result: IapResult) => {
      if (settled) return
      settled = true
      try {
        unsubOk.remove()
      } catch {
        /* ignore */
      }
      try {
        unsubErr.remove()
      } catch {
        /* ignore */
      }
      resolve(result)
    }

    const unsubOk = iap.purchaseUpdatedListener(async (purchase) => {
      const tx = transactionIdFromPurchase(purchase as { transactionId?: string })
      if (
        (purchase as { productId?: string }).productId &&
        (purchase as { productId?: string }).productId !== PRO_MONTHLY_SKU
      ) {
        finish({ ok: false, reason: 'Unexpected product — Pro monthly only.' })
        return
      }
      try {
        await iap.finishTransaction({ purchase, isConsumable: false })
      } catch {
        /* still claim on server */
      }
      const unlocked = await unlockProIfServerAgrees(
        tx,
        purchaseTokenFromPurchase(purchase as { purchaseToken?: string }),
      )
      if (!unlocked) {
        finish({
          ok: false,
          reason: 'Purchase received, but the server could not verify Pro. Try Restore.',
        })
        return
      }
      finish({ ok: true, source: 'purchase' })
    })
    const unsubErr = iap.purchaseErrorListener((err) => {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: string }).message || 'Purchase cancelled')
          : 'Purchase cancelled'
      finish({ ok: false, reason: msg })
    })

    iap
      .requestPurchase({
        type: 'subs',
        request: {
          apple: { sku: PRO_MONTHLY_SKU },
          google: {
            skus: [PRO_MONTHLY_SKU],
            subscriptionOffers: [],
          },
        },
      })
      .catch((e: unknown) => {
        finish({
          ok: false,
          reason: e instanceof Error ? e.message : 'Purchase failed',
        })
      })

    // Safety timeout — user may dismiss sheet without an error event.
    setTimeout(() => {
      if (!settled && useNovaStore.getState().settings.isPro) {
        finish({ ok: true, source: 'purchase' })
      } else if (!settled) {
        finish({ ok: false, reason: 'Purchase timed out or was cancelled.' })
      }
    }, 120_000)
  })
}

/** Restore previous Pro subscription / non-consumable. */
export async function restorePro(): Promise<IapResult> {
  const iap = await loadIap()
  if (!iap) {
    return {
      ok: false,
      reason:
        Platform.OS === 'web'
          ? 'Restore works in the iOS / Android app.'
          : 'Restore needs a store build.',
    }
  }
  const ready = await ensureConnected()
  if (!ready) return { ok: false, reason: 'Could not reach the App Store.' }

  try {
    const active = await iap.getActiveSubscriptions([PRO_MONTHLY_SKU])
    if (active?.length) {
      const first = active[0] as { transactionId?: string; id?: string }
      const unlocked = await unlockProIfServerAgrees(
        transactionIdFromPurchase(first),
        purchaseTokenFromPurchase(first as { purchaseToken?: string }),
      )
      if (!unlocked) {
        return { ok: false, reason: 'Could not verify Pro with the server.' }
      }
      return { ok: true, source: 'active' }
    }
  } catch {
    /* fall through to available purchases */
  }

  try {
    const purchases = await iap.getAvailablePurchases()
    const hit = (purchases || []).find(
      (p) =>
        p.productId === PRO_MONTHLY_SKU ||
        (p as { productIds?: string[] }).productIds?.includes(PRO_MONTHLY_SKU),
    )
    if (hit) {
      try {
        await iap.finishTransaction({ purchase: hit, isConsumable: false })
      } catch {
        /* ignore */
      }
      const unlocked = await unlockProIfServerAgrees(
        transactionIdFromPurchase(hit as { transactionId?: string; purchaseToken?: string }),
        purchaseTokenFromPurchase(hit as { purchaseToken?: string }),
      )
      if (!unlocked) {
        return { ok: false, reason: 'Could not verify Pro with the server.' }
      }
      return { ok: true, source: 'restore' }
    }
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof Error ? e.message : 'Restore failed',
    }
  }

  return { ok: false, reason: 'No Pro purchase found for this Apple / Google account.' }
}

/** Sync entitlement on app launch (best-effort). */
export async function syncProEntitlement(): Promise<void> {
  if (Platform.OS === 'web') return
  try {
    const result = await restorePro()
    if (result.ok) {
      const active = await serverProActive()
      setProUnlocked(active)
      return
    }
    // Only revoke when the store explicitly says there is no purchase.
    // Keep local Pro on transient / offline failures.
    if (/No Pro purchase found/i.test(result.reason)) {
      setProUnlocked(false)
      await clearProOnServer()
    } else {
      const active = await serverProActive()
      if (!active) setProUnlocked(false)
    }
  } catch {
    /* ignore — offline; do not clear Pro */
  }
}
