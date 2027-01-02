import test from 'node:test'
import assert from 'node:assert/strict'
import fs, {copyFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {summary, busData, busSummary, busCalls, pcCalls, callOf, subjectOf} from './agmsg-monitor/check.mts'

const flag = {kind:'reply', from:'a', to:'b', at:'2026-01-01T00:00:00Z', count:1}
const data = {at:0, groups:[
  {team:'one', members:['private'], messages:['private'], unread:0, flags:[{...flag, body:'private'}]},
  {team:'two', members:[], messages:null, unread:null, flags:[]}
]}
test('only selected metadata leaves the client', () => {
  assert.deepEqual(summary(data), {at:new Date(0).toISOString(), checked:2,
    incomplete:[{team:'two',missing:['messages','unread']}], candidates:[{team:'one', ...flag}]})
})
test('team selection and unknown team', () => {
  assert.deepEqual(summary(data,'two').candidates, [])
  assert.throws(() => summary(data,'missing'))
})

test('a cloned bus gives reply candidates and marks unread as unknown', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bus-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, 'events', 'home'), {recursive: true})
  mkdirSync(join(dir, 'events', '.hidden'))
  const sent = (id: string, from: string, to: string, at: string, body: string) =>
    JSON.stringify({type:'message_sent', id, env:from+'-env', team:'home', from, to, body, created_at:at})
  writeFileSync(join(dir, 'events', 'home', 'a-env.202601.jsonl'), [
    sent('1', 'a', 'b', '2026-01-01T00:00:00Z', '【依頼】private'),
    sent('1', 'a', 'b', '2026-01-01T00:00:00Z', '【依頼】private'),
    'not json',
    'null',
    JSON.stringify({type:'message_read', ref:'1', at:'2026-01-01T00:01:00Z', env:'b-env'}),
    sent('2', 'c', 'a', '2026-01-01T00:00:00Z', '質問？'),
    ''
  ].join('\n'))
  writeFileSync(join(dir, 'events', 'home', 'c-env.202601.jsonl'),
    sent('3', 'a', 'c', '2026-01-01T00:05:00Z', '回答') + '\n')
  const data = busData(dir, Date.parse('2026-01-01T01:00:00Z'))
  assert.deepEqual(data.groups.map(g => g.team), ['home'])
  assert.equal(data.groups[0].messages?.length, 3)
  assert.ok(!JSON.stringify(data).includes('private'))
  assert.deepEqual(summary(data), {at:'2026-01-01T01:00:00.000Z', checked:1,
    incomplete:[{team:'home', missing:['members', 'unread']}],
    candidates:[{team:'home', kind:'reply', from:'a', to:'b', at:'2026-01-01T00:00:00Z', count:1}]})
})

// Under a git hook GIT_DIR points at the real repository. Never let a test commit there.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))

