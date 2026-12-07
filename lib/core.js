/**
 * dsh-advanced-module-backup core: collect a DSH setup into one portable bundle, and restore it elsewhere.
 * Node built-ins only, so the very same file also runs standalone inside a self-extracting backup (.mjs).
 *
 * What goes in: every locally linked plugin (source, without node_modules), each profile's package.json /
 * cordis.patch.yml / cordis.yml / pnpm-workspace.yaml, ~/.dsh/settings.yaml*, plugin data (storages/dsh-advanced-module-*),
 * optionally the conversation history, and the browser-side settings the UI hands over.
 * What never goes in: .credentials.yaml, .anonymous-user-id, anything under node_modules/.git, lock files.
 * Secret-looking values in config files are replaced by __REDACTED__ unless asked otherwise.
 * @module dsh-advanced-module-backup/core
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

export const FORMAT = 1
export const REDACTED = '__REDACTED__'
const BEGIN = '/*DSH-BACKUP-' + 'BEGIN*/'
const END = '/*DSH-BACKUP-' + 'END*/'
const CUT = '// ==== DATA ' + '===='
const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store', '.cache'])
const PROFILE_FILES = ['package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-workspace.yaml']
const MAX_FILE = 5 * 1024 * 1024
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const LS_RE = /^dsh-advanced-module-[\w.-]+$/
const SECRET_KEY = '(?:[\\w.-]*(?:api[-_]?key|secret|password|passwd|access[-_]?token|auth[-_]?token|refresh[-_]?token|private[-_]?key|authorization)[\\w.-]*|token)'
const SECRET_LINE = new RegExp('^(\\s*["\']?' + SECRET_KEY + '["\']?\\s*:\\s*)(["\']?)([^\\s"\'#\\n][^"\'\\n#]{5,}?)\\2(\\s*(?:#.*)?,?)$', 'gim')

const fwd = (p) => String(p).replace(/\\/g, '/')
const exists = (p) => { try { fs.accessSync(p); return true } catch { return false } }
const isWin = process.platform === 'win32'
const same = (a, b) => (isWin ? fwd(a).toLowerCase() === fwd(b).toLowerCase() : fwd(a) === fwd(b))

export function defaultHome() { return process.env.DSH_HOME || path.join(os.homedir(), '.dsh') }

/** Where this module's own plugin folder is (…/dsh-advanced-module-backup). */
export function ownPluginDir() { return path.dirname(path.dirname(fileURLToPath(import.meta.url))) }

function rootOfLink(abs) {
  const m = /^(.*?)\/dsh-base(?:\/|$)/i.exec(fwd(abs))
  return m ? m[1] : null
}
function relUnder(root, abs) {
  const r = fwd(root).replace(/\/$/, ''), a = fwd(abs)
  const ok = isWin ? a.toLowerCase().startsWith(r.toLowerCase() + '/') : a.startsWith(r + '/')
  return ok ? a.slice(r.length + 1) : null
}

function isText(buf) {
  if (buf.includes(0)) return false
  return Buffer.from(buf.toString('utf8'), 'utf8').equals(buf)
}
function pack(area, rel, buf) {
  return isText(buf) ? { area, path: rel, enc: 'utf8', data: buf.toString('utf8') } : { area, path: rel, enc: 'base64', data: buf.toString('base64') }
}
function unpack(f) { return f.enc === 'base64' ? Buffer.from(f.data, 'base64') : Buffer.from(f.data, 'utf8') }

export function redactText(text) {
  let n = 0
  let out = text.replace(SECRET_LINE, (m, pre, q, val, post) => { if (val === REDACTED) return m; n++; return pre + q + REDACTED + q + post })
  out = out.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, () => { n++; return REDACTED })
  return { text: out, count: n }
}

