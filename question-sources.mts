import { DatabaseSync } from 'node:sqlite'
import { lstat, readdir, open, realpath } from 'node:fs/promises'
import { basename, join, relative, isAbsolute, resolve } from 'node:path'
import { homedir } from 'node:os'

export const day = 86_400_000
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export type Source = {id:string,kind:'Codex'|'Claude',root:string,file:string,project:string}
export type Turn = {at:number,text:string,role:'assistant'|'user',project?:string}
export type Inventory = {sources:Source[],errors:number}

export async function inventory(now:number,home=homedir()):Promise<Inventory>{
  const sources:Source[]=[]
  let errors=0
  const root=join(home,'.codex','sessions')
  try {
    const db=new DatabaseSync(join(home,'.codex','state_5.sqlite'),{readOnly:true})
    try {
      const rows=db.prepare("SELECT id,rollout_path,cwd FROM threads WHERE archived=0 AND source IN ('vscode','cli') AND updated_at>=? AND created_at<=?")
        .all(Math.floor((now-day)/1000),Math.floor(now/1000))
      for(const row of rows){
        const id=String(row.id),file=String(row.rollout_path).replace(/^\\\\\?\\/,'')
        if(!uuid.test(id)||!file.endsWith('.jsonl')){errors++;continue}
        sources.push({id,kind:'Codex',root,file,project:basename(String(row.cwd||''))})
      }
    } finally {db.close()}
  } catch {errors++}

  const projects=join(home,'.claude','projects')
  try {
    for(const dir of await readdir(projects,{withFileTypes:true})){
      if(!dir.isDirectory()||dir.isSymbolicLink()) continue
      const folder=join(projects,dir.name)
      try {
        for(const entry of await readdir(folder,{withFileTypes:true})){
          if(!entry.isFile()||!entry.name.endsWith('.jsonl')) continue
          const id=entry.name.slice(0,-6)
          if(!uuid.test(id)) continue
          const file=join(folder,entry.name)
          try{
            const info=await lstat(file)
            if(info.mtimeMs>=now-day&&info.birthtimeMs<=now)
              sources.push({id,kind:'Claude',root:projects,file,project:dir.name})
          }catch{errors++}
        }
      }catch{errors++}
    }
  }catch{errors++}
  return {sources,errors}
}

// Keep only conversational text. Tool results, autonomous agents and replayed
// Claude messages (new UUID rather than an original provider id) are not turns.
export function turnOf(x:any,s:Source):Turn|undefined{
  const at=Date.parse(x?.timestamp)
  if(!Number.isFinite(at)||x.isSidechain||x.isMeta||x.isCompactSummary) return
  const codex=s.kind==='Codex',p=codex?x.payload:x.message
  if(!p||!['user','assistant'].includes(p.role)) return
  const role=p.role
  if(codex){
    if(x.type!=='response_item'||p.type!=='message'||(role==='assistant'&&p.phase&&p.phase!=='final_answer'))return
  }else{
    if(x.sessionId!==s.id||x.type!==role||x.isApiErrorMessage) return
    if(role==='user'&&x.turnOrigin!=='human') return
    if(role==='assistant'&&(!/^msg_/.test(p.id)||p.stop_reason==='tool_use'))return
  }
  const parts=p.content
  if(Array.isArray(parts)&&parts.some(v=>v?.type==='tool_use'))return
  const raw=typeof parts==='string'?parts:Array.isArray(parts)?parts.filter(v=>['text','input_text','output_text'].includes(v?.type)&&typeof v.text==='string').map(v=>v.text).join('\n'):''
  let text=raw.trim()
  if(role==='user'){
    if(text.startsWith('<send_user_message_question_reply>')){
      try{
        const items=JSON.parse(text.slice(text.indexOf('>')+1).split('</send_user_message_question_reply>')[0])
        text=items.map((i:any)=>String(i.answer||'')).join(' ')
      }catch{return}
    }
    if(/^(?:<|\[agmsg:|# AGENTS\.md|Another Claude session|This session is being continued|Base directory for this skill)/i.test(text))return
  }
  if(!text)return
  return {at,role,text,project:!codex&&typeof x.cwd==='string'?basename(x.cwd):undefined}
}

function inside(root:string,file:string){
  const sub=relative(root,file)
  return sub!==''&&!sub.startsWith('..')&&!isAbsolute(sub)
}
export type Readout={turns:Turn[],partial:boolean,limited:boolean,bytes:number,future:boolean}
export async function readTurns(s:Source,now:number):Promise<Readout>{
  if(!uuid.test(s.id)||!basename(s.file).includes(s.id)||!s.file.endsWith('.jsonl')||!inside(s.root,s.file))throw Error('invalid source')
  const path=await realpath(s.file)
  if(!inside(await realpath(s.root),path)||relative(resolve(s.file),path)!=='')throw Error('outside project')
  const f=await open(path,'r')
  const turns:Turn[]=[]
  let partial=false,future=false,limited=false,bytes=0
  try{
    const info=await f.stat()
    if(!info.isFile()||info.nlink!==1)throw Error('not a regular file')
    // Read backwards. Never split a UTF-8 line across parser invocations.
    let end=info.size,tail=Buffer.alloc(0),foundStart=false
    while(end>0&&!foundStart){
      const length=Math.min(end,2*1024*1024)
      const buf=Buffer.alloc(length)
      const read=await f.read(buf,0,length,end-length)
      bytes+=read.bytesRead
      if(read.bytesRead!==length){partial=true;break}
      if(end===info.size&&buf[length-1]!==10)partial=true
      end-=length
      const block=Buffer.concat([buf,tail])
      const start=end?block.indexOf(10)+1:0
      if(end&&!start){
        if(block.length>32*1024*1024){partial=true;break}
        tail=block
        continue
      }
      tail=block.subarray(0,start)
      const lines=block.toString('utf8',start).split('\n')
      for(let i=lines.length-1;i>=0;i--){
        const line=lines[i]
        if(!line.trim())continue
        try{
          const x=JSON.parse(line)
          if(s.kind==='Codex'&&x?.type==='session_meta'&&x.payload?.id!==s.id)throw Error('mismatched thread')
          const t=turnOf(x,s)
          if(!t)continue
          if(t.at>now){future=true;continue}
          if(t.at<now-day){foundStart=true;continue}
          turns.push(t)
        }catch(error){
          if(error instanceof SyntaxError)partial=true
          else throw error
        }
      }
      if(end&&bytes>=128*1024*1024&&!foundStart){limited=true;break}
    }
    const more=await f.stat()
    if(more.size!==info.size||more.mtimeMs!==info.mtimeMs)partial=true
  }finally{await f.close()}
  return {turns:turns.reverse().sort((a,b)=>a.at-b.at),partial,limited,bytes,future}
}
