import test from 'node:test'
import assert from 'node:assert/strict'
import {events,responseFor} from './reply-history.mts'

const now=Date.now(),t=now-3600000
const call={team:'garden',from:'iris',key:'abc',at:new Date(t).toISOString(),body:'【判断】件名: #123 花壇の設置と予算\n設置範囲と予算の回答をお願いします'}
const row=(ms:number,payload:object)=>events(JSON.stringify({type:'response_item',timestamp:new Date(t+ms),payload}))
const sent=row(-9000,{type:'custom_tool_call',input:'./send.sh garden operator '+call.body})
const ask=row(-35*60000,{type:'function_call',name:'request_user_input_async',call_id:'one',
  arguments:JSON.stringify({questions:[{title:'#123 花壇の設置範囲は？'},{title:'予算は？'}]})})
const user=(s:string)=>row(10000,{type:'message',role:'user',content:[{text:s}]})
const answer=(index:number,answer:string,id='one')=>user('<send_user_message_question_reply>\n'+JSON.stringify([{answer,questionItemId:JSON.stringify(['request_user_input_async',id,index])}])+'\n</send_user_message_question_reply>')
const first=answer(0,'南側のみ'),last=answer(1,'千円まで')
const base=[...sent,...ask,...first]
test('delayed send and separate replies require all questions and export only the reply time',()=>{
  assert.equal(responseFor(call,base,now),undefined)
  assert.equal(responseFor(call,[...sent,...ask,...user('花壇の設置を実施してください')],now),undefined)
  assert.equal(responseFor(call,[...sent,...user('花壇の設置を実施してよいとは言ってない')],now),undefined)
  assert.deepEqual(responseFor(call,[...base,...last],now),{source:'response',reply:t+10000})
  assert.equal(responseFor(call,[...ask,...first,...last],now),undefined)
  assert.equal(responseFor(call,[...base,...last],t),undefined)
})
test('deferred attendance, missing answers, automatic wakes and unrelated progress stay open',()=>{
  for(const rest of [answer(1,'明日まで保留'),answer(1,'別件','other'),user('[agmsg:abc] New messages are waiting. Check your agmsg inbox.'),user('物語の表示不具合は推奨で進めてください'),user('#456 花壇の設置を実施してください'),[...last,...answer(1,'再検討')]])
    assert.equal(responseFor(call,[...base,...rest],now),undefined)
})
test('a single annotated approval must name the actual topic',()=>{
  const annotated=(text:string)=>user('# Response annotations\n<response-annotations>'+JSON.stringify([{text,annotation:'実施してよい'}])+'</response-annotations>')
  assert.ok(responseFor(call,[...sent,...annotated('花壇の設置と予算を確認中')],now))
  assert.equal(responseFor(call,[...sent,...annotated('別件の作業を確認中')],now),undefined)
})
