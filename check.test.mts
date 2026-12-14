import test from 'node:test'
import assert from 'node:assert/strict'
import {summary} from './agmsg-monitor/check.mts'

const flag = {kind:'reply', from:'a', to:'b', at:'2026-01-01T00:00:00Z', count:1}
const data = {at:0, groups:[
  {team:'one', members:['private'], messages:['private'], unread:0, flags:[{...flag, body:'private'}]},
  {team:'two', members:[], messages:null, unread:null, flags:[]}
]}
test('only selected metadata leaves the client', () => {
  assert.deepEqual(summary(data), {at:new Date(0).toISOString(), checked:2,
    incomplete:[{team:'two',missing:['messages','unread']}], candidates:[{team:'one', ...flag}]})
})
test('team selection and unknown team', () => {
  assert.deepEqual(summary(data,'two').candidates, [])
  assert.throws(() => summary(data,'missing'))
})
