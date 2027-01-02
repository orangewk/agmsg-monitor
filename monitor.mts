import {deliveryWarnings,diagnostics} from './delivery.mts'
import {bridge} from './bridge.mts'
import { isIPv4 } from 'node:net'
import { createServer, type RequestListener } from 'node:http'
import { execFile } from 'node:child_process'
import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { codexFile, inspectInbox } from './empty-inbox.mts'
import { responses } from './reply-history.mts'
import { deploymentIncludes,unseenThreads,integration,mergeProgress,confirmedMerge } from './tracking.mts'
import { reconcileDeployment,callEvidence, uniqueEvidence, type recentDecisions } from './decisions.mts'
import { findFlags } from './agmsg-monitor/flow.mts'

import { discover, sameRequest, type ScanCache } from './questions.mts'
import { cachedJudge, jev } from './question-jev.mts'

const host = '127.0.0.1'
const configFile = new URL('./monitor.local.json', import.meta.url)
const settings = existsSync(configFile) ? JSON.parse(readFileSync(configFile,'utf8')) : {}
const {tailHost, phone, recipient='operator'} = settings
if (typeof recipient !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(recipient)) throw Error('Invalid recipient')
const isTail = (ip:unknown) => typeof ip==='string' && isIPv4(ip) && /^100\.(6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\./.test(ip)
if (tailHost!==undefined || phone!==undefined) {
  if (!isTail(tailHost) || !isTail(phone) || tailHost===phone) throw Error('Set distinct Tailscale IPv4 addresses for tailHost and phone')
}
const port = 19580
const page = readFileSync(new URL('./index.html', import.meta.url),'utf8').replaceAll('__RECIPIENT__', recipient)
const core=settings.core??(existsSync(join(homedir(),'.agents','skills','agmsg195','scripts','api.sh'))?'agmsg195':'agmsg')
if(core!=='agmsg195'&&core!=='agmsg') throw Error('Unknown agmsg core')
const reviewedFile=new URL('./reviewed.local.json',import.meta.url)
let reviewed:Record<string,string>={}
try{
  const record=JSON.parse(readFileSync(reviewedFile,'utf8'))
  if(record.core===core&&record.version===readFileSync(join(homedir(),'.agents','skills',core,'VERSION'),'utf8').trim()&&record.hashes)
    reviewed=record.hashes
}catch{ /* No local record: report all differences. */ }
const scripts = '~/.agents/skills/'+core+'/scripts/'
const bash = 'C:/Program Files/Git/bin/bash.exe'

function run(command: string, args?: string[], timeout=15000): Promise<string> {
  return new Promise((resolve, reject) => {
    const invocation = args ? [command, 'agmsg-monitor', ...args] : [scripts + command]
    execFile(bash, ['-lc', ...invocation], {
      windowsHide: true, timeout, maxBuffer: 16777216, encoding: 'utf8'
    }, (error, stdout) => {
      // daemon status also emits valid JSON when the daemon is down.
      if (error && !(command.startsWith('agmsg daemon') && error.code === 1 && stdout.trim())) {
        reject(new Error('agmsg query failed'))
      } else resolve(stdout.trim())
    })
  })
}

const queries=new Map<string,ReturnType<typeof queryRows>>()
function rows(args: string) {
  const pending=queries.get(args)
  if(pending) return pending
  const result=queryRows(args).finally(()=>queries.delete(args))
  queries.set(args,result)
  return result
}
async function queryRows(args: string) {
  const raw = await run('api.sh get teams' + args)
  return raw ? raw.split(/\r?\n/).map(line => JSON.parse(line)) : []
}

function destination(key: string) {
  const [team, name] = JSON.parse(key)
  return { team, name }
}

// Join only on the live delivery socket. A reused member name or cwd is not a conversation ID.
async function claudeLinks() {
  const dir = join(homedir(), '.claude', 'sessions')
  const links = new Map<string, {chat?:string,file?:string} | null>()
  const files = await readdir(dir).catch(() => [])
  await Promise.all(files.filter(file => /^\d+\.json$/.test(file)).map(async file => {
    try {
      const {pid, messagingSocketPath: socket, bridgeSessionId: id, sessionId, cwd} = JSON.parse(await readFile(join(dir,file),'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0 || !socket || typeof socket !== 'string') return
      process.kill(pid, 0)
      const valid = typeof id === 'string' && /^session_[a-zA-Z0-9_-]+$/.test(id)
      const transcript=typeof cwd==='string' && /^[a-f0-9-]{36}$/i.test(sessionId)
        ? join(homedir(),'.claude','projects',cwd.replace(/[^a-zA-Z0-9]/g,'-'),sessionId+'.jsonl') : undefined
      links.set(socket, links.has(socket) ? null : {chat:valid?'https://claude.ai/code/'+id:undefined,file:transcript})
    } catch { /* A session can close during the scan. */ }
  }))
  return links
}

// Keep local transcript identities off the ordinary snapshot and bridge.
const transcriptIds=new WeakMap<object,string>()
const usage={calls:0,tokens:0,hits:0,failures:0}
const judge=cachedJudge(jev(process.env.TYPESAFE_API_KEY??'',usage),usage)
const questionCache:ScanCache=new Map()
let discovering:ReturnType<typeof discover>|undefined
function scanQuestions(now:number){
  if(discovering)return discovering
  const visible=new Map<string,Set<number>>()
  const direct=new Map<string,{at:number,body:string}[]>()
  for(const seat of latestSeats?.seats??[]){
    const id=transcriptIds.get(seat)
    if(!id)continue
    const times=visible.get(id)??new Set<number>()
    const d=seat.inboxScan?.decisions
    if(d?.pending)times.add(d.pending.at)
    if(d?.responding)times.add(d.responding.at)
    if(d?.last)times.add(d.last.at)
    visible.set(id,times)
    const calls=direct.get(id)??[]
    for(const item of history.get(seat.team)?.values()??[]){
      const at=Date.parse(item.at)
      if(item.from===seat.name&&at>=now-86400000)calls.push({at,body:item.body})
    }
    direct.set(id,calls)
  }
  discovering=discover({now,judge,cache:questionCache,
    revision:s=>createHash('sha256').update(JSON.stringify([[...(visible.get(s.id)??[])],direct.get(s.id)])).digest('hex'),
    shown:(s,t)=>visible.get(s.id)?.has(t.at)||
      !!direct.get(s.id)?.some(c=>sameRequest(t,c))}).finally(()=>{discovering=undefined})
  return discovering
}

let latestSeats:{checkedAt:number,seats:{team:string,name:string,inboxScan?:{decisions:ReturnType<typeof recentDecisions>}|null}[]}|undefined
function evidenceFor(call:Call){
  if(!latestSeats||Date.now()-latestSeats.checkedAt>30000) return
  const matches=latestSeats.seats.filter(s=>s.team===call.team&&s.name===call.from&&s.inboxScan)
  if(matches.length===1) return callEvidence(matches[0].inboxScan?.decisions,Date.parse(call.at),call.body)
}
async function status() {
  const checkedAt=Date.now()
  const data = JSON.parse(await run('agmsg daemon status --json'))
  const bridges = await claudeLinks()
  // Enumerate pipe names without opening any endpoint or sending a probe.
  const prefix='\\\\.\\pipe\\'
  const pipes=process.platform==='win32'?await readdir(prefix).then(names=>new Set(names.map(n=>n.toLowerCase()))).catch(()=>null):null
  const seats = []
  const warnings = []
  for (const [key, label] of Object.entries({
    codex_seats: 'Codex', claude_code_seats: 'Claude Code',
    terminal_poke_seats: 'Terminal', grok_queue_seats: 'Grok'
  })) {
    const channel = data[key]
    if (channel?.state !== 'ok') warnings.push(label + ' の配信先を確認できません')
    for (const seat of channel?.seats ?? []) {
      let chat: string | undefined
      let file: string | undefined
      let routeIssue:string|undefined
      const dest=destination(seat.seat)
      if (data.text?.startsWith('agmsgd is running') &&
          channel.state === 'ok' && seat.state === 'addressable') {
        if (key === 'codex_seats' && typeof seat.thread === 'string' &&
            /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(seat.thread)) {
          chat = 'codex://threads/' + seat.thread
          file = codexFile(seat.thread)
        }
        if (key === 'claude_code_seats') {
          const bridge=bridges.get(seat.messaging_socket)
          const socket=seat.messaging_socket
          if(!socket) routeIssue='no_route'
          else if(process.platform==='win32'&&(!pipes||!socket.startsWith(prefix))) routeIssue='unverified'
          else if(pipes&&!pipes.has(socket.slice(prefix.length).toLowerCase())) routeIssue='pipe_missing'
          else if(bridge===null) routeIssue='ambiguous'
          else if(!bridge) routeIssue='no_session'
          else {chat=bridge.chat;file=bridge.file}
        }
      }
      const inboxScan = key==='codex_seats'||key==='claude_code_seats'
        ? await inspectInbox(file,dest.team,dest.name) : undefined
      if(inboxScan===null&&!routeIssue) routeIssue=file?'read_failed':seat.state==='addressable'?'no_transcript':'no_route'
      const guard=seat.inboxGuard
      const inboxGuard=Number.isSafeInteger(guard?.count)
        ? {count:guard.count, last:guard.last, holding:guard.holding===true} : undefined
      seats.push({ ...dest, label, state: seat.state, reason: seat.reason, chat, routeIssue, inboxScan, inboxGuard })
      const id=key==='codex_seats'?chat?.slice('codex://threads/'.length):file?.match(/([\da-f-]{36})\.jsonl$/i)?.[1]
      if(id)transcriptIds.set(seats[seats.length-1],id)
    }
  }
  for(const seat of seats){
    const decisions=seat.inboxScan?.decisions
    if(!decisions) continue
    if(!seat.inboxScan?.partial)
      await reconcileDeployment(decisions,(...args)=>deploymentIncludes(...args,settings.projects))
    decisions.blocks=await Promise.all(decisions.blocks.map(async b=>({...b,
      integrated:b.reason==='マージ保留'?await integration(b.refs,b.at,settings.projects):undefined})))
  }
  const unseen=unseenThreads(seats.map(s=>s.chat))
  if(!latestSeats||latestSeats.checkedAt<checkedAt) latestSeats={checkedAt,seats}
  const record=await diagnostics(data,join(homedir(),'.agents','skills',core),reviewed)
  warnings.push(...record.warnings)
  return {
    checkedAt, unseen, text: data.text, seats, warnings, history:record.history,
    expired: data.codex_expired?.map((item: {seat: string, created_at: string}) =>
      ({ ...destination(item.seat), at: item.created_at })) ?? null,
    pending: data.codex_pending?.map((item: {seat: string, created_at: string}) =>
      ({ ...destination(item.seat), at: item.created_at })) ?? null
  }
}

// Same read-only operation as history.sh. Agent names are positional parameters.
async function unreadRecords(team: string,roster:{types:string[],name:string}[]) {
  const names = roster.filter(member => !member.types.includes('agmsg-app')).map(member => member.name)
  // Keep each Git Bash invocation small. Share in-flight reads between the
  // overview and team detail, but never reuse a result for a changed roster.
  const key=JSON.stringify([team,names])
  const running=unreadScans.get(key)
  if (running) return running
  const scan=readBatches(team,names).finally(()=>unreadScans.delete(key))
  unreadScans.set(key,scan)
  return scan
}
const unreadScans=new Map<string,ReturnType<typeof readBatches>>()
async function readBatches(team:string,names:string[]){
  const records=[]
  // At most two concurrent batches per team. A failed batch invalidates the whole scan.
  for(let i=0;i<names.length;i+=8){
    const batches=[names.slice(i,i+4),names.slice(i+4,i+8)].filter(batch=>batch.length)
    const results=await Promise.all(batches.map(batch=>readBatch(team,batch)))
    records.push(...results.flat())
  }
  return records
}
async function readBatch(team:string,names:string[]){
  const result = await run(`set -eo pipefail
source ${scripts}lib/storage.sh
agmsg_storage_load
team="$1"
shift
# Match watch.sh: warm the driver's per-cycle cache in this shell, not a subshell.
if [ "$#" -gt 1 ] && declare -F _agmsg_partition_load >/dev/null; then
  agmsg_storage_dir >/dev/null
  _AGMSG_POLL_CYCLE_EPOCH=$((_AGMSG_POLL_CYCLE_EPOCH + 1))
  _agmsg_partition_load "$team" >/dev/null
fi
storage_store_exists "$team" || exit 1
for member in "$@"; do
  storage_list_unread "$team" "$member"
  printf '\\n'
done`, [team,...names], 30000)
  return result.split(/\r?\n/).filter(Boolean).map(line => {
    const {from,to,at}=JSON.parse(line)
    if (!from || !names.includes(to) || !Number.isFinite(Date.parse(at))) throw Error('unexpected unread record')
    return {from,to,at}
  })
}
async function unread(team:string) {
  const roster=await rows(' ' + team + ' members')
  const names=roster.filter(member=>!member.types.includes('agmsg-app')).map(member=>member.name)
  const records=await unreadRecords(team,roster)
  const groups = new Map<string, {name:string, count:number, oldest:string | null}>()
  for (const name of names) groups.set(name,{name,count:0,oldest:null})
  for (const item of records) {
    const group = groups.get(item.to)
    if (!group || !item.at) throw Error('unexpected unread record')
    group.count++
    if (!group.oldest || Date.parse(item.at) < Date.parse(group.oldest)) group.oldest = item.at
  }
  return [...groups.values()].sort((a,b) => b.count - a.count)
}
const inspections = new Map<string, ReturnType<typeof unread>>()
async function activity(team:string){
  const [roster,events]=await Promise.allSettled([
    rows(' ' + team + ' members'), rows(' ' + team + ' messages --limit 100')
  ])
  return {
    at:Date.now(),team,
    members: roster.status === 'fulfilled' ? roster.value.map(({name, types}) => ({name, types})) : null,
    messages: events.status === 'fulfilled' ? events.value : null
  }
}
const feeds=new Map<string,{at:number,result:ReturnType<typeof activity>}>()
function feed(team:string){
  const cached=feeds.get(team)
  if(cached&&Date.now()-cached.at<12000) return cached.result
  const result=activity(team)
  feeds.set(team,{at:Date.now(),result})
  return result
}
function publicFeed(data:Awaited<ReturnType<typeof activity>>){
  return {...data,messages:data.messages?.map(({from,to,at})=>({from,to,at})).reverse()??null}
}
async function collect(team:string){
  const [data,daemon]=await Promise.all([feed(team),status().catch(()=>null)])
  return {...publicFeed(data),daemon}
}
async function allTeams(names:string[]){
  const result=[]
  for(let i=0;i<names.length;i+=2){
    result.push(...await Promise.all(names.slice(i,i+2).map(async team=>{
    const data=await feed(team)
    const records=data.members?await unreadRecords(team,data.members).catch(()=>null):null
    return {...publicFeed(data),unread:records?.length??null,flags:findFlags(data.messages,records,Date.now(),recipient)}
    })))
  }
  return {at:Date.now(),groups:result}
}
let overview: {at:number,result:ReturnType<typeof allTeams>,key:string}|undefined

let current: {team: string, time: number, result: ReturnType<typeof collect>} | undefined
let teams: string[] = []
let nextList = 0
type Call = { key: string, team: string, from: string, at: string, body: string }
const answeredFile = new URL('./answered.json', import.meta.url)
const answered = new Set<string>(existsSync(answeredFile) ? JSON.parse(readFileSync(answeredFile,'utf8')) : [])
const history = new Map<string, Map<string, Call>>()

async function readCalls(team: string) {
  const roster = await rows(' ' + team + ' members')
  if (!roster.some(member => member.name === recipient && member.types.includes('agmsg-app'))) return null
  const known = history.get(team) ?? new Map<string, Call>()
  const fresh = new Map<string, Call>()
  let cursor = ''
  while (true) {
    const page = await rows(' ' + team + ' messages --agent ' + recipient + ' --limit 100' + cursor)
    let caughtUp = false
    for (const message of page) {
      if (message.to !== recipient) continue
      const key = createHash('sha256').update(JSON.stringify([team,message.id,message.at,message.from])).digest('hex')
      if (known.has(key)) caughtUp = true
      fresh.set(key,{key, team, from: message.from, at: message.at, body: message.body})
    }
    if (page.length < 100 || caughtUp) break
    const id = page[0].id
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || cursor === ' --before-id ' + id) throw Error('pagination')
    cursor = ' --before-id ' + id
  }
  for (const [key,item] of fresh) known.set(key,item)
  history.set(team,known)
  return [...known.values()]
}

async function scanCalls() {
  const items: Call[] = []
  const missing: string[] = []
  const failed: string[] = []
  for (const team of teams) {
    try {
      const records = await readCalls(team)
      if (records) items.push(...records)
      else missing.push(team)
    } catch {
      failed.push(team)
    }
  }
  return {items, missing, failed}
}
let scanning: ReturnType<typeof scanCalls> | undefined
function markCall(key: string, done: boolean) {
  if (![...history.values()].some(records => records.has(key))) return false
  const next = new Set(answered)
  if (done) next.add(key)
  else next.delete(key)
  const temporary = new URL('./answered.json.tmp', import.meta.url)
  writeFileSync(temporary,JSON.stringify([...next]))
  renameSync(temporary,answeredFile)
  if (done) answered.add(key)
  else answered.delete(key)
  return true
}
async function refreshTeams(lastVisit:number){
  if(lastVisit<nextList) return
  teams=(await rows('')).map(row=>row.name).filter(name=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name))
  nextList=lastVisit+60000
}
function teamFlow(lastVisit:number){
  const key=JSON.stringify(teams)
  if(!overview||overview.key!==key||lastVisit-overview.at>=30000){
    const result=allTeams(teams)
    overview={key,at:Infinity,result}
    result.then(()=>{if(overview?.result===result) overview.at=Date.now()},
      ()=>{if(overview?.result===result) overview=undefined})
  }
  return overview.result
}
function calls(){
  return scanning ??= scanCalls().finally(() => { scanning = undefined })
}
const decisionTag=/^\s*(?:【(判断|承認|質問|相談|依頼|確認)】|(?!【(?:完了|報告|異常)】)[\s\S]*[？?]\s*$)/
const serveBridge=bridge()
async function progressFor(items:Call[]){
  const requests=items.filter(item=>decisionTag.test(item.body))
  const conversation=uniqueEvidence(requests,evidenceFor)
  const git=await mergeProgress(requests,(repo,id)=>confirmedMerge(repo,id,settings.projects))
  const snapshot=latestSeats
  const replies=await responses(requests,item=>{
    if(!snapshot||Date.now()-snapshot.checkedAt>30000)return
    const seats=snapshot.seats.filter(s=>s.team===item.team&&s.name===item.from)
    if(seats.length===1&&seats[0].inboxScan&&'label' in seats[0]&&seats[0].label==='Codex')return transcriptIds.get(seats[0])
  })
  if(!snapshot||Date.now()-snapshot.checkedAt>30000||latestSeats!==snapshot)replies.clear()
  return {has:(key:string)=>conversation.has(key)||git.has(key)||replies.has(key),conversation,git,replies}
}
async function summary(){
  const now=Date.now()
  await refreshTeams(now)
  const [flow,records]=await Promise.all([teamFlow(now),calls()])
  const progress=await progressFor(records.items)
  return {at:flow.at,groups:flow.groups.map(g=>({
    team:g.team,members:g.members?.length??null,messages:g.messages?.length??null,
    unread:g.unread, flags:g.unread===null||g.messages===null?null:g.flags.length,
    requests:records.failed.includes(g.team)?'failed':records.missing.includes(g.team)?'missing':
      records.items.filter(c=>c.team===g.team&&!answered.has(c.key)&&!progress.has(c.key)&&decisionTag.test(c.body)).length
  }))}
}
const handle: RequestListener = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if(req.url?.startsWith('/bridge/')) return serveBridge(req,res,summary)
  const local = req.socket.localAddress
  const remote = req.socket.remoteAddress
  const allowed = (local === host && remote === host) ||
    (local === tailHost && (remote === phone || remote === tailHost))
  if (!allowed || req.headers.host !== local + ':' + port ||
      (req.url !== '/' && !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']))) {
    res.writeHead(403).end()
    return
  }
  // Sharing the dashboard does not by itself opt other installations into sharing questions.
  const pc=local===host && remote===host
  const registeredPhone=!!phone && local===tailHost && remote===phone
  const questionsEnabled=settings.questionDiscovery===true &&
    (pc || (registeredPhone && settings.phoneQuestionDiscovery===true))
  if (req.url === '/' && req.method === 'GET') {
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(page.replace('__QUESTION_DISCOVERY__',questionsEnabled?(pc?'pc':'phone'):'off'))
    return
  }
  if (req.headers['x-monitor'] !== '1') {
    res.writeHead(404).end()
    return
  }
  const lastVisit = Date.now()
  try {
    if(req.url==='/questions'){
      if(!questionsEnabled||req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host){
        res.writeHead(403).end()
        return
      }
      const result=await scanQuestions(lastVisit)
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result))
      return
    }
    const action = req.url?.match(/^\/calls\/([a-f0-9]{64})\/(done|undo)$/)
    if (action && req.method === 'POST' && req.headers.origin === 'http://' + req.headers.host) {
      res.writeHead(markCall(action[1],action[2] === 'done') ? 204 : 404).end()
      return
    }
    if (req.method !== 'GET' || !(req.url === '/calls' || req.url === '/flow' || req.url?.startsWith('/snapshot?'))) {
      res.writeHead(404).end()
      return
    }
    await refreshTeams(lastVisit)
    if (req.url === '/flow') {
      const result=await teamFlow(lastVisit)
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result))
      return
    }
    if (req.url === '/calls') {
      const result = await calls()
      const progress=await progressFor(result.items)
      const items = await Promise.all(result.items.map(async item=>{
        const evidence=progress.conversation.get(item.key)
        const integrated=evidence?await integration(evidence.refs,Date.parse(item.at),settings.projects):undefined
        return {...item,done:answered.has(item.key),evidence:evidence?{...evidence,integrated}:progress.git.get(item.key)??progress.replies.get(item.key)}
      }))
      res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({...result,items}))
      return
    }
    const params = new URL(req.url, 'http://localhost').searchParams
    const requested = params.get('team')
    const team = requested && teams.includes(requested) ? requested : teams[0]
    if (!team) throw new Error('no team')
    if (params.has('unread')) {
      if (requested !== team) throw Error('unknown team')
      const scan = inspections.get(team) ?? unread(team).finally(() => inspections.delete(team))
      inspections.set(team,scan)
      const recipients = await scan
      res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({team,recipients,at:Date.now()}))
      return
    }
    if (!current || team !== current.team || lastVisit - current.time > 9000) {
      current = {team, time: lastVisit, result: collect(team)}
    }
    const cached = await current.result
    const delivery = cached.daemon?.text?.startsWith('agmsgd is running')
      ? await deliveryWarnings(join(homedir(),'.agents','skills',core,'run')) : null
    const snapshot = {...cached,daemon:cached.daemon && {...cached.daemon,delivery}}
    res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({...snapshot, teams, teamLabels:settings.teamLabels, activityTeams:teams.filter(team=>Array.isArray(settings.activityTeams)&&settings.activityTeams.includes(team)), serverAt:Date.now()}))
  } catch {
    res.writeHead(503).end()
  }
}
const server = createServer(handle)
server.on('error', () => {
  console.error('Port 19580 unavailable. Check http://127.0.0.1:19580/')
  process.exit(1)
})
server.listen(port, host, () => {
  console.log('http://127.0.0.1:19580/  •  Ctrl+C to stop')
  if (!tailHost) return
  const mobile = createServer(handle)
  mobile.on('error', (error) => {
    console.error(error.message)
    setTimeout(() => mobile.listen(port, tailHost), 30000)
  })
  mobile.listen(port, tailHost)
})
