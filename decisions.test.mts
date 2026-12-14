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
