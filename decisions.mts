// Keep only timing, a fixed reason and explicit pull-request references.
type Request = {operation?:string, at:number, reason:string, refs:string[], reply?:number}
type Step = Request & {reply:number, action:number}
export type Decisions = {pending?:Request, last?:Step,blocks?:Request[]}

function request(text:string,at:number):Request|undefined {
  const tail=text.replace(/```[\s\S]*?```/g,'').trim().slice(-600)
  const reported=/(?:判断|承認|許可|裁定|合図|指示)待ち[^。！？?\n]{0,20}(?:はず|らしい|ようです|とのこと|と聞|と思われ)/
  const special=/モデル指定(?:だけ|を)?待|予算の回答待ち|裁定待ち|合図待ち/.exec(tail.split(/[。\n]/).filter(s=>!reported.test(s)).join('\n'))
  if(special&&!/待ち(?:では|は)ありません|待ちなし|解消済み/.test(tail))
    return {at,reason:special[0].startsWith('モデル')?'モデル指定':special[0].startsWith('予算')?'予算の確認':'方針の判断',refs:refsOf(tail)}
  const lines=tail.replaceAll('**','').split(/\n|。/).map(s=>s.trim()).filter(Boolean)
  const i=lines.findLastIndex(s=>!/^https?:\/\/\S+$/.test(s)&&
    /[？?]|ください[！!]?$|待ち|待って|待つ|ですか|しますか|awaiting|shall I |should I |may I /i.test(s))
  if(i<0 || lines.slice(i+1).some(s=>/完了|済み|解消|不要|取り下げ/.test(s))) return
  const ask=lines[i].replace(/https?:\/\/\S+/g,'')
  if(reported.test(ask)) return
  const publishing=/(?:公開|配備|デプロイ|リリース|publish|deploy|push|出し直)/i.test(ask)
  const casual=publishing&&/(?:して|めて|けて|出して)(?:も)?(?:よい|いい)[？?]$/.test(ask)
  if (!casual&&!/(?:マージ|merge).{0,45}(?:[？?]|待ってい?ます|待つ|待ちます|合図待ち|返事待ち)|(?:(?:して|めて|けて)(?:も)?(?:よい|いい)ですか|進めますか|しますか|しますかね|ください[！!]?$|(?:指示|判断|承認|許可)を待(?:ちます|っています)|(?:判断|承認|許可|指示)待ち|shall I |should I |may I |awaiting (?:your )?(?:approval|decision))/i.test(ask)) return
  if (/他チームの|(?:CI|テスト|ビルド|レビュー)(?:の完了|の結果)?(?:を待|待ち)|結果を確認してください|不要|ありません|解消|済みです|承認されました|お待ちください|待機してください|ご覧ください|参照してください/.test(ask)) return
  const reason=/マージ|merge/i.test(ask)?'マージの判断':
    publishing?'配備・公開の判断':
    /承認|許可|approval/i.test(ask)?'承認の確認':
    /進め|続け|着手|実行|実施|再開|proceed|continue/i.test(ask)?'進め方の確認':
    /選んで|選択|判断|指示|どちら|決めて|decision/i.test(ask)?'方針の判断':''
  if(!reason) return
  const refs=refsOf(lines.slice(i,i+2).filter((s,j)=>!j||/^https?:\/\/\S+$/.test(s)).join(" "))
  // Fixed vocabulary only. Never return transcript excerpts.
  const verbs=[
    [/再起動/,'再起動'],[/再登録/,'再登録'],[/削除/,'削除'],[/再開/,'再開'],
    [/停止/,'停止'],[/レビュー/,'レビュー'],[/実装/,'実装'],[/検証|テスト/,'検証'],
    [/配備|デプロイ|deploy/i,'配備'],[/公開|publish/i,'公開'],[/リリース/,'リリース'],
    [/プッシュ|push/i,'プッシュ'],[/更新/,'更新'],[/再試行/,'再試行']
  ] as const
  const actions=verbs.filter(([pattern])=>pattern.test(ask))
  return reason!=='マージの判断'&&actions.length===1&&!/しない|せず|不要|ではなく|以外|しません/.test(ask)
    ? {at,reason,refs,operation:actions[0][1]} : {at,reason,refs}
}

