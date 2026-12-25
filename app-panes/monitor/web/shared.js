// Generated with node build-addon.mjs
function svg(parent,tag,attrs){
  const element=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [key,value] of Object.entries(attrs)) element.setAttribute(key,value)
  parent.append(element)
  return element
}
function routeKey(from,to){
  return JSON.stringify([from,to])
}
function agentColor(type){
  if(/agmsg-app/i.test(type)) return '#ffa24d'
  if(/codex/i.test(type)) return '#69efcc'
  if(/claude/i.test(type)) return '#ffb27e'
  return '#b5aeff'
}
// Fill adjacent groups of three, starting with the strongest remaining pair.
function clustered(names,events){
  const weights=new Map(names.map(name=>[name,new Map()]))
  for(const {from,to} of events){
    if(from===to||!weights.has(from)||!weights.has(to)) continue
    for(const [a,b] of [[from,to],[to,from]]){
      const edges=weights.get(a)
      edges.set(b,(edges.get(b)||0)+1)
    }
  }
  const remaining=new Set(names)
  const order=[]
  while(remaining.size){
    const group=[]
    while(remaining.size&&group.length<3){
      let best,score=-1
      for(const name of remaining){
        const edges=weights.get(name)
        const affinity=group.reduce((sum,peer)=>sum+(edges.get(peer)||0),0)
        let strongest=0
        for(const [peer,count] of edges) if(remaining.has(peer)) strongest=Math.max(strongest,count)
        const value=affinity*101+strongest
        if(value>score){best=name;score=value}
      }
      remaining.delete(best)
      group.push(best)
    }
    order.push(...group)
  }
  return order
}
function position(index,count,cy){
  if(count<=4){
    const left=index%2===0
    const rows=left?Math.ceil(count/2):Math.floor(count/2)
    return {x:count===1?180:left?80:280,y:rows===1?cy:index<2?66:2*cy-66}
  }
  if(count<=10){
    const angle=2*Math.PI*index/count-Math.PI/2
    return {x:180+126*Math.cos(angle),y:cy+147*Math.sin(angle)}
  }
  const row=Math.floor(index/3)
  const col=index%3
  const width=Math.min(3,count-row*3)
  return {x:180+(col-(width-1)/2)*116,y:44+row*112+(col===1?18:0)}
}
export {svg, routeKey, agentColor, clustered, position}


const minute=60000
const threshold=15*minute
const key=(a       ,b       )=>JSON.stringify([a,b])

// Only return metadata. Replies on a different channel are invisible to this monitor.
export function findFlags(messages               ,unread               ,now=Date.now(),recipient='operator'){
  const flags       =[]
  const pending=new Map             ()
  const asks=new Map                ()
  const repeats=new Map                                             ()
  const eligible=(m        )=>m.from&&m.to&&m.from!==m.to&&m.to!==recipient&&Date.parse(m.at)<=now
  for(const m of unread??[]){
    if(!eligible(m)) continue
    const id=key(m.from,m.to)
    const old=pending.get(id)
    if(!old) pending.set(id,{kind:'unread',from:m.from,to:m.to,at:m.at,count:1})
    else {
      old.count++
      if(Date.parse(m.at)<Date.parse(old.at)) old.at=m.at
    }
  }
  for(const m of pending.values()){
    if(messages?.some(e=>e.from===m.to&&Date.parse(e.at)>Date.parse(m.at)&&Date.parse(e.at)<=now)) m.active=true
    if(now-Date.parse(m.at)<threshold) continue
    const reverse=pending.get(key(m.to,m.from))
    if(reverse&&now-Date.parse(reverse.at)>=threshold){
      if(m.from<m.to) flags.push({...m,kind:'mutual',count:m.count+reverse.count,
        at:Date.parse(m.at)>Date.parse(reverse.at)?m.at:reverse.at})
    } else flags.push(m)
  }
  for(const m of [...(messages??[])].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))){
    if(!eligible(m)||m.from===recipient) continue
    const id=key(m.from,m.to), reverse=key(m.to,m.from)
    asks.delete(reverse)
    repeats.delete(reverse)
    const body=m.body?.trim()??''
    if(!asks.has(id)&&!/^【(?:完了|報告)】/.test(body)&&
       (/^【(?:依頼|質問|確認|判断|承認|相談)】/.test(body)||/[?？]$/.test(body))) asks.set(id,m)
    const prev=repeats.get(id)
    if(body&&prev?.text===body&&Date.parse(m.at)-Date.parse(prev.at)<=threshold) prev.count++
    else repeats.set(id,{text:body,at:m.at,count:1})
    if(now-Date.parse(m.at)<=86400000&&repeats.get(id)?.count===3) flags.push({kind:'repeat',from:m.from,to:m.to,at:m.at,count:3})
  }
  for(const [id,m] of asks){
    const unread=pending.get(id)
    if(now-Date.parse(m.at)>=threshold&&(!unread||now-Date.parse(unread.at)<threshold)) flags.push({kind:'reply',from:m.from,to:m.to,at:m.at,count:1})
  }
  return flags.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
}
