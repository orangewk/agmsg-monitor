import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { due, githubBoard, loadState, merged, pending, spacingMs, settleMs, start, wake, type Board } from './wake.mts'

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agmsg-wake-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const statePath = join(root, 'state', 'wake.json')
  let next = 0
  const send = (body: string, {to = 'sora', from = 'umi', store = 'messages.db'} = {}) => {
    mkdirSync(dirname(join(root, store)), {recursive: true})
    const db = new DatabaseSync(join(root, store))
    db.exec(`CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, id TEXT, team TEXT,
      from_agent TEXT, to_agent TEXT, body TEXT, at TEXT)`)
    db.prepare("INSERT INTO events (type,id,team,from_agent,to_agent,body,at) VALUES ('message_sent',?,'demo',?,?,?,'2026-01-01T00:00:00Z')")
      .run(`id-${next++}`, from, to, body)
    db.close()
  }
  const comments: string[] = []
  const fail = {list: false, publish: false, before: false, after: false, lookup: false}
  let published = 0
  const board: Board = {
    async list() { if (fail.list) throw new Error('list'); return {at: 'now'} },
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
  const run = (state = open()) => wake(root, 'sora', statePath, state, board, 'nami: {count} new')
  return {root, statePath, send, comments, fail, board, open, run, published: () => published}
}

test('asks that were there before the first run wake no one', async t => {
  const s = setup(t)
  s.send('【判断】件名: 前からある依頼')
  const state = s.open()
  assert.equal(pending(s.root, 'sora', state), false)
  assert.equal(await s.run(state), null)
  assert.equal(s.comments.length, 0)
})

test('only asks to the recipient wake, and several become one comment without their text', async t => {
  const s = setup(t)
  const state = s.open()
  s.send('【完了】終わりました')
  s.send('【判断】別の人宛て', {to: 'nagi'})
  s.send('【判断】自分から自分', {from: 'sora'})
  assert.equal(pending(s.root, 'sora', state), false)
  s.send('【判断】件名: 秘密の件')
  s.send('【承認】もう1件', {store: 'teams/other/messages.db'})
  assert.equal(pending(s.root, 'sora', state), true)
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
  assert.equal(pending(s.root, 'sora', s.open()), true)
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

test('comments are spaced out', () => {
  assert.equal(due(1_000_000, 0), 1_000_000 + settleMs)
  assert.equal(due(1_000_000, 999_000), 999_000 + spacingMs)
})

test('the board file keeps its other fields and is not rewritten for a new time alone', async () => {
  const old = {summary: {n: 1}, orange_calls: {at: 'a', calls: [1]}}
  assert.equal(merged(old, {at: 'b', calls: [1]} as never), null)
  assert.deepEqual(merged(old, {at: 'b', calls: []} as never), {summary: {n: 1}, orange_calls: {at: 'b', calls: []}})
  const sent: {args: string[], input: any}[] = []
  const board = githubBoard('o/r', 3, 'a/pc.json', async (args, input) => {
    sent.push({args, input})
    return JSON.stringify({sha: 'abc', content: Buffer.from(JSON.stringify(old)).toString('base64')})
  })
  await board.publish({at: 'b', calls: []} as never)
  assert.equal(sent[1].input.sha, 'abc')
  assert.deepEqual(JSON.parse(Buffer.from(sent[1].input.content, 'base64').toString()).summary, {n: 1})
})

test('the marker is searched on every page', async () => {
  const board = githubBoard('o/r', 3, 'a/pc.json', async () => JSON.stringify([[{body: 'x'}], [{body: 'y <!-- m -->'}]]))
  assert.equal(await board.hasComment('<!-- m -->'), true)
  assert.equal(await board.hasComment('<!-- n -->'), false)
})
