import {open} from 'node:fs/promises'
import {codexFile} from './empty-inbox.mts'

const minute=60000
type Request={key:string,body:string,at:string,team:string,from:string}
type Event={at:number,kind:'sent'|'form'|'answer'|'instruction',text:string,id?:string,index?:number,count?:number}
type Proof={source:'response',reply:number}
const hold=/保留|後で|あとで|延期|次回|見送|未定|いったん|一旦|待って|待機|明日|今は|相談したい|決めていない|まだ|また今度|[?？]/
const normalize=(s:string)=>s.replace(/[\s*「」『』]/g,'')
export function events(line:string):Event[]{
  const {timestamp,payload:p,type}=JSON.parse(line),at=Date.parse(timestamp)
  if(type!=='response_item'||!Number.isFinite(at))return []
  if(p.type==='function_call'||p.type==='custom_tool_call'){
    const text=p.input??p.arguments
    if(typeof text!=='string')return []
    if(/(?:^|\.)request_user_input_async$/.test(p.name)&&p.call_id){
      const qs=JSON.parse(text).questions
      if(Array.isArray(qs)&&qs.length&&qs.every(q=>typeof q?.title==='string'))
        return qs.map((q,index)=>({at,kind:'form',id:p.call_id,text:q.title,index,count:qs.length}))
    }
    if(text.includes('send.sh')&&text.includes('【'))return [{kind:'sent',at,text:normalize(text)}]
  }
  if(p.type!=='message'||p.role!=='user'||!Array.isArray(p.content))return []
  const text=p.content.map((x:{text?:string})=>x.text).join('\n').trim()
  const data=text.match(/^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/)
  if(data){
    const out:Event[]=[]
    for(const row of JSON.parse(data[1])){
      if(typeof row?.questionItemId!=='string'||typeof row.answer!=='string'||!row.answer.trim())continue
      const [tool,id,index]=JSON.parse(row.questionItemId)
      if(tool==='request_user_input_async'&&typeof id==='string'&&Number.isInteger(index))
        out.push({kind:'answer',at,id,index,text:row.answer.trim()})
    }
    return out
  }
  const annotation=text.match(/^# Response annotations[\s\S]*?<response-annotations>\s*([\s\S]*?)\s*<\/response-annotations>/)
  if(annotation){
    const rows=JSON.parse(annotation[1])
    if(rows.length===1&&typeof rows[0].annotation==='string'&&typeof rows[0].text==='string')
      return [{kind:'instruction',at,text:rows[0].annotation+' '+rows[0].text}]
  }
  if(text.length<=500&&!/^(?:<|#|\[|>)/.test(text))return [{kind:'instruction',at,text}]
  return []
}

// Require a concrete common phrase or issue number, never just time proximity.
function related(body:string,title:string){
  const refs=(s:string)=>s.match(/#\d+\b/g)??[]
  const a=refs(body),b=refs(title)
  if(a.length&&b.length)return a.some(r=>b.includes(r))
  const words=(s:string)=>normalize(s.replace(/件名|検査計画|この範囲|ください|について|よいですか|お願いします|確認して|実施して|推奨で|進めて|AGENTS.md/g,' '))
  const x=words(body),y=words(title)
  for(let k=0;k+5<=x.length;k++)if(y.includes(x.slice(k,k+5)))return true
  return false
}
export function responseFor(call:Request,history:Event[],now:number):Proof|undefined{
  const at=Date.parse(call.at)
  if(!Number.isFinite(at)||at>now)return
  const subject=normalize(call.body.split(/\r?\n/)[0])
  if(subject.length<10||!history.some(e=>e.kind==='sent'&&e.at<=at+1000&&e.at>=at-2*minute&&e.text.includes(subject)))return
  const nearby=history.filter(e=>e.at>=at-45*minute&&e.at<=Math.min(now,at+8*60*minute))
  const forms=nearby.filter(e=>e.kind==='form'&&e.at<=at+minute&&
    !nearby.some(a=>a.kind==='answer'&&a.id===e.id&&a.index===e.index&&a.at<=at))
  const ids=new Set(forms.filter(q=>related(call.body,q.text)).map(q=>q.id))
  const later=nearby.filter(e=>e.at>at)
  const direct=later.filter(e=>e.kind==='instruction'&&related(call.body,e.text))
  if(direct.some(e=>/延期|保留|待って|見送|あとで|後で|明日|取り消|撤回|中止|止めて|いけない|ではない|言ってない/.test(e.text)))return
  const multiple=forms.some(e=>ids.has(e.id)&&(e.count??0)>1)||ids.size>1
  const explicit=direct.filter(e=>!hold.test(e.text)&&(!multiple||/両方|いずれも|すべて|全て/.test(e.text))&&
    /承認します|許可します|実施してよい(?:$|[\s。])|実施してください|進めてください|両方GO|両方推奨で|いずれも推奨で/i.test(e.text))
  if(explicit.length===1&&!later.some(e=>e.kind==='answer'&&ids.has(e.id)))return {source:'response',reply:explicit[0].at}
  if(!ids.size)return
  let reply=0
  for(const id of ids){
    const parts=forms.filter(q=>q.id===id)
    if(parts.length!==parts[0].count)return
    for(const q of parts){
      const answers=later.filter(e=>e.kind==='answer'&&e.id===id&&e.index===q.index&&e.at>q.at)
      if(!answers.length||answers.some(e=>hold.test(e.text)||e.text!==answers[0].text))return
      reply=Math.max(reply,answers[0].at)
    }
  }
  return {source:'response',reply}
}

type Cache={ino:number,offset:number,mtime:number,history:Event[]}
const cache=new Map<string,Cache>()
const active=new Map<string,Promise<Event[]>>()
// Read local JSONL once, then only complete appended lines. Ignore tool outputs.
async function read(file:string){
  const handle=await open(file,'r')
  try{
    const {ino,size,mtimeMs}=await handle.stat()
    const prev=cache.get(file)
    if(prev?.ino===ino&&prev.offset===size&&prev.mtime===mtimeMs)return prev.history
    const resume=prev?.ino===ino&&prev.offset<size?prev:undefined
    const start=resume?.offset??Math.max(0,size-768*1024*1024)
    const history=[...resume?.history??[]]
    let offset=start,skip=!resume&&start>0,tail=Buffer.alloc(0)
    if(size>start)for await(const block of handle.createReadStream({start,end:size-1,autoClose:false,highWaterMark:1024*1024})){
      const buf=tail.length?Buffer.concat([tail,block]):block
      let i=0,end
      while((end=buf.indexOf(10,i))>=0){
        const head=buf.toString('utf8',i,Math.min(end,i+260))
        if(!skip&&head.includes('"response_item"')&&
          /"type":"(?:custom_tool_call|function_call)"|"role":"user"/.test(head)){
          history.push(...events(buf.toString('utf8',i,end)))
        }
        skip=false
        i=end+1
      }
      offset+=i
      tail=buf.subarray(i)
      if(tail.length>1024*1024){
        const head=tail.toString('utf8',0,260)
        if(!skip&&head.includes('"response_item"')&&/request_user_input_async|send_user_message_question_reply/.test(tail.toString('utf8',0,1500)))
          throw Error('oversized record')
        offset+=tail.length
        tail=Buffer.alloc(0)
        skip=true
      }
    }
    if(cache.size>=24&&!cache.has(file))cache.delete(cache.keys().next().value!)
    if(!skip)cache.set(file,{ino,offset,mtime:mtimeMs,history})
    return history
  }finally{await handle.close()}
}
export async function responses(items:Request[],thread:(item:Request)=>string|undefined,now=Date.now()){
  const result=new Map<string,Proof>(),owners=new Map<string,string>()
  const groups=new Map<string,Request[]>()
  for(const item of items){
    const id=thread(item)
    if(id)groups.set(id,[...groups.get(id)??[],item])
  }
  for(const [id,calls] of groups){
    const file=codexFile(id)
    if(!file)continue
    const job=active.get(file)??read(file).finally(()=>active.delete(file))
    active.set(file,job)
    const history=await job.catch(()=>undefined)
    if(!history)continue
    for(const item of calls){
      const proof=responseFor(item,history,now)
      if(!proof)continue
      const key=id+':'+proof.reply
      const previous=owners.get(key)
      if(previous){result.delete(previous);continue}
      owners.set(key,item.key)
      result.set(item.key,proof)
    }
  }
  return result
}
