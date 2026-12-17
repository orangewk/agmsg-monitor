import {randomBytes} from 'node:crypto'
import type {IncomingMessage,ServerResponse} from 'node:http'

const secret=()=>randomBytes(24).toString('base64url')
const local='http://127.0.0.1:19580'

// One active pane per PC. Credentials live only in the two processes.
export function bridge(now=Date.now){
  let ticket='', expires=0, token='', until=0
  return async (req:IncomingMessage,res:ServerResponse,summary:()=>Promise<unknown>)=>{
    const {method,url,headers}=req
    const end=(status:number,data?:unknown)=>{
      res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data))
    }
    if(req.socket.localAddress!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||
       headers.host!=='127.0.0.1:19580') return end(403)
    if(url==='/bridge/code'||url==='/bridge/revoke'){
      if(method!=='POST'||headers.origin!==local||headers['x-monitor']!=='1'||
         headers['sec-fetch-site']!=='same-origin') return end(403)
      token='';ticket=''
      if(url==='/bridge/revoke') return end(204)
      ticket=secret()
      expires=now()+120000
      return end(200,{code:ticket})
    }
    if(headers.origin!=='null'||!['/bridge/pair','/bridge/summary'].includes(url??'')) return end(403)
    // Opaque origins are not identities. Every data request needs the session secret.
    res.setHeader('Access-Control-Allow-Origin','null')
    const verb=url==='/bridge/pair'?'POST':'GET'
    if(method==='OPTIONS'){
      if(headers['access-control-request-method']!==verb) return end(405)
      res.setHeader('Access-Control-Allow-Methods',verb)
      res.setHeader('Access-Control-Allow-Headers','Authorization')
      return end(204)
    }
    if(method!==verb) return end(405)
    if(verb==='POST'){
      if(!ticket||now()>=expires||headers.authorization!=='Bearer '+ticket) return end(401)
      ticket=''
      token=secret()
      until=now()+8*3600000
      return end(200,{token})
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
