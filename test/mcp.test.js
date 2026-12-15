'use strict';
const test=require('node:test');const assert=require('node:assert');
const {spawn}=require('node:child_process');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
test('MCP initialize/tools/list/call with fake adb',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'phonect-mcp-'));
 const fake=path.join(dir,'adb');fs.writeFileSync(fake,`#!/bin/sh
if [ "$1" = devices ]; then echo "List of devices attached"; echo "FAKE123 device"; exit 0; fi
echo "fake-adb $@"\n`,{mode:0o755});
 const proc=spawn(process.execPath,[path.join(__dirname,'..','bin','phonect-mcp.js')],{env:{...process.env,PHONECT_ADB:fake}});
 let buf='';const waiters=[];
 proc.stdout.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);const w=waiters.shift();if(w)w(JSON.parse(line))}});
 const send=o=>{proc.stdin.write(JSON.stringify(o)+'\n');return new Promise(r=>waiters.push(r))};
 const init=await send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05'}});
 assert.equal(init.result.serverInfo.name,'phonect');
 const list=await send({jsonrpc:'2.0',id:2,method:'tools/list'});
 const names=list.result.tools.map(t=>t.name);
 for(const n of ['devices','screenshot','tap','text','app_install','app_analyze','shell','logcat','mirror_start','record_start'])assert.ok(names.includes(n),n);
 assert.ok(names.length>=30);
 const call=await send({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'devices',arguments:{}}});
 assert.match(call.result.content[0].text,/FAKE123/);
 const blocked=await send({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'shell',arguments:{command:'rm -rf /'}}});
 assert.equal(blocked.result.isError,true);
 proc.kill();
});
