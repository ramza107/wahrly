import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PRO_MONTHLY_SKU, upsertProEntitlement, userHasActivePro, clearProEntitlement } from './entitlements.js'

describe('pro entitlements (memory path)', () => {
  const userId = '22222222-2222-2222-2222-222222222222'

  it('rejects wrong product id', async () => {
    await assert.rejects(
      () =>
        upsertProEntitlement({
          userId,
          productId: 'com.other.sku',
          active: true,
          source: 'test',
          transactionId: 'tx-1',
        }),
      /Invalid productId/,
    )
  })

  it('activates and clears Pro', async () => {
    await upsertProEntitlement({
      userId,
      productId: PRO_MONTHLY_SKU,
      active: true,
      source: 'test',
      transactionId: 'tx-2',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    })
    assert.equal(await userHasActivePro(userId), true)
    await clearProEntitlement(userId)
    assert.equal(await userHasActivePro(userId), false)
  })
})
