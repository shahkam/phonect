'use strict';
/* Phonect MCP server: local stdio JSON-RPC (MCP), no external server.
   Exposes phonect/adb capabilities as MCP tools for AI clients. */
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { resolveAdb } = require('../core/adb-bundle');
const { buildToolArgs } = require('../core/tools');
const pkg = require('../../package.json');

const S = (props={},req=[])=>({type:'object',properties:props,required:req,additionalProperties:true});
const str={type:'string'}, num={type:'number'}, bool={type:'boolean'};
const serialProp={serial:{...str,description:'Device serial; omit for first device'}};
const TOOLS=[
 ['devices','List connected Android devices',S()],
 ['device_info','Model, Android version, battery, display, storage',S(serialProp)],
 ['screenshot','Capture PNG screenshot (base64 image + optional save path)',S({...serialProp,path:str})],
 ['tap','Tap x,y',S({...serialProp,x:num,y:num},['x','y'])],
 ['swipe','Swipe x1,y1 to x2,y2',S({...serialProp,x1:num,y1:num,x2:num,y2:num,durationMs:num},['x1','y1','x2','y2'])],
 ['long_press','Long press x,y',S({...serialProp,x:num,y:num,durationMs:num},['x','y'])],
 ['key','Send keyevent name/number (BACK HOME RECENTS POWER ENTER DEL...)',S({...serialProp,key:str},['key'])],
 ['text','Type text incl Persian/Unicode via phonect engine (UHID/clipboard fallback)',S({...serialProp,text:str},['text'])],
 ['clipboard_get','Get phone clipboard via engine session',S(serialProp)],
 ['clipboard_set','Set phone clipboard via engine session',S({...serialProp,text:str},['text'])],
 ['app_list','List installed packages',S({...serialProp,thirdPartyOnly:bool,filter:str})],
 ['app_install','Install APK from local path',S({...serialProp,path:str,replace:bool},['path'])],
 ['app_uninstall','Uninstall package',S({...serialProp,package:str,keepData:bool},['package'])],
 ['app_launch','Launch app package',S({...serialProp,package:str},['package'])],
 ['app_stop','Force-stop app',S({...serialProp,package:str},['package'])],
 ['app_clear','Clear app data',S({...serialProp,package:str},['package'])],
 ['app_analyze','Analyze app: version, SDK, permissions (granted/requested), activities, services, receivers, path, size, installer, first/last install',S({...serialProp,package:str},['package'])],
 ['apk_analyze','Analyze local APK file with aapt/aapt2 if available, else basic zip listing',S({path:str},['path'])],
 ['file_push','Push local file to phone',S({...serialProp,localPath:str,remotePath:str},['localPath','remotePath'])],
 ['file_pull','Pull file from phone',S({...serialProp,remotePath:str,localPath:str},['remotePath','localPath'])],
 ['shell','Run guarded adb shell command (dangerous commands blocked; confirm:true required for mutating)',S({...serialProp,command:str,confirm:bool},['command'])],
 ['logcat','Recent logcat lines',S({...serialProp,lines:num,filter:str})],
 ['battery','Battery status',S(serialProp)],
 ['rotate','Rotate lock 0-3 or auto',S({...serialProp,value:{}})],
 ['power','Power button / wake / sleep',S({...serialProp,action:{type:'string',enum:['toggle','wake','sleep']}})],
 ['volume','Volume up/down/mute/set',S({...serialProp,action:str,level:num})],
 ['brightness','Set brightness 1-100',S({...serialProp,level:num},['level'])],
 ['wifi','Wi-Fi on/off',S({...serialProp,enabled:bool},['enabled'])],
 ['airplane','Airplane mode on/off (Android 13+)',S({...serialProp,enabled:bool},['enabled'])],
 ['bluetooth','Bluetooth on/off (device-dependent)',S({...serialProp,enabled:bool},['enabled'])],
 ['record_start','Start screen recording on phone (max 180s)',S({...serialProp,remotePath:str})],
 ['record_stop','Stop recording and pull MP4',S({...serialProp,localPath:str})],
 ['mirror_start','Start phonect engine mirror session (status/frames counted; video in Phonect app)',S({...serialProp,maxSize:num,bitRate:num,fps:num})],
 ['mirror_stop','Stop mirror session',S()],
 ['mirror_status','Mirror session status',S()],
 ['ui_dump','Dump UI hierarchy XML (for finding elements)',S(serialProp)],
 ['current_app','Current foreground app/activity',S(serialProp)],
].map(([name,description,inputSchema])=>({name,description,inputSchema}));

