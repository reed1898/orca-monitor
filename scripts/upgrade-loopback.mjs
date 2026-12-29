import assert from 'node:assert/strict'
import {WideDashboardServer,LanPairing} from './host.mjs'
import {PairUpgrade} from './pair-upgrade.mjs'
import {LanIdentity} from './lan-auth.mjs'
import {fetchPeerJson} from './peer-client.mjs'
const identity=new LanIdentity({get:async()=>null,set:async()=>{}})
const saved=new Map()
const storage={get:async k=>saved.get(k),set:async(k,v)=>saved.set(k,v)}
const pairing=new LanPairing({storage,port:()=>host.getPeerServerPort(),name:()=>'Synthetic Host'})
const host=new WideDashboardServer({pairing,getPeerTelemetry:()=>({schemaVersion:1,hostname:'Synthetic Host',cpu:{usagePercent:1,loadAvg:[]},network:{rxBytesPerSec:1},memory:{usagePercent:2},disk:{usagePercent:5},orca:{}})})
const loop='127.0.0.1'
try {
 await host.syncPeerTelemetryServer(true,0,'unrelated-fixture',loop,loop)
 const base='http://'+loop+':'+host.getPeerServerPort()
 assert.ok(host.getPeerServerPort()>0)
 for(const approved of [false,true]){
  let rows=[{id:'row',target:'http://100.64.1.2:19680/telemetry',linkedDeviceId:'env:fixture',mode:'http',name:'alias',token:'obsolete-fixture'}]
  const calls=[]
  const upgrade=new PairUpgrade({identity,name:()=>'Synthetic Viewer',enabled:()=>true,rows:()=>rows,
    request:async(url,auth,ms,method='GET')=>{
      const {pathname,search}=new URL(url)
      calls.push(pathname)
      assert.equal(typeof auth,'function')
      return fetchPeerJson(base+pathname+search,(u,m)=>{const sig=auth(u,m);assert.ok(sig.startsWith('Pulse1 '));return sig},ms,method)
    },
    commit:async(before,after,valid)=>{assert.ok(valid()&&before===rows);rows=after;return true},refresh:async()=>{}})
  if(!approved) await pairing.handle({action:'open'})
  const reply=await upgrade.handle({action:'upgrade',id:'row'})
  assert.ok(reply.upgrade)
  const state=await pairing.handle({action:'state'})
  const viewer=(approved?state.approved:state.pending)[0]
  assert.equal(viewer.code,reply.upgrade.code)
  if(!approved) await pairing.handle({action:'approve',id:viewer.id})
  assert.equal(rows[0].signed,undefined)
  assert.equal((await upgrade.handle({action:'confirmUpgrade',id:reply.upgrade.key})).status,'connected')
  assert.equal(rows[0].signed,true)
  assert.ok(!('token' in rows[0]))
  assert.equal(rows[0].id,'row')
  assert.equal(rows[0].linkedDeviceId,'env:fixture')
  assert.deepEqual(calls,['/pair','/pair/status','/telemetry'])
  console.log('v1.8.3 host -> v1.8.4 viewer',approved?'previously approved':'first approval',calls,'PASS')
 }
} finally {pairing.close();await host.close()}
