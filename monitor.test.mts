import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import cp from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {once} from 'node:events'

test('snapshot ages independently of feed and distinguishes a missing daemon',async t=>{
  const listen=http.Server.prototype.listen
  let server:http.Server
  t.mock.method(http.Server.prototype,'listen',function(this:http.Server){
    server=this
    return listen.call(this,0,'127.0.0.1')
  })
  let failed=false
  t.mock.method(fs,'existsSync',()=>false)
  t.mock.method(fsp,'readdir',async()=>[])
  t.mock.method(cp,'execFile',(_file,args,_opts,done)=>{
    const cmd=args[1]
    if(cmd.includes('daemon status')) return done(failed?new Error('offline'):null,JSON.stringify({text:'agmsgd is running',claude_code_seats:{state:'ok',seats:[{seat:'["demo","old"]',state:'addressable',messaging_socket:'\\\\.\\pipe\\LOCAL\\cc-msg-old'}]}}))
    if(cmd.endsWith('get teams')) return done(null,'{"name":"demo"}\n{"name":"other"}')
    if(cmd.endsWith(' members')) {
      const names=cmd.includes(' demo ')?['a','b','c','d','e','f','g']:['x','y','z','u','v']
      return done(null,names.map(name=>JSON.stringify({name,types:['codex']})).join('\n'))
    }
    if(cmd.includes('storage_list_unread')){
      const members=args.slice(4)
      // Slow reads must fit the command deadline and stay in small batches.
      if(members.length>4 || members.length*4000>_opts.timeout || members.includes('v')) return done(new Error('timeout'))
      return done(null,members.map(to=>JSON.stringify({from:'sender',to,at:new Date(Date.now()-1200000).toISOString()})).join('\n'))
    }
    done(null,'')
  })
  syncBuiltinESMExports()
  t.after(()=>{
    server?.close()
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  await import('./monitor.mts')
  if(!server!.listening) await once(server!,'listening')
  const addr=server!.address()
  assert.ok(addr&&typeof addr==='object')
  function get(path:string,headers={}):Promise<{status:number,body:string}>{
    return new Promise((resolve,reject)=>{
      http.get({host:'127.0.0.1',port:addr.port,path,headers:{host:'127.0.0.1:19580',...headers}},res=>{
        let body=''
        res.on('data',chunk=>body+=chunk)
        res.on('end',()=>resolve({status:res.statusCode!,body}))
      }).on('error',reject)
    })
  }
  const route='/snapshot?team=demo',headers={'X-Monitor':'1'}
  assert.equal((await get(route)).status,404)
  assert.equal((await get(route,{...headers,'Sec-Fetch-Site':'cross-site'})).status,403)
  const first=JSON.parse((await get(route,headers)).body)
  assert.equal(first.daemon.seats[0].routeIssue,'pipe_missing')
  assert.equal(first.daemon.seats[0].chat,undefined)
  assert.ok(first.daemon.checkedAt<=first.serverAt)
  const cached=JSON.parse((await get(route,headers)).body)
  assert.equal(cached.daemon.checkedAt,first.daemon.checkedAt)
  assert.ok(cached.serverAt>=first.serverAt)
  const flow=JSON.parse((await get('/flow',headers)).body)
  assert.equal(flow.groups[0].unread,7)
  assert.deepEqual(flow.groups[0].flags.map(f=>f.to).sort(),['a','b','c','d','e','f','g'])
  assert.equal(flow.groups[1].unread,null)
  const post=async(path,headers)=>{
    const r=await fetch('http://127.0.0.1:'+addr.port+path,{method:'POST',headers})
    return r.status
  }
  assert.equal(await post('/bridge/code',headers),403)
  const request=(path,method,h)=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:addr.port,path,method,headers:{host:'127.0.0.1:19580',...h}},res=>{
      let text=''
      res.on('data',chunk=>text+=chunk)
      res.on('end',()=>resolve({status:res.statusCode,value:text?JSON.parse(text):null}))
    })
    req.on('error',reject)
    req.end()
  })
  const {value:{code}}=await request('/bridge/code','POST',{...headers,origin:'http://127.0.0.1:19580','sec-fetch-site':'same-origin'})
  const auth=key=>({origin:'null','sec-fetch-site':'cross-site',authorization:'Bearer '+key})
  const {value:{token}}=await request('/bridge/pair','POST',auth(code))
  const summary=await request('/bridge/summary','GET',auth(token))
  assert.equal(summary.status,200)
  assert.deepEqual(summary.value.groups,[
    {team:'demo',members:7,messages:0,unread:7,flags:7,requests:'missing'},
    {team:'other',members:5,messages:0,unread:null,flags:null,requests:'missing'}
  ])
  for(const path of ['/flow','/calls','/snapshot?team=demo']){
    assert.equal((await request(path,'GET',{...auth(token),...headers})).status,403)
  }
  const detail=JSON.parse((await get('/snapshot?unread&team=demo',headers)).body)
  assert.equal(detail.recipients.filter(r=>r.count===1).length,7)
  assert.equal((await get('/snapshot?unread&team=other',headers)).status,503)
  failed=true
  const other=JSON.parse((await get('/snapshot?team=other',headers)).body)
  assert.equal(other.team,'other')
  assert.equal(other.daemon,null)
  assert.deepEqual(other.messages,[])
})
