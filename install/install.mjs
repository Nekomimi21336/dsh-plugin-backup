#!/usr/bin/env node
// One-command installer: copies this plugin next to your DSH profile and registers it.
//   npx -y github:Nekomimi21336/dsh-plugin-backup
// Options: --profile <name> (default web)  --home <~/.dsh>  --dir <install folder>  --no-install
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NAME = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')).name
const args = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d }
const home = opt('home', process.env.DSH_HOME || path.join(os.homedir(), '.dsh'))
const dest = path.resolve(opt('dir', path.join(home, 'plugins', NAME)))
const profilesRoot = path.join(home, 'profiles')
const found = fs.existsSync(profilesRoot)
  ? fs.readdirSync(profilesRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules' && fs.existsSync(path.join(profilesRoot, d.name, 'package.json'))).map((d) => d.name)
  : []
let profile = opt('profile', null)
if (!profile) {
  if (found.length === 1) profile = found[0]
  else if (found.includes('web')) profile = 'web'
  else if (found.length > 1) { console.error(`プロファイルが複数あります: ${found.join(', ')}
--profile <名前> で選んでください（ブラウザ版は通常 web）。`); process.exit(1) }
}
if (!profile) {
  console.error(`DSH のプロファイルが見つかりません（探した場所: ${profilesRoot}）。
` +
    (fs.existsSync(home) ? `${home} はありますが profiles/ の中にプロファイルがありません。
` : `${home} がありません。DSH を入れたユーザーで実行しているか確認してください。
`) +
    'DSH を一度起動（例: dsh web）してプロファイルを作ってから再実行するか、--home <~/.dsh の場所> を指定してください。')
  process.exit(1)
}
const profileDir = path.join(profilesRoot, profile)
const pkgPath = path.join(profileDir, 'package.json')
console.log(`プロファイル: ${profile}`)
if (!fs.existsSync(pkgPath)) {
  console.error(`プロファイル "${profile}" がありません。使えるもの: ${found.join(', ') || '(なし)'}`)
  process.exit(1)
}

// 1. copy the plugin (never node_modules / tests / git data)
for (const f of ['lib', 'client', 'bin', 'cordis.patch.yml', 'package.json', 'README.md', 'LICENSE']) {
  const from = path.join(pkgRoot, f)
  if (fs.existsSync(from)) fs.cpSync(from, path.join(dest, f), { recursive: true })
}
console.log(`プラグインを配置: ${dest}`)

// 2. register it in the profile (a backup of package.json is kept)
const raw = fs.readFileSync(pkgPath, 'utf8')
const pkg = JSON.parse(raw)
pkg.dependencies = { ...pkg.dependencies, [NAME]: 'link:' + dest.split(path.sep).join('/') }
pkg.dsh = pkg.dsh || {}
pkg.dsh.profile = pkg.dsh.profile || {}
const bundles = pkg.dsh.profile.bundles || (pkg.dsh.profile.bundles = [])
if (!bundles.includes(NAME)) bundles.push(NAME)
if (JSON.stringify(pkg) !== JSON.stringify(JSON.parse(raw))) {
  fs.writeFileSync(pkgPath + '.bak-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14), raw)
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  console.log(`プロファイルに登録: ${pkgPath}`)
} else console.log('プロファイルには登録済みです')

// 3. link it
if (!args.includes('--no-install')) {
  // pnpm may not be installed on a fresh PC: fall back to corepack, then to a one-off npx pnpm.
  const tries = [
    { probe: ['pnpm', ['--version']], run: ['pnpm', ['install']] },
    { probe: ['corepack', ['pnpm', '--version']], run: ['corepack', ['pnpm', 'install']] },
    { probe: ['npx', ['--version']], run: ['npx', ['-y', 'pnpm', 'install']] },
  ]
  let ok = false
  for (const t of tries) {
    if (spawnSync(t.probe[0], t.probe[1], { shell: true, stdio: 'ignore' }).status !== 0) continue
    console.log(`> ${t.run[0]} ${t.run[1].join(' ')}`)
    if (spawnSync(t.run[0], t.run[1], { cwd: profileDir, stdio: 'inherit', shell: true }).status === 0) { ok = true; break }
  }
  if (!ok) { console.error('依存のインストールに失敗しました。プロファイルのフォルダで手動実行してください: ' + profileDir + '\n（pnpm が無ければ: npm i -g pnpm の後に pnpm install）'); process.exit(2) }
}
console.log('完了。DSH を再起動してください。')
