// Wakes a reader when an ask addressed to the recipient arrives. No AI runs here.
//
// The agmsg stores are read only when their files change. A new ask leads to one batch:
//   1. save the batch  2. write the list to the board  3. save "posting"  4. post one comment  5. advance the cursors
// The cursors move only after the comment is known to exist, so a stop at any point repeats the batch instead of losing it.
// A repeat looks for the batch's marker on the pull request first, so it does not post twice.
// One gap remains: a comment GitHub accepted but does not list yet when the repeat looks is posted again.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { callOf, pcCalls } from './agmsg-monitor/check.mts'

type Cursors = Record<string, number>
type Batch = {id: string, to: Cursors, count: number, posting: boolean}
export type State = {cursors: Cursors, batch: Batch | null, lastWake: number}
export type Board = {
  list: () => Promise<{at: string}>
  publish: (list: {at: string}) => Promise<void>
  hasComment: (marker: string) => Promise<boolean>
  comment: (body: string) => Promise<void>
}

export const settleMs = 60_000 // asks sent close together become one comment
export const spacingMs = 10 * 60_000 // at most 6 comments an hour
const retryMs = [60_000, 5 * 60_000, 15 * 60_000]

function stores(root: string): string[] {
  const teams = join(root, 'teams')
  const names = existsSync(teams) ? readdirSync(teams).sort().map(team => `teams/${team}/messages.db`) : []
  return ['messages.db', ...names].filter(name => existsSync(join(root, name)))
}

// Reads what was added after the cursors. A store that shrank was replaced, so its cursor restarts at the new end.
export function scan(root: string, recipient: string, cursors: Cursors) {
  const to: Cursors = {}
  const ids: string[] = []
  for (const name of stores(root)) {
    const db = new DatabaseSync(join(root, name), {readOnly: true})
    try {
      db.exec('PRAGMA busy_timeout = 2000')
      const end = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get()!.seq)
      to[name] = end
      const from = cursors[name] ?? 0
      if (from >= end) continue
      const rows = db.prepare(`SELECT id, team, from_agent, at, body FROM events
        WHERE type = 'message_sent' AND to_agent = ? AND seq > ? AND seq <= ? ORDER BY seq`).all(recipient, from, end)
      for (const row of rows) if (row.from_agent !== recipient &&
        callOf(String(row.team), String(row.from_agent), String(row.at), row.body, '')) ids.push(String(row.id))
    } finally { db.close() }
  }
  return {to, ids}
}

export function loadState(path: string): State | null {
  if (!existsSync(path)) return null
  const state = JSON.parse(readFileSync(path, 'utf8'))
  if (!state || typeof state.cursors !== 'object' || typeof state.lastWake !== 'number') throw new Error('Unreadable state')
  return state
}

export function saveState(path: string, state: State) {
  mkdirSync(dirname(path), {recursive: true})
  writeFileSync(path + '.tmp', JSON.stringify(state), {flush: true})
  renameSync(path + '.tmp', path)
}

// The first run starts at the current end: asks that were already there do not wake anyone.
export function start(root: string, recipient: string, statePath: string): State {
  const known = loadState(statePath)
  if (known) return known
  const state = {cursors: scan(root, recipient, {}).to, batch: null, lastWake: 0}
  saveState(statePath, state)
  return state
}

// True when something waits to be sent. Changes without an ask only move the cursors, in memory.
export function pending(root: string, recipient: string, state: State): boolean {
  if (state.batch) return true
  const {to, ids} = scan(root, recipient, state.cursors)
  if (ids.length) return true
  state.cursors = to
  return false
}

// Sends one batch, or finishes the one a previous run left. Throws when a step failed; the batch then stays.
export async function wake(root: string, recipient: string, statePath: string, state: State, board: Board, text: string, now = Date.now): Promise<Batch | null> {
  if (!state.batch) {
    const {to, ids} = scan(root, recipient, state.cursors)
    if (!ids.length) return null
    const id = createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0, 16)
    state.batch = {id, to, count: ids.length, posting: false}
    saveState(statePath, state)
  }
  const batch = state.batch
  const marker = `<!-- agmsg-wake:${batch.id} -->`
  if (!batch.posting || !await board.hasComment(marker)) {
    await board.publish(await board.list())
    batch.posting = true
    saveState(statePath, state)
    await board.comment(`${text.replaceAll('{count}', String(batch.count))}\n\n${marker}`)
  }
  state.cursors = batch.to
  state.batch = null
  state.lastWake = now()
  saveState(statePath, state)
  return batch
}

