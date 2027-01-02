import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findFlags } from './flow.mts'

type Flag = { kind: string, from: string, to: string, at: string, count: number, active?:boolean }
type Group = { team: string, messages: unknown[] | null, members: unknown[] | null, unread: number | null, flags: Flag[] }

export function summary(data: { at: number, groups: Group[] }, team?: string) {
  const groups = data.groups.filter(g => team === undefined || g.team === team)
  if (!groups.length) throw new Error('No matching teams')
  return {
    at: new Date(data.at).toISOString(),
    checked: groups.length,
    incomplete: groups.flatMap(g => {
      const missing = (['members', 'messages', 'unread'] as const).filter(key => g[key] == null)
      return missing.length ? [{team: g.team, missing}] : []
    }),
    candidates: groups.flatMap(g => g.flags.map(({kind, from, to, at, count,active}) =>
      ({team: g.team, kind, from, to, at, count,...(active===true?{active:true}:{})})))
  }
}

const teamName = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
// Same rule as agmsg_validate_agent_name.
const agentName = /^(?!-)[^.\/\\"[\]\p{Cc}]+$/u

function busTeams(dir: string) {
  return readdirSync(join(dir, 'events'), {withFileTypes: true})
    .filter(entry => entry.isDirectory() && teamName.test(entry.name)).map(entry => entry.name).sort()
}

function busMessages(dir: string, team: string) {
  const root = join(dir, 'events')
  const sent = new Map<string, {from: string, to: string, at: string, body?: string, reply_to?: string, ref?: string}>()
  let broken = false // some line could not be read as an event
  let error: unknown // a directory or file that could not be read; the other files are still used
  let files: string[] = []
  try { files = readdirSync(join(root, team)).filter(name => name.endsWith('.jsonl')).sort() } catch (e) { error = e }
  for (const file of files) {
    let text
    try { text = readFileSync(join(root, team, file), 'utf8') } catch (e) { error = e; continue }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      let event
      try { event = JSON.parse(line) } catch { broken = true; continue }
      if (event === null || typeof event !== 'object' || Array.isArray(event)) { broken = true; continue }
      if ((event.type ?? 'message_sent') !== 'message_sent') continue
      if (sent.has(event.id)) continue
      const at = event.at ?? event.created_at
      if (typeof event.id !== 'string' || typeof event.from !== 'string' || typeof event.to !== 'string' ||
          typeof at !== 'string' || !Number.isFinite(Date.parse(at)) ||
          // A name that agmsg would refuse, or text after a time, may hold a link or a message, so it must not leave.
          !/^[\dTZ:.+ -]+$/i.test(at) ||
          !agentName.test(event.from) || !agentName.test(event.to)) { broken = true; continue }
      if (typeof event.body !== 'string') broken = true // kept, but whether it asks something is unknown
      sent.set(event.id, {from: event.from, to: event.to, at, body: typeof event.body === 'string' ? event.body : undefined,
        reply_to: typeof event.reply_to === 'string' ? event.reply_to : undefined,
        ref: typeof event.ref === 'string' ? event.ref : undefined})
    }
  }
  return {sent, broken, error}
}

// Reads a cloned git bus (events/<team>/<env>.YYYYMM.jsonl) without the PC monitor.
// Read receipts are written by only some members, so unread is left as unknown
// and only reply and repeat candidates are computed. Nothing is written to the bus.
export function busData(dir: string, now = Date.now()) {
  const teams = busTeams(dir)
  const partial: string[] = [] // teams with broken lines, which were skipped
  const groups = teams.map(team => {
    const {sent, broken, error} = busMessages(dir, team)
    if (error) throw error
    if (broken) partial.push(team)
    // Same window as the monitor: the latest 100 messages of the team.
    const messages = [...sent.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-100)
    return {
      team, members: null, unread: null,
      messages: messages.map(({from, to, at}) => ({from, to, at})),
      flags: findFlags(messages, null, now)
    }
  })
  return {at: now, groups, partial}
}

