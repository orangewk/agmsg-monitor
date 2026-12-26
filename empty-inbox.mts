import {decisionTracker, recentDecisions, type Decisions} from './decisions.mts'
import { open, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'

const notice = /^\[agmsg:([a-zA-Z0-9-]{1,80})\] New messages are waiting\. Check your agmsg inbox\.$/
const day = 86400000
const limit = 8 * 1024 * 1024
type Check = {at:number, empty:boolean,pending?:boolean,finished?:boolean}
type Scan = {limited?:boolean,checks:Check[],gaps:number[], partial:boolean, decisions?:Decisions}
const cache = new Map<string,{version:string,scan:Scan,consume:ReturnType<typeof scanner>,offset:number,ino:number}>()

function outputText(value:unknown):string {
  if (Array.isArray(value)) return value.map(item=>outputText(item?.text)).join('\n')
  if (typeof value!=='string') return ''
  if (value.trimStart().startsWith('{')) {
    try {
      const result=JSON.parse(value)
      if (result.exit_code!==undefined && result.exit_code!==0) return ''
      if (typeof result.output==='string') return result.output
    } catch { /* plain text */ }
  }
  return value
}

// Only match a real notification, a check for this seat, and its own tool result.
// A batch of nudges followed by a single check supplies just one observation.
function scanner(team:string,name:string,tracker=decisionTracker()){
  const checks:Check[]=[],gaps:number[]=[]
  const seen=new Map<string,number>()
  const calls=new Map<string,Check>()
  const jobs=new Map<string,{check:Check,tool:string,path?:string}>()
  let waiting:Check|undefined,partial=false,parsed=false
  function settle(check:Check,result:'empty'|'new'|'unknown'){
    if(!check.pending) return
    check.pending=false
    check.empty=result==='empty'
    if(result==='unknown') gaps.push(check.at)
    if(waiting===check) waiting=undefined
    for(const [id,item] of jobs) if(item.check===check) jobs.delete(id)
    for(const [id,item] of calls) if(item===check) calls.delete(id)
  }
  function reset(at:number){
    if(waiting) settle(waiting,'unknown')
    if(checks.at(-1)?.empty||checks.at(-1)?.pending) checks.push({at,empty:false})
  }
  function prompt(text:string,at:number){
    const task=text.trim().match(/^<task-notification>[\s\S]*?<task-id>([\w-]+)<\/task-id>/)
    if(task){
      const job=jobs.get('task:'+task[1])
      if(job&&text.includes('<tool-use-id>'+job.tool+'</tool-use-id>')){
        if(/<status>(failed|killed|cancelled)<\/status>/.test(text)) settle(job.check,'unknown')
        else if(text.includes('<status>completed</status>')) job.check.finished=true
      }
      return
    }
    const wrapped=/^Another Claude session sent a message:\s*<cross-session-message from="agmsgd">\s*([^\r\n]+)\s*<\/cross-session-message>/.exec(text)
    const match=notice.exec((wrapped?.[1]??text).trim())
    if(!match){reset(at);return}
    if(seen.has(match[1])) return
    seen.set(match[1],at)
    if(waiting) return
    waiting={at,empty:false,pending:true}
    checks.push(waiting)
  }
  function command(id:string,cmd:unknown){
    if(!id||!waiting||typeof cmd!=='string') return
    const matches=[...cmd.matchAll(/(?:^|[\/\s"'\x60(])inbox\.sh\s+["']?([\w.-]+)["']?\s+["']?([\w.-]+)(?=$|[\s"'\x60;)\\|])/g)]
    if(matches.length===1&&matches[0][1]===team&&matches[0][2]===name){
      calls.set(id,waiting)
      waiting=undefined
    }
  }
  function follow(id:string,key:string){
    const job=jobs.get(key)
    if(job&&id) calls.set(id,job.check)
  }
  function result(id:string,value:unknown,error=false){
    const check=calls.get(id)
    if(!check) return
    calls.delete(id)
    const text=outputText(value)
    const cell=text.match(/^Script running with cell ID ([\w:-]+)/)?.[1]?.replace(/:$/,'')
    const task=text.match(/^Command running in background with ID: ([\w-]+)/)?.[1]
    if(error||/exited with code [1-9]|exit code [1-9]/i.test(text)) settle(check,'unknown')
    else if(cell) jobs.set('cell:'+cell,{check,tool:id})
    else if(task){
      const path=text.split(/\r?\n/)[0].match(/(?:file:|to:)\s*(.+?\.output)\b/i)?.[1]
      jobs.set('task:'+task,{check,tool:id,path})
    }else if(/[1-9]\d* new message\(s\):/.test(text)) settle(check,'new')
    else if(/^\s*(?:\d+\s*[→|]\s*)?No new messages\.\s*$/m.test(text)) settle(check,'empty')
    else settle(check,'unknown')
  }
  function input(text:string,at:number,human:boolean,task=false){
    prompt(text,at)
    const automatic=!human || !text.trim() || /^(?:<|\[agmsg:|Another Claude session|# AGENTS\.md|This session is being continued)/i.test(text.trim())
    tracker.observe(task?'task':automatic?'automatic':'input',at,text)
  }
  return (lines:string[]):Scan=>{
    let latest=0
    for(const line of lines){
      if(!line) continue
      let x
      try{x=JSON.parse(line)}catch{partial=true;reset(latest);continue}
      const at=Date.parse(x?.timestamp)
      if(!Number.isFinite(at)) continue
      latest=Math.max(latest,at)
      if(x.type==='response_item'&&x.payload){
        parsed=true
        const p=x.payload
        if(p.type==='message'&&p.role==='user') input(outputText(p.content),at,true)
        if(p.type==='message'&&p.role==='assistant'&&(!p.phase||p.phase==='final_answer')) tracker.observe('assistant',at,outputText(p.content))
        if(p.type==='custom_tool_call'||p.type==='function_call'){
          tracker.observe('tool',at)
          const raw=p.input??p.arguments
          if(/(?:^|\.)wait$/.test(p.name??'')){
            try{follow(p.call_id,'cell:'+JSON.parse(raw).cell_id)}catch{}
          }else if(p.type==='custom_tool_call') command(p.call_id,raw)
          else try{
            const arg=JSON.parse(raw),cmd=arg.cmd??arg.command
            command(p.call_id,Array.isArray(cmd)?cmd.join(' '):cmd)
          }catch{}
        }
        if(p.type==='custom_tool_call_output'||p.type==='function_call_output') result(p.call_id,p.output)
      }else if((x.type==='user'||x.type==='assistant')&&x.message&&!x.isSidechain){
        parsed=true
        const content=x.message.content
        if(typeof content==='string'&&x.type==='user') input(content,at,x.turnOrigin==='human'&&!x.isMeta,x.turnOrigin==='task_notification')
        if(!Array.isArray(content)) continue
        if(x.type==='assistant'){
          if(content.some(part=>part?.type==='tool_use')) tracker.observe('tool',at)
          else if(content.some(part=>part?.type==='text')) tracker.observe('assistant',at,outputText(content))
        }else{
          const parts=content.filter(part=>part?.type==='text').map(part=>part.text||'')
          const real=parts.filter(text=>!/^<ide_/i.test(text.trim()))
          if(parts.length) input((real.length?real:parts).join('\n'),at,x.turnOrigin==='human'&&!x.isMeta,x.turnOrigin==='task_notification')
        }
        for(const part of content){
          if(x.type==='assistant'&&part.type==='tool_use'){
            if(part.name==='Bash') command(part.id,part.input?.command)
            if(part.name==='Read'&&part.input?.file_path) for(const [key,job] of jobs)
              if(job.path===part.input.file_path) follow(part.id,key)
            if(part.name==='TaskOutput') follow(part.id,'task:'+part.input?.task_id)
          }
          if(x.type==='user'&&part.type==='tool_result') result(part.tool_use_id,part.content,part.is_error)
        }
      }
    }
    const cutoff=latest-day
    for(const [id,t] of seen) if(t<cutoff) seen.delete(id)
    for(const [id,c] of calls) if(c.at<cutoff) calls.delete(id)
    for(const [id,j] of jobs) if(j.check.at<cutoff) jobs.delete(id)
    if(waiting&&waiting.at<cutoff) waiting=undefined
    while(checks.length&&checks[0].at<cutoff) checks.shift()
    while(gaps.length&&gaps[0]<cutoff) gaps.shift()
    return {checks,gaps,partial:partial||!parsed,decisions:tracker.state}
  }
}
export function scanRecords(lines:string[],team:string,name:string,tracker=decisionTracker(),start=0):Scan{
  return scanner(team,name,tracker)(lines.slice(start))
}

export function summarize(scan:Scan,now=Date.now()) {
  let count=0, last=0, start=0
  let alert:{count:number,start:number,last:number}|undefined
  for (const check of scan.checks) {
    if (!check.empty || check.at<now-day || check.at>now) {count=0;continue}
    if (!count) start=check.at
    last=check.at
    if (++count>=3) alert={count,start,last}
  }
  const pending=scan.checks.filter(c=>c.pending&&c.at>=now-day&&c.at<=now)
  const gaps=scan.gaps.filter(t=>t>=now-day&&t<=now).length+pending.filter(c=>c.finished||now-c.at>600000).length
  const running=pending.filter(c=>!c.finished&&now-c.at<=600000).length
  return {gaps,running,partial:scan.partial,limited:scan.limited,decisions:recentDecisions(scan.decisions,now),alert:alert&&{...alert,latest:count>=3}}
}

export function codexFile(id:string) {
  // A resumed thread can have multiple IDs in its filename. Use its exact index entry.
  const root=join(homedir(),'.codex')
  try {
    const db=new DatabaseSync(join(root,'state_5.sqlite'),{readOnly:true})
    try {
      const file=db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(id)?.rollout_path
      if (typeof file!=='string'||!file.endsWith('.jsonl')) return
      const sub=relative(join(root,'sessions'),file.replace(/^\\\\\?\\/,''))
      if (!isAbsolute(sub)&&!sub.startsWith('..')) return file
    } finally { db.close() }
  } catch {return undefined}
}

const reading=new Map<string,Promise<ReturnType<typeof summarize>|null>>()
export function inspectInbox(file:string|undefined,team:string,name:string){
  const key=JSON.stringify([file,team,name])
  const active=reading.get(key)
  if(active) return active
  const result=readInbox(file,team,name).finally(()=>reading.delete(key))
  reading.set(key,result)
  return result
}
async function readInbox(file:string|undefined,team:string,name:string) {
  if (!file) return null
  try {
    const {size,mtimeMs,ino}=await stat(file)
    const key=JSON.stringify([file,team,name]),version=ino+':'+size+':'+mtimeMs
    const old=cache.get(key)
    if (old?.version===version) return summarize(old.scan)
    const handle=await open(file,'r')
    try {
      // Replay a bounded tail after restart, then retain decisions across appends.
      const resume=old&&old.ino===ino&&old.offset<size&&size-old.offset<=4*limit?old:undefined
      const from=resume?.offset??Math.max(0,size-4*limit)
      const buf=Buffer.alloc(size-from)
      const {bytesRead}=await handle.read(buf,0,buf.length,from)
      if(bytesRead!==buf.length) return null
      const end=buf.lastIndexOf(10)+1
      const begin=!resume&&from?buf.indexOf(10)+1:0
      const consume=resume?.consume??scanner(team,name)
      const scan=consume(buf.toString('utf8',begin,end).split('\n'))
      scan.limited=resume?.scan.limited??(from>0)
      if(end<buf.length) scan.partial=true
      if (cache.size>=64) cache.clear()
      cache.set(key,{version,scan,consume,offset:from+end,ino})
      return summarize(scan)
    } finally {await handle.close()}
  } catch {return null}
}
