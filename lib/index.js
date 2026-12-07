/**
 * dsh-advanced-module-backup — host half: one authenticated route the Settings panel talks to.
 * All the work is in core.js (which the bin/ script and the self-extracting backup reuse).
 * @module dsh-advanced-module-backup
 */
import fs from 'node:fs'
import path from 'node:path'
import { collect, render, parseBackup, plan, restore, summarize, defaultHome, ownPluginDir } from './core.js'

export const name = 'dsh-advanced-module-backup'
export const inject = ['webServer']

const PATH = '/dsh-backup'
const HEADER = 'x-dsh-backup'
const LIMIT = 96 * 1024 * 1024

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => { size += c.length; if (size > LIMIT) { reject(new Error('too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function layout() {
  const home = process.env.DSH_HOME || defaultHome()
  const root = path.dirname(ownPluginDir())
  return { home, root, hasBase: fs.existsSync(path.join(root, 'dsh-base')) }
}

/** The route's actions, separated from HTTP so tests can call them. */
export async function handle(body) {
  const { home, root, hasBase } = layout()
  switch (body.action) {
    case 'info': {
      const profiles = fs.existsSync(path.join(home, 'profiles')) ? fs.readdirSync(path.join(home, 'profiles'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules').map((d) => d.name) : []
      return { home, root, hasBase, profiles }
    }
    case 'export': {
      const bundle = collect({ home, include: body.include, redact: body.redact !== false, localStorage: body.localStorage })
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0')
      const filename = `dsh-backup-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.mjs`
      return { filename, text: render(bundle), plugins: bundle.plugins, files: bundle.files.length, warnings: bundle.warnings }
    }
    case 'plan': {
      const bundle = parseBackup(String(body.text || ''))
      const pl = plan(bundle, { home, root, profileMap: body.profileMap })
      return {
        createdAt: bundle.createdAt, tool: bundle.tool, platform: bundle.platform, plugins: bundle.plugins, profiles: bundle.profiles,
        summary: summarize(pl), warnings: pl.warnings, profileMap: pl.profileMap, localProfiles: pl.localProfiles, profiles: bundle.profiles, localStorage: bundle.localStorage || {},
        changed: pl.actions.filter((a) => a.status === 'changed').slice(0, 60).map((a) => a.area + '/' + a.path),
      }
    }
    case 'restore': {
      const bundle = parseBackup(String(body.text || ''))
      const r = await restore(bundle, { home, root, install: body.install !== false, profileMap: body.profileMap })
      return { summary: r.summary, warnings: r.warnings, installs: r.installs.map((i) => ({ dir: i.dir, ok: i.ok, tail: i.ok ? '' : i.tail })) }
    }
    default:
      throw new Error('unknown action')
  }
}

export function apply(ctx) {
  // Default route auth is "required": the host's own login gate answers before this handler runs.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PATH,
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return send(res, 405, { error: 'method not allowed' }) }
        // A custom header cannot be sent cross-site without a preflight this route never grants.
        if (req.headers[HEADER] !== '1') return send(res, 403, { error: 'forbidden' })
        const body = JSON.parse((await readBody(req)) || '{}')
        return send(res, 200, await handle(body))
      } catch (error) {
        return send(res, 400, { error: String((error && error.message) || error) })
      }
    },
  }), 'dsh-backup: route')
}