function walk(dir, base = dir, out = [], warnings = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), base, out, warnings) } else if (e.isFile()) {
      if (/\.(log|tmp)$/.test(e.name) || e.name === 'pnpm-lock.yaml' || /\.bak/.test(e.name)) continue
      const full = path.join(dir, e.name)
      if (fs.statSync(full).size > MAX_FILE) { warnings.push(`大きすぎるので除外: ${fwd(path.relative(base, full))}`); continue }
      out.push(full)
    }
  }
  return out
}

/** Read the setup into a bundle object (plain JSON). */
export function collect(o = {}) {
  const home = o.home || defaultHome()
  const inc = { plugins: true, config: true, data: true, sessions: false, ...o.include }
  const redact = o.redact !== false
  const warnings = [], files = []
  const profilesDir = path.join(home, 'profiles')
  const all = exists(profilesDir) ? fs.readdirSync(profilesDir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules' && exists(path.join(profilesDir, d.name, 'package.json'))).map((d) => d.name) : []
  const names = o.profiles && o.profiles.length ? o.profiles.filter((n) => all.includes(n)) : all
  const pkgs = {}
  for (const n of names) pkgs[n] = JSON.parse(fs.readFileSync(path.join(profilesDir, n, 'package.json'), 'utf8'))

  // The layout root: the folder that holds dsh-base and the plugin folders next to it.
  let root = o.root || null
  for (const n of names) for (const spec of Object.values(pkgs[n].dependencies || {})) {
    if (root || typeof spec !== 'string' || !spec.startsWith('link:')) continue
    root = rootOfLink(path.resolve(path.join(profilesDir, n), spec.slice(5)))
  }
  if (!root) { root = path.dirname(ownPluginDir()); warnings.push('dsh-base のリンクが見つからないため、このプラグインの親フォルダを基準にしました') }

  const pluginDirs = new Map()
  for (const n of names) {
    const pkg = pkgs[n]
    for (const key of ['dependencies', 'devDependencies']) {
      for (const [dep, spec] of Object.entries(pkg[key] || {})) {
        if (typeof spec !== 'string' || !spec.startsWith('link:')) continue
        const abs = path.resolve(path.join(profilesDir, n), spec.slice(5))
        const rel = relUnder(root, abs)
        if (rel === null) { warnings.push(`${n}: ${dep} のリンク先はこの端末固有のパスです (${fwd(abs)})。移さないので手動で入れてください`); delete pkg[key][dep]; continue }
        pkg[key][dep] = 'link:@ROOT@/' + rel
        const top = rel.split('/')[0]
        if (top !== 'dsh-base' && inc.plugins && !pluginDirs.has(top)) pluginDirs.set(top, path.join(root, top))
      }
    }
  }

  if (inc.config) {
    for (const n of names) {
      files.push({ area: 'profile:' + n, path: 'package.json', enc: 'utf8', data: JSON.stringify(pkgs[n], null, 2) + '\n' })
      for (const f of PROFILE_FILES.slice(1)) {
        const p = path.join(profilesDir, n, f)
        if (!exists(p)) continue
        let text = fs.readFileSync(p, 'utf8')
        if (redact) { const r = redactText(text); text = r.text; if (r.count) warnings.push(`${n}/${f}: 機密らしき値 ${r.count} 件を ${REDACTED} に置き換えました`) }
        files.push({ area: 'profile:' + n, path: f, enc: 'utf8', data: text })
      }
    }
    if (exists(home)) for (const f of fs.readdirSync(home)) {
      if (!/^settings\.yaml[\w.]*$/.test(f) || !fs.statSync(path.join(home, f)).isFile()) continue
      let text = fs.readFileSync(path.join(home, f), 'utf8')
      if (redact) { const r = redactText(text); text = r.text; if (r.count) warnings.push(`${f}: 機密らしき値 ${r.count} 件を伏せました`) }
      files.push({ area: 'home', path: f, enc: 'utf8', data: text })
    }
  }
  for (const [name, dir] of pluginDirs) {
    if (!exists(dir)) { warnings.push(`プラグインのフォルダが見つかりません: ${name}`); continue }
    for (const full of walk(dir, dir, [], warnings)) files.push(pack('plugin:' + name, fwd(path.relative(dir, full)), fs.readFileSync(full)))
  }
  if (inc.data) {
    const st = path.join(home, 'storages')
    if (exists(st)) for (const d of fs.readdirSync(st, { withFileTypes: true })) {
      if (!d.isDirectory() || !d.name.startsWith('dsh-advanced-module-')) continue
      for (const full of walk(path.join(st, d.name), home, [], warnings)) files.push(pack('data', fwd(path.relative(home, full)), fs.readFileSync(full)))
    }
  }
  if (inc.sessions) {
    const add = (full) => files.push(pack('sessions', fwd(path.relative(home, full)), fs.readFileSync(full)))
    for (const d of ['sessions', path.join('storages', 'session_projcache')]) if (exists(path.join(home, d))) for (const full of walk(path.join(home, d), home, [], warnings)) add(full)
    if (exists(path.join(home, 'storages', 'workspace.json'))) add(path.join(home, 'storages', 'workspace.json'))
    warnings.push('会話履歴は添付ファイルを含みません。ワークスペースのパスが別端末と違うと、履歴が空のフォルダを指します')
  }
  const ls = {}
  for (const [k, v] of Object.entries(o.localStorage || {})) if (LS_RE.test(k) && typeof v === 'string') ls[k] = v
  let version = '0'
  try { version = JSON.parse(fs.readFileSync(path.join(ownPluginDir(), 'package.json'), 'utf8')).version } catch { /* standalone */ }
  return {
    format: FORMAT,
    tool: 'dsh-advanced-module-backup@' + version,
    createdAt: new Date().toISOString(),
    platform: process.platform,
    profiles: names,
    plugins: [...pluginDirs.keys()].sort(),
    localStorage: ls,
    warnings,
    excluded: ['.credentials.yaml', '.anonymous-user-id', 'node_modules', 'pnpm-lock.yaml'],
    files,
  }
}

/** Source of this very file (without an appended data block), so a backup can carry its own restorer. */
function ownSource() {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  const i = src.indexOf('\n' + CUT)
  return i < 0 ? src : src.slice(0, i)
}

/** Self-extracting file: `node dsh-backup-….mjs restore`. */
export function render(bundle) {
  const json = JSON.stringify(bundle).split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029')
  return ownSource() + '\n' + CUT + '\nconst DATA = ' + BEGIN + json + END + ';\n' +
    'if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runCli(process.argv.slice(2), DATA)\n'
}

/** Accepts the self-extracting .mjs or a plain .json. */
export function parseBackup(text) {
  let json = text
  const a = text.indexOf(BEGIN), b = text.lastIndexOf(END)
  if (a >= 0 && b > a) json = text.slice(a + BEGIN.length, b)
  const bundle = JSON.parse(json)
  if (!bundle || bundle.format !== FORMAT || !Array.isArray(bundle.files)) throw new Error('DSH のバックアップではありません（形式が違います）')
  return bundle
}

function checkFile(f) {
  const parts = String(f.path).split('/')
  if (!f.path || f.path.startsWith('/') || /[\\:\0]/.test(f.path) || parts.some((s) => !s || s === '.' || s === '..')) throw new Error('不正なパス: ' + f.path)
  if (f.enc !== 'utf8' && f.enc !== 'base64') throw new Error('不正な形式: ' + f.path)
  const [kind, name] = String(f.area).split(':')
  if (kind === 'plugin') { if (!NAME_RE.test(name || '') || name === 'dsh-base' || parts.includes('node_modules') || parts.includes('.git')) throw new Error('不正なプラグイン: ' + f.area + '/' + f.path); return }
  if (kind === 'profile') { if (!NAME_RE.test(name || '') || !PROFILE_FILES.includes(f.path)) throw new Error('不正なプロファイルファイル: ' + f.path); return }
  if (f.area === 'home' && /^settings\.yaml[\w.]*$/.test(f.path)) return
  if (f.area === 'data' && /^storages\/dsh-advanced-module-[\w.-]+\//.test(f.path)) return
  if (f.area === 'sessions' && /^(sessions\/|storages\/workspace\.json$|storages\/session_projcache\/)/.test(f.path)) return
  throw new Error('不明な区分: ' + f.area + ' ' + f.path)
}

export function localProfiles(home) {
  const dir = path.join(home, 'profiles')
  return exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules' && exists(path.join(dir, d.name, 'package.json'))).map((d) => d.name) : []
}

/** Which local profile each backed-up profile restores into (null = leave it out). */
export function defaultProfileMap(bundle, home) {
  const local = localProfiles(home)
  const lone = local.length === 1 ? local[0] : null
  const names = bundle.profiles || []
  const map = {}
  for (const n of names) map[n] = local.includes(n) ? n : ((names.length === 1 || n === 'web') && lone ? lone : null)
  return map
}

function targetOf(f, root, home, map) {
  const [kind, name] = f.area.split(':')
  if (kind === 'plugin') return path.join(root, name, ...f.path.split('/'))
  if (kind === 'profile') return map[name] ? path.join(home, 'profiles', map[name], f.path) : null
  return path.join(home, ...f.path.split('/'))
}

function mergePackage(existingText, incomingText, root, haveBase, dropped, unusable) {
  const inc = JSON.parse(incomingText.replace(/@ROOT@/g, fwd(root)))
  if (!haveBase) {
    // Packages that live inside dsh-base cannot be linked here; the app may ship them itself.
    const gone = [...unusable]
    for (const u of unusable) delete (inc.dependencies || {})[u]
    for (const [dep, spec] of Object.entries(inc.dependencies || {})) if (typeof spec === 'string' && spec.startsWith('link:') && fwd(spec).includes('/dsh-base/')) { delete inc.dependencies[dep]; gone.push(dep) }
    const pr = inc.dsh && inc.dsh.profile
    if (pr && pr.bundles) pr.bundles = pr.bundles.filter((b) => !gone.includes(b))
    for (const g of gone) dropped.add(g)
  }
  if (!existingText) return JSON.stringify(inc, null, 2) + '\n'
  let cur
  try { cur = JSON.parse(existingText) } catch { return JSON.stringify(inc, null, 2) + '\n' }
  const out = { ...cur, ...inc, dependencies: { ...cur.dependencies, ...inc.dependencies } }
  if (cur.devDependencies || inc.devDependencies) out.devDependencies = { ...cur.devDependencies, ...inc.devDependencies }
  const dsh = { ...(cur.dsh || {}), ...(inc.dsh || {}) }
  const pa = (inc.dsh && inc.dsh.profile) || {}, pb = (cur.dsh && cur.dsh.profile) || {}
  const bundles = [...(pa.bundles || [])]
  for (const b of pb.bundles || []) if (!bundles.includes(b)) bundles.push(b)
  dsh.profile = { ...pb, ...pa, bundles }
  out.dsh = dsh
  return JSON.stringify(out, null, 2) + '\n'
}

/** Work out what restoring would do. status: new | same | changed | skip. Nothing is written. */
export function plan(bundle, o = {}) {
  const home = o.home || defaultHome()
  const root = o.root || path.dirname(ownPluginDir())
  const warnings = [...(bundle.warnings || []).map((w) => '[バックアップ時] ' + w)]
  const actions = []
  const haveBase = exists(path.join(root, 'dsh-base'))
  const profileMap = { ...defaultProfileMap(bundle, home), ...(o.profileMap || {}) }
  for (const k of Object.keys(profileMap)) if (profileMap[k] && !NAME_RE.test(profileMap[k])) throw new Error('不正なプロファイル名: ' + profileMap[k])
  const dropped = new Set()
  // Plugins whose patch switches on packages that live inside dsh-base cannot work without it.
  const unusable = new Set(haveBase ? [] : bundle.files.filter((f) => f.area.startsWith('plugin:') && f.path === 'cordis.patch.yml' && /@deepseek-ai\/dsh-(browser-use|experimental|subagent)/.test(f.data || '')).map((f) => f.area.split(':')[1]))
  for (const f of bundle.files) {
    checkFile(f)
    const target = targetOf(f, root, home, profileMap)
    if (!target) continue
    const [kind] = f.area.split(':')
    if (kind === 'plugin' && unusable.has(f.area.split(':')[1])) continue
    const has = exists(target)
    let buf = unpack(f)
    if (kind === 'profile' && f.path === 'package.json') buf = Buffer.from(mergePackage(has ? fs.readFileSync(target, 'utf8') : '', buf.toString('utf8'), root, haveBase, dropped, unusable), 'utf8')
    else if (kind === 'plugin' && f.path === 'package.json' && !haveBase) {
      // No dsh-base on this machine: zod comes from npm, workspace-only links cannot be resolved.
      const pj = JSON.parse(buf.toString('utf8'))
      for (const key of ['dependencies', 'devDependencies']) for (const [dep, spec] of Object.entries(pj[key] || {})) {
        if (typeof spec !== 'string' || !spec.startsWith('link:../dsh-base')) continue
        if (dep === 'zod') pj[key][dep] = '^4.0.0'
        else { delete pj[key][dep]; dropped.add(pj.name + ' → ' + dep) }
      }
      buf = Buffer.from(JSON.stringify(pj, null, 2) + String.fromCharCode(10), 'utf8')
    }
    let status = 'new'
    if (has) status = fs.readFileSync(target).equals(buf) ? 'same' : 'changed'
    if (has && status === 'changed' && (f.area === 'sessions' || (kind === 'profile' && (f.path === 'cordis.yml' || f.path === 'pnpm-workspace.yaml')))) status = 'skip'
    if (f.enc === 'utf8' && f.data.includes(REDACTED) && kind !== 'plugin') warnings.push(`${f.area}/${f.path} に ${REDACTED} があります。APIキー等は復元後に入れ直してください`)
    if (kind === 'plugin' && /(?:^|[\s"'])[A-Za-z]:[\\/]/.test(f.enc === 'utf8' ? f.data : '') && /\.ya?ml$/.test(f.path)) warnings.push(`${f.area}/${f.path} に Windows の絶対パスがあります。この端末で正しいか確認してください`)
    actions.push({ area: f.area, path: f.path, target, status, buf })
  }
  if (!haveBase && bundle.files.some((f) => f.area.startsWith('plugin:') && f.data && f.data.includes('../dsh-base'))) warnings.push('dsh-base が無いので、zod は npm から入れます')
  if (unusable.size) warnings.push('dsh-base の機能に頼るため入れていないプラグイン: ' + [...unusable].join(', '))
  if (dropped.size) warnings.push('dsh-base 内の部品に依存していて、この端末では入れていないもの（アプリ側に同梱されていれば、プラグイン画面から有効にしてください）: ' + [...dropped].join(', '))
  const left = Object.entries(profileMap).filter(([, v]) => !v).map(([k]) => k)
  if (left.length) warnings.push('復元しないプロファイル: ' + left.join(', '))
  return { home, root, actions, warnings, profileMap, localProfiles: localProfiles(home) }
}

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)

function decode(chunks) {
  const buf = Buffer.concat(chunks)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { /* not utf-8 */ }
  try { return new TextDecoder(isWin ? 'shift_jis' : 'utf-8').decode(buf) } catch { return buf.toString('utf8') }
}

/** pnpm if present, else corepack pnpm, else a one-off npx pnpm. */
export function detectPnpm() {
  for (const [cmd, pre] of [['pnpm', []], ['corepack', ['pnpm']], ['npx', ['-y', 'pnpm']]]) {
    const probe = cmd === 'npx' ? ['--version'] : [...pre, '--version']
    if (spawnSync(cmd, probe, { shell: true, stdio: 'ignore' }).status === 0) return [cmd, pre]
  }
  return null
}

function run(cmd, args, cwd, log) {
  return new Promise((resolve) => {
    const chunks = []
    const p = spawn(cmd, args, { cwd, shell: true, env: { ...process.env, CI: '' } })
    const t = setTimeout(() => { try { p.kill() } catch { /* gone */ } }, 5 * 60 * 1000)
    const on = (d) => { chunks.push(d); if (log) log(decode([d])) }
    p.stdout.on('data', on); p.stderr.on('data', on)
    const tail = () => decode(chunks).slice(-800)
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, code: -1, tail: String(e.message) }) })
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, tail: tail() }) })
  })
}

