import {connect} from './agmsg-addon.js'
import {svg,routeKey,agentColor,clustered,position,findFlags} from './shared.js'

const $=id=>document.getElementById(id)
const stateNames={idle:['待機','Idle'],working:['作業中','Working'],blocked:['停止要因あり','Blocked'],unknown:['不明','Unknown'],closed:['終了','Closed']}
let ja=navigator.language.startsWith('ja'),team='',selected='',statusReady=false
let members=new Map(),messages=[],states=new Map(),generation=0
const t=(jp,en)=>ja?jp:en
const time=at=>new Date(at).toLocaleTimeString(ja?'ja-JP':'en-GB',{hour:'2-digit',minute:'2-digit'})
const human=name=>members.get(name)==='agmsg-app'
const title=state=>Object.hasOwn(stateNames,state)?stateNames[state][ja?0:1]:t('不明','Unknown')
function el(tag,text,cls=''){
  const e=document.createElement(tag)
  e.textContent=text
  e.className=cls
  return e
}
function select(name){
  selected=selected===name?'':name
  render()
}
function append(m,live=false){
  if(!m||m.team!==team||!m.from||!m.to||!Number.isFinite(Date.parse(m.created_at))||messages.some(x=>x.id===m.id)) return
  if(live){
    for(const name of [m.from,m.to]) if(!members.has(name)) members.set(name,'')
  }
  const sent=Date.parse(m.created_at)
  const index=messages.findIndex(x=>x.sent>sent)
  messages.splice(index<0?messages.length:index,0,{...m,body:m.body??"",at:m.created_at,sent})
  if(messages.length>500) messages.shift()
}
const app=connect({
  sample:false,
  async onInit(data){
    const current=++generation
    $('feed').replaceChildren()
    team=data.team
    members=new Map(data.members.map(m=>[m.name,m.type]))
    messages=[]; states.clear(); selected='';statusReady=false
    data.messages.forEach(m=>append(m))
    render()
    if(!app.canReportStatus) return
    try{
      const {agents}=await app.agents.status()
      if(current!==generation) return
      for(const agent of agents) if(!states.has(agent.name)) states.set(agent.name,agent.state)
      statusReady=true
    }catch{ if(current!==generation) return }
    render()
  },
  onMessage(m){append(m,true);render()},
  onStatus({name,state}){states.set(name,state);render()}
})
app.onLocaleChange(lang=>{ja=lang.startsWith('ja');render()})
$('language').onclick=()=>{ja=!ja;render()}
$('clear').onclick=()=>select('')
// The host exposes no reply ID. Only match a complete leading quote
// followed by a response. Keep ambiguous exchanges visible.
function decisions(events){
  const pending=new Map()
  for(const m of events){
    const reverse=routeKey(m.to,m.from)
    const requests=pending.get(reverse)
    const body=m.body.trim().replaceAll('\r\n','\n')
    if(requests){
      const lines=body.split('\n')
      const end=lines.findIndex(line=>!line.startsWith('>'))
      const quote=end>0&&lines.slice(end).join('\n').trim()&&!m.truncated
        ?lines.slice(0,end).map(line=>line.replace(/^> ?/,'')).join('\n').trim():''
      const match=requests.findIndex(r=>!r.truncated&&r.body.trim().replaceAll('\r\n','\n')===quote)
      if(match>=0) requests.splice(match,1)
      else for(const r of requests) r.followup=true
      if(!requests.length) pending.delete(reverse)
    }
    if(!human(m.to)||!/^【(?:判断|承認|相談|質問|依頼|確認)】/.test(body)) continue
    const key=routeKey(m.from,m.to)
    if(!pending.has(key)) pending.set(key,[])
    pending.get(key).push({...m})
  }
  return pending
}

