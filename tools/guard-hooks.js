// Native hook adapter: send only hashes/counters to the local controller.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {signature}=require('./usage-guard');
const EVENTS={claude:{UserPromptSubmit:'prompt',PreToolUse:'pre-tool',PostToolUse:'post-tool',PostToolUseFailure:'post-tool',PostToolBatch:'batch',Stop:'stop'},codex:{UserPromptSubmit:'prompt',PreToolUse:'pre-tool',PostToolUse:'post-tool',PreModelRequest:'request',PostModelRequest:'usage',Stop:'stop'},agy:{PreInvocation:'request',PostInvocation:'usage',PreToolUse:'pre-tool',PostToolUse:'post-tool',Stop:'stop'}};

function writeHookRunner(homeDir=os.homedir(),repoRoot=path.resolve(__dirname,'..')){
  const metaDir=path.join(homeDir,'.aispend-live');
  fs.mkdirSync(metaDir,{recursive:true});
  const resolvedRepo=path.resolve(repoRoot);
  fs.writeFileSync(path.join(metaDir,'repo-root.txt'),resolvedRepo+'\n','utf8');
  const runnerPath=path.join(metaDir,'guard-hooks.js');
  const runnerSrc=[
    "'use strict';",
    "// Move-proof Guard hook forwarder: resolves aispend-live across folder/drive moves and fails open if uninstalled.",
    "const fs=require('node:fs'),os=require('node:os'),path=require('node:path');",
    `const BAKED_REPO=${JSON.stringify(resolvedRepo)};`,
    "function findHookImpl(){",
    "  const home=os.homedir(),cands=[];",
    "  if(process.env.AI_SPEND_HOME)cands.push(process.env.AI_SPEND_HOME.trim());",
    "  try{const b=fs.readFileSync(path.join(home,'.aispend-live','repo-root.txt'),'utf8').trim();if(b)cands.push(b);}catch{}",
    "  cands.push(BAKED_REPO);",
    "  if(process.platform==='win32')for(const d of 'CDEFGHIJKLMNOPQRSTUVWXYZ')cands.push(d+':\\\\devland\\\\aispend-live');",
    "  for(const sub of ['aispend-live','dev/aispend-live','code/aispend-live','src/aispend-live','devland/aispend-live'])cands.push(path.join(home,sub));",
    "  for(const c of cands){if(!c)continue;const t=path.join(c,'tools','guard-hooks.js');try{if(fs.statSync(t).isFile()){try{fs.writeFileSync(path.join(home,'.aispend-live','repo-root.txt'),path.resolve(c)+'\\n','utf8');}catch{}return t;}}catch{}}",
    "  return null;",
    "}",
    "const target=findHookImpl();",
    "if(!target){if(process.argv[2]==='run')process.stdout.write('{}');process.exit(0);}",
    "require(target).cli(process.argv.slice(2));",
    "",
  ].join('\n');
  fs.writeFileSync(runnerPath,runnerSrc,'utf8');
  return runnerPath;
}