// The clone's HEAD. The summary reads the files on disk, which may hold uncommitted changes.
// committed_at is when that commit was made, not when the clone was last synced. Unknown stays null, including a plain directory
// inside some other repository, whose HEAD says nothing about the bus.
export function busHead(dir: string): {head: string | null, committed_at: string | null} {
  // Keep Windows from running a git.exe that sits in the current directory, such as the bus itself.
  process.env.NoDefaultCurrentDirectoryInExePath = '1'
  // Date the real HEAD rather than a replacement (git replace).
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
    GIT_NO_REPLACE_OBJECTS: '1'}
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args],
    {encoding: 'utf8', env, timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']}).trim()
  try {
    if (git('rev-parse', '--is-inside-work-tree', '--show-prefix') !== 'true') throw new Error('Not a clone root')
    // A partial clone fetches a missing commit by itself. Git before 2.45 cannot turn that off, refuses the option
    // and so leaves HEAD unknown there; other clones do not need it.
    let partial = true
    try { git('config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$') } catch (e) {
      if ((e as {status?: number}).status !== 1) throw e // 1 means no such setting
      partial = false
    }
    const [head, date] = git(...(partial ? ['--no-lazy-fetch'] : []), 'log', '-1', '--no-show-signature', '--format=%H %cI').split(' ')
    return {head, committed_at: new Date(date).toISOString()}
  } catch {
    return {head: null, committed_at: null}
  }
}

// The --bus output: the usual summary plus what was and was not computed, and the clone's HEAD.
export function busSummary(dir: string, team?: string, now = Date.now()) {
  const data = busData(dir, now)
  return {...summary(data, team), scope: {computed: ['reply', 'repeat'], not_computed: ['unread', 'mutual', 'members'],
    partial: data.partial.filter(name => team === undefined || name === team)}, bus: busHead(dir)}
}

// Asks addressed to a person (the monitor's recipient, e.g. orange), without bodies.
// Only the leading tag, the subject the sender marked as one and explicit pull-request references leave the client.
type Call = {team: string, from: string, at: string, tag: string, subject: string | null, refs: string[], key: string, maybe_answered: boolean}
export const callWindow = 7 * 86400000
const tags = /^【(判断|承認|質問|相談|依頼|確認)】/
// The sender writes "【判断】件名: ..." on the first line. Nothing is guessed from the rest of the body.
const subjectLine = /^[ \t\u3000]*【(?:判断|承認|質問|相談|依頼|確認)】[ \t\u3000]*件名[ \t\u3000]*[:：]([^\r\n\u2028\u2029]*)/
// Links, mail addresses, tokens (a known prefix, then 6 or more characters with a digit) and other runs of 32 or more. A subject with one is dropped whole, not trimmed.
const unsafeSubject = new RegExp([
  String.raw`:\/\/|\bdata:[a-z]*[\/;,]|\bfile:(?:\/|[a-z]:)|\bmailto:[a-z0-9?]|\bjavascript:[a-z]|\bwww\.|[a-z0-9-]\.[a-z]{2,}\/`,
  String.raw`[^\s@]@[^\s@]+\.[^\s@]`,
  String.raw`\b(?:bearer\s+|gh[a-z]_|github_pat_|sk-|xox[a-z]-)(?=[\w.~+\/=-]*\d)[\w.~+\/=-]{6,}|[a-z0-9_+\/=.-]{32,}`,
  String.raw`[\p{Cc}\p{Cf}]`
].join('|'), 'iu')

// Takes the untrimmed body, so that a later line never counts as the first.
export function subjectOf(body: string): string | null {
  const subject = body.match(subjectLine)?.[1].trim()
  // Full-width letters are folded only for the check; the subject leaves as written.
  return subject && [...subject].length <= 40 && !unsafeSubject.test(subject.normalize('NFKC')) ? subject : null
}

