import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { afterQuiet, due, githubBoard, loadState, merged, pending, relistMs, runner, spacingMs, settleMs, start, wake, type Board, type Quiet } from './wake.mts'

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agmsg-wake-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const statePath = join(root, 'state', 'wake.json')
  let next = 0
  const send = (body: string, {to = 'sora', from = 'umi', store = 'messages.db', team = 'demo'} = {}) => {
    mkdirSync(dirname(join(root, store)), {recursive: true})
    const db = new DatabaseSync(join(root, store))
    db.exec(`CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, id TEXT, team TEXT,
      from_agent TEXT, to_agent TEXT, body TEXT, at TEXT)`)
    db.prepare("INSERT INTO events (type,id,team,from_agent,to_agent,body,at) VALUES ('message_sent',?,?,?,?,?,'2026-01-01T00:00:00Z')")
      .run(`id-${next}`, team, from, to, body)
    db.close()
    const key = createHash('sha256').update(JSON.stringify([team, `id-${next++}`, '2026-01-01T00:00:00Z', from])).digest('hex')
    sent.push({key, team})
    return key
  }
  const comments: string[] = []
  const failed: string[] = []
  const sent: {key: string, team: string}[] = [] // listed unless the team failed or the key is hidden
  const calls: {key: string, team: string}[] = []
  const hidden = new Set<string>()
  const settled: string[] = []
  const fail = {list: false, publish: false, before: false, after: false, lookup: false}
  let published = 0
  const board: Board = {
    async list() { if (fail.list) throw new Error('list'); return {settled: [...settled], list: {at: 'now', failed: [...failed],
      calls: [...calls, ...sent.filter(call => !failed.includes(call.team) && !hidden.has(call.key) && !settled.includes(call.key))]}} },
    async publish() { if (fail.publish) throw new Error('publish'); published++ },
    async hasComment(marker) { if (fail.lookup) throw new Error('lookup'); return comments.some(body => body.includes(marker)) },
    async comment(body) {
      if (fail.before) throw new Error('not accepted')
      comments.push(body)
      if (fail.after) throw new Error('accepted, answer lost')
    }
  }
  send('old', {})
  const open = () => start(root, 'sora', statePath)
  let clock = 1e12
  const run = (state = open()) => wake(root, 'sora', statePath, state, board, 'nami: {count} new', () => clock)
  const later = (ms: number) => { clock += ms }
  return {root, statePath, send, comments, fail, failed, calls, hidden, settled, board, open, run, later, published: () => published}
}

test('asks that were there before the first run wake no one', async t => {
  const s = setup(t)
  s.send('【判断】件名: 前からある依頼')
  const state = s.open()
  assert.equal(pending(s.root, 'sora', state).found, false)
  assert.equal(await s.run(state), null)
  assert.equal(s.comments.length, 0)
})

test('only asks to the recipient wake, and several become one comment without their text', async t => {
  const s = setup(t)
  const state = s.open()
  s.send('【完了】終わりました')
  s.send('【判断】別の人宛て', {to: 'nagi'})
  s.send('【判断】自分から自分', {from: 'sora'})
  assert.equal(pending(s.root, 'sora', state).found, false)
  s.send('【判断】件名: 秘密の件')
  s.send('【承認】もう1件', {store: 'teams/other/messages.db'})
  assert.equal(pending(s.root, 'sora', state).found, true)
  assert.equal((await s.run(state))?.count, 2)
  assert.equal(s.comments.length, 1)
  assert.match(s.comments[0], /^nami: 2 new\n\n<!-- agmsg-wake:[0-9a-f]{16} -->$/)
  assert.doesNotMatch(s.comments[0], /秘密|もう1件|umi|demo/)
  assert.equal(await s.run(), null)
  assert.equal(s.comments.length, 1)
})

for (const step of ['list', 'publish', 'before'] as const) test(`a failure at "${step}" is retried after a restart`, async t => {
  const s = setup(t)
  s.open()
  s.send('【質問】届きますか')
  s.fail[step] = true
  await assert.rejects(s.run())
  assert.equal(s.comments.length, 0)
  s.fail[step] = false
  s.later(relistMs)
  assert.equal(pending(s.root, 'sora', s.open()).found, true)
  await s.run()
  assert.equal(s.comments.length, 1)
  assert.equal(await s.run(), null)
})

