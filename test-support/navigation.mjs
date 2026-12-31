import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
export const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export function mount(services, dom = {}, globals = {}) {
  let plugin, overlay
  const errors = []
  const document = {
    getElementById: () => null,
    createElement: () => ({ style: {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: { load({ factory }) {
      plugin = factory(() => ({ createElement: (component, props) => ({ component, props }) }))
    } } },
    document: Object.assign(document, dom), NodeFilter: { SHOW_TEXT: 4 },
    ...globals,
    requestAnimationFrame: queueMicrotask,
    setTimeout: (fn, ms) => { if (ms < 5000) queueMicrotask(fn) },
    console: { error: (...args) => errors.push(args.join(' ')) },
  })
  const slots = {
    register(config, component) { if (config.name === 'shell.overlay') overlay = component },
    inject(_name, callback) { callback() },
  }
  const scope = { ...services, slots, effect: callback => callback(), get: key => services[key] }
  const ctx = {
    slots, locale: { register() {} }, effect: callback => callback(),
    inject(_names, callback) { callback(scope) },
  }
  plugin.apply(ctx)
  assert.ok(overlay, 'overlay must register')
  return { plugin, open: overlay({ t: key => key }).props.open, errors }
}

export async function verifyJump(id, anchorKey, keyword) {
  const key = '13:input-messagem1'
  const nodes = new Map([['recent', {}]])
  let opened, pages = 0, scrolled = false
  const marks = []
  const row = { style: {}, setAttribute() {}, scrollIntoView() { scrolled = true } }
  const scroller = {
    querySelector: selector => nodes.has(key) && selector.includes(key) ? row : null,
  }
  const session = {
    getSnapshot: () => ({ chat: { nodes, order: [...nodes.keys()] } }),
    loadOlder() { pages++; nodes.set(key, {}) },
  }
  const mounted = mount({
    uiWorkspace: { openSession(id) { opened = id } },
    sessions: { binding: id => id === opened ? { session } : null },
  }, {
    querySelector: selector => selector === '[data-conversation-scroll]' ? scroller : null,
    querySelectorAll: () => [],
    createTreeWalker: () => {
      const texts = [{ nodeValue: 'old Needle message', parentNode: { replaceChild() {} } }]
      return { nextNode: () => texts.pop() }
    },
    createElement: () => ({ style: {}, setAttribute() {} }),
    createTextNode: text => text,
    createDocumentFragment: () => ({ appendChild(n) { if (n.textContent) marks.push(n.textContent) } }),
  })
  mounted.open(id, { anchorKey, keyword })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([opened, pages, scrolled, marks], ['old', 1, true, ['Needle']])
}