function run(cmd,args,{timeout=60000,maxBuffer=32*1024*1024}={}){
 return new Promise((res,rej)=>execFile(cmd,args,{timeout,maxBuffer},(e,stdout,stderr)=>{
   if(e){e.stdout=stdout;e.stderr=stderr;rej(e)}else res({stdout,stderr})}));
}
class PhonectMcp{
 constructor(opts={}){this.adb=opts.adb||resolveAdb().path;this.run=opts.run||run;this.engine=null;this.clipboard='';this.record=null;this.env=opts.env||process.env}
 async adbRun(args,opts){return this.run(this.adb,args,opts)}
 async serial(a={}){if(a.serial)return a.serial;const {stdout}=await this.adbRun(['devices']);const lines=String(stdout).split(/\n/).slice(1).map(l=>l.trim().split(/\s+/)).filter(p=>p[1]==='device');if(!lines.length)throw new Error('No Android device connected (enable USB debugging)');return lines[0][0]}
 async sh(a,cmd,opts){const s=await this.serial(a);const {stdout,stderr}=await this.adbRun(['-s',s,'shell',cmd],opts);return String(stdout||stderr||'').trim()}
 async ensureEngine(a={}){
   const s=await this.serial(a);
   if(this.engine&&this.engine.serial===s&&this.engine.connected)return this.engine;
   if(this.engine)await this.engine.stop().catch(()=>{});
   const {ensureServerJar}=require('../core/server-jar');
   const jar=await ensureServerJar(); const jarPath=jar.jarPath||jar.path||jar;
   const {OwnEngineClient}=require('../../engine-src/host/client');
   const c=new OwnEngineClient({adbPath:this.adb,serial:s,serverJarPath:jarPath,audio:false,clipboard:true,log:()=>{}});
   c.on('clipboard',t=>{this.clipboard=typeof t==='string'?t:(t&&t.text)||''});
   c.on('frame',()=>{c._frames=(c._frames||0)+1});
   await c.start(); this.engine=c; return c;
 }
 async call(name,a={}){
  const text=t=>({content:[{type:'text',text:typeof t==='string'?t:JSON.stringify(t,null,2)}]});
  switch(name){
   case 'devices':{const {stdout}=await this.adbRun(['devices','-l']);return text(String(stdout).trim())}
   case 'device_info':{const s=await this.serial(a);const q=async c=>(await this.sh(a,c).catch(e=>''));return text({serial:s,model:await q('getprop ro.product.model'),brand:await q('getprop ro.product.brand'),android:await q('getprop ro.build.version.release'),sdk:await q('getprop ro.build.version.sdk'),display:await q('wm size; wm density'),battery:await q('dumpsys battery | head -20'),storage:await q('df -h /data | tail -1')})}
   case 'battery':return text(await this.sh(a,'dumpsys battery'));
   case 'screenshot':{const s=await this.serial(a);const {stdout}=await this.run(this.adb,['-s',s,'exec-out','screencap','-p'],{maxBuffer:64*1024*1024});const buf=Buffer.isBuffer(stdout)?stdout:Buffer.from(stdout,'binary');if(a.path)fs.writeFileSync(a.path,buf);return {content:[{type:'image',data:buf.toString('base64'),mimeType:'image/png'},{type:'text',text:a.path?`saved ${a.path} (${buf.length} bytes)`:`${buf.length} bytes`}]}}
   case 'tap':return text(await this.sh(a,`input tap ${a.x|0} ${a.y|0}`)||'tapped');
   case 'swipe':return text(await this.sh(a,`input swipe ${a.x1|0} ${a.y1|0} ${a.x2|0} ${a.y2|0} ${a.durationMs|0||300}`)||'swiped');
   case 'long_press':return text(await this.sh(a,`input swipe ${a.x|0} ${a.y|0} ${a.x|0} ${a.y|0} ${a.durationMs|0||800}`)||'long pressed');
   case 'key':{const k=String(a.key).toUpperCase();const map={BACK:4,HOME:3,RECENTS:187,POWER:26,ENTER:66,DEL:67,DELETE:67,TAB:61,ESC:111,SPACE:62,VOLUME_UP:24,VOLUME_DOWN:25};return text(await this.sh(a,`input keyevent ${map[k]??k}`)||'key sent')}
   case 'text':{const c=await this.ensureEngine(a);c.sendText(a.text);c.flushText();return text('text sent via phonect engine')}
   case 'clipboard_set':{const c=await this.ensureEngine(a);c.sendClipboard(a.text);this.clipboard=a.text;return text('clipboard set')}
   case 'clipboard_get':{await this.ensureEngine(a);await new Promise(r=>setTimeout(r,600));return text(this.clipboard)}
   case 'app_list':{let out=await this.sh(a,`pm list packages ${a.thirdPartyOnly?'-3':''}`);let pkgs=out.split(/\n/).map(l=>l.replace('package:','').trim()).filter(Boolean);if(a.filter)pkgs=pkgs.filter(p=>p.includes(a.filter));return text(pkgs)}
   case 'app_install':{const s=await this.serial(a);const {stdout}=await this.adbRun(['-s',s,'install',...(a.replace===false?[]:['-r']),a.path],{timeout:300000});return text(String(stdout).trim())}
   case 'app_uninstall':return text(await this.sh(a,`pm uninstall ${a.keepData?'-k ':''}${a.package}`));
   case 'app_launch':return text(await this.sh(a,`monkey -p ${a.package} -c android.intent.category.LAUNCHER 1`));
   case 'app_stop':return text(await this.sh(a,`am force-stop ${a.package}`)||'stopped');
   case 'app_clear':return text(await this.sh(a,`pm clear ${a.package}`));
   case 'app_analyze':{const dump=await this.sh(a,`dumpsys package ${a.package}`,{maxBuffer:16*1024*1024});const pick=re=>{const m=dump.match(re);return m?m[1].trim():null};
     const perms=[...dump.matchAll(/^\s+([a-z][\w.]+(?:\.[A-Z_]+)+): granted=(true|false)/gim)].map(m=>({permission:m[1],granted:m[2]==='true'}));
     const requested=[...new Set([...dump.matchAll(/android\.permission\.[A-Z_]+/g)].map(m=>m[0]))];
     const acts=[...new Set([...dump.matchAll(new RegExp(a.package.replace(/\./g,'\\.')+'\\/([\\w.$]+)','g'))].map(m=>m[1]))].slice(0,100);
     return text({package:a.package,versionName:pick(/versionName=([^\s]+)/),versionCode:pick(/versionCode=(\d+)/),targetSdk:pick(/targetSdk=(\d+)/),minSdk:pick(/minSdk=(\d+)/),firstInstall:pick(/firstInstallTime=([^\n]+)/),lastUpdate:pick(/lastUpdateTime=([^\n]+)/),installer:pick(/installerPackageName=([^\s]+)/),codePath:pick(/codePath=([^\s]+)/),dataDir:pick(/dataDir=([^\s]+)/),requestedPermissions:requested,permissions:perms,components:acts,apkPath:await this.sh(a,`pm path ${a.package}`)})}
   case 'apk_analyze':{for(const tool of ['aapt2','aapt']){try{const {stdout}=await this.run(tool,['dump','badging',a.path]);const {stdout:p}=await this.run(tool,['dump','permissions',a.path]).catch(()=>({stdout:''}));return text(String(stdout)+'\n'+String(p))}catch{}}
     const st=fs.statSync(a.path);return text({path:a.path,size:st.size,note:'aapt/aapt2 not found; install Android build-tools for full APK analysis'})}
   case 'file_push':{const s=await this.serial(a);const {stdout,stderr}=await this.adbRun(['-s',s,'push',a.localPath,a.remotePath],{timeout:300000});return text(String(stdout||stderr).trim())}
   case 'file_pull':{const s=await this.serial(a);const {stdout,stderr}=await this.adbRun(['-s',s,'pull',a.remotePath,a.localPath],{timeout:300000});return text(String(stdout||stderr).trim())}
   case 'shell':{const cmd=String(a.command);
     if(/\b(rm\s+-rf\s+\/|mkfs|dd\s+if=|reboot|shutdown|factory|wipe|format\s+data|pm\s+uninstall|settings\s+put\s+secure\s+android_id)\b/i.test(cmd))throw new Error('Blocked dangerous shell command');
     if(this.env.PHONECT_MCP_ALLOW_SHELL!=='1'&&a.confirm!==true&&/\b(rm|mv|cp|chmod|chown|pm|am|settings|svc|cmd|input|monkey|kill|stop|start)\b/.test(cmd))throw new Error('Mutating shell command needs confirm:true (or PHONECT_MCP_ALLOW_SHELL=1)');
     return text(await this.sh(a,cmd))}
   case 'logcat':{const n=Math.min(2000,a.lines|0||200);let out=await this.sh(a,`logcat -d -t ${n}`);if(a.filter)out=out.split(/\n/).filter(l=>l.includes(a.filter)).join('\n');return text(out)}
   case 'rotate':case 'brightness':case 'wifi':case 'airplane':case 'bluetooth':{
     const map={rotate:['rotate',a.value],brightness:['brightness',a.level],wifi:['wifi',a.enabled],airplane:['airplane',a.enabled],bluetooth:['bluetooth',a.enabled]};
     const s=await this.serial(a);const built=buildToolArgs(s,map[name][0],map[name][1]);if(built.error)throw new Error(built.error);
     const {stdout,stderr}=await this.adbRun(built.args);return text((String(stdout||stderr).trim()||'done')+(built.note?'\n'+built.note:''))}
   case 'power':return text(await this.sh(a,a.action==='wake'?'input keyevent 224':a.action==='sleep'?'input keyevent 223':'input keyevent 26')||'power');
   case 'volume':{if(a.level!=null)return text(await this.sh(a,`media volume --stream 3 --set ${a.level|0}`));const k=a.action==='down'?25:a.action==='mute'?164:24;return text(await this.sh(a,`input keyevent ${k}`)||'volume')}
   case 'record_start':{const s=await this.serial(a);const remote=a.remotePath||'/sdcard/phonect-record.mp4';this.record={serial:s,remote,proc:spawn(this.adb,['-s',s,'shell','screenrecord',remote])};return text('recording '+remote)}
   case 'record_stop':{if(!this.record)throw new Error('No recording in progress');const r=this.record;this.record=null;r.proc.kill('SIGINT');await new Promise(x=>setTimeout(x,1200));const local=a.localPath||path.join(os.tmpdir(),'phonect-record.mp4');await this.adbRun(['-s',r.serial,'pull',r.remote,local]);return text('saved '+local)}
   case 'mirror_start':{const c=await this.ensureEngine(a);return text({state:c.state,serial:c.serial,hello:c.hello||null})}
   case 'mirror_stop':{if(this.engine)await this.engine.stop();this.engine=null;return text('mirror stopped')}
   case 'mirror_status':return text(this.engine?{state:this.engine.state,serial:this.engine.serial,connected:this.engine.connected,frames:this.engine._frames||0,hello:this.engine.hello||null}:{state:'idle'});
   case 'ui_dump':return text(await this.sh(a,'uiautomator dump /sdcard/phonect-ui.xml >/dev/null && cat /sdcard/phonect-ui.xml'));
   case 'current_app':return text(await this.sh(a,"dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp'"));
   default:throw new Error('Unknown tool '+name);
  }
 }
 async handle(msg){
  const reply=(result)=>({jsonrpc:'2.0',id:msg.id,result});
  const fail=(code,message)=>({jsonrpc:'2.0',id:msg.id,error:{code,message}});
  try{
   if(msg.method==='initialize')return reply({protocolVersion:msg.params?.protocolVersion||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'phonect',version:pkg.version}});
   if(msg.method==='notifications/initialized'||msg.method==='ping')return msg.id==null?null:reply({});
   if(msg.method==='tools/list')return reply({tools:TOOLS});
   if(msg.method==='tools/call'){try{return reply(await this.call(msg.params.name,msg.params.arguments||{}))}catch(e){return reply({content:[{type:'text',text:'Error: '+e.message}],isError:true})}}
   return fail(-32601,'Method not found '+msg.method);
  }catch(e){return fail(-32603,e.message)}
 }
}
function serve(opts={}){
 const server=new PhonectMcp(opts);const rl=readline.createInterface({input:process.stdin});
 rl.on('line',async line=>{if(!line.trim())return;let msg;try{msg=JSON.parse(line)}catch{return}const out=await server.handle(msg);if(out)process.stdout.write(JSON.stringify(out)+'\n')});
 return server;
}
if(require.main===module)serve();
module.exports={PhonectMcp,TOOLS,serve};
