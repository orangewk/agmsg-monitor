// Wakes a reader when an ask addressed to the recipient arrives. No AI runs here.
//
// The agmsg stores are read only when their files change. A new ask leads to one batch:
//   1. write the list to the board  2. save the batch with the time of the attempt  3. post one comment  4. advance the cursors
// The cursors move only after the comment is known to exist, so a stop at any point repeats the batch instead of losing it.
// A repeat looks for the batch's marker on the pull request first, so it does not post twice.
// During the quiet hours nothing is posted; what arrived then becomes one comment when they end.
// A store or a team that cannot be read is left behind on its own, and the others go on.
// An ask that is neither in the list nor known as settled is kept in left, and is announced once the list shows it.
// That a team did not fail proves nothing: the monitor reads the teams in turn, so its list can be older than the ask.
// One gap remains: a comment GitHub accepted but still does not list 10 minutes later is posted again.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { callOf, callWindow, pcCalls } from './agmsg-monitor/check.mts'

type Cursors = Record<string, number>
type Ask = {id: string, at: string, key: string}
type Batch = {id: string, to: Cursors, left: Ask[], count: number, tried: number}
export type State = {cursors: Cursors, left: Ask[], batch: Batch | null, lastWake: number}
type Listed = {key: string, team: string}
type List = {at: string, failed: string[], calls: Listed[]}
export type Quiet = [from: number, to: number] // local hours, such as 22 and 8
export type Board = {
  // settled: keys the monitor knows but leaves out of the list, such as asks marked done. They are not published.
  list: () => Promise<{list: List, settled: string[]}>
  publish: (list: List) => Promise<void>
  hasComment: (marker: string) => Promise<boolean>
  comment: (body: string) => Promise<void>
}

export const settleMs = 60_000 // asks sent close together become one comment
export const spacingMs = 60 * 60_000 // between two batches
export const relistMs = 10 * 60_000 // how long an accepted comment may take to be listed
const retryMs = [60_000, 5 * 60_000, 15 * 60_000]
const napMs = 15 * 60_000 // longest single timer, so a changed clock or a sleep is noticed

function stores(root: string): string[] {
  const teams = join(root, 'teams')
  const names = existsSync(teams) ? readdirSync(teams).sort().map(team => `teams/${team}/messages.db`) : []
  return ['messages.db', ...names].filter(name => existsSync(join(root, name)))
}

// Reads what was added after the cursors. A store that shrank was replaced, so its cursor restarts at the new end.
// A store that cannot be read goes to failed and gets no new cursor, so its asks are found once it can be read.
export function scan(root: string, recipient: string, cursors: Cursors) {
  const to: Cursors = {}
  const asks: Ask[] = []
  const failed: string[] = []
  for (const name of stores(root)) {
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(join(root, name), {readOnly: true})
      db.exec('PRAGMA busy_timeout = 2000')
      const end = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get()!.seq)
      const from = cursors[name] ?? 0
      const rows = from >= end ? [] : db.prepare(`SELECT id, team, from_agent, at, body FROM events
        WHERE type = 'message_sent' AND to_agent = ? AND seq > ? AND seq <= ? ORDER BY seq`).all(recipient, from, end)
      for (const row of rows) {
        const [id, team, from, at] = [row.id, row.team, row.from_agent, row.at].map(String)
        // The same key as the monitor gives the ask in the list.
        const key = createHash('sha256').update(JSON.stringify([team, id, at, from])).digest('hex')
        if (from !== recipient && callOf(team, from, at, row.body, key)) asks.push({id, at, key})
      }
      to[name] = end
    } catch { failed.push(name) } finally { db?.close() }
  }
  return {to, asks, failed}
}

export function loadState(path: string): State | null {
  if (!existsSync(path)) return null
  const state = JSON.parse(readFileSync(path, 'utf8'))
  if (!state || typeof state.cursors !== 'object' || typeof state.lastWake !== 'number') throw new Error('Unreadable state')
  return {left: [], ...state}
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
  const {to, failed} = scan(root, recipient, {})
  // Without a starting point, every old ask in that store would look new later.
  if (failed.length) throw new Error(`cannot read ${failed.length} stores`)
  const state = {cursors: to, left: [], batch: null, lastWake: 0}
  saveState(statePath, state)
  return state
}

// found is true when something new waits to be sent; asks in left are not new. Changes without an ask only move the cursors, in memory.
export function pending(root: string, recipient: string, state: State): {found: boolean, failed: string[]} {
  if (state.batch) return {found: true, failed: []}
  const {to, asks, failed} = scan(root, recipient, state.cursors)
  if (!asks.length) state.cursors = {...state.cursors, ...to}
  return {found: asks.length > 0, failed}
}