test('a comment whose answer was lost is not posted twice', async t => {
  const s = setup(t)
  s.open()
  s.send('【質問】届きますか')
  s.fail.after = true
  await assert.rejects(s.run())
  assert.equal(s.comments.length, 1)
  s.fail.after = false
  s.fail.lookup = true
  await assert.rejects(s.run()) // unknown is not "not posted"
  assert.equal(s.comments.length, 1)
  s.fail.lookup = false
  await s.run()
  assert.equal(s.comments.length, 1)
  assert.equal(loadState(s.statePath)?.batch, null)
})

test('an ask that arrives while a batch is unfinished goes into the next one', async t => {
  const s = setup(t)
  s.open()
  s.send('【質問】1件目')
  s.fail.after = true
  await assert.rejects(s.run())
  s.send('【質問】2件目')
  s.fail.after = false
  assert.equal((await s.run())?.count, 1)
  assert.equal(s.comments.length, 1)
  assert.equal((await s.run())?.count, 1)
  assert.equal(s.comments.length, 2)
  assert.notEqual(s.comments[0], s.comments[1])
})

test('a team missing from the list does not hold back the others', async t => {
  const s = setup(t)
  s.open()
  s.send('【質問】届きますか')
  s.failed.push('other')
  await s.run()
  assert.equal(s.published(), 1)
  assert.equal(s.comments.length, 1)
})

test('asks of a team that could not be read stay as last written', () => {
  const call = (key: string, team: string) => ({key, team})
  const old = {orange_calls: {at: 'a', failed: [], calls: [call('1', 'demo'), call('2', 'other'), call('3', 'other')]}}
  const next = merged(old, {at: 'b', failed: ['other'], calls: [call('3', 'other'), call('4', 'demo')]})
  assert.deepEqual(next, {orange_calls: {at: 'b', failed: ['other'], calls: [call('3', 'other'), call('4', 'demo'), call('2', 'other')]}})
  assert.equal(merged(next!, {at: 'c', failed: ['other'], calls: [call('3', 'other'), call('4', 'demo')]}), null)
  assert.deepEqual(merged(next!, {at: 'd', failed: [], calls: []}), {orange_calls: {at: 'd', failed: [], calls: []}})
})

test('a store that cannot be read holds back only its own asks, and none is counted twice', async t => {
  const s = setup(t)
  s.send('【質問】前からある依頼', {store: 'teams/other/messages.db'})
  const state = s.open()
  s.send('【質問】読めない側', {store: 'teams/other/messages.db'})
  s.send('【質問】読める側')
  const store = join(s.root, 'teams/other/messages.db')
  renameSync(store, store + '.away')
  mkdirSync(store)
  assert.equal(pending(s.root, 'sora', state).failed.length, 1)
  assert.equal((await s.run(state))?.count, 1)
  assert.deepEqual(pending(s.root, 'sora', state), {found: false, failed: ['teams/other/messages.db']})
  rmdirSync(store)
  renameSync(store + '.away', store)
  assert.equal((await s.run())?.count, 1) // also after a restart: only the new ask of that store
  assert.equal(await s.run(), null)
  assert.equal(s.comments.length, 2)
})

test('the first run needs every store', t => {
  const s = setup(t)
  mkdirSync(join(s.root, 'teams/other/messages.db'), {recursive: true})
  assert.throws(() => s.open(), /cannot read 1/)
  assert.equal(loadState(s.statePath), null)
})

const local = (day: number, hour: number, minute = 0) => new Date(2026, 0, day, hour, minute).getTime()
const night: Quiet = [22, 8]

test('quiet hours end at the morning hour, also across midnight and months', () => {
  assert.equal(afterQuiet(local(1, 21, 59), night), local(1, 21, 59))
  assert.equal(afterQuiet(local(1, 22), night), local(2, 8))
  assert.equal(afterQuiet(local(2, 0, 30), night), local(2, 8))
  assert.equal(afterQuiet(local(2, 8), night), local(2, 8))
  assert.equal(afterQuiet(local(31, 23), night), local(32, 8))
  assert.equal(afterQuiet(local(1, 2), [1, 6]), local(1, 6))
  assert.equal(afterQuiet(local(1, 0, 59), [1, 6]), local(1, 0, 59))
  assert.equal(afterQuiet(local(1, 23)), local(1, 23))
})

