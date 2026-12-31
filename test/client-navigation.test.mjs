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

const target = { anchorKey: '14:assistant-step1368:1', seq: 13204 }
const settled = () => new Promise(resolve => setImmediate(resolve))

function scene(session, globals) {
  const scrolls = []
  const rows = new Map()
  const row = id => ({ style: {}, setAttribute() {}, scrollIntoView() { scrolls.push(id) } })
  const container = id => ({
    querySelector: selector => selector.includes(target.anchorKey) ? rows.get(id) : null,
  })
  rows.set('other', row('other'))
  const mounted = mount({
    sessions: { binding: () => ({ session }) },
    uiWorkspace: { openSession() {} },
  }, {
    querySelector(selector) {
      if (selector === '[data-conversation-scroll]') return container('other')
      const id = selector.match(/^\[data-conversation-session="(.+)"\]$/)?.[1]
      if (id) return { querySelector: () => container(id) }
      return null
    },
    querySelectorAll: () => [],
  }, globals)
  return { ...mounted, scrolls, render: id => rows.set(id, row(id)) }
}

test('rc.4: wait for active paging, load by log sequence and observe delayed DOM', async () => {
  let first = 18000, busy = true, disconnected = false
  const calls = []
  const session = {
    getSnapshot: () => ({ openState: 'open', loadingOlder: busy, hasMore: true }),
    eventSource: { getSnapshot: () => ({ entries: [{ event: { seq: first } }] }) },
    loadThrough(seq) { calls.push([seq, busy]); first = seq - 1 },
    loadOlder() { calls.push('unexpected') },
  }
  const ui = scene(session, {
    MutationObserver: class {
      constructor(callback) { this.callback = callback }
      observe() { ui.render('old'); this.callback() }
      disconnect() { disconnected = true }
    },
    clearTimeout() {},
  })
  ui.open('old', target)
  busy = false
  await settled()
  assert.deepEqual(calls, [[13204, false]])
  assert.deepEqual(ui.scrolls, ['old'])
  assert.equal(disconnected, true)
  assert.deepEqual(ui.errors, [])
})

test('new navigation wins when two sessions share the same turn and step', async () => {
  let release
  const ui = scene({ loadThrough: () => new Promise(resolve => { release = resolve }) })
  ui.open('old', target)
  ui.open('other', target)
  ui.render('old')
  release()
  await settled()
  assert.deepEqual(ui.scrolls, ['other'])
})

test('no more history: do not scroll to another session or a keyword substitute', async () => {
  let calls = 0
  const ui = scene({ getSnapshot: () => ({ hasMore: false }), loadOlder() { calls++ } })
  ui.open('old', { ...target, keyword: 'needle' })
  await settled()
  assert.equal(calls, 0)
  assert.deepEqual(ui.scrolls, [])
  assert.ok(ui.errors.some(s => s.includes('未定位')))
})

test('long history: assistant turn and log sequence are distinct', async () => {
  const { parseHistory } = await import('../lib/index.js')
  const log = Array.from({ length: 1890 }, (_, i) => JSON.stringify({
    type: 'assistant/message', seq: 13204 + (i - 1367) * 9, time: i + 1,
    data: { turn: i + 1, step: 1, message: { content: i === 1367 ? 'needle' : 'other' } },
  })).join('\n')
  const hit = parseHistory(log).msgs.find(m => m.text === 'needle')
  assert.equal(hit.anchorKey, target.anchorKey)
  const requests = []
  const ui = scene({
    getSnapshot: () => ({ openState: 'open', hasMore: true }),
    loadThrough(seq) {
      requests.push(seq)
      if (seq === target.seq) ui.render('old')
    },
  })
  ui.open('old', hit)
  await settled()
  ui.open('old', hit)
  await settled()
  assert.deepEqual(requests, [13204])
  assert.deepEqual(ui.scrolls, ['old', 'old'])
})

test('archived hits never replace the active view, even if archived after search', () => {
  const calls = []
  const archivedSessionIds = ['old']
  const { open } = mount({
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds }) } },
    uiWorkspace: { openSession: id => calls.push(id) },
    sessions: {},
  })
  open('old', { anchorKey: '14:assistant-step2:8', seq: 238 })
  archivedSessionIds.push('new')
  open('new')
  assert.deepEqual(calls, [])
  archivedSessionIds.length = 0
  open('old')
  assert.deepEqual(calls, ['old'])
})