test('bus output separates no candidates from unknown and dates the clone HEAD', t => {
  const root = mkdtempSync(join(tmpdir(), 'bus-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {encoding: 'utf8',
    env: {...cleanEnv(), GIT_AUTHOR_DATE: '2025-12-01T09:00:00+09:00', GIT_COMMITTER_DATE: '2025-12-01T09:00:00+09:00'}}).trim()
  const make = (dir: string) => {
    mkdirSync(join(dir, 'events', 'home'), {recursive: true})
    writeFileSync(join(dir, 'events', 'home', 'x.202512.jsonl'), JSON.stringify({type: 'message_sent', id: '1',
      from: 'a', to: 'b', body: '【完了】private', created_at: '2025-12-01T00:00:00Z'}) + '\n')
  }
  const now = Date.parse('2026-01-01T00:00:00Z')
  const scope = {computed: ['reply', 'repeat'], not_computed: ['unread', 'mutual', 'members'], partial: [] as string[]}
  const unknown = {head: null, committed_at: null}

  const clone = join(root, 'clone')
  make(clone)
  git(clone, 'init', '-q')
  assert.deepEqual(busSummary(clone, 'home', now).bus, unknown) // no commit yet
  git(clone, 'add', '.')
  git(clone, 'commit', '-q', '-m', 'bus')
  const out = busSummary(clone, 'home', now)
  // No candidates, yet unread stays unknown, and an old commit is dated by itself, not by the run.
  assert.deepEqual(out, {at: '2026-01-01T00:00:00.000Z', checked: 1,
    incomplete: [{team: 'home', missing: ['members', 'unread']}], candidates: [], scope,
    bus: {head: git(clone, 'rev-parse', 'HEAD'), committed_at: '2025-12-01T00:00:00.000Z'}})

  // The files on disk are read, so an uncommitted ask shows up under the same HEAD.
  writeFileSync(join(clone, 'events', 'home', 'y.202512.jsonl'), JSON.stringify({type: 'message_sent', id: '2',
    from: 'a', to: 'b', body: '【依頼】private', created_at: '2025-12-01T00:01:00Z'}) + '\n')
  const dirty = busSummary(clone, 'home', now)
  assert.equal(dirty.candidates.length, 1)
  assert.deepEqual(dirty.bus, out.bus)

  // A broken line is skipped, and its team is named so that zero candidates is not read as all clear.
  mkdirSync(join(clone, 'events', 'torn'))
  writeFileSync(join(clone, 'events', 'torn', 'x.202512.jsonl'), '{"type":"message_sent","id":"1","from":"a"')
  assert.deepEqual(busSummary(clone, 'torn', now).candidates, [])
  assert.deepEqual(busSummary(clone, 'torn', now).scope.partial, ['torn'])
  assert.deepEqual(busSummary(clone, 'home', now).scope.partial, [])

  // The command line ignores GIT_DIR and a git.exe planted in the bus.
  if (process.platform === 'win32') copyFileSync(join(process.env.SystemRoot!, 'System32', 'hostname.exe'), join(clone, 'git.exe'))
  const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([name]) => !/^NoDefaultCurrentDirectoryInExePath$/i.test(name)))
  const cli = (extra = {}) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('./agmsg-monitor/check.mts', import.meta.url)), '--bus', '.', 'home'],
    {cwd: clone, encoding: 'utf8', env: {...env, ...extra}}))
  assert.deepEqual(cli({GIT_DIR: join(root, 'missing')}).bus, out.bus)
  assert.deepEqual(cli({PATH: root, Path: root}).bus, unknown) // git not installed

  // A partial clone without the HEAD commit stays unknown instead of fetching it.
  const origin = join(root, 'origin'), partial = join(root, 'partial')
  make(origin)
  git(origin, 'init', '-q')
  git(origin, 'config', 'uploadpack.allowFilter', 'true')
  git(origin, 'add', '.')
  git(origin, 'commit', '-q', '-m', 'bus')
  git(root, 'clone', '-q', '--no-local', '--filter=blob:none', pathToFileURL(origin).href, partial)
  assert.equal(busSummary(partial, 'home', now).bus.head, git(partial, 'rev-parse', 'HEAD')) // nothing missing
  const pack = join(partial, '.git', 'objects', 'pack')
  rmSync(pack, {recursive: true, force: true})
  mkdirSync(pack)
  assert.deepEqual(busSummary(partial, 'home', now).bus, unknown)
  assert.deepEqual(readdirSync(pack), [])

  // A replaced HEAD is still dated by the real commit.
  const other = execFileSync('git', ['-C', origin, '-c', 'user.name=t', '-c', 'user.email=t@example.com',
    'commit-tree', '-m', 'newer', 'HEAD^{tree}'], {encoding: 'utf8',
    env: {...cleanEnv(), GIT_AUTHOR_DATE: '2025-12-31T00:00:00Z', GIT_COMMITTER_DATE: '2025-12-31T00:00:00Z'}}).trim()
  git(origin, 'replace', 'HEAD', other)
  assert.deepEqual(busSummary(origin, 'home', now).bus,
    {head: git(origin, 'rev-parse', 'HEAD'), committed_at: '2025-12-01T00:00:00.000Z'})

  // Plain directories work, and never borrow the HEAD of a repository around them.
  const plain = join(root, 'plain'), nested = join(clone, 'copy')
  for (const dir of [plain, nested]) {
    make(dir)
    const result = busSummary(dir, undefined, now)
    assert.equal(result.checked, 1)
    assert.deepEqual(result.scope, scope)
    assert.deepEqual(result.bus, unknown)
  }
  assert.ok(!('scope' in summary(data)) && !('bus' in summary(data)))
})

