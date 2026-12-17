import {connect} from './agmsg-addon.js'
const state=document.getElementById('state')
const groups=document.getElementById('groups')
const button=document.getElementById('refresh')
let busy=false, expiry, reads=0
function hide(message){
  clearTimeout(expiry)
  groups.replaceChildren()
  state.textContent=message
}
async function read(){
  if(busy||document.hidden) return
  busy=button.disabled=true
  const start=performance.now()
  try{
    const file=await app.fs.read('summary.json',{offset:0,length:65536})
    if(!file.eof||typeof file.text!=='string') throw Error()
    const {at,groups:rows}=JSON.parse(file.text)
    if(!Number.isSafeInteger(at)||at>Date.now()||!Array.isArray(rows)||rows.length>500) throw Error()
    const remaining=at+120000-Date.now()
    const stamp=new Date(at).toLocaleTimeString('ja-JP')
    const stale=()=>hide('更新停止 · 最終集計 '+stamp+' · 現在の件数は不明です')
    if(remaining<=0) return stale()
    const cards=rows.map(({team,requests})=>{
      if(typeof team!=='string'||!team||team.length>128||
        !(requests===null||Number.isSafeInteger(requests)&&requests>=0)) throw Error()
      const card=document.createElement('article')
      const name=document.createElement('h2')
      name.textContent=team
      card.append(name,'判断待ち候補 '+(requests===null?'取得不可':requests+'件'))
      return card
    })
    clearTimeout(expiry)
    groups.replaceChildren(...cards)
    state.textContent=rows.length+' チーム · 集計 '+stamp+' · 読込 '+(++reads)+' 回 · '+Math.round(performance.now()-start)+' ms'
    expiry=setTimeout(stale,remaining)
  }catch{hide('読込不可 · 専用フォルダの許可と集計ファイルを確認してください')}
  finally{busy=button.disabled=false}
}
const app=connect({sample:false,onInit:read})
button.onclick=read
document.addEventListener('visibilitychange',()=>{if(!document.hidden) read()})
setInterval(read,60000)