function gh(args: string[], input?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', ['api', ...args, ...(input === undefined ? [] : ['--input', '-'])],
      {encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 32 << 20},
      // The command line and the response can hold private names, so only the exit code leaves.
      (error, stdout) => error ? reject(new Error(`gh failed (${error.code ?? 'timeout'})`)) : resolve(stdout))
    child.stdin!.on('error', () => {})
    child.stdin!.end(input === undefined ? undefined : JSON.stringify(input))
  })
}

// Replaces orange_calls and keeps the other fields. Returns null when only the time would change.
export function merged(current: Record<string, unknown>, list: {at: string}): Record<string, unknown> | null {
  const same = (value: unknown) => JSON.stringify({...(value as object ?? {}), at: null})
  return same(current.orange_calls) === same(list) ? null : {...current, orange_calls: list}
}

export function githubBoard(repo: string, pull: number, file: string, call = gh): Board {
  return {
    async list() {
      const response = await fetch('http://127.0.0.1:19580/calls',
        {headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(150_000)})
      if (!response.ok) throw new Error('Monitor unavailable')
      return pcCalls(await response.json())
    },
    async publish(list) {
      const path = `repos/${repo}/contents/${file}`
      const found = JSON.parse(await call([path]))
      const next = merged(JSON.parse(Buffer.from(found.content, 'base64').toString('utf8')), list)
      // The sha makes GitHub refuse the write when someone else changed the file in between.
      if (next) await call(['-X', 'PUT', path], {message: 'agmsg-status: Update open agmsg requests', sha: found.sha,
        content: Buffer.from(JSON.stringify(next, null, 2) + '\n').toString('base64')})
    },
    async hasComment(marker) {
      const pages = JSON.parse(await call(['--paginate', '--slurp', `repos/${repo}/issues/${pull}/comments?per_page=100`]))
      return pages.flat().some((comment: {body?: string}) => comment.body?.includes(marker))
    },
    async comment(body) { await call([`repos/${repo}/issues/${pull}/comments`], {body}) }
  }
}

// When the next batch may go: after the settle time, and not sooner than the spacing after the last one.
export function due(firstSeen: number, lastWake: number) {
  return Math.max(firstSeen + settleMs, lastWake + spacingMs)
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const once = process.argv[2] === '--once'
  if (process.argv.length > (once ? 3 : 2)) { console.error('Usage: node wake.mts [--once]'); process.exit(2) }
  const settings = JSON.parse(readFileSync(new URL('./monitor.local.json', import.meta.url), 'utf8'))
  const {repo, pull, file, text} = settings.wake ?? {}
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(pull) || !/^[\w-][\w./-]*\.json$/.test(file) || file.includes('..') ||
    typeof text !== 'string' || !text.trim()) {
    console.error('Set wake.repo, wake.pull, wake.file and wake.text in monitor.local.json'); process.exit(2)
  }
  const recipient: string = settings.recipient ?? 'operator'
  const root = join(homedir(), '.agents/skills/agmsg195/db')
  const statePath = join(homedir(), '.local/state/agmsg-monitor/wake.json')
  const board = githubBoard(repo, pull, file)
  const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)
  // Two copies would each post the same batch. The pipe goes away with the process, so a crash leaves nothing behind.
  await new Promise<void>(resolve => createServer().once('error', () => { console.error('Already running'); process.exit(3) })
    .listen(process.platform === 'win32' ? '\\\\.\\pipe\\agmsg-monitor-wake' : join(homedir(), '.agmsg-monitor-wake.sock'), resolve))
  const state = start(root, recipient, statePath)
  let timer: NodeJS.Timeout | undefined
  let check: NodeJS.Timeout | undefined
  let busy = false
  let failures = 0

  const send = async () => {
    timer = undefined
    busy = true
    try {
      const batch = await wake(root, recipient, statePath, state, board, text)
      failures = 0
      if (batch) log(`sent ${batch.id} (${batch.count})`)
      if (batch && once) process.exit(0)
    } catch (error) {
      log(`failed: ${(error as Error).message}`)
      // The batch is saved, so it keeps trying: after 1, 5 and then every 15 minutes.
      timer = setTimeout(send, retryMs[Math.min(failures++, retryMs.length - 1)])
    } finally { busy = false }
    look()
  }
  const look = () => {
    if (timer || busy) return
    try {
      if (!pending(root, recipient, state)) return
      const now = Date.now()
      const wait = due(now, state.lastWake) - now
      log(`new ask, sending in ${Math.round(wait / 1000)} s`)
      timer = setTimeout(send, wait)
    } catch (error) { log(`read failed: ${(error as Error).message}`) }
  }
  watch(root, {recursive: true}, () => { check ??= setTimeout(() => { check = undefined; look() }, 2000) })
    .on('error', error => { log(`watch failed: ${error.message}`); process.exit(1) })
  log(`watching${once ? ' for one batch' : ''}`)
  look()
}
