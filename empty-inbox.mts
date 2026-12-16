import {decisionTracker, recentDecisions, type Decisions} from './decisions.mts'
import { open, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'

const notice = /^\[agmsg:([a-zA-Z0-9-]{1,80})\] New messages are waiting\. Check your agmsg inbox\.$/
const day = 86400000
const limit = 8 * 1024 * 1024
type Check = {at:number, empty:boolean}
type Scan = {limited?:boolean,checks:Check[], partial:boolean, decisions?:Decisions}
const cache = new Map<string,{version:string,scan:Scan,tracker:ReturnType<typeof decisionTracker>,offset:number,ino:number}>()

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
export function scanRecords(lines:string[], team:string, name:string,tracker=decisionTracker(),start=0):Scan {
  const checks:Check[]=[]
  const seen=new Set<string>()
  const calls=new Map<string,number>()
  let turn=0, waiting=false, partial=false
  function reset(at:number) {
    if (waiting) partial=true
    if (checks.at(-1)?.empty) checks.push({at,empty:false})
    waiting=false
    calls.clear()
  }
  function prompt(text:string,at:number) {
    const wrapped=/^Another Claude session sent a message:\s*<cross-session-message from="agmsgd">\s*([^\r\n]+)\s*<\/cross-session-message>/.exec(text)
    const match=notice.exec((wrapped?.[1]??text).trim())
    if (!match) {reset(at);return}
    if (seen.has(match[1])) return
    seen.add(match[1])
    if (waiting||calls.size) reset(at)
    waiting=true
    turn++
  }
  function command(id:string,cmd:string) {
    if (!id || typeof cmd!=='string') return
    const matches=[...cmd.matchAll(/(?:^|[\/\s"'`(])inbox\.sh\s+["']?([\w.-]+)["']?\s+["']?([\w.-]+)(?=$|[\s"'`;)\\|])/g)]
    if (matches.length===1 && matches[0][1]===team && matches[0][2]===name) calls.set(id,turn)
  }
  function result(id:string,value:unknown,at:number,error=false) {
    if (calls.get(id)!==turn) return
    calls.delete(id)
    const text=outputText(value)
    if (error || /[1-9]\d* new message\(s\):|exited with code [1-9]|exit code [1-9]/i.test(text)) {
      if (!error && /[1-9]\d* new message\(s\):/.test(text)) waiting=false
      reset(at)
    } else if (waiting && /^\s*No new messages\.\s*$/m.test(text)) {
      checks.push({at,empty:true})
      waiting=false
    } else if (waiting) reset(at)
  }
  let track=false
  function input(text:string,at:number,human:boolean){
    prompt(text,at)
    const automatic=!human || !text.trim() || /^(?:<|\[agmsg:|Another Claude session|# AGENTS\.md|This session is being continued)/i.test(text.trim())
    if(track) tracker.observe(automatic?'automatic':'input',at,text)
  }
  let parsed=false
  for (const [index,line] of lines.entries()) {
    track=index>=start
    if (!line || !/^\{/.test(line)) continue
    let x
    try {x=JSON.parse(line)} catch {partial=true;reset(0);continue}
    const at=Date.parse(x?.timestamp)
    if (!Number.isFinite(at)) continue
    if (x.type==='response_item' && x.payload) {
      parsed=true
      const p=x.payload
      if (p.type==='message' && p.role==='user') input(outputText(p.content),at,true)
      if (track && p.type==='message' && p.role==='assistant' && (!p.phase||p.phase==='final_answer'))
        tracker.observe('assistant',at,outputText(p.content))
      if (track&&(p.type==='custom_tool_call'||p.type==='function_call')) tracker.observe('tool',at)
      if (p.type==='custom_tool_call') command(p.call_id,p.input)
      if (p.type==='function_call') {
        try {command(p.call_id,JSON.parse(p.arguments).cmd)} catch { /* other tool */ }
      }
      if (p.type==='custom_tool_call_output'||p.type==='function_call_output') result(p.call_id,p.output,at)
    } else if ((x.type==='user'||x.type==='assistant') && x.message && !x.isSidechain) {
      parsed=true
      const content=x.message.content
      if (typeof content==='string' && x.type==='user') input(content,at,x.turnOrigin==='human'&&!x.isMeta)
      if (x.type==='assistant' && Array.isArray(content)){
        if(track&&content.some(part=>part?.type==='tool_use')) tracker.observe('tool',at)
        else if(track&&content.some(part=>part?.type==='text')) tracker.observe('assistant',at,outputText(content))
      }
      if (!Array.isArray(content)) continue
      if(x.type==='user'){
        const parts=content.filter(part=>part?.type==='text').map(part=>part.text||'')
        const real=parts.filter(text=>!/^<ide_/i.test(text.trim()))
        if(parts.length) input((real.length?real:parts).join('\n'),at,x.turnOrigin==='human'&&!x.isMeta)
      }
      for (const part of content) {
        if (x.type==='assistant' && part.type==='tool_use' && part.name==='Bash') command(part.id,part.input?.command)
        if (x.type==='user' && part.type==='tool_result') result(part.tool_use_id,part.content,at,part.is_error)
      }
    }
  }
  return {checks,partial:partial||!parsed,decisions:tracker.state}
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
  return {partial:scan.partial,limited:scan.limited,decisions:recentDecisions(scan.decisions,now),alert:alert&&{...alert,latest:count>=3}}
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

export async function inspectInbox(file:string|undefined,team:string,name:string) {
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
      const from=Math.max(0,Math.min(resume?.offset??0,size-limit),size-4*limit)
      const buf=Buffer.alloc(size-from)
      const {bytesRead}=await handle.read(buf,0,buf.length,from)
      if(bytesRead!==buf.length) return null
      const end=buf.lastIndexOf(10)+1
      const begin=from?buf.indexOf(10)+1:0
      const cut=Math.max(begin,(resume?.offset??0)-from)
      const previous=buf.toString('utf8',begin,cut).split('\n')
      const tracker=resume?.tracker??decisionTracker()
      const scan=scanRecords(previous.concat(buf.toString('utf8',cut,end).split('\n')),team,name,tracker,previous.length)
      scan.limited=resume?.scan.limited??(from>0)
      if(end<buf.length) scan.partial=true
      if (cache.size>=64) cache.clear()
      cache.set(key,{version,scan,tracker,offset:from+end,ino})
      return summarize(scan)
    } finally {await handle.close()}
  } catch {return null}
}
