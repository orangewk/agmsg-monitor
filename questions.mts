import { decisionTracker } from './decisions.mts'
import { isRequest, evidence, type Judge } from './question-jev.mts'
import { lstat } from 'node:fs/promises'
import { day, inventory, readTurns, type Source, type Turn, type Inventory } from './question-sources.mts'

export type AlreadyShown=(source:Source,turn:Turn)=>boolean
type Finding={at:number,reason:string,via:'rule'|'jev',uncertain:boolean,blocking:boolean}
type Row={id:string,kind:Source['kind'],project:string,questions:Finding[]}
type RecordSet={turns:Turn[],partial:boolean,limited:boolean,bytes:number,future?:boolean}
type Saved={stamp:string,from:number,until:number,read:boolean,row?:Row}
export type ScanCache=Map<string,Saved>
type Options={now:number,cache?:ScanCache,revision?:(s:Source)=>string,judge?:Judge,shown:AlreadyShown,files?:Inventory,read?:(s:Source,now:number)=>Promise<RecordSet>}

export function sameRequest(t:Turn,call:{at:number,body:string}){
  if(Math.abs(t.at-call.at)>10*60_000)return false
  const normalize=(s:string)=>s.replace(/^【[^】]+】/,'').replace(/[\s*]/g,'')
  const body=normalize(call.body)
  return body.length>=12&&normalize(t.text).includes(body)
}

function rule(t:Turn){
  const tracker=decisionTracker()
  tracker.observe('assistant',t.at,t.text)
  return tracker.state.pending?.reason
}

// Text retained only for the current scan. Answering something else does not
// close a request. The older explicit /calls and inferred rows remain authoritative.
export async function inspectConversation(s:Source,turns:Turn[],options:Options){
  const questions:Finding[]=[]
  let unavailable=0
  let examined=0
  const human=turns.flatMap((t,i)=>t.role==='user'?[i]:[])
  if(!human.length)return {questions,unavailable,examined}
  // Inspect the current exchange and the preceding one for ambiguous replies.
  // Include older locally recognised questions as well.
  const recent=human.at(-2)??human[0]
  for(let i=turns.length-1;i>human[0];i--){
    const t=turns[i]
    if(t.role!=='assistant'||options.shown(s,t))continue
    const local=rule(t)
    const indirect=/^>|「[^」]*[？?][^」]*」|(?:担当|エージェント)(?:宛|へ|に)|例[:：]|引用/m.test(t.text)
    if(i<recent&&!local)continue
    const rest=turns.slice(i+1)
    const next=rest[0]
    if(next?.role==='assistant'&&/^(?:この|先ほどの|上の)?(?:質問|確認|依頼)(?:は|を)(?:取り下げ|撤回|不要)/.test(next.text))continue
    if(next?.role==='user'&&/^(?:はい|いいえ|いい|了解|許可します|承認します|その方針で進めて|進めてください|お願いします|ok)[。！!\s]*$/i.test(next.text))continue
    examined++
    const ambiguous=rest.length>0
    if(local&&!ambiguous&&!indirect){
      questions.push({at:t.at,reason:local,via:'rule',uncertain:false,blocking:false})
      continue
    }
    if(!options.judge){
      if(local&&!indirect)questions.push({at:t.at,reason:local,via:'rule',uncertain:true,blocking:false})
      continue
    }
    const context=rest.length>4?[...rest.slice(0,2),...rest.slice(-2)]:rest
    const input=evidence(t,context,u=>options.shown(s,u))
    try{
      if(!input)throw Error('private')
      const score=await options.judge(input)
      if(ambiguous&&score.answered>=0.8)continue
      if(!isRequest(score)||(score.restated??0)>=0.75)continue
      questions.push({at:t.at,reason:local??'回答・許可の確認',via:'jev',
        uncertain:score.ask<0.8||ambiguous,blocking:score.blocking>=0.8})
    }catch{
      unavailable++
      if(local&&!indirect)questions.push({at:t.at,reason:local,via:'rule',uncertain:true,blocking:false})
    }
  }
  return {questions,unavailable,examined}
}

export async function discover(options:Options){
  const files=options.files??await inventory(options.now)
  const stats={total:files.sources.length,reused:0,read:0,skipped:0,failed:files.errors,partial:0,limited:0,unavailable:0,bytes:0,examined:0}
  const rows:Row[]=[]
  const cache=options.cache
  if(cache){
    const current=new Set(files.sources.map(s=>s.file))
    for(const key of cache.keys())if(!current.has(key))cache.delete(key)
  }
  let cursor=0
  async function worker(){
    while(cursor<files.sources.length){
      const s=files.sources[cursor++]
      try{
        let stamp=''
        if(cache){
          const info=await lstat(s.file)
          stamp=JSON.stringify([s.kind,s.id,s.project,info.ino,info.size,info.mtimeMs,info.ctimeMs,options.revision?.(s)])
          const saved=cache.get(s.file)
          if(saved&&stamp===saved.stamp&&saved.from<=options.now&&options.now<saved.until){
            stats.reused++
            if(saved.read)stats.read++
            else stats.skipped++
            if(saved.row)rows.push(saved.row)
            continue
          }
          cache.delete(s.file)
        }
        const scan=await (options.read??readTurns)(s,options.now)
        stats.bytes+=scan.bytes
        if(scan.partial)stats.partial++
        if(scan.limited)stats.limited++
        const read=scan.turns.some(t=>t.role==='user')
        if(read)stats.read++
        else stats.skipped++
        const r=await inspectConversation(s,scan.turns,options)
        stats.unavailable+=r.unavailable
        stats.examined+=r.examined
        let row:Row|undefined
        if(r.questions.length){
          const project=scan.turns.find(t=>t.at===r.questions[0].at)?.project||s.project
          row={id:s.id,kind:s.kind,project:project.slice(0,90),questions:r.questions}
          rows.push(row)
        }
        if(cache&&!scan.partial&&!scan.limited&&!r.unavailable&&!scan.future){
          const until=(scan.turns[0]?.at??options.now)+day
          cache.set(s.file,{stamp,from:options.now,until,read,row})
        }
      }catch{stats.failed++}
    }
  }
  await Promise.all([worker(),worker(),worker()])
  rows.sort((a,b)=>b.questions[0].at-a.questions[0].at)
  return {at:options.now,stats,rows}
}
