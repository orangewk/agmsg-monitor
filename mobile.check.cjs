// Optional: run from the repository root with Playwright and Chrome available.
// node mobile.check.cjs
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('fs')
const test=require('node:test')
test('mobile requests, undo, status failures and layout',async()=>{
 const browser=await chromium.launch({channel:'chrome'})
 try{
 const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 const decisionCounts=async()=>(await p.locator('#decisions b').allTextContents()).join('/')
 const at=Date.now(),team='orchard',url='https://github.com/example/demo/pull/42'
 const g={at,team,members:[{name:'mika',types:['Codex']}],messages:[],flags:[],unread:0}
 const seat={name:'mika',team,label:'Codex',chat:'codex://threads/00000000-0000-0000-0000-000000000000',state:'addressable',inboxScan:{decisions:{pending:{reason:'マージの判断',at:at-600000,refs:[url]},last:{reason:'配備・公開の判断',at:at-1600000,reply:at-700000,action:at-693000,refs:['PR #4']}}}}
 const data={'/snapshot':{...g,teams:[team],teamLabels:{orchard:'Orchard・共通連絡'},serverAt:at,daemon:{checkedAt:at,text:'agmsgd is running',seats:[seat],warnings:[],pending:[],expired:[]}},'/flow':{at,groups:[g]},'/calls':{items:[{key:'test',team,from:'mika',at:new Date(at-300000).toISOString(),body:'【承認】PR 25 を公開してよいですか？'}],failed:[],missing:[]}}
 await p.route('**/*',r=>{let path=new URL(r.request().url()).pathname
 return path==='/'?r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync('index.html','utf8').replaceAll('__RECIPIENT__','operator')}):path.startsWith('/calls/')?r.fulfill({status:204}):data[path]?r.fulfill({json:data[path]}):r.abort()})
 const delivery=data['/snapshot'].daemon.delivery={items:[{team:'orchard',name:'mika',kind:'missing',since:Date.parse('2026-12-30T23:20:37Z')}]}
 await p.goto('https://demo.invalid/')
 p.setDefaultTimeout(3000)
 await p.locator('#actionList button').waitFor()
 const banner=p.locator('#delivery')
 assert.match(await banner.innerText(),/orchard \/ mika.*未登録.*12\/31 08:20/)
 assert.ok(await banner.evaluate(el=>el.scrollWidth<=el.clientWidth))
 delivery.items=[]
 delivery.incomplete=true
 await p.evaluate(()=>refresh())
 assert.match(await banner.innerText(),/配送警告を確認できません/)
 delivery.incomplete=false
 await p.evaluate(()=>refresh())
 assert.ok(await banner.isHidden())
 assert.equal(await p.locator('#team option[value="orchard"]').textContent(),'Orchard・共通連絡')
 assert.equal(await p.locator('#detailTab').textContent(),'Orchard・共通連絡 の地図')
 assert.match(await p.locator('#actionList').innerText(),/example\/demo PR #42 · マージするか/)
 assert.match(await p.locator('#actionList').innerText(),/Orchard・共通連絡/)
 assert.equal(await decisionCounts(),'1/1')
 assert.equal(await p.locator('#actionList .chatLink').count(),2)
 assert.equal(await p.locator('#actionList a[href] .message').count(),1)
 assert.equal(await p.locator('#actionList a[href] b.warn').count(),1)
 assert.equal(await p.locator('#actionList a button, #actionList a a').count(),0)
 await p.evaluate(()=>document.addEventListener('click',e=>{
   const a=e.target.closest('a')
   if(a){window.destination=e.defaultPrevented?null:a.getAttribute('href');e.preventDefault()}
 }))
 await p.locator('#actionList .message').tap()
 assert.equal(await p.evaluate(()=>window.destination),seat.chat)
 await p.locator('#actionList .refs a').tap()
 assert.equal(await p.evaluate(()=>window.destination),url)
 assert.equal(await p.locator('#actionList .refs a').getAttribute('href'),url)
 assert.equal(await p.locator('#actionList .refs b').textContent(),'PR #25')
 await p.locator('#actionLog summary').click()
 assert.match(await p.locator('#actionHistory').innerText(),/15分後に入力 → 7秒後/)
 await p.locator('#actionHistory .chatLink b').tap()
 assert.equal(await p.evaluate(()=>window.destination),seat.chat)
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=390))
 await p.locator('#actionList button').click()
 await p.locator('#actionList button').waitFor({state:'detached'})
 assert.equal(await decisionCounts(),'0/1')
 await p.locator('#calls summary').first().click()
 await p.locator('#archiveCount').click()
 assert.equal(await p.locator('#archive .chatLink').getAttribute('href'),seat.chat)
 await p.locator('#archive button').click()
 await p.locator('#actionList button').waitFor()
 assert.equal(await decisionCounts(),'1/1')
 await p.evaluate(()=>{
   calls[0].evidence={at:Date.now(),reply:Date.now()-8000,action:Date.now()-7000,refs:['PR #25']}
   snapshot.daemon.seats[0].inboxScan.decisions.blocks=[
    {reason:'マージ保留',refs:['PR #42'],at:Date.now()-90000000},
    {reason:'マージ保留',refs:['PR #21'],at:Date.now()-90000000,integrated:Date.now()}]
   snapshot.daemon.unseen=3
   snapshot.daemon.seats.push({name:'partial',team:'orchard',label:'Codex',inboxScan:{partial:true,decisions:{}}},{name:'offline',team:'orchard',label:'Claude Code',routeIssue:'pipe_missing'})
   showCalls()
 })
 assert.equal(await decisionCounts(),'0/1*')
 assert.match(await p.locator('#coverageTitle').textContent(),/登録 3 · 読取 1 · 一部 1 · 取得不可 1 · 対象外のCodex 3/)
 assert.match(await p.locator('#coverage').textContent(),/offline（通知先が消失）/)
 assert.equal(await p.locator('#coverage').count(),1)
 assert.match(await p.locator('#blocks').innerText(),/マージ保留/)
 assert.doesNotMatch(await p.locator('#blocks').innerText(),/#21/)
 await p.locator('#progressTitle').tap()
 assert.match(await p.locator('#progressList').innerText(),/関連する完了報告/)
 assert.match(await p.locator('#progressList').innerText(),/統合を確認/)
 assert.equal(await p.locator('#progressList .chatLink').count(),2)
 // Simulate a response after 100s without delaying the browser test.
 data['/calls'].items[0].evidence={source:'git',branch:'main',integrated:Date.now()}
 await p.evaluate(async()=>{
   const timeout=AbortSignal.timeout
   try {
     AbortSignal.timeout=ms=>ms<=100000?AbortSignal.abort():timeout.call(AbortSignal,ms)
     await readCalls()
   } finally { AbortSignal.timeout=timeout }
 })
 assert.match(await p.locator('#progressList').innerText(),/origin\/main.*マージ/)
 assert.doesNotMatch(await p.locator('#progressList').innerText(),/関連する完了報告|Invalid Date/)
 data['/calls'].items[0].evidence={source:'response',reply:Date.now()}
 await p.evaluate(()=>readCalls())
 assert.match(await p.locator('#progressList').innerText(),/同じ会話に回答あり。作業の完了は未確認/)
 assert.doesNotMatch(await p.locator('#progressList').innerText(),/操作 →|Invalid Date/)
 assert.equal(await p.locator('#progressList button').textContent(),'対応済みにする')
 assert.equal(await p.locator('#archive button').count(),0)
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=390))
 assert.deepEqual(errors,[])
 delete data['/calls'].items[0].evidence
 data['/calls'].items=['【依頼】調査','【確認】進行','どうしますか？','【報告】完了？'].map((body,i)=>({...data['/calls'].items[0],key:'demo'+i,body}))
 seat.label='Claude Code'
 seat.chat='https://claude.ai/code/session_demo'
 await p.evaluate(()=>refresh())
 await p.locator('#waiting a .message').waitFor({state:'attached'})
 assert.equal(await p.locator('#actionList .chatLink').first().getAttribute('href'),seat.chat)
 assert.equal(await p.locator('#waiting a .message').count(),1)
 await p.evaluate(()=>invalidateRoutes())
 assert.equal(await p.locator('#actions .chatLink[href], #calls .chatLink[href]').count(),0)
 await p.evaluate(()=>{snapshot.daemon.seats.push({...snapshot.daemon.seats[0],chat:'https://claude.ai/code/session_other'});showCalls()})
 assert.equal(await p.locator('#actionList a .message').count(),0)
 await p.evaluate(()=>{snapshot.daemon.seats.pop();showCalls()})
 await p.evaluate(()=>readCalls())
 assert.match(await decisionCounts(),/^3\/1/)
 data['/calls']={items:[],failed:[team],missing:[]}
 await p.evaluate(()=>readCalls())
 assert.match(await p.locator('#callStatus').textContent(),/取得失敗/)
 assert.match(await decisionCounts(),/^3\/1\*/)
 data['/calls']={items:[],failed:[],missing:[team]}
 await p.evaluate(()=>readCalls())
 assert.match(await p.locator('#callStatus').textContent(),/未登録/)
 assert.match(await decisionCounts(),/^—\/1/)
 await p.evaluate(()=>{snapshot.teams.push('unavailable')})
 data['/calls']={items:[],failed:['unavailable'],missing:[]}
 await p.evaluate(()=>readCalls())
 assert.match(await decisionCounts(),/^—\/1\*/)
 assert.match(await p.locator('#actionCount').textContent(),/依頼 —/)
 await p.evaluate(()=>{snapshot.teams.pop();snapshot.daemon.seats[0].inboxScan.decisions.pending=undefined;showDecisions()})
 assert.equal(await decisionCounts(),'—/0*')
 await p.evaluate(()=>{snapshot.daemon.seats[0].inboxScan.partial=true;showDecisions()})
 assert.equal(await decisionCounts(),'—/—*')
 delete data['/calls']
 await p.evaluate(()=>readCalls())
 assert.match(await p.locator('#actionStatus').textContent(),/取得できません/)
 data['/flow'].groups[0].messages=null
 await p.evaluate(()=>loadSky())
 assert.match(await p.locator('#flowTitle').textContent(),/詰まり候補 —/)
 data['/flow'].groups[0].unread=null
 await p.evaluate(()=>loadSky())
 assert.match(await p.locator('#flowTitle').textContent(),/未読 —/)
 data['/calls']={items:[],failed:[],missing:['quiet','busy']}
 await p.evaluate(()=>{
   snapshot.teams.push('quiet','busy')
   snapshot.activityTeams=['quiet','busy']
   const at=Date.now()
   flowData={at,groups:[{team:'quiet',at,messages:[{at:at-90000000}],members:[],flags:[],unread:0},
     {team:'busy',at,messages:Array.from({length:100},()=>({at:at-60000})),members:[],flags:[],unread:0}]}
   flowError=false
 })
 await p.evaluate(()=>readCalls())
 assert.equal(await p.locator('#activityTeams button').count(),3)
 assert.match(await p.locator('#activityTeams').innerText(),/0通/)
 assert.match(await p.locator('#activityTeams').innerText(),/100通以上/)
 assert.equal(await p.locator('#activityTeams .activityBar').count(),24)
 assert.doesNotMatch(await p.locator('#callStatus').textContent(),/未登録/)
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=390))
 await p.evaluate(()=>{flowData.groups[0].messages=null;showFlow()})
 assert.match(await p.locator('#activityTeams').innerText(),/取得不可/)
 await p.evaluate(()=>{flowError=true;showFlow()})
 assert.doesNotMatch(await p.locator('#activityTeams').innerText(),/100通以上/)
 await p.evaluate(()=>{
   flowError=false
   const g=flowData.groups[0]
   g.messages=[1,2,3].map(h=>({at:g.at-h*3600000}))
   g.flags=Array.from({length:9},(_,i)=>({kind:'unread',count:1,from:'x',to:'a'+i,active:i>=6,at:g.at-3600000}))
   showFlow()
 })
 assert.match(await p.locator('#flowTitle').textContent(),/詰まり候補 6 件/)
 assert.match(await p.locator('#extraTitle').textContent(),/残り 3 件/)
 assert.equal(await p.locator('#activeFlags .flagRow').count(),3)
 assert.match(await p.locator('#activityTeams').innerText(),/比較不可/)
 assert.match(await p.locator('#activityTeams').innerText(),/減少.*2 → 1通/)
 await p.setViewportSize({width:1440,height:900})
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=1440))
 await p.selectOption('#team','orchard')
 await p.locator('#detail').waitFor({state:'visible'})
 assert(await p.evaluate(()=>document.querySelector('#atlasNav').getBoundingClientRect().top<innerHeight))
 console.log('failure and request classification OK')
 console.log('mobile: explicit + inferred, PR links, timing, overflow, done/undo OK')
 }finally{await browser.close()}
})

