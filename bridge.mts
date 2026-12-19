import {randomBytes,randomInt} from 'node:crypto'
import type {IncomingMessage,ServerResponse} from 'node:http'

const secret=()=>randomBytes(24).toString('base64url')
const local='http://127.0.0.1:19580'

// One active pane per PC. Credentials live only in the two processes.
export function bridge(now=Date.now){
  let ticket='', expires=0, token='', until=0
  let pending:{claim:string,decision:string,number:string,deadline:number,approved:boolean}|undefined
  let retryAt=0
  function connect(){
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
    if(pending && now()>=pending.deadline) pending=undefined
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
      return end(200,{number,claim:pending.claim})
    }
    if(url==='/bridge/claim'||url==='/bridge/cancel'){
      if(!pending||headers.authorization!=='Bearer '+pending.claim) return end(401)
      if(url==='/bridge/cancel'){pending=undefined;return end(200,{})}
      if(!pending.approved) return end(202,{waiting:true})
      return end(200,connect())
    }
    if(url==='/bridge/pair'){
      if(!ticket||now()>=expires||headers.authorization!=='Bearer '+ticket) return end(401)
      return end(200,connect())
    }
    const authorized=()=>token&&now()<until&&headers.authorization==='Bearer '+token
    if(!authorized()) return end(401)
    try{
      const result=await summary()
      if(!authorized()) return end(401)
      end(200,result)
    }catch{end(503)}
  }
}
