import test from 'node:test'
import assert from 'node:assert/strict'
import {bridge} from './bridge.mts'

function fixture(){
  let now=0
  let ticks=0
  let serve=bridge(()=>now,()=>ticks)
  const pc={origin:'http://127.0.0.1:19580','sec-fetch-site':'same-origin','x-monitor':'1'}
  const pane={origin:'null'}
  const socket={localAddress:'127.0.0.1',remoteAddress:'127.0.0.1'}
  let queries=0
  async function call(url,method,headers,sock=socket,summary=async()=>++queries){
    const r={status:0,body:null,headers:{}}
    await serve({url:'/bridge/'+url,method,headers:{host:'127.0.0.1:19580',...headers},socket:sock} as any,
      {setHeader(k,v){r.headers[k]=v},writeHead(s){r.status=s;return this},end(body){if(body) r.body=JSON.parse(body)}} as any,summary)
    return r
  }
  const issue=async()=>(await call('code','POST',pc)).body.code
  const auth=k=>({...pane,authorization:'Bearer '+k})
  const pair=k=>call('pair','POST',auth(k))
  return {call,pc,pane,socket,issue,auth,pair,queries:()=>queries,
    wall:n=>{now+=n},tick:n=>{ticks+=n},restart:()=>{serve=bridge(()=>now,()=>ticks)}}
}

test('local pairing, opaque origin, replay, expiration and revocation',async()=>{
  const {call,pc,pane,socket,issue,auth,pair,queries,wall}=fixture()
  assert.equal((await call('code','POST',pane)).status,403)
  assert.equal((await call('code','POST',pc,{...socket,localAddress:'100.64.0.1'})).status,403)
  assert.equal((await call('code','POST',{...pc,host:'example.org'})).status,403)
  const tray={'x-monitor-tray':'1'}
  const ask=()=>call('request','POST',auth('request'))
  const pending=()=>call('pending','POST',tray)
  const decide=(key,action='allow')=>call(action,'POST',{...tray,authorization:'Bearer '+key})
  const claim=key=>call('claim','POST',auth(key))
  assert.equal((await call('request','POST',pane)).status,403)
  assert.equal((await call('request','POST',auth('request'),{...socket,localAddress:'100.64.0.1'})).status,403)
  const first=(await ask()).body
  assert.equal(first.retry,true)
  assert.match(first.number,/^\d{6}$/)
  assert.equal(first.decision,undefined)
  assert.equal((await ask()).status,429)
  assert.equal((await call('pending','POST',{...tray,...pane})).status,403)
  const approval=(await pending()).body
  assert.equal(first.number,approval.number)
  assert.equal(approval.claim,undefined)
  assert.equal((await claim(first.claim)).status,202)
  assert.equal((await decide(first.claim)).status,403)
  assert.equal((await decide(first.number)).status,403)
  assert.equal((await call('allow','POST',{...tray,...auth(approval.decision)})).status,403)
  await decide(approval.decision,'deny')
  assert.equal((await claim(first.claim)).status,401)
  wall(30000)
  const second=(await ask()).body
  assert.equal((await decide(approval.decision)).status,403)
  await decide((await pending()).body.decision)
  assert.equal((await claim(first.claim)).status,401)
  const session=(await claim(second.claim)).body.token
  assert.equal((await claim(second.claim)).status,401)
  assert.equal((await call('summary','GET',auth(session),socket,async()=>1)).status,200)
  wall(30000)
  const late=(await ask()).body
  await decide((await pending()).body.decision)
  wall(120000)
  assert.equal((await claim(late.claim)).status,401)
  const cancel=(await ask()).body
  await call('cancel','POST',auth(cancel.claim))
  assert.equal((await pending()).status,204)
  wall(30000)
  const revokedClaim=(await ask()).body
  await call('revoke','POST',pc)
  assert.equal((await claim(revokedClaim.claim)).status,401)
  const stale=await issue()
  wall(120000)
  assert.equal((await pair(stale)).status,401)
  const code=await issue()
  assert.equal((await pair('bad')).status,401)
  const token=(await pair(code)).body.token
  assert.equal((await pair(code)).status,401)
  const get=()=>call('summary','GET',auth(token))
  assert.equal((await call('summary','GET',auth(code))).status,401)
  assert.equal((await call('summary','POST',auth(token))).status,405)
  assert.equal((await call('summary','GET',{...auth(token),origin:'https://example.org'})).status,403)
  assert.equal((await call('summary','GET',auth(token),{...socket,remoteAddress:'100.64.0.2'})).status,403)
  assert.equal(queries(),0)
  assert.equal((await get()).status,200)
  const revoked=await call('summary','GET',auth(token),socket,async()=>{
    assert.equal((await call('revoke','POST',pc)).status,204)
    return 2
  })
  assert.equal(revoked.status,401)
  assert.equal((await get()).status,401)
  const next=(await pair(await issue())).body.token
  wall(8*3600000)
  assert.equal((await call('summary','GET',auth(next))).status,401)
})

test('expired code and session stay expired after a wall clock rollback',async()=>{
  const {issue,pair,wall,call,auth}=fixture()
  const old=await issue()
  wall(120000)
  assert.equal((await pair(old)).status,401)
  wall(-1000)
  assert.equal((await pair(old)).status,401)
  const {token}=(await pair(await issue())).body
  const get=()=>call('summary','GET',auth(token))
  wall(28801000)
  assert.equal((await get()).status,401)
  wall(-1000)
  assert.equal((await get()).status,401)
})

test('elapsed time expires credentials even if the wall clock keeps falling',async()=>{
  const {issue,pair,wall,tick}=fixture()
  const code=await issue()
  wall(-3600000)
  tick(120000)
  assert.equal((await pair(code)).status,401)
})

for(const stop of ['summary','cancel','revoke','restart','issue','timeout','original deadline']){
  test('lost approval reply returns the same session until '+stop,async()=>{
    const {call,pc,auth,wall,tick,restart,issue}=fixture()
    const tray={'x-monitor-tray':'1'}
    const {claim}=(await call('request','POST',auth('request'))).body
    const {decision}=(await call('pending','POST',tray)).body
    await call('allow','POST',{...tray,authorization:'Bearer '+decision})
    const key=claim+'.'+'a'.repeat(32)
    const get=(k=key)=>call('claim','POST',auth(k))
    if(stop==='original deadline') tick(119000)
    const first=await get()
    assert.equal(first.status,200)
    assert.equal((await get(claim)).status,401)
    assert.equal((await get(claim+'.'+'b'.repeat(32))).status,401)
    tick(stop==='original deadline'?999:19999)
    assert.equal((await get()).body.token,first.body.token)
    if(stop==='summary') assert.equal((await call('summary','GET',auth(first.body.token))).status,200)
    if(stop==='cancel') assert.equal((await call('cancel','POST',auth(claim))).status,200)
    if(stop==='revoke') await call('revoke','POST',pc)
    if(stop==='restart') restart()
    if(stop==='issue') await issue()
    if(stop==='timeout'||stop==='original deadline') tick(1)
    wall(-1000)
    assert.equal((await get()).status,401)
    const live=['summary','timeout','original deadline'].includes(stop)
    assert.equal((await call('summary','GET',auth(first.body.token))).status,live?200:401)
  })
}