test('asks to a person keep only tag, refs and timing', () => {
  const now = Date.parse('2026-01-08T00:00:00Z')
  const data = {missing:['quiet'], failed:[], items:[
    {key:'k1', team:'one', from:'a', at:'2026-01-07T00:00:00Z', body:'【承認】private PR #42 をマージしてよいですか？', done:false},
    {key:'k2', team:'one', from:'b', at:'2026-01-07T01:00:00Z', body:'【判断】private', done:true},
    {key:'k3', team:'two', from:'c', at:'2026-01-07T02:00:00Z', body:'【完了】private?', done:false},
    {key:'k4', team:'two', from:'d', at:'2025-12-01T00:00:00Z', body:'【質問】private', done:false},
    {key:'k5', team:'two', from:'e', at:'2026-01-07T03:00:00Z', body:'private でよいですか？', done:false, evidence:{at:1, report:'private'}},
    {key:'k6', team:'two', from:'f', at:'2026-01-07T04:00:00Z', body:'private', done:false},
    {key:'k7', team:'two', from:'g', at:'2026-01-01T00:00:00Z', body:'【相談】private', done:false},
    {key:'k8', team:'two', from:'h', at:'2025-12-31T23:59:59Z', body:'【相談】private', done:false},
    {key:'k9', team:'two', from:'i', at:'2026-01-08T00:00:05Z (private)', body:'【確認】private', done:false},
    {key:'k10', team:'two', from:'j', at:'2026-01-08 00:00:05 (private)', body:'【確認】private ' +
      [1, 2, 3, 4].map(n => `https://github.com/o/r/pull/${n}`).join(' '), done:false}
  ]}
  const out = pcCalls(data, now)
  assert.ok(!JSON.stringify(out).includes('private'))
  assert.deepEqual(out.calls, [
    {team:'two', from:'g', at:'2026-01-01T00:00:00.000Z', tag:'相談', subject:null, refs:[], key:'k7', maybe_answered:false},
    {team:'one', from:'a', at:'2026-01-07T00:00:00.000Z', tag:'承認', subject:null, refs:['PR #42'], key:'k1', maybe_answered:false},
    {team:'two', from:'e', at:'2026-01-07T03:00:00.000Z', tag:'?', subject:null, refs:[], key:'k5', maybe_answered:true},
    // Slightly ahead of now, with text after the time: listed, and only the time is kept.
    {team:'two', from:'j', at:new Date('2026-01-08 00:00:05').toISOString(), tag:'確認', subject:null,
      refs:[1, 2, 3].map(n => `https://github.com/o/r/pull/${n}`), key:'k10', maybe_answered:false}
  ])
  assert.deepEqual(out.missing, ['quiet'])
})

