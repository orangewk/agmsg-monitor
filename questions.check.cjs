// Optional: run from the repository root with Playwright and Chrome available.
// node questions.check.cjs (set QUESTION_WEBKIT=1 for the phone view in WebKit)
const {chromium,webkit}=require('playwright'),assert=require('node:assert/strict'),fs=require('fs')
const test=require('node:test')
for(const [view,width] of [['pc',1280],['pc',390],['phone',390]])test(view+' 追加質問 '+width,async()=>{
 const phone=view==='phone'
 const browser=phone&&process.env.QUESTION_WEBKIT==='1'?await webkit.launch():await chromium.launch({channel:'chrome'})
 const origin=phone?'http://100.100.10.1:19580':'http://127.0.0.1:19580'
 try{
 const p=await browser.newPage({viewport:{width,height:844},isMobile:width===390,hasTouch:width===390})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 const at=Date.now(),team='orchard',url='https://github.com/example/demo/pull/42'
 const g={at,team,members:[{name:'mika',types:['Codex']}],messages:[],flags:[{kind:'reply',from:'mika',to:'bot',at:at-1200000}],unread:0}
 const seat={name:'mika',team,label:'Codex',chat:'codex://threads/00000000-0000-0000-0000-000000000000',state:'addressable',inboxGuard:{count:8,last:at-30000},inboxScan:{decisions:{pending:{reason:'マージの判断',at:at-600000,refs:[url]},last:{reason:'配備・公開の判断',at:at-1600000,reply:at-700000,action:at-693000,refs:['PR #4']}}}}
 const data={'/snapshot':{...g,teams:[team],teamLabels:{orchard:'Orchard・共通連絡'},serverAt:at,daemon:{checkedAt:at,text:'agmsgd is running',seats:[seat],delivery:{items:[]},warnings:[],pending:[],expired:[]}},'/flow':{at,groups:[g]},'/calls':{items:[{key:'test',team,from:'mika',at:new Date(at-300000).toISOString(),body:'【承認】PR 25 を公開してよいですか？'}],failed:[],missing:[]}}

 const id='11111111-2222-3333-4444-555555555555'
 const q={at:at-1500000,reason:'配備・公開の判断',via:'rule',uncertain:false}
 const extra={at,stats:{total:12,read:9,skipped:3,partial:0,failed:0,limited:0,unavailable:0},rows:[
   {kind:'Claude',project:'Portal',id,questions:[q]},
   {kind:'Codex',project:'Demo Studio',id:id.replace(/^1/,'2'),questions:[{...q,via:'jev',reason:'回答・許可の確認',blocking:true,at:at-7200000},{...q,via:'jev',reason:'方針の判断',uncertain:true,at:at-7300000}]}
 ]}
 let enabled=true,calls=0,fail=false
 await p.route('**/*',r=>{
   const req=r.request(),path=new URL(req.url()).pathname
   if(path==='/questions'){
     calls++
     assert.equal(req.method(),'POST')
     assert.equal(req.headers().origin,origin)
     assert.equal(req.headers()['x-monitor'],'1')
     return fail?r.fulfill({status:503}):r.fulfill({json:extra})
   }
   if(path==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync('index.html','utf8').replaceAll('__RECIPIENT__','operator').replace('__QUESTION_DISCOVERY__',enabled?view:'off')})
   return data[path]?r.fulfill({json:data[path]}):r.abort()
 })
 p.setDefaultTimeout(4500)
 await p.goto(origin+'/')
 await p.locator('#qrows .qitem').first().waitFor()
 const primary=p.locator('#metrics button')
 assert.deepEqual(await primary.locator('.metricHeading').allTextContents(),['自分への質問','仕事の詰まり'])
 assert.deepEqual(await primary.locator('#decisions span').allTextContents(),['依頼 1','推定 1'])
 assert.equal(await p.locator('#stuck').textContent(),'1')
 assert.equal(await p.locator('#metrics #qjump').count(),1)
 assert.equal(await p.locator('#metrics #issues,#metrics #autoTitle').count(),0)
 assert.match(await p.locator('#systemHealth #loops summary').innerText(),/異常候補.*0 件/)
 assert.match(await p.locator('#systemHealth #auto summary').innerText(),/自動集約.*起動後 8 回/)
 assert.ok(await p.locator('#metrics').evaluate(n=>{
   const cards=[...n.children].map(c=>c.getBoundingClientRect())
   return cards.length===2&&cards[0].top===cards[1].top&&cards[0].right<=cards[1].left&&cards[1].right<=innerWidth&&n.scrollWidth<=n.clientWidth
 }))
 if(process.env.QUESTION_SHOTS){
   const path=process.env.QUESTION_SHOTS+'/priority-'+view+'-'+width
   await p.locator('#office').screenshot({path:path+'.png'})
   await p.locator('#systemHealth').screenshot({path:path+'-system.png'})
 }
 await primary.first().click()
 assert.ok(await p.locator('#actions').evaluate(n=>Math.abs(n.getBoundingClientRect().top)<24))
 await p.locator('#flow').evaluate(n=>n.open=false)
 await primary.last().click()
 assert.ok(await p.locator('#flow').evaluate(n=>n.open&&n.getBoundingClientRect().top<innerHeight))
 for(const id of ['loops','auto']){
   const el=p.locator('#systemHealth #'+id)
   await el.locator('summary').click()
   assert.ok(await el.evaluate(n=>n.open))
 }
 await p.locator('#qjump').click()
 assert.equal(new URL(p.url()).hash,'#extraQuestions')
 assert.equal(calls,1)
 assert.match(await p.locator('#qjump').innerText(),/2 会話/)
 assert.equal(await p.locator('#qjump').getAttribute('href'),'#extraQuestions')
 assert.equal(await p.locator('#qrows .qitem').count(),2)
 assert.equal(await p.locator('#qrows a').count(),phone?0:1)
 if(!phone)assert.equal(await p.locator('#qrows a').getAttribute('href'),'codex://threads/'+extra.rows[1].id)
 else{
   assert.equal(await p.locator('#qrows button').count(),0)
   assert.match(await p.locator('#qrows').innerText(),/PCで元の会話/)
 }
 assert.equal(await p.locator('#extraQuestions .qtag').innerText(),'PCで判定')
 assert.match(await p.locator('#qrows').innerText(),/要確認/)
 assert.equal(await p.locator('#qrows .qitem').first().locator('code').innerText(),id)
 const legacy=await p.locator('#actionList').innerText()
 assert.match(legacy,/PR 25/)
 assert.ok(await p.locator('#extraQuestions').evaluate(n=>n.scrollWidth<=n.clientWidth&&n.getBoundingClientRect().right<=innerWidth))
 await p.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>window.copied=t}})})
 if(process.env.QUESTION_SHOTS)await p.locator('#actions').screenshot({path:process.env.QUESTION_SHOTS+'/questions-'+(phone?'phone-':'')+width+'.png'})
 if(!phone){
   await p.locator('#qrows button').click()
   assert.equal(await p.evaluate(()=>window.copied),'claude --resume '+id)
 }
 await p.evaluate(()=>refresh())
 assert.equal(calls,1)
 extra.stats.unavailable=1
 await p.locator('#refresh').click()
 await p.getByText(/Jev未判定 1/).waitFor()
 assert.equal(calls,2)
 fail=true
 await p.locator('#refresh').click()
 await p.getByText(/追加の質問は取得できません/).waitFor()
 assert.match(await p.locator('#actionList').innerText(),/PR 25/)
 assert.equal(await p.locator('#qcount').innerText(),'前回の結果')
 assert.match(await p.locator('#metrics #qjump').innerText(),/未確認/)
 enabled=false
 await p.reload()
 await p.locator('#actionList button').waitFor()
 assert.equal(calls,3)
 assert.equal(await p.locator('#qjump').isVisible(),false)
 assert.equal(await primary.count(),2)
 assert.equal(await p.locator('#extraQuestions').isVisible(),false)
 assert.deepEqual(errors,[])
 }finally{await browser.close()}
})
