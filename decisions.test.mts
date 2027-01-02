import test from 'node:test'
import assert from 'node:assert/strict'
import {scanRecords,summarize} from './empty-inbox.mts'

test('an inferred operation is fixed vocabulary, never conversation text',()=>{
  const pending=read(codex(-5,'assistant','secret PR #12 を配備してもよいですか？')).pending
  assert.equal(pending?.operation,'配備')
  assert.deepEqual(pending?.refs,['PR #12'])
  assert.ok(!JSON.stringify(pending).includes('secret'))
  assert.equal(read(codex(-5,'assistant','停止せず再開してもよいですか？')).pending?.operation,undefined)
})
const now=Date.now()
const line=(ms:number,data:object)=>JSON.stringify({timestamp:new Date(now+ms),...data})
const codex=(ms:number,role:string,text:string)=>line(ms,{type:'response_item',payload:{type:'message',role,content:[{text}]}})
const ask=codex(-40000,'assistant','Private https://github.com/example/demo/pull/42?secret=hide をマージしてよいですか？')
const user=codex(-10000,'user','はい、進めてください secret')
const tool=line(-3000,{type:'response_item',payload:{type:'function_call',arguments:'{}'}})
const read=(...lines:string[])=>summarize(scanRecords(lines,'test','demo'),now).decisions
test('Codex question exposes only metadata across days',()=>{
  assert.deepEqual(read(ask).pending,{reason:'マージの判断',at:now-40000,refs:['https://github.com/example/demo/pull/42']})
  assert.ok(read(codex(-86400000,'assistant','マージしてよいですか？')).pending)
  assert.equal(read(ask,codex(-5,'assistant','マージ済みです。')).pending,undefined)
  assert.ok(read(ask,tool).pending)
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

test('a follow-up question or unrelated operation does not answer the request',()=>{
 const follow=codex(-20000,'user','どうやって起動したの？')
 assert.ok(read(ask,follow,tool,codex(-1,'assistant','端末からです。')).pending)
 assert.ok(read(ask,codex(-12000,'user','別件です'),tool).pending)
 assert.ok(read(ask,tool).pending)
})
test('runner and budget waits survive a day',()=>{
 for(const text of ['ランナーのモデル指定だけ待っています。','予算の回答待ちです。','2件が裁定待ちです。'])
   assert.ok(read(codex(-172800000,'assistant',text)).pending,text)
})
test('a review hold is separate from a human decision and follows the PR',()=>{
 const hold=codex(-50000,'assistant','PR #42はレビューで一旦マージ保留です。')
 assert.equal(read(hold).blocks[0].reason,'マージ保留')
 assert.equal(read(hold,codex(-2000,'assistant','PR #8 をマージしました。')).blocks.length,1)
 assert.equal(read(hold,codex(-2000,'assistant','PR #42 をマージしました。')).blocks.length,0)
 for(const [text,reason] of [['CIの完了待ちです。','外部処理待ち'],['別担当の原稿待ちです。','他担当待ち']])
   assert.equal(read(codex(-50000,'assistant',text)).blocks[0].reason,reason)
})
test('match an explicit request to the same work after a reply and tool, not another topic',async()=>{
 const {callEvidence}=await import('./decisions.mts')
 const request='【判断】見出しを横書きに変更してよいですか？'
 const answer=codex(-30000,'assistant','この横書き案で進めていいですか？')
 const done=codex(-1000,'assistant','横書き案を採用し、PR #42 に反映しました。')
 const match=(...lines:string[])=>callEvidence(scanRecords(lines,'test','demo').decisions,now-40000,request)
 assert.equal(match(answer,codex(-10000,'user','いいです'),tool,done)?.at,now-1000)
 assert.equal(match(answer,tool,done),undefined)
 assert.equal(match(answer,user,tool,codex(-1000,'assistant','別件の表紙を反映しました。')),undefined)
 assert.equal(match(answer,user,tool,codex(-1000,'assistant','横書き案はまだ反映していません。')),undefined)
})

test('reports quoting holds, historical lists and negative waits are not new work',()=>{
 for(const text of ['| sample | マージ保留 |','> PR #9はマージ保留です。','完了・レビュー待ち・停止理由を表示する機能です。','裁定待ちはありません。']){
   const d=read(codex(-500,'assistant',text))
   assert.deepEqual(d.blocks,[])
   assert.equal(d.pending,undefined)
 }
})
test('a merge subject must identify the integrated PR',async()=>{
 const {mergedPulls}=await import('./tracking.mts')
 const m=mergedPulls('123 Merge pull request #3 from example/topic\n456 fix: display (#4)\n789 see #5')
 assert.deepEqual([...m],[['3',123000],['4',456000]])
})
test('two decisions approved through annotations before merge',async()=>{
 const {callEvidence}=await import('./decisions.mts')
 const events=[codex(-36000,'assistant','北港と西港の2件が裁定待ちです。'),
 codex(-15000,'user','# Response annotations:\n<response-annotations>[{"annotation":"両方お願いします"}]</response-annotations>'),tool,
 codex(-1000,'assistant','両案とも採用し、北港と西港を実装・マージしました。PR #7')]
 const state=scanRecords(events,'test','demo').decisions
 assert.equal(callEvidence(state,now-40000,'【判断】北港と西港の選択')?.refs[0],'PR #7')
 assert.equal(callEvidence(state,now-40000,'【判断】PR #8 北港と西港の選択'),undefined)
 assert.ok(!JSON.stringify(state).includes('北港'))
})

test('appended records retain the original decision beyond the inbox window',async()=>{
 const {decisionTracker}=await import('./decisions.mts')
 const tracker=decisionTracker()
 scanRecords([codex(-180000000,'assistant','予算の回答待ちです。')],'test','demo',tracker)
 const next=scanRecords([ask,codex(-10,'user','いくらかかる？')],'test','demo',tracker,1)
 assert.equal(summarize(next,now).decisions.pending?.reason,'予算の確認')
})

test('D1: only the matching question and human instruction can advance PR #42',async()=>{
  const {callEvidence}=await import('./decisions.mts')
  for(const q of [42,43]) for(const a of [42,43]){
    const state=scanRecords([
      codex(-40000,'assistant','PR #'+q+' の音声をマージしてよいですか？'),
      codex(-10000,'user','PR #'+a+' をマージしてください'),tool,
      codex(-1000,'assistant','PR #42 の音声をマージしました。')
    ],'test','demo').decisions
    assert.equal(!!callEvidence(state,now-41000,'【判断】PR #42 の音声をマージ？'),q===42&&a===42,JSON.stringify({q,a}))
  }
})

test('D2: merge evidence is not deployment evidence for the same PR',async()=>{
  const {callEvidence}=await import('./decisions.mts')
  const state=scanRecords([codex(-40000,'assistant','PR #42 をマージしてよいですか？'),user,tool,
    codex(-1000,'assistant','PR #42 をマージしました。')],'test','demo').decisions
  assert.ok(callEvidence(state,now-41000,'【判断】PR #42 をマージ？'))
  assert.equal(callEvidence(state,now-41000,'【承認】PR #42 を配備？'),undefined)
})

test('D2: ambiguous reports stay visible, separate senders and teams remain independent',async()=>{
  const {uniqueEvidence}=await import('./decisions.mts')
  const base={team:'one',from:'reviewer',key:'a'}
  const lookup=()=>({at:3000,reply:1000,action:2000,refs:['PR #42']})
  const other={...base,key:'b'}
  const rows=[base,other,{...base,key:'c',team:'two'},{...base,key:'d',from:'author'}]
  assert.deepEqual([...uniqueEvidence(rows,lookup).keys()],['c','d'])
  assert.equal(uniqueEvidence([other,base,other],lookup).size,0)
  assert.equal(uniqueEvidence([base],lookup).size,1)
})

test('D1: equal PR numbers in different repositories cannot match through a short reference',async()=>{
  const {callEvidence}=await import('./decisions.mts')
  const state=scanRecords([ask,user,tool,codex(-1000,'assistant','PR #42 をマージしました。')],'test','demo').decisions
  const match=(repo:string)=>callEvidence(state,now-41000,'【判断】https://github.com/example/'+repo+'/pull/42 をマージ？')
  assert.ok(match('demo'))
  assert.equal(match('elsewhere'),undefined)
})

test('D3: an automated follow-up cannot replace a pending question',()=>{
  const state=read(ask,codex(-30000,'user','[agmsg:1] New messages are waiting. Check your agmsg inbox.'),
    codex(-20000,'assistant','PR #43 をマージしてよいですか？'))
  assert.deepEqual(state.pending?.refs,['https://github.com/example/demo/pull/42'])
})

test('a single actionable PR can progress from local merge history alone',async()=>{
 const {mergeProgress}=await import('./tracking.mts')
 const url='https://github.com/example/demo/pull/42'
 const request={key:'a',body:'【判断】#42 初見の判定を入口に限り、Ready化と必須CI後の配備へ進めてよいですか？ '+url+'#issuecomment-1',at:new Date(now-60000).toISOString()}
 const lookup=async()=>({branch:'main',integrated:now-1000})
 const result=await mergeProgress([request],lookup)
 assert.deepEqual(result.get('a'),{source:'git',branch:'main',integrated:now-1000})
 for(const body of ['マージしてから配備しました。次の判断は？ '+url,'マージしていません。配備の可否は？ '+url,'配備してよいですか？ '+url,'マージ後、配備してよいですか？ '+url,
   'マージ済み。配備判断をお願いします '+url,'マージしてよいですか？ PR #42',
   'マージしてよいですか？ '+url+' #43',request.body+' https://github.com/other/demo/pull/42',request.body+' PR 43',
   'マージしてよいですか？ '+url+'/files/../43']){
   assert.equal((await mergeProgress([{...request,body}],lookup)).size,0,body)
 }
 const merge={...request,key:'b',body:'【承認】'+url+' をマージしてよいですか？'}
 assert.equal((await mergeProgress([merge],lookup)).size,1)
 assert.equal((await mergeProgress([merge,request],lookup)).size,0)
 for(const integrated of [now-60000,now-70000,now+60000]){
   assert.equal((await mergeProgress([merge],async()=>({branch:'dev',integrated}))).size,0)
 }
 assert.equal((await mergeProgress([merge],async()=>undefined)).size,0)
})

test('only an actual two-parent merge counts, not a later log entry', async()=>{
 const {mergeHistory}=await import('./tracking.mts')
 const log=['202 abc 記録 (#42)','201 abc Merge pull request #43 from sample/head',
   '200 abc def Merge pull request #42 from sample/head'].join('\n')
 for(const branch of ['main','dev']){
   assert.deepEqual([...mergeHistory(log,branch)],[['42',{branch,integrated:200000}]])
 }
})

// Anonymized replay of a status relay and a later release question.
const say=(at:number,text:string)=>line(at,{type:'assistant',message:{content:[{type:'text',text}]}})
const relay=say(-590000000,'担当からの報告です。PR 92 のマージが先。そこは担当の判断待ちになってるはず。')
const merged=say(-589000000,'PR 92 も PR 93 もマージ済みです。')
const release=say(-10000,'切り替えの直しを push して、公開版も出し直していい？')
const finished=line(-12000,{type:'user',turnOrigin:'task_notification',message:{content:'<task-notification>done</task-notification>'}})
test('reported speculation is not a request from the speaker',()=>{
 assert.equal(read(relay).pending,undefined)
 assert.equal(read(relay,merged).pending,undefined)
 assert.ok(read(say(-50000,'あなたの判断待ちです。')).pending)
 assert.equal(read(say(-50000,'統括の裁定待ちらしい。')).pending,undefined)
})
test('bare spaced PR numbers match only their own merge',()=>{
 const q=say(-90000,'PR 92 をマージしてよいですか？')
 assert.deepEqual(read(q).pending?.refs,['PR #92'])
 assert.ok(read(q,say(-70000,'PR 93 をマージ済みです。')).pending)
 assert.equal(read(q,say(-70000,'PR #92 をマージ済みです。')).pending,undefined)
 assert.equal(read(say(-70000,'PR #92 はマージ保留です。'),say(-5000,'PR 92 をマージしました。')).blocks.length,0)
 assert.deepEqual(read(say(-50000,'PR 92abc をマージしてよいですか？')).pending?.refs,[])
})
test('informal republish question is actionable and does not expose the text',()=>{
 assert.deepEqual(read(release).pending,{reason:'配備・公開の判断',refs:[],at:now-10000})
 assert.equal(read(say(-50000,'この色でいい？')).pending,undefined)
 assert.equal(read(say(-50000,'公開版も出し直していい？と聞きました。')).pending,undefined)
})
test('after a task completes, a new question can follow an answered request',()=>{
 const prior=say(-60000,'前の版を配備してよいですか？')
 const answer=line(-25000,{type:'user',turnOrigin:'human',message:{content:'全部進めて'}})
 const replay=[relay,merged,prior,answer,finished,release]
 assert.equal(read(...replay).pending?.at,now-10000)
 assert.equal(read(...replay,say(-1000,'切り替えの直しを push して、公開版も出し直していい？')).pending?.at,now-10000)
 assert.equal(read(prior,finished,release).pending?.at,now-60000)
 assert.equal(read(prior,answer,finished,prior.replace(new Date(now-60000).toISOString(),new Date(now-10000).toISOString())).pending,undefined)
 assert.equal(read(prior,answer,codex(-12000,'user','[agmsg:1] New messages are waiting.'),release).pending,undefined)
})