test('an ask shows only the subject its sender marked', t => {
  const at = '2026-01-01T00:00:00Z'
  const call = callOf('t', 'a', at, '【判断】件名: PR #42 のマージ\nprivate body', 'k')
  assert.deepEqual([call?.subject, call?.refs], ['PR #42 のマージ', ['PR #42']])
  assert.ok(!JSON.stringify(call).includes('private'))
  assert.equal(subjectOf('【承認】　件名：配備の時刻\r\nprivate'), '配備の時刻')
  assert.equal(subjectOf('【質問】件名: ' + 'あ'.repeat(40)), 'あ'.repeat(40))
  assert.equal(subjectOf('【相談】件名: orangewk/agmsg-monitor#42 の件'), 'orangewk/agmsg-monitor#42 の件')
  assert.equal(subjectOf('【判断】件名: ＡＰＩ①の確認'), 'ＡＰＩ①の確認') // left as written
  assert.equal(subjectOf('【判断】件名: ' + '㍿'.repeat(11)), '㍿'.repeat(11))
  for (const plain of ['task-list の data 更新', 'Bearer 認証の確認', 'Bearer token の更新', 'data: 更新確認', 'file: 名前の変更', 'mailto: の扱い', 'SK-II の件', 'v1.9.6/v1.9.5 の比較'])
    assert.equal(subjectOf('【判断】件名: ' + plain), plain)
  // Both sources carry it.
  const ask = {key:'k', team:'t', from:'a', at, body:'【判断】件名: 配備確認\nprivate'}
  assert.equal(pcCalls({items:[ask]}, Date.parse(at)).calls[0].subject, '配備確認')
  const dir = mkdtempSync(join(tmpdir(), 'bus-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, 'events', 't'), {recursive: true})
  writeFileSync(join(dir, 'events', 't', 'x.202601.jsonl'),
    JSON.stringify({type:'message_sent', id:'1', from:'a', to:'orange', body:ask.body, created_at:at}) + '\n')
  assert.equal(busCalls(dir, 'orange', Date.parse(at)).calls[0].subject, '配備確認')
  for (const text of [
    '\n【判断】件名: private', '【判断】件名: \u2028private', '【判断】件名: data:text/plain,hello', '【判断】件名: 利用者@例え.テスト',
    '【判断】件名: file:C:/draft.txt', '【判断】件名: file:/tmp/x', '【判断】件名: mailto:?subject=internal', '【判断】件名: javascript:void(0)',
    '【判断】件名: Bearer abc123XYZ', '【判断】件名: sk-abc123',
    '【判断】private', '【判断】private 件名: x', '【判断】\n件名: private', '件名: private', '【報告】件名: private',
    '【判断】件名:', '【判断】件名: \nprivate', '【判断】件名: ' + 'あ'.repeat(41),
    '【判断】件名: https://claude.ai/code/private', '【判断】件名: ｈｔｔｐｓ：／／example.com', '【判断】件名: claude.ai/code/private',
    '【判断】件名: www.example.com', '【判断】件名: a@example.com に送る', '【判断】件名: ghp_' + 'a1'.repeat(16), '【判断】件名: x\u202ey'
  ]) assert.equal(subjectOf(text), null, JSON.stringify(text))
})

test('a cloned bus resolves an ask only by an explicit reply', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bus-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, 'events', 'home'), {recursive: true})
  const sent = (id: string, from: string, to: string, at: string, body: string, extra = {}) =>
    JSON.stringify({type:'message_sent', id, env:from+'-env', team:'home', from, to, body, at, created_at:at, ...extra})
  writeFileSync(join(dir, 'events', 'home', 'x.202601.jsonl'), [
    sent('1', 'a', 'orange', '2026-01-01T00:00:00Z', '【判断】private A か B か'),
    sent('2', 'a', 'orange', '2026-01-01T00:01:00Z', '【承認】private PR #7'),
    sent('3', 'orange', 'a', '2026-01-01T00:10:00Z', 'A で', {reply_to:'1'}),
    sent('4', 'b', 'orange', '2026-01-01T00:02:00Z', '【質問】private'),
    sent('5', 'orange', 'b', '2026-01-01T00:12:00Z', '別件の連絡'),
    sent('6', 'c', 'orange', '2026-01-01T00:20:00Z', '【報告】private'),
    sent('7', 'c', 'omi', '2026-01-01T00:20:00Z', '【判断】private'),
    sent('8', 'd', 'orange', '2026-01-01T00:30:00Z', '【質問】private'),
    sent('9', 'orange', 'd', '2026-01-01T00:31:00Z', '回答', {ref:'8'})
  ].join('\n') + '\n')
  const out = busCalls(dir, 'orange', Date.parse('2026-01-01T01:00:00Z'))
  assert.ok(!JSON.stringify(out).includes('private'))
  // One of two asks answered: only that one goes. An unrelated message keeps the ask, flagged.
  assert.deepEqual(out.calls.map(({from, tag, refs, maybe_answered}) => ({from, tag, refs, maybe_answered})), [
    {from:'a', tag:'承認', refs:['PR #7'], maybe_answered:true},
    {from:'b', tag:'質問', refs:[], maybe_answered:true}
  ])
  assert.match(out.calls[0].key, /^[a-f0-9]{64}$/)
  assert.throws(() => busCalls(dir, '../x'))
  assert.deepEqual(out.missing, [])
  const typo = busCalls(dir, 'oragne', Date.parse('2026-01-01T01:00:00Z'))
  assert.deepEqual([typo.calls, typo.missing], [[], ['home']])
  rmSync(join(dir, 'events', 'home'), {recursive: true})
  assert.throws(() => busCalls(dir, 'orange'))
})

