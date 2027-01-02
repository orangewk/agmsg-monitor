import test from 'node:test'
import assert from 'node:assert/strict'
import {scanRecords,summarize} from './empty-inbox.mts'
import * as decisions from './decisions.mts'

const now=Date.now(), base=now-180*3600000
const msg=(m:number,text:string,role='assistant')=>JSON.stringify({timestamp:new Date(base+m*60000),type:'response_item',payload:{type:'message',role,content:[{text}]}})
const prep='次便 [#41](https://github.com/example/demo/pull/41) の配備準備を完了しました。\n- #35 表示\n- #36 操作\n現在は **dev統合と初見試遊の判断待ち**です。本番は従来版を維持しています。'
const notice=msg(99,'[agmsg:1] New messages are waiting. Check your agmsg inbox.','user')
const wait=msg(121,'#42 は引き続き判断待ちです。本番への切替は行っていません。')
const done='**#42 本番配備完了です。** 初見試遊では2回とも最初の操作で説明に到達しました。\n[お知らせ](https://example.org/news/#2026-01-01) [配備記録](https://github.com/example/demo/pull/42#issuecomment-123)'
const replay=(...lines:string[])=>summarize(scanRecords(lines,'demo','runner'),now).decisions
const history=[msg(0,prep),notice,wait]
test('release after automatic delivery retires only the matching inferred wait',async()=>{
 const d=replay(...history,msg(159,done))
 assert.equal(d.pending?.at,base)
 await decisions.reconcileDeployment(d,async(repo,source,release,start,end)=>{
   assert.deepEqual([repo,source,release,start,end],['example/demo','41','42',base,base+159*60000])
   return true
 })
 assert.equal(d.pending,undefined)
 assert.equal(d.last,undefined)
})
test('notifications, missing or unrelated evidence leave the wait intact',async()=>{
 for(const report of ['',done.replace('到達しました','到達しませんでした'),done.replace('本番配備完了','本番配備予定'),done.replace('example/demo','example/other'),done+' 判断待ちです。',done.replace('#42 本番','#43 本番')]){
   const d=replay(...history,msg(159,report))
   await decisions.reconcileDeployment(d,async()=>true)
   assert.equal(d.pending?.at,base,report)
 }
 const d=replay(...history,msg(159,done))
 await decisions.reconcileDeployment(d,async()=>false)
 assert.equal(d.pending?.at,base)
 assert.ok(!JSON.stringify(d).includes('試遊'))
})


test('a different transcript, a new question and conflicting numbers are not evidence',async()=>{
 const other=replay(msg(159,done))
 const original=replay(...history)
 const newer=replay(...history,msg(159,done),msg(161,'次の作業です','user'),msg(162,'公開してよいですか？'))
 const conflict=replay(...history,msg(159,done+' #99 の結果です。'))
 for(const view of [other,original,newer,conflict]){
   const before=view.pending
   await decisions.reconcileDeployment(view,async()=>assert.fail('unrelated report reached Git'))
   assert.equal(view.pending,before)
 }
 assert.equal(newer.pending?.at,base+162*60000)
})
