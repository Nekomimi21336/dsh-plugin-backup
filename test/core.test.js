import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collect, render, parseBackup, plan, restore, redactText } from '../lib/core.js'

const w = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t) }
const f = (p) => p.replace(/\\/g, '/')

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dshbk-'))
  const root = path.join(tmp, 'projects'), home = path.join(tmp, 'dsh')
  w(path.join(root, 'dsh-base', 'marker.txt'), 'x')
  w(path.join(root, 'plug-a', 'package.json'), JSON.stringify({ name: 'plug-a', devDependencies: { zod: 'link:../dsh-base/node_modules/zod' } }))
  w(path.join(root, 'plug-a', 'lib', 'index.js'), 'export const name = "a"\n')
  w(path.join(root, 'plug-a', 'node_modules', 'zod', 'big.js'), 'NO')
  w(path.join(root, 'plug-a', 'pnpm-lock.yaml'), 'lock')
  w(path.join(root, 'plug-a', 'logo.bin'), Buffer.from([0, 1, 2, 255, 254]))
  w(path.join(home, 'profiles', 'web', 'package.json'), JSON.stringify({
    name: 'p', dependencies: { 'plug-a': 'link:' + f(root) + '/plug-a', '@x/base': 'link:' + f(root) + '/dsh-base/packages/x', local: 'link:C:/elsewhere/z', dshmarket: '^1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'plug-a'] } },
  }))
  w(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), '- id: m\n  config:\n    apiKey: sk-abcdefghijklmnop1234\n    maxTokens: 4096\n    model: flash\n')
  w(path.join(home, 'settings.yaml.imported'), 'locale:\n  preference: en\n')
  w(path.join(home, '.credentials.yaml'), 'secret: nope-nope-nope')
  w(path.join(home, 'storages', 'dsh-advanced-module-cost', 'ledger.json'), '{"a":1}')
  w(path.join(home, 'sessions', 's1.jsonl'), 'line\n')
  return { tmp, root, home }
}

test('collect packs plugins and config, leaves out secrets and junk', () => {
  const { root, home } = fixture()
  const b = collect({ home })
  const paths = b.files.map((x) => x.area + '/' + x.path)
  assert.deepEqual(b.plugins, ['plug-a'])
  assert.ok(paths.includes('plugin:plug-a/lib/index.js'))
  assert.ok(!paths.some((p) => p.includes('node_modules') || p.includes('pnpm-lock') || p.includes('credentials')))
  assert.ok(!paths.some((p) => p.startsWith('sessions')))
  const pkg = JSON.parse(b.files.find((x) => x.area === 'profile:web' && x.path === 'package.json').data)
  assert.equal(pkg.dependencies['plug-a'], 'link:@ROOT@/plug-a')
  assert.equal(pkg.dependencies['@x/base'], 'link:@ROOT@/dsh-base/packages/x')
  assert.ok(!('local' in pkg.dependencies))
  assert.ok(b.warnings.some((x) => x.includes('elsewhere')))
  const patch = b.files.find((x) => x.path === 'cordis.patch.yml').data
  assert.ok(patch.includes('apiKey: __REDACTED__') && patch.includes('maxTokens: 4096'))
  assert.equal(b.files.find((x) => x.path === 'logo.bin').enc, 'base64')
  assert.ok(JSON.stringify(b).indexOf(root.replace(/\\/g, '/')) < 0, 'no machine path left in the bundle')
})

