import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildAuthUrl, parseOAuthState } from './google/oauth.js'

describe('parseOAuthState', () => {
  it('accepts a freshly signed state', () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret-value'
    const url = buildAuthUrl('11111111-1111-1111-1111-111111111111', 'nonce', 'native')
    const state = new URL(url).searchParams.get('state')
    assert.ok(state)
    const parsed = parseOAuthState(state!)
    assert.ok(parsed)
    assert.equal(parsed!.userId, '11111111-1111-1111-1111-111111111111')
    assert.equal(parsed!.client, 'native')
  })

  it('rejects legacy unsigned base64 JSON state', () => {
    const legacy = Buffer.from(
      JSON.stringify({
        userId: 'victim-uuid',
        nonce: 'x',
        client: 'web',
      }),
      'utf8',
    ).toString('base64url')
    assert.equal(parseOAuthState(legacy), null)
  })

  it('rejects tampered signature', () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret-value'
    const url = buildAuthUrl('11111111-1111-1111-1111-111111111111', 'nonce', 'web')
    const state = new URL(url).searchParams.get('state')!
    const [body] = state.split('.')
    assert.equal(parseOAuthState(`${body}.AAAAAAAAAAAAAAAAAAAAAA`), null)
  })
})
