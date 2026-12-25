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

test('receipt gaps are distinct from broken transcripts and age out',()=>{
 const scan=scanRecords(cycle(1,'unknown'),'team','alice')
 assert.equal(summarize(scan,now).partial,false)
 assert.equal(summarize(scan,now).gaps,1)
 assert.equal(summarize(scan,now+86400000).gaps,0)
 assert.equal(summarize(scanRecords([cycle(1)[0],...cycle(2)],'team','alice'),now).gaps,0)
})
test('Codex wait completes only the matching cell',()=>{
 const lines=[...two,...cycle(3,'Script running with cell ID 45')]
 const wait=(id:number)=>[
  {type:'custom_tool_call',name:'wait',call_id:'w',input:JSON.stringify({cell_id:id})},
  {type:'custom_tool_call_output',call_id:'w',output:'Script completed\nOutput:\n'+empty}
 ].map(payload=>JSON.stringify({timestamp:new Date(now-3),type:'response_item',payload}))
 assert.equal(hit([...lines,...wait(99)]),undefined)
 assert.equal(hit([...lines,...wait(45)])?.count,3)
})

test('Claude completion without a receipt stays unknown until the matching output is read',()=>{
 const event=(type:string,content:unknown)=>JSON.stringify({type,timestamp:new Date(now-1),message:{content}})
 const bash=event('assistant',[{type:'tool_use',name:'Bash',id:'cmd',input:{command:'inbox.sh team alice'}}])
 const task=event('user',[{type:'tool_result',tool_use_id:'cmd',content:'Command running in background with ID: job. Output is being written to: C:/scratch/job.output'}])
 const complete=event('user','<task-notification><task-id>job</task-id><tool-use-id>cmd</tool-use-id><status>completed</status></task-notification>')
 const batch=[...two,event('user',nudge(3)),bash,task]
 const read=(file:string)=>[event('assistant',[{type:'tool_use',name:'Read',id:'r',input:{file_path:file}}]),event('user',[{type:'tool_result',tool_use_id:'r',content:'1→No new messages.'}])]
 assert.equal(summarize(scanRecords(batch,'team','alice'),now).running,1)
 assert.equal(summarize(scanRecords([...batch,complete],'team','alice'),now).gaps,1)
 assert.equal(hit([...batch,complete,...read('other/job.output')]),undefined)
 assert.equal(hit([...batch,complete,...read('C:/scratch/job.output')])?.count,3)
})
test('an append reads only new bytes, retains unfinished checks and retries an incomplete line',async t=>{
 const {default:fs}=await import('node:fs/promises'),{syncBuiltinESMExports}=await import('node:module')
 const {inspectInbox}=await import('./empty-inbox.mts')
 let data=Buffer.from([JSON.stringify({padding:'x'.repeat(9*1024*1024)}),...two,...cycle(3).slice(0,2)].join('\n')+'\n')
 const reads:number[]=[]
 t.mock.method(fs,'stat',async()=>({size:data.length,ino:1,mtimeMs:data.length}))
 t.mock.method(fs,'open',async()=>({
   read:async(buf:Buffer,offset:number,len:number,pos:number)=>{
     reads.push(len)
     return {bytesRead:data.copy(buf,offset,pos,pos+len)}
   },close:async()=>{}
 }))
 syncBuiltinESMExports()
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
 const sample=()=>inspectInbox('fixture','team','alice')
 assert.equal((await sample())?.running,1)
 const last=cycle(3)[2]
 data=Buffer.concat([data,Buffer.from(last.slice(0,20))])
 assert.equal((await sample())?.partial,true)
 data=Buffer.concat([data,Buffer.from(last.slice(20)+'\n')])
 const final=await sample()
 assert.equal(final?.alert?.count,3)
 assert.equal(final?.partial,false)
 assert.equal((await sample())?.alert?.count,3)
 assert.deepEqual(reads.slice(1),[20,Buffer.byteLength(last)+1])
 console.log('Read sizes',reads)
 data=Buffer.from(cycle(4).join('\n')+'\n')
 assert.equal((await sample())?.alert,undefined)
})
