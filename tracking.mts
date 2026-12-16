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
async function history(cwd:string,repo:string){
  const options={cwd,windowsHide:true,timeout:4000}
  const origin=await run('git',['remote','get-url','origin'],options)
  if(origin.stdout.trim().replace(/\.git$/,'')!=='https://github.com/'+repo) throw Error('origin mismatch')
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
