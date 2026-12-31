import { readFile, readdir } from 'node:fs/promises'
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
