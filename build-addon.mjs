// Reuse the standalone layout and shared flow checks. No build at install time.
import {readFileSync,writeFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n')
const page=read('index.html')
const start=page.indexOf('function svg('),end=page.indexOf('function drawMap(',start)
if(start<0||end<start) throw Error('Map layout source missing')
const layout=page.slice(start,end)
const flow=stripTypeScriptTypes(read('agmsg-monitor/flow.mts'))
const target='app-panes/monitor/web/shared.js'
const js='// Generated with node build-addon.mjs\n'+layout+'export {svg, routeKey, agentColor, clustered, position}\n'+flow.replace(/[ \t]+$/gm,'').trimEnd()+'\n'
if(process.argv.includes('--check')){
  if(read(target)!==js) throw Error('Run node build-addon.mjs')
}else writeFileSync(new URL(target,import.meta.url),js)
