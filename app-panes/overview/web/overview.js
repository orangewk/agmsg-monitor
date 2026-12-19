const $=id=>document.getElementById(id)
let ja=navigator.language.startsWith('ja'),token='',data,phase='idle',pending,timer
const t=(jp,en)=>ja?jp:en
const label=(id,jp,en)=>$(id).textContent=t(jp,en)
const el=(tag,text)=>{
  const node=document.createElement(tag)
  node.textContent=text
  return node
}
function score(g){return Number(g.requests>0)*4+Number(g.flags>0)*2+Number(g.unread>0)}
function card(g){
  const box=document.createElement('article')
  const count=n=>n??t('取得不可','Unavailable')
  const request=g.requests==='missing'?t('宛先未登録','Not registered'):g.requests==='failed'?null:g.requests
  const list=document.createElement('dl')
  for(const [name,value] of [[t('判断待ち候補','Requests'),request],[t('詰まり候補','Delays'),g.flags],[t('未読','Unread'),g.unread]]){
    const field=document.createElement('div'),dd=el('dd',count(value))
    if(value!==0) dd.className='warn'
    field.append(el('dt',name),dd)
    list.append(field)
  }
  box.append(el('h2',g.team),el('p',t(count(g.members)+' 人 · 直近 '+count(g.messages)+' 通',count(g.members)+' members · '+count(g.messages)+' recent messages')),list)
  return box
}
let challenge
function render(){
  document.documentElement.lang=t('ja','en')
  label('language','English','日本語')
  label('title','全チーム','All teams')
  label('request','Windowsで番号を照合','Compare numbers on Windows')
  label('compare','この画面とWindowsの6桁が同じときだけ、2分以内に「許可」を押してください。確認画面が出ないときは「取り消す」を押してコードで接続できます。','Within two minutes, click 許可 (Allow) on Windows only if both numbers match. If no prompt appears, cancel and use a code.')
  label('cancel','取り消す','Cancel')
  $('match').hidden=!challenge
  $('number').textContent=challenge?.number??''
  $('request').disabled=!!pending
  label('help','コードで接続する場合は、このPCで http://127.0.0.1:19580/ の下部「agmsg Desktop と接続」からコードを発行し、2分以内に貼り付けてください。','To use a code instead, visit http://127.0.0.1:19580/ and expand “agmsg Desktop と接続” at the bottom. Click “接続コードを発行” and paste the code within two minutes.')
  $('code').placeholder=t('接続コード','Pairing code')
  $('code').setAttribute('aria-label',$('code').placeholder)
  label('connect','接続','Connect')
  label('refresh','更新','Refresh')
  label('disconnect','表示を終了','Disconnect')
  $('controls').hidden=!token
  $('pair').hidden=!!token||!!challenge
  $('connect').disabled=$('refresh').disabled=!!pending
  const status={idle:'',matching:'',busy:t('別の要求を確認中か、再試行までの待ち時間です。30秒以上あけてください。','Another request is pending or rate limited. Wait at least 30 seconds.'),
    denied:t('接続できませんでした。拒否または期限切れです。','Request declined or expired.'),
    unavailable:t('番号照合を開始できません。常駐版とトレイを更新するか、コードで接続してください。','Update the server and tray or use a pairing code.'),waiting:t('集計中…','Loading…'),expired:t('コードが無効か期限切れです。再発行してください。','Invalid or expired. Issue a new code.'),
    error:t('取得失敗。常駐版の起動とバージョンを確認してください。','Unable to load. Check the Windows monitor and its version.')}
  $('state').textContent=phase==='waiting'?status.waiting:data?data.groups.length+t(' チーム · 集計開始 ',' teams · scan started ')+new Date(data.at).toLocaleTimeString():status[phase]
  $('groups').replaceChildren(...(data?[...data.groups].sort((a,b)=>score(b)-score(a)).map(card):[]))
  label('note','チーム名と集計値のみ。詰まりは直近100通からの推定です。内訳の取得に失敗したチームは件数を表示しません。表示中は1分ごとに更新。接続は最長8時間です。','Team names and counts only. Delays are estimates from up to 100 recent messages. Incomplete counts are marked unavailable. Refreshes every minute while visible. Sessions last up to 8 hours.')
}
function reset(next){
  clearTimeout(timer)
  pending?.abort()
  challenge=pending=data=undefined
  token=$('code').value=''
  phase=next
  render()
}
async function send(path,credential,method,controller){
  const r=await fetch('http://127.0.0.1:19580/bridge/'+path,{
    method,headers:{Authorization:'Bearer '+credential},credentials:'omit',redirect:'error',
    cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(path==='summary'?120000:8000)])
  })
  if(!r.ok) throw r.status
  return r.json()
}
async function compare(){
  if(pending) return
  const controller=pending=new AbortController()
  phase='matching'
  render()
  try{
    const result=await send('request','request','POST',controller)
    if(pending!==controller) return
    challenge=result
    render()
    while(pending===controller){
      await new Promise(resolve=>setTimeout(resolve,1500))
      if(pending!==controller) return
      const session=await send('claim',result.claim,'POST',controller)
      if(pending!==controller||session.waiting) continue
      token=session.token
      challenge=pending=undefined
      render()
      await load()
      return
    }
  }catch(error){
    if(pending===controller) reset(error===429?'busy':error===401?'denied':'unavailable')
  }
}
$('request').onclick=compare
$('cancel').onclick=()=>{
  if(challenge) send('cancel',challenge.claim,'POST',new AbortController()).catch(()=>{})
  reset('idle')
}
async function load(){
  if(pending||document.hidden) return
  const controller=pending=new AbortController()
  clearTimeout(timer)
  phase='waiting'
  render()
  const request=(path,credential,method)=>send(path,credential,method,controller)
  try{
    if(!token){
      const code=$('code').value.trim()
      $('code').value=''
      if(!/^[\w-]{32}$/.test(code)) throw 401
      const session=await request('pair',code,'POST')
      if(pending!==controller) return
      token=session.token
      render()
    }
    const result=await request('summary',token,'GET')
    if(pending!==controller) return
    data=result
    phase='idle'
  }catch(error){
    if(pending!==controller) return
    if(error===401) return reset('expired')
    data=undefined
    phase='error'
  }finally{
    if(pending===controller){
      pending=undefined
      render()
      if(token) timer=setTimeout(load,60000)
    }
  }
}
$('connect').onclick=$('refresh').onclick=load
$('code').onkeydown=e=>{if(e.key==='Enter')load()}
$('disconnect').onclick=()=>reset('idle')
$('language').onclick=()=>{ja=!ja;render()}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&token)load()})
render()
