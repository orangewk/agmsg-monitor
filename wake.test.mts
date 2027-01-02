import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

// Exercise the shipped patch, or the two modules staged for deployment.
const patch=readFileSync(new URL('./agmsg-v1.9.5-inbox-guard.patch',import.meta.url),'utf8').replaceAll('\r','')
function source(file){
  if(process.env.GUARD_DIR) return readFileSync(join(process.env.GUARD_DIR,file),'utf8')
  const part=patch.split('+++ b/scripts/daemon/channels/'+file+'\n')[1].split('diff --git ')[0]
  return part.split('\n').filter(s=>s.startsWith('+')).map(s=>s.slice(1)).join('\n')
}
const {createInboxGuard}=await import('data:text/javascript;base64,'+Buffer.from(source('inbox-guard.mjs')).toString('base64'))
function channel(name){
  const arg=source(name+'-queue.mjs').match(/const guard = createInboxGuard\(now, ticks(?:, ([\d_]+))?\);/)
  assert.ok(arg)
  let ms=0
  const clock=()=>ms
  return {guard:createInboxGuard(clock,clock,arg[1]?Number(arg[1].replaceAll('_','')):undefined),set:t=>{ms=t}}
}
const pending={unread:true,previousUnread:true}
test('six messages consumed by two checks leave no stale wakeups',()=>{
  const {guard,set}=channel('codex')
  let sent=0,read=0,tip=0,cursor=0
  const poll=(t,n=tip)=>{
    set(t);tip=n
    if(tip<=cursor||tip<=read||guard.hold('a','t',cursor,{unread:true,previousUnread:cursor>read}))return
    guard.accepted('a','t',cursor=tip);sent++
  }
  poll(0,1);poll(97000,2);poll(184000);poll(227000,3);poll(370000);poll(528000,4);poll(554000)
  assert.equal(sent,1)
  read=tip
  poll(609000,5);poll(623000,6)
  read=tip;poll(748000)
  assert.deepEqual([read,sent,sent-2],[6,2,0])
})
for(const [name,limit] of [['codex',900000],['claude-code',180000]]){
  test(name+' bounded wait including failed inbox read',()=>{
    const {guard,set}=channel(name)
    guard.accepted('a','t','1')
    for(const t of [0,10000,limit-1]){
      set(t)
      assert.equal(guard.hold('a','t','1',pending),true)
    }
    set(limit)
    assert.equal(guard.hold('a','t','1',pending),false)
  })
}
test('read, handoff, restart, cursor change and uncertain receipt',()=>{
  const {guard,set}=channel('codex')
  guard.accepted('a','t','1')
  assert.equal(guard.hold('a','t','1',{unread:true,previousUnread:false}),false)
  assert.equal(guard.hold('a','other','1',pending),false)
  guard.accepted('a','t','1')
  assert.equal(guard.hold('a','t','2',pending),false)
  assert.equal(channel('codex').guard.hold('a','t','1',pending),false)
  guard.uncertain('a','t','1')
  assert.equal(guard.cooling('a','t','1',true),true)
  set(30000)
  assert.equal(guard.cooling('a','t','1',true),false)
})