test('self-extracting file round-trips and restores onto another layout', async () => {
  const a = fixture(), b = fixture()
  fs.rmSync(path.join(b.root, 'plug-a'), { recursive: true }); fs.rmSync(path.join(b.home, 'profiles'), { recursive: true })
  w(path.join(b.home, 'profiles', 'web', 'package.json'), JSON.stringify({ name: 'new', dependencies: { keep: '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'keepbundle'] } } }))
  const text = render(collect({ home: a.home, include: { sessions: true }, localStorage: { 'dsh-advanced-module-x': '{"a":1}', 'other': 'z' } }))
  const bundle = parseBackup(text)
  assert.deepEqual(bundle.localStorage, { 'dsh-advanced-module-x': '{"a":1}' })
  const pl = plan(bundle, { home: b.home, root: b.root })
  assert.ok(pl.actions.some((x) => x.status === 'changed' && x.path === 'package.json'))
  const r = await restore(bundle, { home: b.home, root: b.root, install: false })
  assert.ok(r.summary.written >= 4)
  assert.equal(fs.readFileSync(path.join(b.root, 'plug-a', 'lib', 'index.js'), 'utf8'), 'export const name = "a"\n')
  assert.deepEqual([...fs.readFileSync(path.join(b.root, 'plug-a', 'logo.bin'))], [0, 1, 2, 255, 254])
  const pkg = JSON.parse(fs.readFileSync(path.join(b.home, 'profiles', 'web', 'package.json'), 'utf8'))
  assert.equal(pkg.dependencies['plug-a'], 'link:' + b.root.replace(/\\/g, '/') + '/plug-a')
  assert.equal(pkg.dependencies.keep, '1.0.0')
  assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'plug-a', 'keepbundle'])
  assert.ok(fs.existsSync(path.join(b.home, 'sessions', 's1.jsonl')))
  assert.ok(fs.readdirSync(path.join(b.home, 'profiles', 'web')).some((n) => n.startsWith('package.json.bak-')))
  const again = plan(bundle, { home: b.home, root: b.root })
  assert.ok(again.actions.every((x) => x.status === 'same' || x.status === 'skip'), 'second run changes nothing')
})

test('hostile paths are refused', () => {
  for (const bad of [{ area: 'plugin:x', path: '../evil.js' }, { area: 'plugin:dsh-base', path: 'a.js' }, { area: 'plugin:x', path: 'node_modules/a.js' }, { area: 'home', path: '.credentials.yaml' }, { area: 'plugin:../x', path: 'a.js' }, { area: 'plugin:x', path: 'C:/a.js' }]) {
    assert.throws(() => plan({ format: 1, files: [{ ...bad, enc: 'utf8', data: '' }] }, { home: os.tmpdir(), root: os.tmpdir() }), undefined, JSON.stringify(bad))
  }
})

test('redaction keeps ordinary settings', () => {
  assert.equal(redactText('maxTokens: 10\ntoken: abcdef123456\nname: "x"\n').text, 'maxTokens: 10\ntoken: __REDACTED__\nname: "x"\n')
})

test('profiles map onto the local one; no dsh-base means zod from npm', async () => {
  const a = fixture()
  const bundle = parseBackup(render(collect({ home: a.home })))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dshbk2-'))
  const home = path.join(tmp, 'dsh'), root = path.join(tmp, 'plugins')
  w(path.join(home, 'profiles', 'desktop', 'package.json'), JSON.stringify({ name: 'd', dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }))
  const pl = plan(bundle, { home, root })
  assert.equal(pl.profileMap.web, 'desktop')
  assert.ok(!fs.existsSync(path.join(home, 'profiles', 'web')))
  assert.ok(pl.actions.every((x) => !x.target.includes(path.join('profiles', 'web'))))
  const pj = JSON.parse(pl.actions.find((x) => x.area === 'plugin:plug-a' && x.path === 'package.json').buf.toString('utf8'))
  assert.equal(pj.devDependencies.zod, '^4.0.0')
  await restore(bundle, { home, root, install: false })
  assert.ok(JSON.parse(fs.readFileSync(path.join(home, 'profiles', 'desktop', 'package.json'), 'utf8')).dependencies['plug-a'].endsWith('/plugins/plug-a'))
  assert.ok(!fs.existsSync(path.join(home, 'profiles', 'web')) && !fs.existsSync(path.join(home, 'profiles', 'headless')))
})
