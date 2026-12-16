import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {summary, busData} from './agmsg-monitor/check.mts'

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

test('outbound activity is retained without message content',()=>{
 const active={...flag,kind:'unread',active:true,body:'private'}
 const result=summary({at:0,groups:[{...data.groups[0],flags:[active]}]})
 assert.equal(result.candidates[0].active,true)
 assert.ok(!JSON.stringify(result).includes('private'))
})
