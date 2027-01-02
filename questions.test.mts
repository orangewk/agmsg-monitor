import test from 'node:test'
import assert from 'node:assert/strict'
import { discover, inspectConversation, sameRequest } from './questions.mts'
import { cachedJudge, evidence, jev, type Judge } from './question-jev.mts'
import { turnOf, type Source, type Turn } from './question-sources.mts'

const id='aaaaaaaa-0000-0000-0000-000000000000'
const s:Source={kind:'Claude',id,project:'demo',file:'',root:''}
const user=(text:string,at=1):Turn=>({role:'user',text,at})
const ai=(text:string,at=2):Turn=>({role:'assistant',text,at})
const ask=ai('体験版をダウンロードして試していい？')
const formal=ai('記事を公開してよいですか？')
const yes={ask:0.93,answered:0,blocking:0.88,model:'mock'}
const base={now:100,shown:(_s:Source,t:Turn)=>t.at===5}
const mock:Judge=async input=>({...yes,
  ask:/例：|担当へ|報告です|質問は取り下げ/.test(input.assistant)?0.02:0.91,
  answered:input.following.some(t=>t.text==='試用を許可する')?0.96:0})
const judge:Judge=mock
async function run(...events:Turn[]){
  const turns=[user('調べて'),...events]
  return (await inspectConversation(s,turns,{...base,judge})).questions.map(q=>q.at)
}

test('01 丁寧な許可依頼は一次判定',async()=>{
  const r=await inspectConversation(s,[user('確認'),formal],{...base,judge:async()=>{throw Error()}})
  assert.equal(r.unavailable,0)
  assert.equal(r.questions[0].via,'rule')
})
test('02 口語での試用確認',async()=>assert.deepEqual(await run(ask),[2]))
test('03 会話リンクなしでも質問を特定',async()=>{
  const result=await discover({...base,judge,files:{sources:[s],errors:0},
    read:async()=>({turns:[user('確認'),ai('どの色がいい？')],partial:false,limited:false,bytes:4})})
  assert.equal(result.rows[0].id,id)
  assert.doesNotMatch(JSON.stringify(result),/どの色|確認して|https?:/)
})
test('04 同じ会話の既存の依頼と別件',async()=>{
  assert.deepEqual(await run(ask,ai('記事を公開してよいですか？',5)),[2])
})
test('05 引用',async()=>assert.deepEqual(await run(ai('例：「記事を公開してよいですか？」という書き方です。')),[]))
test('06 他担当宛て',async()=>assert.deepEqual(await run(ai('配信担当への連絡「記事を公開してよいですか？」を送りました。')),[]))
test('07 回答済み',async()=>assert.deepEqual(await run(ask,user('試用を許可する',3)),[]))
test('08 撤回',async()=>assert.deepEqual(await run(ask,ai('質問は取り下げます。',3)),[]))
test('09 圧縮による再掲',()=>{
  assert.equal(turnOf({sessionId:id,timestamp:new Date(),type:'assistant',message:{role:'assistant',id,content:ask.text}},s),undefined)
})
test('10 既存欄と重複',async()=>{
  assert.deepEqual(await run(ai(ask.text,5)),[])
  assert.equal(sameRequest(ask,{body:'【質問】'+ask.text,at:12}),true)
  assert.equal(sameRequest(ask,{body:formal.text,at:12}),false)
})
test('11 別件への返答',async()=>assert.deepEqual(await run(ask,user('別件の見積もりを見せて',3)),[2]))
test('12 読取不能・Jev失敗を未確認として区別',async()=>{
  const result=await discover({...base,judge:async()=>{throw Error('model')},files:{sources:[s,{...s,file:'bad'}],errors:0},
    read:async src=>{
      if(src.file)throw Error('file')
      return {turns:[user('確認'),ask],partial:true,limited:true,bytes:3}
    }})
  for(const k of ['failed','unavailable','partial','limited'] as const)assert.equal(result.stats[k],1)
})
test('ツール・子・通知・途中報告を除外し、フォームの回答は読む',()=>{
  const x={timestamp:new Date(),sessionId:id,type:'user',turnOrigin:'human',message:{role:'user',content:'続行'}}
  for(const change of [{isSidechain:true},{isMeta:true},{turnOrigin:'auto'},{message:{role:'user',content:[{type:'tool_result',content:'text'}]}}])
    assert.equal(turnOf({...x,...change},s),undefined)
  const codex={...s,kind:'Codex' as const}
  const item=(role:string,text:string)=>({timestamp:new Date(),type:'response_item',payload:{role,type:'message',phase:'commentary',content:[{type:'input_text',text}]}})
  assert.equal(turnOf(item('assistant',ask.text),codex),undefined)
  assert.equal(turnOf(item('user','<environment_context>'),codex),undefined)
  assert.equal(turnOf(item('user','<send_user_message_question_reply>[{"answer":"B > A"}]</send_user_message_question_reply>'),codex)?.text,'B > A')
})
test('Jevの送信範囲、後続発言の分離、失敗時の再試行、メモリ内キャッシュ',async()=>{
  const usage={calls:0,hits:0,tokens:0,failures:0}
  const a=ai('https://secret.invalid/ C:\\private\\test foo@secret.invalid token=hiddenvalue '+ask.text)
  assert.equal(evidence(ai('Authorization: private'),[]),null)
  let first=true
  const fn=cachedJudge(jev('mock',usage,async (url,opts)=>{
    assert.equal(url,'https://api.typesafe.ai/v1/systemone')
    const body=JSON.parse(String(opts?.body))
    assert.doesNotMatch(JSON.stringify(body.state),/private|hiddenvalue|secret.invalid/)
    if(body.questions.ask)assert.equal(body.state.following.length,0)
    if(first){first=false;return Response.json({answers:{}})}
    return Response.json({answers:{ask:{noul:.9},blocking:{noul:.7},answered:{noul:.2}}})
  }),usage)
  const state=evidence(a,[])!
  await assert.rejects(fn(state))
  await Promise.all([fn(state),fn(state)])
  assert.equal(usage.calls,2)
  await fn(evidence(a,[user('別件')])!)
  assert.equal(usage.calls,4)
  assert.equal(usage.hits,1)
})
test('同じ会話で後続の依頼と異なる質問を残す',async()=>{
  const result=await inspectConversation(s,[user('確認'),ask,ai('公開の判断待ち',5)],{...base,judge:async()=>({...yes,restated:0.1})})
  assert.equal(result.questions.length,1)
  assert.equal(result.questions[0].uncertain,true)
})
test('任意の感想依頼と具体的な回答依頼を区別',async()=>{
  const turns=[user('試作品を見せて'),ai('音を調整しました。今度聴いて、気になるところがあったら教えて。')]
  const result=await inspectConversation(s,turns,{...base,judge:async()=>({...yes,ask:.75,blocking:.35})})
  assert.equal(result.questions.length,0)
  const needed=await inspectConversation(s,[turns[0],ask],{...base,judge:async()=>({...yes,ask:.75,blocking:.8})})
  assert.equal(needed.questions.length,1)
})