test('cached feed cannot revive a stale conversation',async()=>{
const b=await chromium.launch({channel:'chrome'})
try{
const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
p.setDefaultTimeout(3500)
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
const now=Date.now(),team='demo',teams=[team,'second'],user='dev',m={name:user,types:['Codex']},g={team,at:now,members:[m],messages:[],flags:[{kind:'reply',from:'a',to:user,at:new Date(now-3600000).toISOString(),count:1}],unread:0}
const snapshot=(name,at)=>({...g,at,teams,serverAt:now,daemon:{checkedAt:at,text:'agmsgd is running',seats:[{team,label:'Codex',name:user,state:'addressable',chat:'https://example.invalid/'+name,inboxScan:{decisions:{}}}],warnings:[],pending:[],expired:[]}})
let a=snapshot('old',now-70000),fail=false
const flow={at:now,groups:[g,{...g,team:'second',flags:[]}]}
await p.route('**/*',r=>{const path=new URL(r.request().url()).pathname
if(path==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync('index.html','utf8').replaceAll('__RECIPIENT__','operator')})
if(path==='/calls') return r.fulfill({json:{items:[],failed:[],missing:[]}})
if(path==='/flow')return r.fulfill({json:flow})
if(path==='/snapshot')return fail?r.fulfill({status:503}):r.fulfill({json:a})
return r.abort()})
await p.goto('https://demo.invalid/')
await p.locator('#flowList a').waitFor()
await p.evaluate(()=>{document.addEventListener('click',e=>{if(e.target.matches('a')){window.lastBlocked=e.defaultPrevented;e.preventDefault()}})})
const click=async()=>{await p.locator('#flowList a').click();return p.evaluate(()=>window.lastBlocked)}
fail=true
assert.equal(await click(),true)
await p.getByText('更新できません',{exact:true}).waitFor()
await p.locator('#flowList button').click()
await p.locator('#atlas').waitFor()
if(await p.locator('#flowList a[href]').count())throw Error('stale link')
fail=false;a=snapshot('fresh',Date.now());a.serverAt=a.daemon.checkedAt
await p.evaluate(()=>refresh())
await p.locator('#flowList a[href]').waitFor()
assert.equal(await click(),false)
assert.deepEqual(errors,[])
}finally{await b.close()}
})
