type Message={from:string,to:string,at:string,body?:string}
type Flag={kind:'unread'|'mutual'|'reply'|'repeat',from:string,to:string,at:string,count:number,active?:boolean}
const minute=60000
const threshold=15*minute
const key=(a:string,b:string)=>JSON.stringify([a,b])

// Only return metadata. Replies on a different channel are invisible to this monitor.
export function findFlags(messages:Message[]|null,unread:Message[]|null,now=Date.now(),recipient='operator'){
  const flags:Flag[]=[]
  const pending=new Map<string,Flag>()
  const asks=new Map<string,Message>()
  const repeats=new Map<string,{text:string,at:string,count:number}>()
  const eligible=(m:Message)=>m.from&&m.to&&m.from!==m.to&&m.to!==recipient&&Date.parse(m.at)<=now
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
