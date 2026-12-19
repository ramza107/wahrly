import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { allowUnverifiedClaim, storeVerifyConfigured } from './storeVerify.js'
import { assertOAuthStateSecret, oauthStateSecretConfigured } from './google/oauth.js'

describe('store verify gates', () => {
  it('does not treat missing keys as configured', () => {
    const prev = {
      issuer: process.env.APPLE_IAP_ISSUER_ID,
      key: process.env.APPLE_IAP_KEY_ID,
      pem: process.env.APPLE_IAP_PRIVATE_KEY,
      play: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
    }
    delete process.env.APPLE_IAP_ISSUER_ID
    delete process.env.APPLE_IAP_KEY_ID
    delete process.env.APPLE_IAP_PRIVATE_KEY
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
    assert.equal(storeVerifyConfigured('ios'), false)
    assert.equal(storeVerifyConfigured('android'), false)
    process.env.APPLE_IAP_ISSUER_ID = prev.issuer
    process.env.APPLE_IAP_KEY_ID = prev.key
    process.env.APPLE_IAP_PRIVATE_KEY = prev.pem
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = prev.play
  })

  it('never allows unverified claims in production', () => {
    const prevNode = process.env.NODE_ENV
    const prevAllow = process.env.ALLOW_UNVERIFIED_PRO_CLAIM
    process.env.NODE_ENV = 'production'
    process.env.ALLOW_UNVERIFIED_PRO_CLAIM = '1'
    assert.equal(allowUnverifiedClaim(), false)
    process.env.NODE_ENV = prevNode
    process.env.ALLOW_UNVERIFIED_PRO_CLAIM = prevAllow
  })
})

describe('oauth state secret', () => {
  it('refuses the known dev fallback in production', () => {
    const prevNode = process.env.NODE_ENV
    const prevOauth = process.env.OAUTH_STATE_SECRET
    const prevGoogle = process.env.GOOGLE_CLIENT_SECRET
    process.env.NODE_ENV = 'production'
    delete process.env.OAUTH_STATE_SECRET
    delete process.env.GOOGLE_CLIENT_SECRET
    assert.equal(oauthStateSecretConfigured(), false)
    assert.throws(() => assertOAuthStateSecret(), /required in production/)
    process.env.NODE_ENV = prevNode
    if (prevOauth) process.env.OAUTH_STATE_SECRET = prevOauth
    else delete process.env.OAUTH_STATE_SECRET
    if (prevGoogle) process.env.GOOGLE_CLIENT_SECRET = prevGoogle
    else delete process.env.GOOGLE_CLIENT_SECRET
  })
})