test('asks of one night become one comment in the morning, also when a send failed or the program restarted', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: local(1, 21, 50)})
  const at: number[] = []
  const comment = s.board.comment
  s.board.comment = async body => { at.push(Date.now()); await comment(body) }
  const counts: number[] = []
  const open = (from: typeof state, live: () => boolean) => runner(s.root, 'sora', s.statePath, from,
    {...s.board, list: async () => { if (!live()) return new Promise<never>(() => {}); return s.board.list() }},
    'x', () => {}, batch => { counts.push(batch.count); return true }, night)
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { t.mock.timers.tick(60_000); await flush() } }
  s.fail.list = true
  let first = true
  const one = open(state, () => first)
  s.send('【質問】21:50、送信に失敗')
  one.look()
  await pass(60)
  s.send('【質問】夜')
  one.look()
  s.fail.list = false
  await pass(60)
  assert.equal(at.length, 0)
  first = false // the first process is gone; a second one starts at 23:50
  const two = open(s.open(), () => true)
  two.look()
  s.send('【質問】夜、再起動のあと')
  two.look()
  await pass(9 * 60)
  assert.deepEqual(at.map(time => new Date(time).getHours()), [8])
  assert.deepEqual(counts, [3])
})

test('a timer that fires late, inside the quiet hours, waits for the morning', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: local(1, 21, 55)})
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', () => {}, () => true, night)
  s.send('【質問】寝る前')
  look()
  t.mock.timers.setTime(local(1, 23)) // asleep from 21:55 to 23:00
  await flush()
  t.mock.timers.tick(settleMs)
  await flush()
  assert.equal(s.comments.length, 0)
  for (let i = 0; i < 10 * 6; i++) { t.mock.timers.tick(10 * 60_000); await flush() }
  assert.equal(s.comments.length, 1)
})

test('a send that began before the quiet hours does not comment inside them', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: local(1, 21, 58)})
  const at: number[] = []
  const counts: number[] = []
  const board: Board = {...s.board,
    async publish() { if (!at.length && Date.now() < local(1, 22)) t.mock.timers.setTime(local(1, 22, 1)) }, // slow: 21:59 to 22:01
    async comment(body) { at.push(Date.now()); await s.board.comment(body) }}
  const open = (from: typeof state) => runner(s.root, 'sora', s.statePath, from, board, 'x', () => {}, batch => { counts.push(batch.count); return true }, night)
  const {look} = open(state)
  s.send('【質問】21:58')
  look()
  t.mock.timers.tick(settleMs)
  await flush()
  assert.equal(Date.now(), local(1, 22, 1))
  assert.equal(at.length, 0)
  assert.equal(loadState(s.statePath)?.batch, null) // known as not posted, so the night's asks can join it
  s.send('【質問】夜')
  look()
  for (let i = 0; i < 11 * 60; i++) { t.mock.timers.tick(60_000); await flush() }
  assert.deepEqual(at, [local(2, 8)])
  assert.deepEqual(counts, [2])
})

test('a retry that runs into the quiet hours stays one batch, because it may have been posted', async t => {
  const s = setup(t)
  const state = s.open()
  let now = local(1, 21, 40)
  const run = () => wake(s.root, 'sora', s.statePath, state, s.board, 'x', () => now, night)
  s.send('【質問】21:40')
  s.fail.after = true
  await assert.rejects(run())
  s.fail.after = false
  const listed = s.comments.splice(0) // accepted, not listed yet
  const before = structuredClone(state.batch)
  const publish = s.board.publish
  s.board.publish = async list => { await publish(list); now = local(1, 22, 1) }
  now = local(1, 21, 59)
  assert.equal(await run(), null)
  assert.equal(s.comments.length, 0)
  assert.deepEqual(state.batch, before)
  s.comments.push(...listed)
  now = local(2, 8)
  assert.equal((await run())?.count, 1)
  assert.equal(s.comments.length, 1)
})

test('an ask the list cannot show is announced once it can, without another ask and after a restart', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  const counts: number[] = []
  let live = 1
  const open = (from: typeof state, mine: number) => runner(s.root, 'sora', s.statePath, from,
    {...s.board, list: () => live === mine ? s.board.list() : new Promise<never>(() => {})}, 'x', () => {}, batch => { counts.push(batch.count); return true })
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { t.mock.timers.tick(60_000); await flush() } }
  s.failed.push('demo')
  s.send('【質問】一覧に出せない')
  s.send('【質問】一覧に出せる', {team: 'other'})
  const one = open(state, 1)
  one.look()
  await pass(3 * 60)
  assert.deepEqual(counts, [1]) // only the other team, and no repeat while demo stays unreadable
  assert.equal(loadState(s.statePath)?.left.length, 1)
  live = 2
  open(s.open(), 2).look()
  s.failed.length = 0
  await pass(20)
  assert.deepEqual(counts, [1, 1])
  assert.deepEqual(loadState(s.statePath)?.left, [])
  await pass(3 * 60)
  assert.equal(s.comments.length, 2)
  assert.notEqual(s.comments[0], s.comments[1])
})

