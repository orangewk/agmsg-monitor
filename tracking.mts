import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {homedir} from 'node:os'
import {join} from 'node:path'

export function unseenThreads(chats:(string|undefined)[]){
  try{
    const db=new DatabaseSync(join(homedir(),'.codex','state_5.sqlite'),{readOnly:true})
    try{
      const ids=db.prepare("SELECT id FROM threads WHERE source IN ('vscode','cli') AND archived=0 AND updated_at>=unixepoch()-86400").all()
      return ids.filter(({id})=>!chats.includes('codex://threads/'+id)).length
    }finally{db.close()}
  }catch{return null}
}

const run=promisify(execFile)
const cache=new Map<string,{at:number,data:Promise<Map<string,number>>}>()
export function mergedPulls(history:string){
  const result=new Map<string,number>()
  for(const line of history.split('\n')){
    const match=line.match(/^(\d+) (?:Merge pull request #(\d+) from |.+ \(#(\d+)\)$)/)
    if(match) result.set(match[2]||match[3],Number(match[1])*1000)
  }
  return result
}
async function checkedOrigin(cwd:string,repo:string){
  const options={cwd,windowsHide:true,timeout:4000}
  const origin=await run('git',['remote','get-url','origin'],options)
  if(origin.stdout.trim().replace(/\.git$/,'')!=='https://github.com/'+repo) throw Error('origin mismatch')
  return options
}
// Check only commits introduced by this particular production merge.
export async function deploymentIncludes(repo:string,source:string,release:string,start:number,end:number,
  projects?:Record<string,string>){
  const cwd=projects?.[repo]
  if(!cwd||!/^\d+$/.test(source)||!/^\d+$/.test(release)) return false
  try{
    const opts=await checkedOrigin(cwd,repo)
    const {stdout}=await run('git',['log','--first-parent','--merges','-2','--format=%ct %P',
      '--grep=^Merge pull request #'+release+' from ','refs/remotes/origin/main','--'],opts)
    const merge=/^(\d+) ([a-f0-9]{40,64}) ([a-f0-9]{40,64})$/.exec(stdout.trim())
    if(!merge||Number(merge[1])*1000<=start||Number(merge[1])*1000>end) return false
    const range=await run('git',['log','--first-parent','-1500','--format=%ct %s',merge[2]+'..'+merge[3],'--'],opts)
    const prepared=mergedPulls(range.stdout).get(source)
    return !!prepared&&prepared>start&&prepared<=Number(merge[1])*1000
  }catch{return false}
}
async function history(cwd:string,repo:string){
  const options=await checkedOrigin(cwd,repo)
  const {stdout}=await run('git',['log','-1500','--format=%ct %s','refs/remotes/origin/dev','--'],options)
  return mergedPulls(stdout)
}
export async function integration(refs:string[],at:number,projects?:Record<string,string>){
  const urls=refs.filter(r=>r.startsWith('https://github.com/'))
  if(urls.length!==1) return
  const match=urls[0].match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/)
  if(!match||!projects?.[match[1]]) return
  const [,repo,id]=match
  if(refs.some(r=>!r.endsWith('/'+id)&&!r.endsWith('#'+id))) return
  let entry=cache.get(repo)
  if(!entry||Date.now()-entry.at>60000){
    entry={at:Date.now(),data:history(projects[repo],repo)}
    cache.set(repo,entry)
  }
  try{
    const merged=(await entry.data).get(id)
    if(merged&&merged>=at&&merged<=Date.now()) return merged
  }catch{return null}
}

type Merge={branch:string,integrated:number}
const mergeCache=new Map<string,{at:number,data:Promise<Map<string,Merge>>}>()

// A subject ending in (#N) can also be a follow-up report. For automatic
// progress require the standard merge subject and two parents on the base.
export function mergeHistory(log:string,branch:string){
  const result=new Map<string,Merge>()
  for(const line of log.split('\n')){
    const m=/^(\d+) [a-f0-9]+ [a-f0-9]+ Merge pull request #(\d+) from \S+/.exec(line)
    if(m&&!result.has(m[2])) result.set(m[2],{branch,integrated:Number(m[1])*1000})
  }
  return result
}
async function readMerges(cwd:string,repo:string){
  const options=await checkedOrigin(cwd,repo)
  const logs=await Promise.all(['main','dev'].map(async branch=>{
    try{
      const {stdout}=await run('git',['log','-1500','--first-parent','--merges','--format=%ct %P %s','refs/remotes/origin/'+branch,'--'],options)
      return mergeHistory(stdout,branch)
    }catch{return new Map<string,Merge>()}
  }))
  return new Map(logs.flatMap(log=>[...log]))
}
export async function confirmedMerge(repo:string,id:string,projects?:Record<string,string>){
  const cwd=projects?.[repo]
  if(!cwd) return
  const key=JSON.stringify([cwd,repo])
  let entry=mergeCache.get(key)
  if(!entry||Date.now()-entry.at>60000){
    entry={at:Date.now(),data:readMerges(cwd,repo)}
    mergeCache.set(key,entry)
  }
  try{return (await entry.data).get(id)}catch{return undefined}
}

function mergeRequest(body:string){
  const links=[...body.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?=[?#\s)）、。]|$)/g)]
  if(!links.length||links.length!==(body.match(/\/pull\//g)||[]).length) return
  const [,repo,id]=links[0]
  if(links.some(m=>m[1]!==repo||m[2]!==id)) return
  const text=body.replace(/https?:\/\/\S+/g,'')
  if([...text.matchAll(/(?:#|\bPR[ \t]+)(\d+)\b/gi)].some(m=>m[1]!==id)) return
  // Require a decision about the PR itself, not a mention of a past merge.
  const action=/(?:Ready化|マージ|統合)\s*(?:して(?:も)?(?:よい|いい|良い|ください)|しましょうか|の?(?:承認|許可|可否|判断)|を(?:お願い|進め)|に進めて)/i
  const combined=/Ready化と[^。！？?\n]{1,40}(?:へ|に)進めて(?:も)?(?:よい|いい|良い)/i
  if(!action.test(text)&&!combined.test(text)) return
  return {repo,id}
}

export async function mergeProgress(items:{key:string,body:string,at:string}[],
  lookup:(repo:string,id:string)=>Promise<Merge|undefined>){
  const progress=new Map<string,Merge&{source:'git'}>()
  const candidates=items.flatMap(item=>{
    const ref=mergeRequest(item.body)
    return ref?[{...item,...ref}]:[]
  })
  await Promise.all(candidates.map(async item=>{
    const {repo,id,key}=item
    if(candidates.some(c=>c.key!==key&&c.repo===repo&&c.id===id)) return
    const merge=await lookup(repo,id)
    if(merge&&merge.integrated>Date.parse(item.at)&&merge.integrated<=Date.now())
      progress.set(key,{source:'git',...merge})
  }))
  return progress
}
