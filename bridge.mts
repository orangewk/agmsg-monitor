import {randomBytes,randomInt} from 'node:crypto'
import type {IncomingMessage,ServerResponse} from 'node:http'

const secret=()=>randomBytes(24).toString('base64url')
const local='http://127.0.0.1:19580'

// One active pane per PC. Credentials live only in the two processes.
export function bridge(wall=Date.now,ticks=()=>Math.floor(performance.now())){
  // Count elapsed time during wall-clock rollback, and include forward jumps
  // (e.g. resume from sleep). Neither source can move this clock backwards.
  let lastTick=ticks(), logical=wall()
  function now(){
    const tick=ticks()
    logical=Math.max(logical+Math.max(0,tick-lastTick),wall())
    lastTick=tick
    return logical
  }
  let recovery:{key:string,claim:string,deadline:number}|undefined
  let ticket='', expires=0, token='', until=0
  let pending:{claim:string,decision:string,number:string,deadline:number,approved:boolean}|undefined
  let retryAt=0
  function connect(){
    recovery=undefined
    pending=undefined
    ticket=''
    token=secret()
    until=now()+8*3600000
    return {token}
  }
  return async (req:IncomingMessage,res:ServerResponse,summary:()=>Promise<unknown>)=>{
    const {method,url,headers}=req
    const end=(status:number,data?:unknown)=>{
      res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data))
    }
    if(req.socket.localAddress!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||
       headers.host!=='127.0.0.1:19580') return end(403)
    const at=now()
    if(pending && at>=pending.deadline) pending=undefined
    if(recovery && at>=recovery.deadline) recovery=undefined
    // Native tray only. Browsers cannot send a custom header cross-origin
    // without preflight. The approval secret never goes to the requesting pane.
    if(url==='/bridge/pending'||url==='/bridge/allow'||url==='/bridge/deny'){
      if(method!=='POST'||headers.origin!==undefined||headers['sec-fetch-site']!==undefined||
         headers['x-monitor-tray']!=='1') return end(403)
      if(!pending||pending.approved) return end(204)
      if(url==='/bridge/pending'){
        const {number,decision,deadline}=pending
        return end(200,{number,decision,remaining:deadline-now()})
      }
      if(headers.authorization!=='Bearer '+pending.decision) return end(403)
      if(url==='/bridge/allow') pending.approved=true
      else pending=undefined
      return end(204)
    }
    if(url==='/bridge/code'||url==='/bridge/revoke'){
      if(method!=='POST'||headers.origin!==local||headers['x-monitor']!=='1'||
         headers['sec-fetch-site']!=='same-origin') return end(403)
      pending=undefined
      recovery=undefined
      token='';ticket=''
      if(url==='/bridge/revoke') return end(204)
      ticket=secret()
      expires=now()+120000
      return end(200,{code:ticket})
    }
    if(headers.origin!=='null'||!['/bridge/pair','/bridge/summary','/bridge/request','/bridge/claim','/bridge/cancel'].includes(url??'')) return end(403)
    // Opaque origins are not identities. Every data request needs the session secret.
    res.setHeader('Access-Control-Allow-Origin','null')
    const verb=url==='/bridge/summary'?'GET':'POST'
    if(method==='OPTIONS'){
      if(headers['access-control-request-method']!==verb) return end(405)
      res.setHeader('Access-Control-Allow-Methods',verb)
      res.setHeader('Access-Control-Allow-Headers','Authorization')
      return end(204)
    }
    if(method!==verb) return end(405)
    if(url==='/bridge/request'){
      if(headers.authorization!=='Bearer request') return end(403)
      if(pending||now()<retryAt) return end(429)
      retryAt=now()+30000
      const number=String(randomInt(1000000)).padStart(6,'0')
      pending={claim:secret(),decision:secret(),number,deadline:now()+120000,approved:false}
      return end(200,{number,claim:pending.claim,retry:true})
    }
    if(url==='/bridge/claim'||url==='/bridge/cancel'){
      const auth=headers.authorization
      if(url==='/bridge/cancel'){
        if(recovery && auth==='Bearer '+recovery.claim){
          recovery=undefined
          token=''
        }else if(pending && auth==='Bearer '+pending.claim) pending=undefined
        else return end(401)
        return end(200,{})
      }
      // Retrying the same operation can only return the existing token.
      // Old panes without a per-operation nonce retain one-shot semantics.
      if(recovery && auth===recovery.key && token && at<until) return end(200,{token})
      if(!pending||!auth) return end(401)
      const prefix='Bearer '+pending.claim
      const retryable=auth.startsWith(prefix+'.') && /^[a-f0-9]{32}$/.test(auth.slice(prefix.length+1))
      if(auth!==prefix && !retryable) return end(401)
      if(!pending.approved) return end(202,{waiting:true})
      const {claim,deadline}=pending
      const session=connect()
      if(retryable) recovery={key:auth,claim,deadline:Math.min(deadline,at+20000)}
      return end(200,session)
    }
    if(url==='/bridge/pair'){
      if(!ticket||now()>=expires||headers.authorization!=='Bearer '+ticket) return end(401)
      return end(200,connect())
    }
    const authorized=()=>token&&now()<until&&headers.authorization==='Bearer '+token
    if(!authorized()) return end(401)
    recovery=undefined
    try{
      const result=await summary()
      if(!authorized()) return end(401)
      end(200,result)
    }catch{end(503)}
  }
}
