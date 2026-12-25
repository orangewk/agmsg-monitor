const {test}=require('node:test'),assert=require('node:assert/strict')
const {chromium}=require('playwright')
const fs=require('node:fs'),http=require('node:http')
const {once}=require('node:events')

test('paired overview uses real HTTP in an opaque sandbox and clears on revocation',async t=>{
 const {bridge}=await import('./bridge.mts')
 let serve=bridge(),legacy=false,legacyClaim=false
 let offline=true, lostToken, recovered=false
 const listen=async handler=>{
   const s=http.createServer(handler).listen(0,'127.0.0.1')
   await once(s,'listening')
   t.after(()=>s.close())
   return 'http://127.0.0.1:'+s.address().port
 }
 const api=await listen((req,res)=>{
   req.headers.host='127.0.0.1:19580'
   if(req.headers.origin===api)req.headers.origin='http://127.0.0.1:19580'
   if(req.url==='/')return res.end('<!doctype html><html>PC</html>')
   if(offline && req.url==='/bridge/request')return res.destroy()
   if(legacy && req.url==='/bridge/request' && req.method==='POST'){
     const end=res.end.bind(res)
     res.end=body=>{
       const {number,claim}=JSON.parse(body)
       return end(JSON.stringify({number,claim}))
     }
   }
   if(legacy && req.url==='/bridge/claim' && req.method==='POST'){
     legacyClaim=/^Bearer [A-Za-z0-9_-]{32}$/.test(req.headers.authorization)
   }
   if(!legacy && req.url==='/bridge/claim' && req.method==='POST'){
     const end=res.end.bind(res)
     res.end=body=>{
       const token=body&&JSON.parse(body).token
       if(token&&!lostToken){lostToken=token;return res.destroy()}
       if(token)recovered=token===lostToken
       return end(body)
     }
   }
   serve(req,res,async()=>({at:Date.now(),groups:[
     {team:'orchard',requests:2,messages:3,members:2,unread:0,flags:1},
     {team:'river',requests:'missing',messages:null,members:0,unread:null,flags:null}
   ]}))
 })
 const pane=await listen((req,res)=>{
   const file=req.url.slice(1)
   if(!['index.html','overview.js','style.css'].includes(file))return res.writeHead(404).end()
   res.writeHead(200,{'Access-Control-Allow-Origin':'*','Content-Type':file==='index.html'?'text/html':file==='overview.js'?'text/javascript':'text/css',
    'Content-Security-Policy':'default-src '+pane+'; connect-src '+pane+' *; form-action none; frame-src none'})
   res.end(fs.readFileSync('app-panes/overview/web/'+file,'utf8').replaceAll('http://127.0.0.1:19580',api))
 })
 const host=await listen((req,res)=>res.end('<iframe sandbox="allow-scripts" src="'+pane+'/index.html"></iframe>'))
 const b=await chromium.launch({channel:'msedge'})
 t.after(()=>b.close())
 const pc=await b.newPage()
 await pc.goto(api)
 const post=op=>pc.evaluate(async op=>{
   const r=await fetch('/bridge/'+op,{method:'POST',headers:{'X-Monitor':'1'}})
   if(!r.ok) throw Error(String(r.status))
   return r.status===204?null:(await r.json()).code
 },op)
 const p=await b.newPage({locale:'ja-JP'})
 p.setDefaultTimeout(6000)
 await p.goto(host)
 const f=p.frameLocator('iframe')
 assert.equal(await f.locator('#setup').evaluate(el=>el.open),false)
 await f.locator('#request').click()
 await f.getByText(/番号照合を開始できません/).waitFor()
 assert.equal(await f.locator('#setup').evaluate(el=>el.open),true)
 assert.equal(await f.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
 offline=false
 assert.match(await f.locator('#steps').innerText(),/Install-Monitor.cmd/)
 await f.locator('#copy').click()
 await f.locator('#copyState').getByText(/Ctrl|コピーしました/).waitFor()
 const zip=await f.locator('#zip').evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd))
 assert.equal(zip,'https://github.com/orangewk/agmsg-monitor/archive/refs/heads/dev.zip')
 assert.ok(fs.readFileSync('README.md','utf8').includes(zip))
 await f.locator('#language').click()
 await f.getByText(/First time/).waitFor()
 assert.ok(fs.readFileSync('README.en.md','utf8').includes(zip))
 await f.locator('#language').click()
 await f.locator('#install').click()
 await f.locator('#fallback').click()
 await f.locator('#code').fill(await post('code'))
 await f.locator('#connect').click()
 await f.getByText('orchard').waitFor()
 assert.equal(await f.locator('article').count(),2)
 assert.match(await f.locator('article').last().innerText(),/取得不可/)
 assert.match(await f.locator('article').last().innerText(),/宛先未登録/)
 const blocked=await f.locator('body').evaluate(async(el,target)=>{
   try{await el.ownerDocument.defaultView.fetch(target,{mode:'no-cors'});return false}catch{return true}
 },api+'/outside')
 assert.equal(blocked,true)
 await post('revoke')
 await f.locator('#refresh').click()
 await f.getByText(/期限切れ/).waitFor()
 assert.equal(await f.locator('article').count(),0)
 await f.locator('#request').click()
 await f.locator('#number').waitFor()
 const tray=async(action,id)=>{
   const headers={'X-Monitor-Tray':'1'}
   if(id)headers.Authorization='Bearer '+id
   const r=await fetch(api+'/bridge/'+action,{method:'POST',headers})
   assert.ok(r.ok)
   return r.status===204?null:r.json()
 }
 const entry=await tray('pending')
 assert.equal(await f.locator('#number').innerText(),entry.number)
 assert.equal(await f.locator('article').count(),0)
 await tray('allow',entry.decision)
 await f.getByText('orchard').waitFor()
 assert.ok(lostToken && recovered)
 assert.equal(await f.locator('#number').textContent(),'')
 await post('revoke')
 await f.locator('#refresh').click()
 await f.getByText(/期限切れ/).waitFor()
 legacy=true
 serve=bridge()
 await f.locator('#request').click()
 await f.locator('#number').waitFor()
 await tray('allow',(await tray('pending')).decision)
 await f.getByText('orchard').waitFor()
 assert.equal(legacyClaim,true)
})