// Sends one batch, or finishes the one a previous run left. Throws when a step failed; the batch then stays.
// The state in memory changes only after the same change was saved, so a failed save repeats this batch and not the next.
// Returns null when nothing was sent: no ask, none that the list shows, or the quiet hours began.
export async function wake(root: string, recipient: string, statePath: string, state: State, board: Board, text: string, now = Date.now, quiet?: Quiet): Promise<Batch | null> {
  const commit = (change: Partial<State>) => {
    saveState(statePath, {...state, ...change})
    Object.assign(state, change)
  }
  // A saved batch may have been posted, so it stays as it is. Until then each attempt collects the asks anew.
  const saved = state.batch
  const markerOf = (batch: Batch) => `<!-- agmsg-wake:${batch.id} -->`
  let batch = saved
  if (!saved || !await board.hasComment(markerOf(saved))) {
    // An earlier attempt may still show up.
    if (saved && now() < saved.tried + relistMs) throw new Error('the last comment is not listed yet')
    const {to, asks} = saved ? {to: saved.to, asks: []} : scan(root, recipient, state.cursors)
    const open = [...state.left, ...asks]
    if (!saved && !open.length) return null
    const {list, settled} = await board.list()
    await board.publish(list)
    if (!saved) {
      const listed = new Set(list.calls.map(call => call.key))
      // The list leaves out asks older than the window, so waiting for those would never end.
      const over = (ask: Ask) => settled.includes(ask.key) || now() - Date.parse(ask.at) > callWindow
      const ready = open.filter(ask => listed.has(ask.key))
      const left = open.filter(ask => !listed.has(ask.key) && !over(ask))
      if (!ready.length) {
        commit({cursors: {...state.cursors, ...to}, left})
        return null
      }
      const id = createHash('sha256').update(JSON.stringify(ready.map(ask => ask.id))).digest('hex').slice(0, 16)
      batch = {id, to, left, count: ready.length, tried: 0}
    }
    batch = {...batch!, tried: now()}
    commit({batch})
    // The steps above take time. Nothing was posted in this attempt, so the state goes back to what it was before it.
    if (afterQuiet(now(), quiet) > now()) {
      commit({batch: saved})
      return null
    }
    await board.comment(`${text.replaceAll('{count}', String(batch.count))}\n\n${markerOf(batch)}`)
  }
  commit({cursors: {...state.cursors, ...batch!.to}, left: batch!.left, batch: null, lastWake: now()})
  return batch
}

