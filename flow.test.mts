import test from 'node:test'
import assert from 'node:assert/strict'
import {findFlags} from './agmsg-monitor/flow.mts'
const now=Date.now()
const msg=(minutes:number,body='【依頼】確認',from='a',to='b')=>({from,to,at:new Date(now-minutes*60000).toISOString(),body})
test('unread threshold and no double counting',()=>{
  assert.deepEqual(findFlags([msg(14)],[msg(14)],now),[])
  const flags=findFlags([msg(15)],[msg(15),msg(2)],now)
  assert.equal(flags.length,1)
  assert.equal(flags[0].count,2)
  assert.equal(flags[0].kind,'unread')
  assert.ok(!JSON.stringify(flags).includes('確認'))
})
test('mutual unread is one pair',()=>{
  const flags=findFlags([], [msg(18),msg(19,'?','b','a')],now)
  assert.deepEqual(flags.map(f=>f.kind),['mutual'])
})
test('reply, reports, and people on another route',()=>{
  const reverse=msg(7,'回答','b','a')
  assert.deepEqual(findFlags([reverse,msg(20)],[],now),[])
  assert.deepEqual(findFlags([msg(20,'【報告】完了'),msg(33,'?','a','operator')],[],now),[])
  assert.equal(findFlags([msg(20),msg(2,'OK','b','c')],[],now)[0].kind,'reply')
})
test('three messages in one direction, never return their text',()=>{
  const repeated=[1,2,3].map(i=>msg(i,'同じ報告'))
  const flags=findFlags(repeated,[],now)
  assert.deepEqual(flags.map(f=>f.kind),['repeat'])
  assert.ok(!JSON.stringify(flags).includes('報告'))
  assert.deepEqual(findFlags([...repeated,msg(1.5,'回答','b','a')],[],now),[])
})

test('a fresh unread follow-up must not hide an older unanswered request',()=>{
  const messages=[msg(55),msg(1,'補足')]
  assert.deepEqual(findFlags(messages,[messages[1]],now).map(f=>f.kind),['reply'])
  assert.deepEqual(findFlags(messages,messages,now).map(f=>f.kind),['unread'])
  assert.deepEqual(findFlags([...messages,msg(-1,'回答','b','a')],[],now).map(f=>f.kind),['reply'])
})

test('later outbound activity is not proof of either a stalled worker or completion',()=>{
 const m=msg(2900),later=msg(1,'別件','b','c')
 assert.equal(findFlags([m,later],[m],now)[0].active,true)
 assert.equal(findFlags([m,later],[],now)[0].kind,'reply')
})