/** Write the plan. Differing existing files are kept next to the new one as `.bak-<time>`. */
export async function restore(bundle, o = {}) {
  const pl = plan(bundle, o)
  const ts = stamp()
  let written = 0, backups = 0, skipped = 0, unchanged = 0
  for (const a of pl.actions) {
    if (a.status === 'same') { unchanged++; continue }
    if (a.status === 'skip') { skipped++; continue }
    fs.mkdirSync(path.dirname(a.target), { recursive: true })
    if (a.status === 'changed') { fs.copyFileSync(a.target, a.target + '.bak-' + ts); backups++ }
    fs.writeFileSync(a.target, a.buf)
    written++
  }
  const installs = []
  if (o.install) {
    const pn = detectPnpm()
    const install = async (d, extra) => installs.push({ dir: d, ...(pn ? await run(pn[0], [...pn[1], 'install', ...extra, '--no-frozen-lockfile'], d, o.log) : { ok: false, code: -1, tail: 'pnpm が見つかりません。Node.js を入れて「npm i -g pnpm」を実行し、このフォルダで pnpm install してください' }) })
    const dirs = new Set()
    for (const a of pl.actions) {
      const [kind, name] = a.area.split(':')
      if (kind === 'plugin' && a.path === 'package.json') {
        const pkg = JSON.parse(a.buf.toString('utf8'))
        if (Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) dirs.add(path.join(pl.root, name))
      }
    }
    for (const d of dirs) await install(d, ['--ignore-workspace'])
    for (const n of new Set(Object.values(pl.profileMap).filter(Boolean))) {
      const d = path.join(pl.home, 'profiles', n)
      if (exists(path.join(d, 'package.json'))) await install(d, [])
    }
  }
  return { ...pl, actions: undefined, summary: { written, backups, skipped, unchanged, total: pl.actions.length }, installs }
}