test('a cloned bus reports teams it could not read in full', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bus-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  // The fields agmsg itself exports: no reply_to and no ref on message_sent.
  const sent = (id: string, from: string, to: string, at: string, body: string) =>
    JSON.stringify({type:'message_sent', id, env:'x', team:'t', from, to, body, created_at:at})
  const ask = (from: string) => sent('1', from, 'orange', '2026-01-01T00:00:00Z', '【判断】private')
  const write = (team: string, ...lines: string[]) => {
    mkdirSync(join(dir, 'events', team), {recursive: true})
    writeFileSync(join(dir, 'events', team, 'x.202601.jsonl'), lines.join('\n') + '\n')
  }
  write('answered', ask('a'), sent('2', 'orange', 'a', '2026-01-01T00:05:00Z', 'A で'),
    JSON.stringify({type:'message_read', ref:'1', at:'2026-01-01T00:01:00Z', env:'x'}))
  write('japanese', ask('担当 一'))
  write('lower', sent('1', 'a', 'orange', '2026-01-01t00:00:00z', '【判断】private'))
  write('torn', ask('b'), ask('c').slice(0, 60))
  write('noid', JSON.stringify({type:'message_sent', from:'a', to:'orange', body:'【判断】private', created_at:'2026-01-01T00:00:00Z'}))
  write('badname', ask('https://claude.ai/code/private'), sent('2', 'd', 'orange', '2026-01-01T00:00:00Z', '【質問】private'))
  write('quiet', sent('1', 'a', 'b', '2026-01-01T00:00:00Z', 'private'))
  mkdirSync(join(dir, 'link', 'events', 'home'), {recursive: true})
  writeFileSync(join(dir, 'link', 'events', 'home', 'x.202601.jsonl'),
    [ask('https://claude.ai/code/private'), sent('2', 'a', 'orange', '2026-01-01 00:00:00 (private)', '【判断】')].join('\n') + '\n')
  write('same', ask('a'), sent('2', 'orange', 'a', '2026-01-01T00:00:00Z', 'A で')) // agmsg stores whole seconds
  write('nobody', JSON.stringify({type:'message_sent', id:'1', from:'a', to:'orange', body:1, created_at:'2026-01-01T00:00:00Z'}))
  write('duplicate', ask('a'), JSON.stringify({type:'message_sent', id:'1', from:'a', to:'orange', created_at:{toString:null}}))
  write('unreadable', ask('e'))
  mkdirSync(join(dir, 'events', 'unreadable', 'y.202601.jsonl')) // a directory cannot be read as a file
  const out = busCalls(dir, 'orange', Date.parse('2026-01-01T01:00:00Z'))
  assert.ok(!JSON.stringify(out).includes('private'))
  assert.deepEqual(out.calls.map(c => [c.team, c.from, c.maybe_answered]).sort(),
    [['answered', 'a', true], ['badname', 'd', false], ['duplicate', 'a', false], ['japanese', '担当 一', false],
      ['lower', 'a', false],
      ['same', 'a', true], ['torn', 'b', false], ['unreadable', 'e', false]])
  assert.deepEqual(out.failed, ['badname', 'nobody', 'noid', 'torn', 'unreadable'])
  assert.deepEqual(out.missing, ['quiet'])
  // The same when a whole team directory cannot be listed, for example removed during the run.
  const real = fs.readdirSync
  const restore = () => { fs.readdirSync = real; syncBuiltinESMExports() }
  t.after(restore)
  fs.readdirSync = ((path: string, ...rest: []) => {
    if (path === join(dir, 'events', 'japanese')) throw new Error('ENOENT')
    return real(path, ...rest)
  }) as typeof real
  syncBuiltinESMExports()
  const gone = busCalls(dir, 'orange', Date.parse('2026-01-01T01:00:00Z'))
  restore()
  assert.deepEqual(gone.failed, ['badname', 'japanese', 'nobody', 'noid', 'torn', 'unreadable'])
  assert.deepEqual(gone.calls.length, out.calls.length - 1)
  // A link in a sender field or text after a time does not leave through the candidates either.
  assert.deepEqual(busData(join(dir, 'link'), Date.parse('2026-01-01T01:00:00Z')).groups[0].flags, [])
  // Counting candidates still stops on an unreadable file, and ignores a broken repeat of a known id.
  assert.throws(() => busData(dir))
  rmSync(join(dir, 'events', 'unreadable'), {recursive: true})
  assert.equal(busData(dir).groups.find(g => g.team === 'duplicate')?.messages?.length, 1)
})

test('outbound activity is retained without message content',()=>{
 const active={...flag,kind:'unread',active:true,body:'private'}
 const result=summary({at:0,groups:[{...data.groups[0],flags:[active]}]})
 assert.equal(result.candidates[0].active,true)
 assert.ok(!JSON.stringify(result).includes('private'))
})