function render(){
  document.documentElement.lang=ja?'ja':'en'
  $('language').textContent=t('English','日本語')
  $('team').textContent=team||t('接続を待っています','Connecting…')
  if(!team) return
  const names=[...new Set([...members.keys(),...states.keys()])].sort()
  const valid=messages.filter(m=>names.includes(m.from)&&names.includes(m.to)&&m.from!==m.to)
  const attention=new Set()
  const direct=decisions(valid)
  const flags=[...direct.values()].flat()
  for(const f of findFlags(valid,null,Date.now(),'')){
    if(f.kind==='reply'&&!direct.has(routeKey(f.from,f.to))) flags.push(f)
  }
  const rows=[]
  for(const [name,state] of states) if(state==='blocked'){
    attention.add(name)
    rows.push({from:name,reason:title(state)})
  }
  for(const f of flags){
    attention.add(f.to)
    const ask=valid.find(m=>m.from===f.from&&m.to===f.to&&m.at===f.at)
    const decision=human(f.to)||/^【(承認|判断|相談)】/.test(ask?.body?.trim()||'')
    rows.push({...f,reason:f.followup?t('返信あり・要確認','Reply received · check request'):decision?t('判断待ち候補','Possible decision'):t('返信待ち候補','Possible delay')})
  }
  $('info').textContent=t(names.length+' 人 · 直近 '+messages.length+' 通',names.length+' members · '+messages.length+' recent messages')
    +' · '+(statusReady?t('アプリ内の作業状態','In-app status'):t('作業状態は未確認','Status unavailable'))
  $('mapTitle').textContent=selected||t('交信マップ','Message map')
  $('clear').hidden=!selected
  $('clear').textContent=t('全員','Show all')
  const active=document.activeElement
  const focusKey=active?.dataset.focusKey
  const scroll=window.scrollY
  draw(names,valid,attention)
  const people=$('people')
  people.replaceChildren()
  for(const name of names){
    const state=states.get(name)
    const b=el('button','')
    b.append(el('b',name),el('span',state?title(state):human(name)?t('人','Human'):t('未取得','No status'),'state '+(state||'')))
    b.setAttribute('aria-pressed',String(selected===name))
    b.dataset.focusKey='person:'+name
    b.onclick=()=>select(name)
    people.append(b)
  }
  const relevant=m=>!selected||m.from===selected||m.to===selected
  const issues=rows.filter(relevant)
  $('issues').textContent=t('確認したい仕事','Needs attention')+' · '+issues.length
  $('flags').replaceChildren(...issues.map(f=>{
    const row=el('div','','row')
    const age=Math.floor((Date.now()-Date.parse(f.at))/60000)
    row.append(el('b',f.reason,'alert'),el('p',f.to?f.from+' → '+f.to+' · '+age+t('分前',' min ago'):f.from))
    return row
  }))
  $('note').textContent=t('人宛てのタグ付き依頼は即時、他の質問は15分後に表示。人宛ての依頼は全文引用への回答で消えます。他の返信は要確認です。','Tagged requests to people appear immediately, others after 15 min. For tagged requests to people, replies without a full quote need review.')
  $('recent').textContent=t('最近の交信','Latest messages')
  const feed=messages.filter(relevant).slice(-10).reverse()
  const existing=new Map([...$('feed').querySelectorAll('details')].map(d=>[d.dataset.id,d.parentElement]))
  const items=feed.map(m=>{
    const old=existing.get(String(m.id))
    if(old){
      old.querySelector('summary').textContent=t('本文','Message')
      old.querySelector('time').textContent=time(m.at)
      return old
    }
    const row=el('div','','row'),head=el('div','','line')
    head.append(el('b',m.from+' → '+m.to),el('time',time(m.at)))
    const details=el('details','')
    details.dataset.id=m.id
    const summary=el('summary',t('本文','Message'))
    summary.dataset.focusKey='message:'+m.id
    details.append(summary,el('p',(m.body||'')+(m.truncated?'…':'')))
    row.append(head,details)
    return row
  })
  const container=$('feed')
  if(!items.length) items.push(el('p',t('まだ交信がありません','No messages yet')))
  for(const child of [...container.children]) if(!items.includes(child)) child.remove()
  items.forEach((item,i)=>{
    if(container.children[i]!==item) container.insertBefore(item,container.children[i]??null)
  })
  $('scope').textContent=t('このチームの直近500通まで。状態はアプリ内のエージェントのみ。待機は停止を意味しません。','Up to 500 messages in this team. Only in-app agent panes report status. Idle does not imply a delay.')
  if(focusKey) [...document.querySelectorAll('[data-focus-key]')].find(e=>e.dataset.focusKey===focusKey)?.focus({preventScroll:true})
  if(window.scrollY!==scroll) window.scrollTo(0,scroll)
}
function draw(names,events,attention){
  const map=$('map'),n=names.length,h=n<=4?304:n<=10?400:Math.ceil(n/3)*112+16
  map.replaceChildren()
  map.setAttribute('aria-label',$('mapTitle').textContent)
  map.setAttribute('viewBox','0 0 360 '+h)
  for(let r=38;r<215;r+=38)svg(map,'circle',{cx:180,cy:h/2,r,fill:'none',stroke:'#35556b','stroke-dasharray':'2 5'})
  const points=new Map((n>10?clustered(names,events):names).map((name,i)=>[name,position(i,n,h/2)]))
  const routes=new Map()
  for(const {from,to} of events){
    const key=routeKey(from,to)
    routes.set(key,{from,to,count:1+(routes.get(key)?.count||0)})
  }
  for(const {from,to,count} of routes.values()){
    const a=points.get(from),b=points.get(to),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)
    const color=agentColor(members.get(from))
    const g=svg(map,'g',{opacity:!selected||from===selected||to===selected?1:.08})
    const d='M'+a.x+' '+a.y+' Q'+((a.x+b.x)/2-36*dy/len)+' '+((a.y+b.y)/2+36*dx/len)+' '+b.x+' '+b.y
    const path=svg(g,'path',{d,fill:'none',stroke:color,'stroke-width':Math.min(7,1+Math.sqrt(count)),opacity:.38})
    svg(g,'title',{}).textContent=from+' → '+to+' · '+count
    if(events.at(-1)?.from===from&&events.at(-1)?.to===to) svg(g,'path',{d,fill:'none',stroke:color,class:'pulse','stroke-width':2})
    const l=path.getTotalLength()*.59,p=path.getPointAtLength(l),q=path.getPointAtLength(l+1)
    svg(g,'path',{d:'M-5 -4 L5 0 L-5 4Z',fill:color,transform:'translate('+p.x+' '+p.y+') rotate('+Math.atan2(q.y-p.y,q.x-p.x)*180/Math.PI+')'})
  }
  for(const [name,{x,y}] of points){
    const color=agentColor(members.get(name)),on=selected===name
    const g=svg(map,'g',{transform:'translate('+x+' '+y+')',role:'button',tabindex:0,'aria-label':name,'aria-pressed':on,class:on?'selected':''})
    const r=n<=4?20:14
    svg(g,'circle',{r:r+6,fill:color,opacity:.12})
    svg(g,'circle',{r,fill:'#102839',stroke:attention.has(name)?'#ffb073':color,'stroke-width':attention.has(name)?3:1})
    svg(g,'circle',{r:states.get(name)==='working'?8:5,fill:color})
    const label=svg(g,'text',{y:y<h/2?r*-1-9:r+17,'font-size':n<=4?14:12})
    label.textContent=name
    const limit=n<=4?132:n<=10?73:102
    if(label.getComputedTextLength()>limit){label.setAttribute('textLength',limit);label.setAttribute('lengthAdjust','spacingAndGlyphs')}
    g.dataset.focusKey='map:'+name
    g.onclick=()=>select(name)
    g.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(name)}}
  }
}
render()
setInterval(()=>{if(!document.hidden)render()},30000)
