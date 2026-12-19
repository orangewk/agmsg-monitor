import test from 'node:test'
import assert from 'node:assert/strict'
import {bridge} from './bridge.mts'

test('local pairing, opaque origin, replay, expiration and revocation',async()=>{
  let now=0
  const serve=bridge(()=>now)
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
  now+=30000
  const second=(await ask()).body
  assert.equal((await decide(approval.decision)).status,403)
  await decide((await pending()).body.decision)
  assert.equal((await claim(first.claim)).status,401)
  const session=(await claim(second.claim)).body.token
  assert.equal((await claim(second.claim)).status,401)
  assert.equal((await call('summary','GET',auth(session),socket,async()=>1)).status,200)
  now+=30000
  const late=(await ask()).body
  await decide((await pending()).body.decision)
  now+=120000
  assert.equal((await claim(late.claim)).status,401)
  const cancel=(await ask()).body
  await call('cancel','POST',auth(cancel.claim))
  assert.equal((await pending()).status,204)
  now+=30000
  const revokedClaim=(await ask()).body
  await call('revoke','POST',pc)
  assert.equal((await claim(revokedClaim.claim)).status,401)
  const stale=await issue()
  now+=120000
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
  assert.equal(queries,0)
  assert.equal((await get()).status,200)
  const revoked=await call('summary','GET',auth(token),socket,async()=>{
    assert.equal((await call('revoke','POST',pc)).status,204)
    return 2
  })
  assert.equal(revoked.status,401)
  assert.equal((await get()).status,401)
  const next=(await pair(await issue())).body.token
  now+=8*3600000
  assert.equal((await call('summary','GET',auth(next))).status,401)
})