test('an ask that is listed although its team is in failed is announced at once', async t => {
  const s = setup(t)
  const state = s.open()
  s.failed.push('demo')
  s.calls.push({key: s.send('【質問】読めた分'), team: 'demo'})
  s.send('【質問】読めなかった分')
  assert.equal((await s.run(state))?.count, 1)
  assert.equal(state.left.length, 1)
})

test('an ask missing from a list without failures waits until it is listed, and is announced once', async t => {
  const s = setup(t)
  const state = s.open()
  s.failed.push('demo')
  const key = s.send('【質問】読み取りの途中に届いた')
  assert.equal(await s.run(state), null)
  s.failed.length = 0
  s.hidden.add(key) // the team reads fine again, but the list is older than the ask
  const again = s.open()
  assert.equal(await s.run(again), null)
  assert.equal(s.comments.length, 0)
  assert.deepEqual(loadState(s.statePath)?.left.map(ask => ask.key), [key])
  s.hidden.clear()
  assert.equal((await s.run(again))?.count, 1)
  assert.equal(await s.run(again), null)
  assert.equal(s.comments.length, 1)
})

test('without any failure, a listed ask goes first and a missing one follows by itself', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  const counts: number[] = []
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', () => {}, batch => { counts.push(batch.count); return true })
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { t.mock.timers.tick(60_000); await flush() } }
  s.send('【質問】載っている')
  s.hidden.add(s.send('【質問】まだ載っていない'))
  look()
  await pass(5)
  assert.deepEqual(counts, [1])
  s.hidden.clear()
  await pass(50)
  assert.deepEqual(counts, [1]) // the spacing holds
  await pass(3 * 60)
  assert.deepEqual(counts, [1, 1])
})

test('asks that are done or too old for the list are neither announced nor kept', async t => {
  const s = setup(t)
  const state = s.open()
  s.settled.push(s.send('【質問】済み'))
  s.hidden.add(s.send('【質問】一覧に載らないまま'))
  const at = Date.parse('2026-01-01T00:00:00Z')
  const run = (now: number) => wake(s.root, 'sora', s.statePath, state, s.board, 'x', () => now)
  assert.equal(await run(at + 7 * 86400_000), null)
  assert.equal(state.left.length, 1)
  assert.equal(await run(at + 7 * 86400_000 + 1), null)
  assert.equal(state.left.length, 0)
  assert.equal(s.comments.length, 0)
})

test('the monitor tells done asks apart, and they stay out of the list', async t => {
  const item = (key: string, done: boolean) => ({key, team: 'demo', from: 'umi', at: new Date().toISOString(), body: '【質問】届きますか', done})
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({items: [item('1', false), item('2', true)], missing: [], failed: []})))
  const {list, settled} = await githubBoard('o/r', 3, 'a/pc.json').list()
  assert.deepEqual(list.calls.map(call => call.key), ['1'])
  assert.deepEqual(settled, ['2'])
  assert.doesNotMatch(JSON.stringify(list), /settled|"2"/)
})

test('a new ask does not wait for the ones that cannot be shown', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', () => {}, () => true)
  const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { t.mock.timers.tick(60_000); await flush() } }
  s.failed.push('demo')
  s.send('【質問】一覧に出せない')
  look()
  await pass(30) // by now it is tried every 15 minutes
  assert.equal(s.comments.length, 0)
  s.send('【質問】ほかのチーム', {team: 'other'})
  look()
  await pass(1)
  assert.equal(s.comments.length, 1)
})

test('a comment that is not listed is posted again only after 10 minutes', async t => {
  const s = setup(t)
  s.open()
  s.send('【質問】届きますか')
  s.fail.after = true
  await assert.rejects(s.run())
  s.fail.after = false
  const listed = s.comments.splice(0) // accepted, not listed yet
  s.later(relistMs - 1)
  await assert.rejects(s.run(), /not listed yet/)
  assert.equal(s.comments.length, 0)
  s.comments.push(...listed) // listed late: found without waiting
  await s.run()
  assert.equal(s.comments.length, 1)
  s.send('【質問】次')
  s.fail.before = true
  await assert.rejects(s.run())
  s.fail.before = false
  s.later(relistMs)
  await s.run()
  assert.equal(s.comments.length, 2)
})

