// Keep only timing, a fixed reason and explicit pull-request references.
type Request = {at:number, reason:string, refs:string[], reply?:number}
type Step = Request & {reply:number, action:number}
export type Decisions = {pending?:Request, last?:Step}

function request(text:string,at:number):Request|undefined {
  const tail=text.replace(/```[\s\S]*?```/g,'').trim().slice(-600)
  const ask=tail.replaceAll('**','').split(/\n|。/).map(s=>s.trim()).filter(Boolean).at(-1)??''
  if (!/(?:(?:して|めて|けて)(?:も)?(?:よい|いい)ですか|進めますか|しますか|しますかね|ください[！!]?$|(?:指示|判断|承認|許可)を待(?:ちます|っています)|(?:判断|承認|許可|指示)待ち|shall I |should I |may I |awaiting (?:your )?(?:approval|decision))/i.test(ask)) return
  if (/不要|ありません|解消|済みです|承認されました|お待ちください|待機してください|ご覧ください|参照してください/.test(ask)) return
  const reason=/マージ|merge/i.test(ask)?'マージの判断':
    /配備|デプロイ|リリース|deploy|publish/i.test(ask)?'配備・公開の判断':
    /承認|許可|approval/i.test(ask)?'承認の確認':
    /進め|続け|着手|実行|実施|再開|proceed|continue/i.test(ask)?'進め方の確認':
    /選んで|選択|判断|指示|どちら|決めて|decision/i.test(ask)?'方針の判断':''
  if(!reason) return
  const refs=[...new Set(tail.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b|\bPR\s*#\d+/gi)??[])]
  return {at,reason,refs:refs.slice(0,3)}
}

export function decisionTracker(){
  const state:Decisions={}
  let latest=-Infinity
  function observe(kind:'assistant'|'input'|'tool'|'reset',at:number,text=''){
    if(at<latest) return
    latest=at
    const pending=state.pending
    if(kind==='assistant'){
      const next=request(text,at)
      if(next&&next.at===pending?.at) return
      state.pending=next
    }else if(kind==='input' && pending && !pending.reply && at>pending.at){
      state.pending={...pending,reply:at}
    }else{
      if(kind==='tool' && pending?.reply && at>=pending.reply)
        state.last={...pending,reply:pending.reply,action:at}
      state.pending=undefined
    }
  }
  return {state,observe}
}

export function recentDecisions(state:Decisions|undefined,now:number){
  const fresh=(at:number)=>at<=now && now-at<86400000
  const pending=state?.pending
  const last=state?.last
  return {
    pending:pending && !pending.reply && fresh(pending.at)?pending:undefined,
    last:last && fresh(last.action)?last:undefined
  }
}