// Without the controller a hook lets the work go on (--open), unless it was installed with --strict. Hooks installed before
// 0.9 have neither word in their command and stay strict.
function config(harness,scriptFile=__filename,{strict=false}={}){
  if(!EVENTS[harness])throw Error('Choose claude, codex or agy');
  const file=scriptFile.replaceAll('\\','/');
  if(/["`$\r\n]/.test(file))throw Error('Install Guard in a path without shell metacharacters');
  const hooks={};
  for(const event of Object.keys(EVENTS[harness])){
    const handler={type:'command',command:`node "${file}" run ${harness} ${event}${strict?'':' --open'}`,timeout:10};
    if(strict && harness==='claude')handler.onFailure='block';
    hooks[event]=harness==='agy'&&!event.includes('Tool')?[handler]:[{hooks:[handler]}];
  }
  return harness==='agy'?{'ai-spend-guard':hooks}:{hooks};
}
function normalize(harness,event,input){
  if(!EVENTS[harness]?.[event])throw Error('Unknown hook event');
  const session=input.session_id||input.conversationId;
  if(typeof session!=='string' || !session)throw Error('Missing native session ID');
  const tool=input.tool_name||input.toolCall?.name||'';
  const args=input.tool_input||input.toolCall?.args||{};
  const response=harness==='agy'?(input.error||null):(input.tool_response??input.error??null);
  const usage=input.token_usage;
  const total=usage?.total_tokens??usage?.totalTokens??(Number.isFinite(usage?.input_tokens)&&Number.isFinite(usage?.output_tokens)?usage.input_tokens+usage.output_tokens:undefined);
  // Tool IDs and AGY invocation numbers are stable; diagnostic model attempts use a new ID.
  const eventId=input.tool_use_id!==undefined?signature([harness,session,event,input.tool_use_id]):harness==='agy'&&Number.isInteger(input.invocationNum)&&['PreInvocation','PostInvocation'].includes(event)?signature([session,event,input.invocationNum]):crypto.randomUUID();
  return {harness,event:EVENTS[harness][event],taskId:signature([harness,session]),eventId,
    model:/^[\w.\/:@-]{1,160}$/.test(input.model||input.modelName||'')?(input.model||input.modelName):'unknown',operation:signature([tool,args]),result:response===null?null:signature(response),
    subagent:/^(agent|task|subagents?|spawn_agent|delegate|spawn_subagent)$/i.test(tool),totalTokens:total};
}
function output(harness,event,result){
  const blocked=['pause','deny'].includes(result.action),reason=result.reason||'Guard paused: the local controller is unavailable.';
  if(harness==='agy'){
    if(event==='PreToolUse')return blocked?{decision:'deny',reason}:{};
    if(event==='PreInvocation' && blocked)return {terminationBehavior:'terminate',injectSteps:[{errorMessage:{userMessage:reason}}]};
    return {};
  }
  if(['PreModelRequest','PostModelRequest','PostToolUse','PostToolUseFailure','Stop'].includes(event))return {};
  if(!blocked){
    if(event==='UserPromptSubmit' && result.coachingNote)return {hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:result.coachingNote}};
    return {};
  }
  if(event==='PreToolUse')return {hookSpecificOutput:{hookEventName:event,permissionDecision:'deny',permissionDecisionReason:reason}};
  return {continue:false,stopReason:reason,decision:'block',reason};
}
async function run(harness,event,input,fetcher=fetch,{open=false}={}){
  let decision;
  try{
    const endpoint=new URL(process.env.AI_SPEND_GUARD_URL||'http://127.0.0.1:9021');
    if(endpoint.protocol!=='http:'||!['127.0.0.1','localhost'].includes(endpoint.hostname))throw Error('Loopback controller required');
    const response=await fetcher(new URL('/api/native-event',endpoint),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(normalize(harness,event,input)),signal:AbortSignal.timeout(5000)});
    decision=await response.json();if(!response.ok)throw Error('Controller rejected native event');
  }catch{decision=open?{action:'allow'}:{action:'pause',reason:'Guard could not verify the work budget. Start or repair the local controller before continuing.'};}
  return output(harness,event,decision);
}
function install(harness,project,options={}){
  const root=path.resolve(project);
  const inTmp=root.startsWith(path.resolve(os.tmpdir()));
  const useRunner=Boolean(options.homeDir) || !inTmp;
  const scriptTarget=useRunner?writeHookRunner(options.homeDir||os.homedir(),options.repoRoot||path.resolve(__dirname,'..')):__filename;
  const generated=config(harness,scriptTarget,options);
  const file=path.join(root,harness==='claude'?'.claude/settings.local.json':harness==='codex'?'.codex/hooks.json':'.agents/hooks.json');
  const previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  let merged;
  if(harness==='agy')merged={...previous,...generated};
  else{
    merged={...previous,hooks:{...previous.hooks}};
    for(const [event,groups] of Object.entries(generated.hooks))merged.hooks[event]=[...(previous.hooks?.[event]||[]).filter(group=>!group.hooks?.some(h=>String(h.command).includes('guard-hooks.js'))),...groups];
  }
  fs.mkdirSync(path.dirname(file),{recursive:true});
  if(fs.existsSync(file))fs.copyFileSync(file,file+'.backup-'+Date.now());
  const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(merged,null,2)+'\n');fs.renameSync(tmp,file);
  return file;
}
function cli(argv=process.argv.slice(2)){
  return (async()=>{
    const [action,harness,event,...rest]=argv;
    if(action==='config'){console.log(JSON.stringify(config(harness,__filename,{strict:argv.includes('--strict')}),null,2));return;}
    if(action==='install'){
      const strict=rest[1]==='--strict';
      if(event!=='--project'||rest.length!==(strict?2:1))throw Error('Usage: install <claude|codex|agy> --project <directory> [--strict]');
      console.log('Installed '+install(harness,rest[0],{strict})+'. Restart the harness, review /hooks and trust the Guard hooks. See integrations/native/README.md for coverage.');return;
    }
    if(action!=='run')throw Error('Usage: guard-hooks.js config|install|run <claude|codex|agy>');
    let raw='';for await(const chunk of process.stdin){raw+=chunk;if(raw.length>4*1024*1024)throw Error('Hook input too large');}
    let result;try{result=await run(harness,event,JSON.parse(raw),fetch,{open:rest.includes('--open')});}catch{result=output(harness,event,{action:rest.includes('--open')?'allow':'pause',reason:'Guard could not read this hook event.'});}
    process.stdout.write(JSON.stringify(result));
  })().catch(error=>{
    const [action,harness,event]=argv;
    if(action==='run' && argv.includes('--open'))process.stdout.write('{}');
    else if(action==='run' && EVENTS[harness]?.[event])process.stdout.write(JSON.stringify(output(harness,event,{action:'pause',reason:'Guard could not process this hook event. Check local setup before continuing.'})));
    else {process.stderr.write(error.message+'\n');process.exitCode=2;}
  });
}
if(require.main===module)cli();
module.exports={config,normalize,output,run,install,writeHookRunner,cli};
