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

// Reads a cloned git bus (events/<team>/<env>.YYYYMM.jsonl) without the PC monitor.
// Read receipts are written by only some members, so unread is left as unknown
// and only reply and repeat candidates are computed. Nothing is written to the bus.
export function busData(dir: string, now = Date.now()) {
  const root = join(dir, 'events')
  const teams = readdirSync(root, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && teamName.test(entry.name)).map(entry => entry.name).sort()
  const groups = teams.map(team => {
    const sent = new Map<string, {from: string, to: string, at: string, body?: string}>()
    for (const file of readdirSync(join(root, team)).filter(name => name.endsWith('.jsonl')).sort()) {
      for (const line of readFileSync(join(root, team, file), 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue
        let event
        try { event = JSON.parse(line) } catch { continue }
        if (event === null || typeof event !== 'object' || Array.isArray(event)) continue
        if ((event.type ?? 'message_sent') !== 'message_sent' || typeof event.id !== 'string' || sent.has(event.id)) continue
        const at = event.at ?? event.created_at
        if (typeof event.from !== 'string' || typeof event.to !== 'string' || !Number.isFinite(Date.parse(at))) continue
        sent.set(event.id, {from: event.from, to: event.to, at, body: typeof event.body === 'string' ? event.body : undefined})
      }
    }
    // Same window as the monitor: the latest 100 messages of the team.
    const messages = [...sent.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-100)
    return {
      team, members: null, unread: null,
      messages: messages.map(({from, to, at}) => ({from, to, at})),
      flags: findFlags(messages, null, now)
    }
  })
  return {at: now, groups}
}

if (pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2)
  const bus = args[0] === '--bus'
  try {
    if (bus) {
      if (args.length < 2 || args.length > 3 || args[1].startsWith('-')) throw new Error('Usage')
      console.log(JSON.stringify(summary(busData(args[1]), args[2])))
    } else {
      if (args.length > 1) throw new Error('Expected at most one team')
      const response = await fetch('http://127.0.0.1:19580/flow', {
        headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(90000)
      })
      if (!response.ok) throw new Error('Monitor unavailable')
      console.log(JSON.stringify(summary(await response.json(), args[0])))
    }
  } catch {
    console.error(bus
      ? '集計できません。--bus に渡した掲示板のパスとチーム名を確認してください。'
      : '集計できません。モニターの稼働状況とチーム名を確認してください。')
    process.exitCode = 1
  }
}
