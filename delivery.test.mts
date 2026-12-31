import test from 'node:test'
import assert from 'node:assert/strict'
import {basename} from 'node:path'
import {deliveryWarnings} from './delivery.mts'

const now=Date.parse('2026-12-31T00:40:00Z')
const at=new Date(now).toISOString()
const key='agmsgd.seat.orchard-mika-abcdef12'
const file=key+'.json'
const record={component:key,state:'down',since:'2026-12-30T23:20:37Z',updated:at,
  reason:'agmsgd cannot reach mika@orchard (messaging_destination_missing); messages are stored but not delivered',recovery:'PRIVATE'}
function check(files:Record<string,unknown>,heartbeat=at){
  return deliveryWarnings('run',now,{
    list:async()=>Object.keys(files),
    read:async path=>basename(path)==='agmsgd-heartbeat.json'?JSON.stringify({at:heartbeat}):JSON.stringify(files[basename(path)])
  })
}
test('current warning, then recovery despite retained history and unread',async()=>{
  const history={'state.json':{failed:1910,unread:1},[file+'.shown']:true}
  assert.deepEqual(await check({...history,[file]:record}),{incomplete:false,items:[
    {team:'orchard',name:'mika',since:Date.parse(record.since),kind:'missing'}]})
  assert.deepEqual(await check(history),{incomplete:false,items:[]})
})
test('partial reads retain confirmed warnings and exclude stale records',async()=>{
  const result=await check({[file]:{...record,state:'degraded'},'agmsgd.seat.other.json':null})
  assert.equal(result.incomplete,true)
  assert.equal(result.items[0].kind,'unknown')
  for(const result of [await check({},record.since),await check({[file]:{...record,updated:record.since}}),
    await deliveryWarnings('run',now,{read:async()=>JSON.stringify({at}),list:async()=>{throw Error()}})])
    assert.deepEqual(result,{items:[],incomplete:true})
})
