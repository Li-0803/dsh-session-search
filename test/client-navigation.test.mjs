import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mount, metadata, verifyJump } from '../test-support/navigation.mjs'

test('client: bundle metadata declares the workspace UI dependency', () => {
  assert.ok(metadata.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-workspace'))
})

test('client: desktop navigation uses scope.uiWorkspace.openSession', () => {
  const calls = []
  const mounted = mount({ uiWorkspace: { openSession: id => calls.push(id) }, sessions: {} })
  assert.ok(mounted.plugin.inject.includes('uiWorkspace'))
  mounted.open('desktop-session')
  assert.deepEqual(calls, ['desktop-session'])
  assert.deepEqual(mounted.errors, [])
})

test('client: legacy sessions.open fallback remains available when services are provided', () => {
  const calls = []
  const mounted = mount({ sessions: { open: id => calls.push(id) } })
  mounted.open('legacy-session')
  assert.deepEqual(calls, ['legacy-session'])
  assert.deepEqual(mounted.errors, [])
})

test('client: unavailable navigation reports an error instead of silently succeeding', () => {
  const mounted = mount({ sessions: {} })
  mounted.open('missing-session')
  assert.ok(mounted.errors.some(message => message.includes('无法切换会话')))
})

test('old hit loads another page, scrolls to its anchor and marks the keyword', async () => {
  await verifyJump('old', '13:input-messagem1', 'needle')
})
