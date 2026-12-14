import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

type Flag = { kind: string, from: string, to: string, at: string, count: number }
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
    candidates: groups.flatMap(g => g.flags.map(({kind, from, to, at, count}) =>
      ({team: g.team, kind, from, to, at, count})))
  }
}

if (pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length > 3) throw new Error('Expected at most one team')
    const response = await fetch('http://127.0.0.1:19580/flow', {
      headers: {'X-Monitor': '1'}, redirect: 'error', signal: AbortSignal.timeout(90000)
    })
    if (!response.ok) throw new Error('Monitor unavailable')
    console.log(JSON.stringify(summary(await response.json(), process.argv[2])))
  } catch {
    console.error('集計できません。モニターの稼働状況とチーム名を確認してください。')
    process.exitCode = 1
  }
}
