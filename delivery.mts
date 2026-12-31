import { readFile, readdir } from 'node:fs/promises'
import {createHash} from 'node:crypto'
import { join } from 'node:path'

const disk = {
  list: (dir:string) => readdir(dir),
  read: (path:string) => readFile(path,'utf8')
}
type Seat = {team:string,name:string}
type Warning = Seat & {since:number,kind:'missing'|'unknown'|'unreachable'}

// Only current down notices are authoritative. Never forward free-form daemon text.
export async function deliveryWarnings(run:string, now=Date.now(), io=disk) {
  const items:Warning[]=[]
  const fresh=(stamp:number)=>Number.isFinite(stamp)&&stamp<=now+5000&&now-stamp<=90000
  let incomplete=false
  try {
    const heartbeat=JSON.parse(await io.read(join(run,'agmsgd-heartbeat.json')))
    if(!fresh(Date.parse(heartbeat.at))) return {items,incomplete:true}
    const dir=join(run,'down')
    for(const file of await io.list(dir)){
      if(!file.startsWith('agmsgd.seat.')||!file.endsWith('.json')) continue
      try {
        const record=JSON.parse(await io.read(join(dir,file)))
        const match=/^agmsgd cannot reach ([\w.-]+)@([\w.-]+) \(([^)]+)\);/.exec(record.reason)
        const since=Date.parse(record.since),updated=Date.parse(record.updated)
        if(!match||record.component+'.json'!==file||!['down','degraded'].includes(record.state)||
           !fresh(updated)||!Number.isFinite(since)||since>updated){
          incomplete=true
          continue
        }
        const [,name,team,reason]=match
        items.push({team,name,since,kind:record.state==='degraded'?'unknown':
          reason==='messaging_destination_missing'?'missing':'unreachable'})
      }catch{ incomplete=true }
    }
  }catch{ incomplete=true }
  return {items,incomplete}
}

// Keep the reviewed hashes on this PC. A different file, version, or problem stays visible.
export async function diagnostics(data:{install_verify_warning?:{current?:boolean,problems?:{kind:string,path:string}[]},poll_timeout?:{at:string,seat:string}}, root:string, reviewed:Record<string,string>, now=Date.now(),read:(path:string)=>Promise<Buffer>=readFile){
  const warnings:string[]=[],history:string[]=[]
  const install=data.install_verify_warning
  if(install){
    const problems=Array.isArray(install.problems)?install.problems:[]
    let known=0
    if(install.current===true){
      for(const p of problems){
        if(p?.kind!=='digest_mismatch'||!/^scripts\/(?:[\w-]+\/)*[\w-]+\.(?:sh|mjs)$/.test(p.path)||!Object.hasOwn(reviewed,p.path)) continue
        try{
          const hash=createHash('sha256').update(await read(join(root,p.path))).digest('hex')
          if(hash===reviewed[p.path]) known++
        }catch{ /* unreadable changes stay in the warning count */ }
      }
    }
    if(known) history.push('確認済みのローカル変更 '+known+' ファイル')
    if(!problems.length||known!==problems.length) warnings.push('未確認のインストール差分'+(problems.length?' '+(problems.length-known)+' 件':'')+'。PCで agmsg daemon status を確認してください')
  }
  const timeout=data.poll_timeout
  if(timeout){
    const at=Date.parse(timeout.at)
    let seat=''
    try{
      const pair=JSON.parse(timeout.seat)
      if(Array.isArray(pair)&&pair.length===2&&pair.every(s=>typeof s==='string'&&/^[\w.-]+$/.test(s))) seat=' · '+pair.join(' / ')
    }catch{ /* channel-wide timeout */ }
    if(!Number.isFinite(at)||at>now+5000) warnings.push('タイムアウトの記録を確認できません')
    else{
      const stamp=new Date(at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
      history.push('最終タイムアウト '+stamp+'（日本時間）'+seat)
    }
  }
  return {warnings,history}
}