export function summarize(pl) {
  const by = {}
  for (const a of pl.actions) (by[a.area] ||= { new: 0, same: 0, changed: 0, skip: 0 })[a.status]++
  return by
}

// ---------------------------------------------------------------------------------------------- CLI

function parseArgs(argv) {
  const o = { _: [], profile: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root') o.root = argv[++i]
    else if (a === '--home') o.home = argv[++i]
    else if (a === '--profile') o.profile.push(argv[++i])
    else if (a.startsWith('--no-')) o[a.slice(5)] = false
    else if (a.startsWith('--')) o[a.slice(2)] = true
    else o._.push(a)
  }
  return o
}

const HELP = `dsh-backup — DeepSeek Harness の設定とプラグインを1ファイルにまとめる / 別端末に戻す

  export [出力ファイル]   .mjs（単体で復元できる）か .json に書き出す。省略時は dsh-backup-日時.mjs
      --home <dir>        ~/.dsh の場所   --profile <名前>  対象プロファイル（複数可、省略で全部）
      --sessions          会話履歴も含める   --no-data   プラグインのデータを含めない
      --no-redact         APIキーらしき値も伏せずに入れる（非推奨）
  restore [ファイル]      復元する（.mjs の中から実行すればファイル指定は不要）
      --root <dir>        dsh-base とプラグインを置くフォルダ（既定: カレント、dsh-base があればその親）
      --home <dir>        ~/.dsh の場所   --dry-run  書き込まず内容だけ表示   --yes  確認なし
      --no-install        pnpm install を実行しない
  inspect [ファイル]      中身を表示する`

