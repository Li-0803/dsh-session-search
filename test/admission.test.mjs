import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyJump } from '../test-support/navigation.mjs'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { apply } from '../lib/index.js'

function isolate(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'dss-admission-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const root = join(home, 'sessions')
  const dir = join(root, '--fixture', 'old')
  fs.mkdirSync(dir, { recursive: true })
  const event = { type: 'user/message', time: 1, data: {
    id: 'm1', source: { kind: 'user' }, content: 'old Needle message',
  } }
  fs.writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(JSON.stringify(event) + '\n'))
  let reads = 0
  for (const key of ['existsSync', 'readdirSync', 'readFileSync']) {
    const original = fs[key]
    t.mock.method(fs, key, (path, ...args) => {
      if (String(path).startsWith(root)) reads++
      return original(path, ...args)
    })
  }
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(home, { recursive: true, force: true })
  })
  return () => reads
}

test('required route rejects missing, malformed and revoked peers before session discovery', async t => {
  const reads = isolate(t)
  let route
  apply({ webServer: { register(r) { route = r } } })
  assert.equal(route.auth, 'required')
  for (const peer of [undefined, {}, { signal: AbortSignal.abort() }]) {
    let status
    await route.handler({}, { writeHead(code) { status = code }, end() {} }, peer)
    assert.equal(status, 401)
  }
  assert.equal(reads(), 0)
})

const modules = process.env.DSH_TEST_MODULES
test('DSH WebServer admission and app-boot compatibility', { skip: !modules }, async t => {
  const load = name => import(join(modules, '@deepseek-ai', name, 'lib/index.js'))
  const { Context, Service } = await load('cordis')
  const { WebServer } = await load('dsh-host-webserver')
  const boot = await load('dsh-app-boot')
  const { default: semver } = await import(join(modules, 'semver/index.js'))
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)))
  t.diagnostic('DSH ' + boot.getDshRuntimeVersion())
  for (const [v, allowed] of Object.entries({
    '0.2.2': false, '0.2.3-alpha.4': false, '0.2.3-rc.1': false, '0.2.3': true,
    '0.3.0-alpha.1': true, '0.3.0-rc.4': true, '0.3.0': true, '0.4.0-alpha.1': false, '0.4.0': false,
  })) {
    assert.equal(semver.satisfies(v, pkg.engines.dsh), allowed, v)
    assert.equal(boot.evaluatePluginCompatibility(pkg, {}, v) === undefined, allowed, v)
  }

  const reads = isolate(t)
  const ctx = new Context()
  const webServer = new WebServer(ctx, { host: '127.0.0.1', port: 0 })
  t.after(() => ctx.fiber.dispose())
  apply({ webServer })
  await webServer[Service.init]()
  const url = 'http://127.0.0.1:' + webServer.port + '/api/dsh-session-search'
  assert.equal((await fetch(url)).status, 503)
  // Synthetic identity provider, real host dispatch and admission.
  ctx.on('webserver/authorize', (request, policy) => {
    assert.equal(policy, 'required')
    if (request.headers.cookie !== 'fixture=yes') return { kind: 'deny', status: 401 }
    return { kind: 'allow', peer: { signal: new AbortController().signal } }
  })
  for (const suffix of ['', '?q=needle']) assert.equal((await fetch(url + suffix)).status, 401)
  assert.equal(reads(), 0)
  const response = await fetch(url + '?q=needle', { headers: { cookie: 'fixture=yes' } })
  assert.equal(response.status, 200)
  const { groups, query } = await response.json()
  assert.equal(groups[0].sessionId, 'old')
  assert.equal(groups[0].msgs[0].anchorKey, '13:input-messagem1')
  assert.ok(reads() > 0)
  await verifyJump(groups[0].sessionId, groups[0].msgs[0].anchorKey, query)
})

// Run the installed loader's preflight with isolated version metadata.
// Only the version changes; these are not historical DSH binaries.
test('profile preflight disables incompatible plugin rows', { skip: !modules }, async t => {
  const home = fs.mkdtempSync(join(tmpdir(), 'dss-profile-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.symlinkSync(modules, join(home, 'node_modules'), 'dir')
  const source = join(modules, '@deepseek-ai/dsh-app-boot/lib/index.js')
  const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url))
  const services = {
    profileContext: { dir: home },
    pluginPackages: { packageOf: () => ({ manifestPath }) },
  }
  for (const version of ['0.2.2', '0.2.3-alpha.4', '0.3.0-rc.4']) {
    const dir = join(home, version)
    fs.mkdirSync(join(dir, 'lib'), { recursive: true })
    fs.writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', version }))
    const file = join(dir, 'lib/index.js')
    fs.copyFileSync(source, file)
    const boot = await import(file)
    assert.equal(boot.getDshRuntimeVersion(), version)
    const [row] = boot.prepareProfileEntries({ get: key => services[key] },
      [{ name: 'dsh-session-search' }], import.meta.url)
    assert.equal(!!row.disabled, version !== '0.3.0-rc.4')
  }
})
