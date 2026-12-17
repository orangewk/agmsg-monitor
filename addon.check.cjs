// Run with node --test addon.check.cjs (Playwright and Chrome).
const {chromium}=require('playwright'),assert=require('node:assert/strict'),test=require('node:test')
const fs=require('node:fs'),path=require('node:path')
test('official kit in a sandboxed pane: messages, status, locale, routing, older host',async()=>{
 const browser=await chromium.launch({channel:'chrome'})
 try{
  const p=await browser.newPage({viewport:{width:390,height:844}})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(4500)
  await p.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.host==='host.invalid') return route.fulfill({contentType:'text/html',body:'<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style><iframe sandbox="allow-scripts" src="https://pane.invalid/index.html"></iframe>'})
    const f=path.basename(u.pathname)
    if(u.host!=='pane.invalid'||!['index.html','style.css','main.js','shared.js','agmsg-addon.js'].includes(f)){errors.push('unexpected request '+u);return route.abort()}
    return route.fulfill({path:path.join(__dirname,'app-panes/monitor/web',f),headers:{'Access-Control-Allow-Origin':'*','Content-Security-Policy':"default-src https://pane.invalid; style-src https://pane.invalid 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'"}})
  })
  await p.goto('https://host.invalid/')
  const pane=p.frameLocator('iframe'),q=id=>pane.locator('#'+id)
  await q('team').waitFor()
  await p.evaluate(()=>{
    const {port1,port2}=new MessageChannel()
    window.framePort=port1
    window.ops=[]
    port1.onmessage=({data})=>{
      window.ops.push(data.op)
      port1.postMessage({agmsg:1,type:'response',id:data.id,ok:true,result:{agents:[{name:'Kai',state:'blocked'}]}})
    }
    document.querySelector('iframe').contentWindow.postMessage({agmsg:1,type:'port'},'*',[port2])
  })
  const send=d=>p.evaluate(d=>window.framePort.postMessage({agmsg:1,...d}),d)
  const msg=(id,from,to,body,age=0)=>({team:'Orchard',id,from,to,body,created_at:new Date(Date.now()-60000*age).toISOString()})
  const init={type:'init',team:'Orchard',members:[{name:'Kai',type:'codex'},{name:'Aya',type:'claude-code'},{name:'Ren',type:'agmsg-app'}],
    messages:[msg('1','Kai','Aya','Ready?',21),msg('2','Aya','Ren','【承認】<img src=x>')],status:true}
  await send({type:'locale',locale:'ja'})
  await send(init)
  await q('flags').getByText('停止要因あり').waitFor()
  assert.equal(await q('flags').locator('.row').count(),3)
  assert.equal(await q('map').locator('g[role=button]').count(),3)
  assert.equal(await q('map').locator('title').count(),2)
  await q('feed').locator('summary').first().click()
  assert.equal(await q('feed').locator('img').count(),0)
  await send({type:'status',name:'Kai',state:'working',at:Date.now()})
  await send({type:'message',message:msg('3','Aya','Kai','Yes')})
  await send({type:'message',message:msg('3','Aya','Kai','Yes')})
  await q('people').getByText('作業中').waitFor()
  await q('flags').getByText('返信待ち候補').waitFor({state:'detached'})
  assert.equal(await q('feed').locator('details').count(),3)
  assert.equal(await q('feed').locator('details[open]').count(),1)
  await q('map').getByRole('button',{name:'Kai'}).click()
  assert.equal(await q('feed').locator('details').count(),2)
  await q('clear').click()
  await send({type:'locale',locale:'en'})
  await q('recent').getByText('Latest messages').waitFor()
  await send({...init,status:false,members:Array.from({length:15},(_,i)=>({name:'Member-'+i,type:'codex'})),messages:[]})
  await q('info').getByText(/Status unavailable/).waitFor()
  assert.equal(await q('map').locator('g[role=button]').count(),15)
  assert.deepEqual(await p.evaluate(()=>window.ops),['agents.status'])
  assert(await q('team').evaluate(e=>e.ownerDocument.documentElement.scrollWidth<=390))
  assert.deepEqual(errors,[])
 }finally{await browser.close()}
})
