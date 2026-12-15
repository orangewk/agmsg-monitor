import test from 'node:test'
import assert from 'node:assert/strict'
import {scanRecords,summarize} from './empty-inbox.mts'

const now=Date.now()
const line=(ms:number,data:object)=>JSON.stringify({timestamp:new Date(now+ms),...data})
const codex=(ms:number,role:string,text:string)=>line(ms,{type:'response_item',payload:{type:'message',role,content:[{text}]}})
const ask=codex(-40000,'assistant','Private https://github.com/example/demo/pull/42?secret=hide をマージしてよいですか？')
const user=codex(-10000,'user','secret approval')
const tool=line(-3000,{type:'response_item',payload:{type:'function_call',arguments:'{}'}})
const read=(...lines:string[])=>summarize(scanRecords(lines,'test','demo'),now).decisions
test('Codex question exposes only metadata and expires',()=>{
  assert.deepEqual(read(ask).pending,{reason:'マージの判断',at:now-40000,refs:['https://github.com/example/demo/pull/42']})
  assert.equal(read(codex(-86400000,'assistant','マージしてよいですか？')).pending,undefined)
  assert.equal(read(ask,codex(-5,'assistant','マージ済みです。')).pending,undefined)
  assert.equal(read(ask,tool).pending,undefined)
})
test('time to input and next tool are separate observations',()=>{
  assert.equal(read(ask,user).pending,undefined)
  const state=read(ask,user,tool)
  assert.equal(state.last?.reply,now-10000)
  assert.equal(state.last?.action,now-3000)
  assert.ok(!JSON.stringify(state).includes('secret'))
  assert.equal(read(ask,codex(-10000,'user','[agmsg:1] New messages are waiting. Check your agmsg inbox.'),tool).last,undefined)
})
test('Claude Code: synthetic messages and sidechains are not human intervention',()=>{
  const a=line(-90000,{type:'assistant',message:{content:[{type:'text',text:'PR #7 のマージは承認待ちです。'}]}})
  const u=(turnOrigin:string)=>line(-30000,{type:'user',turnOrigin,message:{content:'ok'}})
  const b=line(-10000,{type:'assistant',message:{content:[{type:'tool_use',name:'Bash'}]}})
  assert.deepEqual(read(a).pending?.refs,['PR #7'])
  assert.equal(read(a,u('human'),b).last?.action,now-10000)
  assert.equal(read(a,u('peer'),b).last,undefined)
  assert.equal(read(a.replace('"assistant"','"assistant","isSidechain":true')).pending,undefined)
})

test('an inbox notification and check do not resolve a decision',()=>{
  const auto=codex(-30000,'user','[agmsg:1] New messages are waiting. Check your agmsg inbox.')
  const check=line(-20000,{type:'response_item',payload:{type:'function_call',arguments:'{}'}})
  const events=[ask,auto,check,codex(-15000,'assistant','No new messages.')]
  assert.equal(read(...events).pending?.at,now-40000)
  assert.equal(read(...events,user,tool).last?.reply,now-10000)
  assert.equal(read(ask,user,auto.replace(new Date(now-30000).toISOString(),new Date(now-5000).toISOString()),tool).last,undefined)
})
test('multi-part human input and commentary count once, no unrelated attribution',()=>{
  const answer=(...text:string[])=>line(-10000,{type:'user',turnOrigin:'human',message:{content:text.map(text=>({type:'text',text}))}})
  const step=codex(-4000,'assistant','確認します。')
  for(const reply of [answer('<ide_opened_file>demo','はい'),answer('はい','進めて')]){
    assert.equal(read(ask,reply,step,tool).last?.reply,now-10000)
  }
  assert.equal(read(ask,user,codex(-5000,'user','別件です'),tool).last,undefined)
})
test('a trailing URL is part of the question, but not a prior completed PR',()=>{
  const q=codex(-10,'assistant','PR #1 はマージ済み。マージしてよいですか？\nhttps://github.com/example/demo/pull/2')
  assert.deepEqual(read(q).pending?.refs,['https://github.com/example/demo/pull/2'])
  assert.equal(read(codex(-10,'assistant','他チームの承認待ちです。')).pending,undefined)
  assert.equal(read(codex(-10,'assistant','マージ結果を確認してください。')).pending,undefined)
})
test('do not attribute an unrelated tool after ten minutes or an automated wait',()=>{
  const late=line(600000,{type:'response_item',payload:{type:'function_call',arguments:'{}'}})
  const state=scanRecords([ask,user,late],'test','demo').decisions
  assert.equal(state.last,undefined)
  for(const text of ['マージはCIの完了を待ちます。','マージ済みです。詳細 https://example.org/path?q=1'])
    assert.equal(read(codex(-5,'assistant',text)).pending,undefined)
})