type Evidence={subjects:Subject[],at:number,reply:number,action:number,refs:string[],report:string,question:string,asked:number}
// Text used for matching must never be serialized to a client.
const evidence=new WeakMap<Decisions,Evidence[]>()
// Only the pending object in this transcript can own a deployment report.
// The per-request key survives incremental scans; no text is exposed to clients.
type Deployment={repo:string,source:string,release:string,at:number}
const deployments=new WeakMap<Request,Deployment>()
function singlePull(text:string){
  const refs=refsOf(text)
  if(refs.length!==1) return
  return /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(refs[0])
}
function recordDeployment(pending:Request,question:string,report:string,at:number){
  if(pending.reply||at<=pending.at||pending.reason!=='方針の判断') return
  if(!/配備準備/.test(question)||!/dev統合と初見試遊の判断待ち/.test(question)) return
  if(/[?？]|別件|承認待ち/.test(question)||/別件|失敗|未実施|中止/.test(report)) return
  const from=singlePull(question),to=singlePull(report)
  if(!from||!to||from[1]!==to[1]||from[2]===to[2]) return
  // A release checklist can also name individual issues in its bullet list.
  const plain=(text:string)=>text.replace(/https?:\/\/\S+/g,'')
  if([...plain(question).split('\n').filter(line=>!/^\s*[-*] /.test(line)).join('\n').matchAll(/#(\d+)\b/g)].some(m=>m[1]!==from[2])) return
  if([...plain(report).matchAll(/#(\d+)\b/g)].some(m=>m[1]!==to[2])) return
  const id=/^#(\d+)\s*本番配備(?:完了です|が完了しました|済みです)。/.exec(report.trim())?.[1]
  if(id!==to[2]||/判断待ち|保留|取り消|ロールバック|切り戻|未完了|[?？]/.test(report)) return
  if(!/(?:^|[。\n])\s*初見試遊で(?:は|も)?[^。\n]{0,90}(?:到達しました|成功しました|合格しました)。/.test(report)) return
  deployments.set(pending,{repo:from[1],source:from[2],release:id,at})
}
export async function reconcileDeployment(view:Decisions,
  includes:(repo:string,source:string,release:string,start:number,end:number)=>Promise<boolean>){
  const pending=view.pending
  if(!pending) return
  const d=deployments.get(pending)
  if(!d||d.at>Date.now()) return
  // Only change the snapshot. Never synthesize an answer or resolve explicit calls.
  if(await includes(d.repo,d.source,d.release,pending.at,d.at)&&view.pending===pending)
    view.pending=undefined
}
function refsOf(text:string){
  const refs=text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b|\bPR(?:[ \t]*#|[ \t]+)[1-9]\d*\b/gi)??[]
  return [...new Set(refs.map(ref=>ref.replace(/^PR[ \t]+(?=\d)/i,'PR #')))].slice(0,3)
}
function sameRef(a:string,b:string){
  if(a.startsWith('https')&&b.startsWith('https')) return a.toLowerCase()===b.toLowerCase()
  return a.match(/\d+$/)?.[0]===b.match(/\d+$/)?.[0]
}
type Subject={refs:string[],merge:boolean,deploy:boolean}
function subject(text:string,refs=refsOf(text)):Subject{
  const words=text.replace(/https?:\/\/\S+/g,'')
  return {refs,merge:/マージ|統合|\bmerge(?:d)?\b/i.test(words),
    deploy:/配備|デプロイ|リリース|公開|\b(?:deploy|release|publish)(?:ed)?\b/i.test(words)}
}
// A short PR number must not join two distinct repository URLs.
// Mixed operations or multiple PRs need human review.
function consistent(...subjects:Subject[]){
  const refs=subjects.flatMap(s=>s.refs)
  return !(subjects.some(s=>s.merge)&&subjects.some(s=>s.deploy)) &&
    refs.every((a,i)=>refs.slice(i+1).every(b=>sameRef(a,b)))
}
function overlap(a:string,b:string){
  const terms=a.replace(/https?:\/\/\S+|【.*?】|PR(?:[ \t]*#|[ \t]+)\d+\b|お願い|確認|変更|判断|実装|推奨|承認|回答|マージ|対応|採用|反映|完了|進め/g,' ').match(/[一-龥ァ-ヶー]{2,}|[a-zA-Z]{4,}/g)??[]
  return terms.some(t=>b.includes(t))
}
export function callEvidence(state:Decisions|undefined,at:number,body:string){
  if(!state) return
  const refs=refsOf(body)
  const target=subject(body,refs)
  for(const e of evidence.get(state)??[]){
    if(e.reply<=at||Math.abs(e.asked-at)>600000) continue
    if(!consistent(...e.subjects,target)) continue
    const match=refs.some(a=>e.refs.some(b=>sameRef(a,b)))
    if(refs.length&&e.refs.length&&!match) continue
    if(!match&&(!overlap(body,e.question)||!overlap(body,e.report))) continue
    return {at:e.at,reply:e.reply,action:e.action,refs:e.refs}
  }
}
// An observation cannot resolve multiple distinct request keys.
export function uniqueEvidence<T extends {key:string,team:string,from:string}>(
  items:T[], lookup:(item:T)=>ReturnType<typeof callEvidence>
){
  const matches=new Map<string,NonNullable<ReturnType<typeof callEvidence>>>()
  const owners=new Map<string,string|null>()
  for(const item of items){
    const e=lookup(item)
    if(!e) continue
    const id=JSON.stringify([item.team,item.from,e.reply,e.action,e.at])
    const owner=owners.get(id)
    if(owner===null) continue
    if(owner!==undefined && owner!==item.key){
      matches.delete(owner)
      owners.set(id,null)
    }
    else {owners.set(id,item.key);matches.set(item.key,e)}
  }
  return matches
}
function block(text:string,at:number){
  const line=text.split(/\n|。/).find(s=>/マージ(?:は|を)?(?:一旦)?保留|マージを見送り|(?:停止中|保留中|中断中|待ち|待っています)(?:です|となります)?[！!\s]*$/.test(s))
  if(!line) return
  const local=refsOf(line)
  for(const ref of refsOf(text)){
    if(ref.startsWith('https')&&!local.includes(ref)&&local.some(r=>sameRef(r,ref))) local.push(ref)
  }
  text=line
  const reason=/マージ(?:は|を)?(?:一旦)?保留|マージを見送り/.test(text)?'マージ保留':
    /(?:不具合|障害|エラー).{0,25}(?:停止中|保留中|中断中)/.test(text)?'不具合で停止':
    /(?:CI|ビルド|テスト|バッチ)(?:の完了|の結果)?(?:待ち|を待っています)/i.test(text)?'外部処理待ち':
    /(?:原稿|他担当|担当者|レビュー|他チーム)(?:の返事|の回答|の完了)?待ち/.test(text)?'他担当待ち':''
  if(reason&&!/待ち(?:では|は)ありません|保留(?:を)?解除/.test(text))return {reason,at,refs:local}
}
function humanText(text:string){
  let s=text.trim()
  const annotations=s.match(/<response-annotations>([\s\S]*?)<\/response-annotations>/)
  if(annotations){
    try{s=JSON.parse(annotations[1]).map((a:{annotation:string})=>a.annotation).join(' ')}catch{return ''}
  }
  return s
}
function affirmative(s:string){
  return !/[？?]|別件|しない|不要|まだ|保留|待って|どうやって|なぜ/.test(s)&&
    /^(?:はい|いいです|良い|よい|了解|推奨|ok\b|go\b|承認|お願いします|進めて|実施|そうして)|(?:してください|進めて|でGO|採用|承認します|でお願いします|でいい|でよい|お願いし|両方|マージして)/i.test(s)
}
export function decisionTracker(){
  const blocks:Request[]=[]
  const state:Decisions={blocks}
  const reports:Evidence[]=[]
  evidence.set(state,reports)
  let topic=subject(''),instruction=subject('')
  let latest=-Infinity,automatic=false,task=false,question='',lastAsk='',asked=0,reply=0,action=0
  function observe(kind:'assistant'|'input'|'tool'|'automatic'|'task',at:number,text=''){
    if(at<latest) return
    latest=at
    const pending=state.pending
    if(kind==='automatic'||kind==='task'){task=kind==='task';automatic=true;reply=action=0;return}
    if(kind==='input'){
      automatic=false
      const input=humanText(text)
      instruction=subject(input)
      reply=pending&&at>pending.at&&affirmative(input)&&consistent(topic,instruction)?at:0
      action=0
      if(pending && reply>pending.at) state.pending={...pending,reply}
      return
    }
    if(kind==='tool'){
      if(automatic||!reply||at-reply>600000||action) return
      action=at
      if(pending?.reply===reply) state.last={...pending,reply,action}
      return
    }
    const clean=text.replaceAll('**','').replace(/\x60{3}[\s\S]*?\x60{3}/g,'')
    const prose=clean.split('\n').filter(s=>!/^\s*[|>]/.test(s)).join('\n')
    const next=request(prose,at)
    const hold=block(prose,at)
    if(pending&&!next&&!hold) recordDeployment(pending,question,prose,at)
    const refs=refsOf(prose)
    const completed=/(?:マージ|統合|反映|修正|実装|配備|完了|採用|解消|公開|再開|解除)(?:済み|しました|されました)/.test(prose)
    const reportTopic=subject(prose,refs)
    if(!automatic&&completed&&action&&reply&&asked&&at>=action&&!next&&!hold&&
      consistent(topic,instruction,reportTopic)&&
      (overlap(question,prose)||pending?.refs.some(a=>refs.some(b=>sameRef(a,b))))){
      reports.push({at,reply,action,refs,subjects:[topic,instruction,reportTopic],report:prose.slice(0,2000),question,asked})
      action=reply=asked=0
    }
    if(!automatic&&completed){
      for(const b of [...blocks]){
        if(b.refs.length&&!b.refs.some(a=>refs.some(r=>sameRef(a,r)))) continue
        if(b.reason==='マージ保留'?/(マージ|統合)(しました|済み|されました)/.test(clean):
          /解除しました|再開しました|解消しました|(?:CI|ビルド|レビュー|テスト|バッチ).{0,10}完了しました/.test(clean)) blocks.splice(blocks.indexOf(b),1)
      }
    }
    if(hold&&!blocks.some(b=>b.reason===hold.reason&&b.refs.join()===hold.refs.join())) blocks.push(hold)
    // Only a distinct follow-up after a Claude task can replace an answered
    // question during an automatic turn. Inbox checks never authorize this.
    const ask=next?prose.trim().split(/[。\n]/).map(s=>s.trim()).filter(Boolean).at(-1)??'':''
    const fresh=!!pending?.reply&&at>pending.reply&&ask!==lastAsk&&/[？?]$/.test(ask)
    if(automatic&&(!next||(pending&&!(task&&fresh)))) return
    if(next){
      if(pending?.at===at) return
      topic=subject(prose,next.refs)
      lastAsk=ask
      state.pending=next
      question=prose.slice(0,2000);asked=at
      // Keep task output automatic until the next human input, including replayed text.
      reply=action=0;automatic=automatic&&task
    }else if(pending&&consistent(topic,reportTopic)&&
      (/取り下げ|判断不要|承認不要/.test(clean)||completed&&(pending.reply||overlap(question,clean)||pending.reason==='マージの判断'&&/マージ済み/.test(clean)))){
      state.pending=undefined
    }
  }
  return {state,observe}
}

export function recentDecisions(state:Decisions|undefined,now:number){
  const pending=state?.pending,last=state?.last
  const result={
    pending:pending&&!pending.reply&&pending.at<=now?pending:undefined,
    responding:pending?.reply&&pending.reply<=now?pending:undefined,
    blocks:state?.blocks?.filter(b=>b.at<=now)??[],
    last:last&&last.action<=now&&now-last.action<86400000?last:undefined
  }
  if(state) evidence.set(result,evidence.get(state)??[])
  return result
}