export function callOf(team: string, from: string, at: string, body: unknown, key: string, maybe_answered = false): Call | null {
  const time = Date.parse(at)
  if (!Number.isFinite(time)) return null
  const text = typeof body === 'string' ? body.trim() : ''
  const tag = text.match(tags)?.[1] ?? (/^【(?:完了|報告|異常)】/.test(text) ? null : /[?？]$/.test(text) ? '?' : null)
  if (!tag) return null
  const refs = [...new Set(text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b|\bPR\s*#\d+/gi) ?? [])]
  // Rewrite the time so that no free text in the field can leave.
  return {team, from, at: new Date(time).toISOString(), tag, subject: typeof body === 'string' ? subjectOf(body) : null, refs: refs.slice(0, 3), key, maybe_answered}
}

// Times slightly ahead of now stay listed: senders on other machines have their own clocks.
function callList(calls: Call[], now: number) {
  return calls.filter(call => now - Date.parse(call.at) <= callWindow)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

// Shapes the PC monitor's /calls response. Items marked done on the dashboard are left out.
// Items the dashboard moved to its progress list on indirect evidence stay, with maybe_answered.
export function pcCalls(data: {items: {key: string, team: string, from: string, at: string, body?: string, done?: boolean, evidence?: unknown}[],
  missing?: string[], failed?: string[]}, now = Date.now()) {
  const calls = data.items.filter(item => !item.done)
    .map(item => callOf(item.team, item.from, item.at, item.body, item.key, Boolean(item.evidence))).filter((c): c is Call => c !== null)
  return {at: new Date(now).toISOString(), source: 'pc', missing: data.missing ?? [], failed: data.failed ?? [],
    calls: callList(calls, now)}
}

// Reads asks to recipient from a cloned git bus. An ask is resolved only by a message
// from the recipient that names its id in reply_to or ref (order is not checked, clocks differ).
// agmsg's own export writes neither field, so there an answered ask stays listed with maybe_answered.
// Any other message to the same sender at the same second or later (another topic, or one of two asks) also only sets maybe_answered.
// Teams where the recipient never appears go to missing, so a misspelled name is not read as no asks.
// Teams that could not be read in full go to failed; the asks that could be read are still listed.
export function busCalls(dir: string, recipient: string, now = Date.now()) {
  if (!teamName.test(recipient)) throw new Error('Invalid recipient')
  const calls: Call[] = []
  const missing: string[] = []
  const failed: string[] = []
  const teams = busTeams(dir)
  if (!teams.length) throw new Error('No teams')
  for (const team of teams) {
    const {sent, broken, error} = busMessages(dir, team)
    if (error || broken) failed.push(team)
    else if (![...sent.values()].some(m => m.from === recipient || m.to === recipient)) missing.push(team)
    const resolved = new Set<string>()
    const lastTo = new Map<string, number>()
    for (const m of sent.values()) if (m.from === recipient) {
      for (const id of [m.reply_to, m.ref]) if (id) resolved.add(id)
      lastTo.set(m.to, Math.max(lastTo.get(m.to) ?? 0, Date.parse(m.at)))
    }
    for (const [id, m] of sent) {
      if (m.to !== recipient || m.from === recipient || resolved.has(id)) continue
      const key = createHash('sha256').update(JSON.stringify([team, id, m.at, m.from])).digest('hex')
      const call = callOf(team, m.from, m.at, m.body, key, (lastTo.get(m.from) ?? 0) >= Date.parse(m.at))
      if (call) calls.push(call)
    }
  }
  return {at: new Date(now).toISOString(), source: 'bus', missing, failed, calls: callList(calls, now)}
}

if (pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2)
  const calls = args[0] === '--calls'
  const rest = calls ? args.slice(1) : args
  const bus = rest[0] === '--bus'
  try {
    if (calls && bus) {
      if (rest.length !== 3 || rest[1].startsWith('-')) throw new Error('Usage')
      console.log(JSON.stringify(busCalls(rest[1], rest[2])))
    } else if (calls) {
      if (rest.length) throw new Error('Usage')
      const response = await fetch('http://127.0.0.1:19580/calls', {
        // Same wait as the dashboard: the first scan after a start reads the full history.
        headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(150000)
      })
      if (!response.ok) throw new Error('Monitor unavailable')
      console.log(JSON.stringify(pcCalls(await response.json())))
    } else if (bus) {
      if (rest.length < 2 || rest.length > 3 || rest[1].startsWith('-')) throw new Error('Usage')
      console.log(JSON.stringify(busSummary(rest[1], rest[2])))
    } else {
      if (rest.length > 1) throw new Error('Expected at most one team')
      const response = await fetch('http://127.0.0.1:19580/flow', {
        headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(90000)
      })
      if (!response.ok) throw new Error('Monitor unavailable')
      console.log(JSON.stringify(summary(await response.json(), rest[0])))
    }
  } catch {
    console.error(bus
      ? '集計できません。--bus に渡した掲示板のパスと、チーム名または宛先名を確認してください。'
      : '集計できません。モニターの稼働状況とチーム名を確認してください。')
    process.exitCode = 1
  }
}