export async function runCli(argv, embedded) {
  const o = parseArgs(argv)
  let cmd = o._.shift() || (embedded ? 'restore' : 'help')
  if (cmd === 'help' || o.help) { console.log(HELP); return 0 }
  const say = (s) => console.log(s)
  if (cmd === 'export') {
    const bundle = collect({ home: o.home, profiles: o.profile, redact: o.redact !== false, include: { data: o.data !== false, sessions: !!o.sessions } })
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0')
    const out = o._[0] || `dsh-backup-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.mjs`
    fs.writeFileSync(out, out.endsWith('.json') ? JSON.stringify(bundle) : render(bundle))
    say(`書き出しました: ${path.resolve(out)}`)
    say(`  プラグイン ${bundle.plugins.length} 件 / ファイル ${bundle.files.length} 件 / プロファイル ${bundle.profiles.join(', ') || '-'}`)
    for (const w of bundle.warnings) say('  ! ' + w)
    return 0
  }
  if (cmd === 'restore' || cmd === 'inspect') {
    let bundle = embedded
    if (!bundle) { const f = o._[0]; if (!f) { console.error('ファイルを指定してください'); return 1 } bundle = parseBackup(fs.readFileSync(f, 'utf8')) }
    let root = o.root
    if (!root) { const cwd = process.cwd(); root = exists(path.join(cwd, 'dsh-base')) ? cwd : exists(path.join(path.dirname(cwd), 'dsh-base')) ? path.dirname(cwd) : cwd }
    const pl = plan(bundle, { home: o.home, root })
    say(`作成: ${bundle.createdAt} (${bundle.tool}, ${bundle.platform})`)
    say(`プラグイン: ${bundle.plugins.join(', ') || '-'}`)
    say(`復元先: プラグイン ${fwd(pl.root)}/  設定 ${fwd(pl.home)}/`)
    for (const [area, c] of Object.entries(summarize(pl))) say(`  ${area.padEnd(34)} 新規 ${c.new}  変更 ${c.changed}  同じ ${c.same}  スキップ ${c.skip}`)
    for (const w of pl.warnings) say('  ! ' + w)
    if (cmd === 'inspect' || o['dry-run']) return 0
    if (!o.yes) {
      const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout })
      const ans = (await rl.question('この内容で復元しますか？ (y/N) ')).trim().toLowerCase(); rl.close()
      if (ans !== 'y' && ans !== 'yes') { say('中止しました'); return 1 }
    }
    const r = await restore(bundle, { home: o.home, root, install: o.install !== false, log: (s) => process.stdout.write(s) })
    say(`\n書き込み ${r.summary.written} 件 / 退避(.bak) ${r.summary.backups} 件 / スキップ ${r.summary.skipped} 件`)
    for (const i of r.installs) say(`  pnpm install ${i.ok ? 'OK ' : 'NG '} ${fwd(i.dir)}${i.ok ? '' : '\n' + i.tail}`)
    if (Object.keys(bundle.localStorage || {}).length) say('ブラウザ側の設定はアプリ内の「バックアップ」画面から読み込むと反映されます')
    say('DSH を再起動してください')
    return r.installs.some((i) => !i.ok) ? 2 : 0
  }
  console.error(HELP); return 1
}