// Decides when to read and when to send. Call look() when the stores changed.
// A failed read or send is repeated after 1, 5 and then every 15 minutes, because no further change may come.
// Asks in left are tried again at the same pace, and a new ask does not wait for them.
export function runner(root: string, recipient: string, statePath: string, state: State, board: Board, text: string,
  log: (line: string) => void, sent: (batch: Batch) => boolean, quiet?: Quiet) {
  let timer: NodeJS.Timeout | undefined
  let reread: NodeJS.Timeout | undefined
  let onlyLeft = false // the timer waits for asks in left, so a new ask may replace it
  let busy = false
  let stopped = false
  let unread = 0
  const failures = {read: 0, send: 0, left: 0}
  const delay = (kind: keyof typeof failures) => retryMs[Math.min(failures[kind]++, retryMs.length - 1)]

  // The time is checked again when the timer fires: a computer that slept may wake up in the quiet hours.
  const arm = (at: number) => {
    timer = setTimeout(() => {
      const now = Date.now()
      const next = Math.max(at, afterQuiet(now, quiet))
      if (next > now) arm(next)
      else void send()
    }, Math.min(Math.max(at - Date.now(), 0), napMs))
  }
  const send = async () => {
    timer = undefined
    onlyLeft = false
    busy = true
    try {
      const batch = await wake(root, recipient, statePath, state, board, text, Date.now, quiet)
      failures.send = 0
      if (!state.left.length) failures.left = 0
      if (batch) stopped = !sent(batch)
    } catch (error) {
      log(`failed: ${(error as Error).message}`)
      arm(Date.now() + delay('send'))
    } finally { busy = false }
    look()
  }
  const look = () => {
    if (timer && !onlyLeft || busy || stopped) return
    clearTimeout(reread)
    reread = undefined
    try {
      const {found, failed} = pending(root, recipient, state)
      if (failed.length !== unread) log(`stores that cannot be read: ${unread = failed.length}`)
      if (failed.length) reread = setTimeout(look, delay('read'))
      else failures.read = 0
      const now = Date.now()
      if (!found) {
        if (!state.left.length || timer) return
        log(`asks not in the list yet: ${state.left.length}`)
        onlyLeft = true
        arm(afterQuiet(Math.max(now + delay('left'), state.lastWake + spacingMs), quiet))
        return
      }
      clearTimeout(timer)
      onlyLeft = false
      const at = afterQuiet(due(now, state.lastWake), quiet)
      log(`new ask, sending in ${Math.round((at - now) / 1000)} s`)
      arm(at)
    } catch (error) {
      log(`read failed: ${(error as Error).message}`)
      reread = setTimeout(look, delay('read'))
    }
  }
  return {look}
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
// The monitor leaves out the asks of a team it could not read, so those stay as last written. The team is in failed.
export function merged(current: Record<string, unknown>, list: List): Record<string, unknown> | null {
  const same = (value: unknown) => JSON.stringify({...(value as object ?? {}), at: null})
  const before = (current.orange_calls as Partial<List> | undefined)?.calls ?? []
  const kept = before.filter(old => list.failed.includes(old.team) && !list.calls.some(call => call.key === old.key))
  const next = {...list, calls: [...list.calls, ...kept]}
  return same(current.orange_calls) === same(next) ? null : {...current, orange_calls: next}
}

export function githubBoard(repo: string, pull: number, file: string, call = gh): Board {
  return {
    async list() {
      const response = await fetch('http://127.0.0.1:19580/calls',
        {headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(150_000)})
      if (!response.ok) throw new Error('Monitor unavailable')
      const data = await response.json()
      const list = pcCalls(data)
      const listed = new Set(list.calls.map(call => call.key))
      return {list, settled: data.items.map((item: Listed) => item.key).filter((key: string) => !listed.has(key))}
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

// Moves a time inside the quiet hours to their end. The hours may span midnight.
export function afterQuiet(at: number, quiet?: Quiet) {
  if (!quiet) return at
  const [from, to] = quiet
  const time = new Date(at)
  const hour = time.getHours()
  if (from < to ? hour < from || hour >= to : hour < from && hour >= to) return at
  if (hour >= to) time.setDate(time.getDate() + 1)
  return time.setHours(to, 0, 0, 0)
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const once = process.argv[2] === '--once'
  const check = process.argv[2] === '--check' // reads the settings and ends
  if (process.argv.length > (once || check ? 3 : 2)) { console.error('Usage: node wake.mts [--once | --check]'); process.exit(2) }
  const settings = JSON.parse(readFileSync(new URL('./monitor.local.json', import.meta.url), 'utf8'))
  const {repo, pull, file, text, quiet} = settings.wake ?? {}
  const hour = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < 24
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(pull) || !/^[\w-][\w./-]*\.json$/.test(file) || file.includes('..') ||
    typeof text !== 'string' || !text.trim() ||
    (quiet !== undefined && !(Array.isArray(quiet) && quiet.length === 2 && quiet.every(hour) && quiet[0] !== quiet[1]))) {
    console.error('Set wake.repo, wake.pull, wake.file and wake.text (and wake.quiet as two different hours) in monitor.local.json'); process.exit(2)
  }
  if (check) process.exit(0)
  const recipient: string = settings.recipient ?? 'operator'
  const root = join(homedir(), '.agents/skills/agmsg195/db')
  const statePath = join(homedir(), '.local/state/agmsg-monitor/wake.json')
  const board = githubBoard(repo, pull, file)
  // Started at logon there is no window, so the lines also go to a file. It holds counts only.
  const logPath = join(dirname(statePath), 'wake.log')
  mkdirSync(dirname(logPath), {recursive: true})
  if (existsSync(logPath) && statSync(logPath).size > 1 << 20) renameSync(logPath, logPath + '.old')
  const log = (line: string) => {
    const entry = `${new Date().toISOString()} ${line}`
    console.log(entry)
    try { appendFileSync(logPath, entry + '\n') } catch {}
  }
  // Two copies would each post the same batch. The pipe goes away with the process, so a crash leaves nothing behind.
  await new Promise<void>(resolve => createServer().once('error', () => { console.error('Already running'); process.exit(3) })
    .listen(process.platform === 'win32' ? '\\\\.\\pipe\\agmsg-monitor-wake' : join(homedir(), '.agmsg-monitor-wake.sock'), resolve))
  let state: State | undefined
  while (!state) try { state = start(root, recipient, statePath) } catch (error) {
    log(`start failed: ${(error as Error).message}`)
    await new Promise(resolve => setTimeout(resolve, retryMs[0]))
  }
  const {look} = runner(root, recipient, statePath, state, board, text, log, batch => {
    log(`sent ${batch.id} (${batch.count})`)
    if (once) process.exit(0)
    return true
  }, quiet)
  let soon: NodeJS.Timeout | undefined
  // Nothing else restarts a failed watch, and without it no ask is noticed.
  const follow = () => {
    const again = () => { log('watch failed'); setTimeout(() => { follow(); look() }, retryMs[0]) }
    try {
      const watcher = watch(root, {recursive: true}, () => { soon ??= setTimeout(() => { soon = undefined; look() }, 2000) })
      watcher.once('error', () => { watcher.close(); again() })
    } catch { again() }
  }
  follow()
  log(`watching${once ? ' for one batch' : ''}`)
  look()
}