test('when the final save fails, the same batch is finished and the next ask waits its turn', async t => {
  const s = setup(t)
  const state = s.open()
  s.send('【質問】1件目')
  const blocker = s.statePath + '.tmp'
  const comment = s.board.comment
  s.board.comment = async body => { await comment(body); mkdirSync(blocker) }
  await assert.rejects(s.run(state))
  assert.equal(s.comments.length, 1)
  assert.deepEqual(state, loadState(s.statePath)) // memory did not run ahead of the disk
  s.board.comment = comment
  s.send('【質問】2件目')
  rmdirSync(blocker)
  assert.equal((await s.run(state))?.count, 1)
  assert.equal(s.comments.length, 1)
  assert.equal(pending(s.root, 'sora', state).found, true)
})

async function flush() { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

test('a store that could not be read is read again without another change', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  const lines: string[] = []
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', line => lines.push(line), () => true)
  s.send('【質問】届きますか')
  const store = join(s.root, 'messages.db')
  renameSync(store, store + '.away')
  mkdirSync(store)
  look()
  assert.match(lines[0], /cannot be read: 1/)
  t.mock.timers.tick(60_000)
  rmdirSync(store)
  renameSync(store + '.away', store)
  t.mock.timers.tick(5 * 60_000)
  t.mock.timers.tick(settleMs)
  await flush()
  assert.equal(s.comments.length, 1)
})

test('one batch is sent even when its final save fails and another ask arrives', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  let batches = 0
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', () => {}, () => { batches++; return false })
  const blocker = s.statePath + '.tmp'
  const comment = s.board.comment
  s.board.comment = async body => { await comment(body); mkdirSync(blocker) }
  s.send('【質問】1件目')
  look()
  t.mock.timers.tick(settleMs)
  await flush()
  assert.deepEqual([s.comments.length, batches], [1, 0])
  rmdirSync(blocker)
  s.board.comment = comment
  s.send('【質問】2件目')
  look()
  for (let i = 0; i < 40; i++) { t.mock.timers.tick(60_000); await flush() }
  assert.deepEqual([s.comments.length, batches], [1, 1])
})

test('comments of two batches are at least the spacing apart', async t => {
  const s = setup(t)
  const state = s.open()
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1e12})
  const at: number[] = []
  const comment = s.board.comment
  s.board.comment = async body => { at.push(Date.now()); await comment(body) }
  const {look} = runner(s.root, 'sora', s.statePath, state, s.board, 'x', () => {}, () => true)
  s.send('【質問】1件目')
  look()
  for (let i = 0; i < 80; i++) { t.mock.timers.tick(60_000); await flush(); if (i === 1) { s.send('【質問】2件目'); look() } }
  assert.equal(at.length, 2)
  assert.ok(at[1] - at[0] >= spacingMs)
})

test('comments are spaced out', () => {
  assert.equal(due(1e12, 0), 1e12 + settleMs)
  assert.equal(due(1e12, 1e12 - 1000), 1e12 - 1000 + spacingMs)
})

test('the board file keeps its other fields and is not rewritten for a new time alone', async () => {
  const calls = [{key: '1', team: 'demo'}]
  const old = {summary: {n: 1}, orange_calls: {at: 'a', failed: [], calls}}
  assert.equal(merged(old, {at: 'b', failed: [], calls}), null)
  assert.deepEqual(merged(old, {at: 'b', failed: [], calls: []}), {summary: {n: 1}, orange_calls: {at: 'b', failed: [], calls: []}})
  const sent: {args: string[], input: any}[] = []
  const board = githubBoard('o/r', 3, 'a/pc.json', async (args, input) => {
    sent.push({args, input})
    return JSON.stringify({sha: 'abc', content: Buffer.from(JSON.stringify(old)).toString('base64')})
  })
  await board.publish({at: 'b', failed: [], calls: []})
  assert.equal(sent[1].input.sha, 'abc')
  assert.deepEqual(JSON.parse(Buffer.from(sent[1].input.content, 'base64').toString()).summary, {n: 1})
})

test('the marker is searched on every page', async () => {
  const board = githubBoard('o/r', 3, 'a/pc.json', async () => JSON.stringify([[{body: 'x'}], [{body: 'y <!-- m -->'}]]))
  assert.equal(await board.hasComment('<!-- m -->'), true)
  assert.equal(await board.hasComment('<!-- n -->'), false)
})
