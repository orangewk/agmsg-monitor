import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanRecords,summarize } from './empty-inbox.mts'

const now=Date.now()
const empty='No new messages.'
const nudge=(id:number)=>'[agmsg:'+id+'] New messages are waiting. Check your agmsg inbox.'
function cycle(id:number,output=empty,name='alice'){
  return [
    {type:'message',role:'user',content:[{text:nudge(id)}]},
    {type:'custom_tool_call',call_id:String(id),input:'run("inbox.sh team '+name+'")'},
    {type:'custom_tool_call_output',call_id:String(id),output:[{text:JSON.stringify({exit_code:0,output})}]}
  ].map(payload=>JSON.stringify({timestamp:new Date(now-5000+id),type:'response_item',payload}))
}
const hit=(lines:string[],time=now)=>summarize(scanRecords(lines,'team','alice'),time).alert
const two=[...cycle(1),...cycle(2)]
const three=[...two,...cycle(3)]
test('three independent notifications, not duplicate checks',()=>{
  assert.equal(hit(two),undefined)
  assert.equal(hit(three)?.count,3)
  assert.equal(hit([...two,...cycle(2)]),undefined)
  assert.equal(hit([...two,...cycle(3).slice(1)]),undefined)
  assert.equal(hit([...two,...cycle(3,empty,'bob')]),undefined)
})
test('successful reads, unknown output and user input break a streak',()=>{
  for(const text of ['1 new message(s):\nNo new messages.','failed','']){
    assert.equal(hit([...two,...cycle(3,text),...cycle(4)]),undefined)
  }
  assert.equal(hit([...two,cycle(3)[0].replace(nudge(3),'hello'),...cycle(4)]),undefined)
  assert.equal(hit([...three,...cycle(4,'1 new message(s):')])?.latest,false)
  assert.equal(hit(three,now+86400000),undefined)
})
test('Claude wrapper, matching Bash tool result and errors',()=>{
  function claude(i:number,error=false){
    return [
      'Another Claude session sent a message:\n<cross-session-message from="agmsgd">\n'+nudge(i)+'\n</cross-session-message>\n\nThis came from another Claude session.',
      [{type:'tool_use',name:'Bash',id:String(i),input:{command:'bash $S/inbox.sh team alice 2>&1 | tail -30'}}],
      [{type:'tool_result',tool_use_id:String(i),content:empty,is_error:error}]
    ].map((content,k)=>JSON.stringify({type:k===1?'assistant':'user',message:{content},timestamp:new Date(now-1000+i)}))
  }
  assert.equal(hit([...claude(1),...claude(2),...claude(3)])?.count,3)
  assert.equal(hit([...claude(1),...claude(2),...claude(3,true)]),undefined)
})
