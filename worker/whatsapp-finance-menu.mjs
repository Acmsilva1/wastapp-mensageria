import {serializedId} from './serialized-id-compat.mjs';
import {interactionRecipient,interactionVersion} from '../lib/domain.mjs';
import {actorPhone} from './water-replies.mjs';
import {purchaseConfig} from './whatsapp-purchases.mjs';
import {revokeBotMessage} from './message-replacement.mjs';

export const MENU_TTL=5*60*1000;
export const MENU_OPTIONS=['Débito / Pix','Despesas fixas','Poupança','Resumo geral'];
export const CONTINUE_OPTIONS=['Sim','Não'];
export const MESSAGE_LIMIT=3500;
const MENU_KEYS=['debito_pix','despesas_fixas','poupanca','resumo_geral'];
const MESSAGE_MAX_AGE=15*60*1000;
const ACTIVE_DRAFTS=['draft','clarification','preparing','submitting','blocked'];
const STAGES=['menu','continue'];

const plain=text=>String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
export function isFinanceMenuTrigger(text) {
 return /^oi[\s.!?…]*$/.test(plain(text));
}
export function financeMenuChoice(text) {
 const match=/^([1234])[\s.!?)]*$/.exec(plain(text));
 return match?Number(match[1])-1:null;
}
export function continueAnswer(text) {
 const value=plain(text).replace(/[\s.!?…,]*$/,'');
 if(/^(sim|s|quero|mais|sim quero)$/.test(value))return 'yes';
 if(/^(nao|n|nao quero|encerrar|sair)$/.test(value))return 'no';
 return null;
}
function singleOption(selectedOptions) {
 if(!Array.isArray(selectedOptions) || selectedOptions.length!==1)return null;
 const option=selectedOptions[0] || {};
 const index=Number(option.localId);
 return Number.isInteger(index) && index>=0?{index,name:option.name}:null;
}
export function pollChoice(selectedOptions) {
 const option=singleOption(selectedOptions);
 if(!option || option.index>=MENU_OPTIONS.length)return null;
 if(option.name && plain(option.name)!==plain(MENU_OPTIONS[option.index]))return null;
 return option.index;
}
export function continuePollAnswer(selectedOptions) {
 const option=singleOption(selectedOptions);
 if(!option || option.index>=CONTINUE_OPTIONS.length)return null;
 if(option.name && plain(option.name)!==plain(CONTINUE_OPTIONS[option.index]))return null;
 return option.index===0?'yes':'no';
}

const brl=value=>Number(value || 0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
const MONTHS=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
function monthLabel(mesAno) {
 const match=/^(\d{4})-(\d{2})$/.exec(String(mesAno || ''));
 return match?`${MONTHS[Number(match[2])-1]}/${match[1]}`:String(mesAno || '');
}
const plural=(n,one,many)=>`${n} ${n===1?one:many}`;
const dayLabel=value=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));return m?`${m[3]}/${m[2]}`:'';};

export function financeMenuText() {
 return '👋 *Opa! Tudo certo por aí? O que vamos conferir no seu financeiro agora?*\n\n1. 💳 Débito / Pix\n2. 📌 Despesas fixas\n3. 🐷 Poupança\n4. 📊 Resumo geral\n\nVote na enquete abaixo ou responda com *1*, *2*, *3* ou *4* nos próximos 5 minutos.';
}
export const CONTINUE_TEXT='✨ *Quer dar uma olhada em mais alguma coisa?*\n\nPode votar na enquete abaixo ou responder *sim* ou *não*.';
export const CLOSE_TEXT='🙌 Combinado! Sempre que quiser dar uma espiada nas contas, é só mandar um "oi" que eu tô por aqui. Até já!';
export const TIMEOUT_TEXT='⏳ Como ficou quietinho por 5 minutos, encerrei por aqui pra deixar o chat limpo. Quando quiser voltar, é só mandar um "oi"!';
export const MENU_ERROR_TEXT='⚠️ Não consegui consultar o financeiro do Super App agora. Tente de novo em instantes ou veja direto no Super App.';

export function formatDebitoPix(data) {
 const bloco=data.debito_pix;
 const lines=[`💰 *Débito / Pix — ${monthLabel(data.mes_ano)}*`,''];
 if(!bloco){
  lines.push(`Total: *${brl(data.gastos_mensais?.despesas_variadas)}*`,'','A lista detalhada ainda não está disponível. Veja no Super App.');
  return lines.join('\n');
 }
 const itens=Array.isArray(bloco.itens)?bloco.itens:[];
 if(!itens.length){lines.push('Nenhuma despesa no débito/Pix lançada neste mês.');return lines.join('\n');}
 lines.push(`Total: *${brl(bloco.total)}* (${plural(bloco.quantidade ?? itens.length,'lançamento','lançamentos')})`,'');
 for(const item of itens){
  const dia=dayLabel(item.data);
  lines.push(`• ${dia?`${dia} · `:''}${item.descricao} — ${brl(item.valor)}`);
 }
 return lines.join('\n');
}
export function formatDespesasFixas(data) {
 const fixas=data.despesas_fixas || {};
 const lines=[`💰 *Despesas fixas — ${monthLabel(data.mes_ano)}*`,''];
 if(!fixas.quantidade){lines.push('Nenhuma despesa fixa lançada neste mês.');return lines.join('\n');}
 lines.push(`Total: *${brl(fixas.total)}* (${plural(fixas.quantidade,'conta','contas')})`);
 lines.push(`✅ Pagas: ${fixas.pagas?.quantidade || 0} — ${brl(fixas.pagas?.total)}`);
 lines.push(`⏳ Pendentes: ${fixas.pendentes?.quantidade || 0} — ${brl(fixas.pendentes?.total)}`);
 const itens=Array.isArray(fixas.itens)?fixas.itens:[];
 if(itens.length){
  lines.push('');
  for(const item of itens)lines.push(`${item.paga?'✅':'⏳'} ${item.descricao} — ${brl(item.valor)}`);
 }
 return lines.join('\n');
}
export function formatResumoGeral(data) {
 const g=data.gastos_mensais || {};
 return [`📊 *Resumo geral — ${monthLabel(data.mes_ano)}*`,'',
  `Receitas: ${brl(g.receitas)}`,
  `Despesas fixas: ${brl(g.despesas_fixas)}`,
  `Débito / Pix: ${brl(g.despesas_variadas)}`,
  `Despesas totais: *${brl(g.despesas_totais)}*`,'',
  `💵 Saldo do mês: *${brl(g.saldo)}*`].join('\n');
}
export function formatPoupanca(data) {
 const p=data.poupanca || {};
 const lines=['🐷 *Poupança*',''];
 if(p.configurada===false){lines.push('A poupança ainda não está configurada no Super App.');return lines.join('\n');}
 lines.push(`Saldo acumulado: *${brl(p.total)}*`);
 const meta=p.meta_ativa;
 if(meta){
  const pct=Math.round(Math.max(0,Math.min(1,Number(meta.progresso) || 0))*100);
  lines.push(`🎯 Meta: ${meta.nome || 'Meta'} — ${brl(meta.valor_meta)} (${pct}%)`);
  if(meta.status==='concluida')lines.push('Meta concluída! 🎉');
  else lines.push(`Faltam ${brl(Math.max(0,Number(meta.valor_meta || 0)-Number(p.total || 0)))} para a meta.`);
 }else lines.push('Nenhuma meta ativa.');
 return lines.join('\n');
}
const FORMATTERS=[formatDebitoPix,formatDespesasFixas,formatPoupanca,formatResumoGeral];

export function splitMessage(text,limit=MESSAGE_LIMIT) {
 const value=String(text || '');
 if(value.length<=limit)return [value];
 const prefix=/^(\p{Extended_Pictographic}\uFE0F?)\s/u.exec(value)?.[1] || '💰';
 const head=`${prefix} _(continuação)_`;
 const parts=[];let current='';
 const push=()=>{if(current)parts.push(current);current='';};
 for(let line of value.split('\n')){
  while(line.length>limit-head.length-1){
   push();
   parts.push(line.slice(0,limit));
   line=line.slice(limit);
  }
  const candidate=current?`${current}\n${line}`:line;
  if(candidate.length<=limit){current=candidate;continue;}
  push();
  current=parts.length?`${head}\n${line}`:line;
 }
 push();
 return parts;
}

export async function fetchFinanceMenu(scope,phone,{env=process.env,fetcher=fetch}={}) {
 const config=purchaseConfig(env);if(!config)throw new Error('finance_menu_disabled');
 const url=new URL(config.url);url.searchParams.set('resource','whatsapp-finance-menu');
 const body={action:'summary',sender_phone:phone,authorization_id:scope.id,authorization_version:scope.version};
 const response=await fetcher(url.href,{method:'POST',headers:{Authorization:`Bearer ${config.token}`,'Content-Type':'application/json','User-Agent':'superapp-mensageria/1.0'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw new Error('finance_menu_unavailable');
 const result=await response.json();
 if(result?.ok!==true || typeof result.mes_ano!=='string' || !result.despesas_fixas || !result.gastos_mensais || !result.poupanca)throw new Error('finance_menu_invalid');
 return result;
}

export function createWhatsAppFinanceMenu(options) {
 const {client,repo,worker,Poll,env=process.env,fetchMenu=fetchFinanceMenu,now=()=>Date.now(),
  send=(address,content)=>client.sendMessage(address,content,{linkPreview:false,waitUntilMsgSent:true}),
  revoke=(address,id)=>revokeBotMessage(client,address,id),
  setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=timer=>clearTimeout(timer)}=options;
 let tail=Promise.resolve(),queued=0,stopped=false;
 const timers=new Map();
 const config=purchaseConfig(env);
 const change=fn=>repo.changePurchaseState(worker,root=>{root.finance_menu ||= {};return fn(root);});
 const menus=root=>root.finance_menu.sessions ||= {};
 const active=session=>Boolean(session && STAGES.includes(session.stage));
 const expired=session=>!(Date.parse(session?.expires_at)>now());

 function cancelTimer(scopeId) {
  const timer=timers.get(scopeId);
  if(timer!==undefined){clearTimer(timer);timers.delete(scopeId);}
 }
 function scheduleTimer(scopeId,expiresAt) {
  cancelTimer(scopeId);
  if(stopped)return;
  const delay=Math.max(0,Date.parse(expiresAt)-now())+250;
  const timer=setTimer(()=>{timers.delete(scopeId);enqueue(()=>expireSession(scopeId));},delay);
  timer?.unref?.();
  timers.set(scopeId,timer);
 }

 async function identify(kind,event) {
  let address,actor;
  if(kind==='message') {
   if(event.isForwarded || event.type!=='chat' || event.hasQuotedMsg)return null;
   address=serializedId(event.fromMe ? event.to : event.from);
   actor=event.fromMe ? serializedId(client.info?.wid) : serializedId(event.from);
  } else {
   address=serializedId(event.parentMessage?.to);
   actor=serializedId(event.voter);
  }
  if(!/^\d+@(c\.us|lid)$/.test(address || '') || !/^\d+@(c\.us|lid)$/.test(actor || ''))return null;
  const phone=await actorPhone(client,actor);
  if(!phone || await actorPhone(client,address)!==phone)return null;
  const recipient=interactionRecipient(await repo.recipients(),phone,'purchases.record');
  if(!recipient)return null;
  return {address,phone,scope:{id:recipient.id,version:interactionVersion(recipient)}};
 }
 async function authorized(who) {
  const current=interactionRecipient(await repo.recipients(),who.phone,'purchases.record');
  return Boolean(current && current.id===who.scope.id && interactionVersion(current)===who.scope.version);
 }
 async function sendRaw(address,content) {
  const message=await send(address,content);
  return serializedId(message?.id);
 }
 async function outbound(who,content) {
  if(!await authorized(who))throw new Error('finance_menu_forbidden');
  const id=await sendRaw(who.address,content);
  if(id)await change(root=>{const s=menus(root)[who.scope.id];if(s){s.outbound=[...(s.outbound || []),{id,at:now()}].filter(item=>item.at>now()-24*60*60*1000).slice(-80);}});
  return id;
 }
 async function deletePrompts(address,ids) {
  for(const id of Array.isArray(ids)?ids:[]){
   if(typeof id!=='string' || !id)continue;
   try {
    const result=await revoke(address,id);
    if(result && result.ok===false)console.error(JSON.stringify({event:'finance_menu_prompt_delete_failed',code:result.code || 'unknown'}));
   } catch { console.error(JSON.stringify({event:'finance_menu_prompt_delete_failed',code:'exception'})); }
  }
 }
 async function activeDraft(scope) {
  const root=await repo.purchaseState();
  const draft=root.sessions?.[scope.id]?.draft;
  return Boolean(draft && ACTIVE_DRAFTS.includes(draft.status));
 }
 async function sessionOf(scopeId) {
  const root=await repo.purchaseState();
  return root.finance_menu?.sessions?.[scopeId] || null;
 }
 const usable=(session,who)=>active(session) && !expired(session) && session.version===who.scope.version && session.address===who.address;

 async function openMenu(who,messageId=null) {
  const previous=await sessionOf(who.scope.id);
  if(messageId && (previous?.processed?.includes(messageId) || previous?.outbound?.some(item=>item.id===messageId)))return false;
  if(active(previous))await deletePrompts(previous.address || who.address,[...(previous.prompt_ids || []),...(previous.answer_ids || [])]);
  const expires=now()+MENU_TTL;
  await change(root=>{
   const sessions=menus(root),old=sessions[who.scope.id];
   sessions[who.scope.id]={version:who.scope.version,address:who.address,phone:who.phone,stage:'menu',opened_at:new Date(now()).toISOString(),expires_at:new Date(expires).toISOString(),prompt_ids:[],answer_ids:[],processed:[...(old?.processed || []),...(messageId?[messageId]:[])].slice(-50),outbound:old?.outbound || []};
  });
  scheduleTimer(who.scope.id,new Date(expires).toISOString());
  const promptIds=[];
  try {
   const textId=await outbound(who,financeMenuText());if(textId)promptIds.push(textId);
   const pollId=await outbound(who,new Poll('👋 O que vamos conferir no seu financeiro agora?',MENU_OPTIONS,{allowMultipleAnswers:false}));if(pollId)promptIds.push(pollId);
  } catch { console.error('finance_menu_open_failed'); }
  await change(root=>{const s=menus(root)[who.scope.id];if(s && s.stage==='menu')s.prompt_ids=promptIds;});
  return true;
 }

 async function answerOption(who,index) {
  const session=await sessionOf(who.scope.id);
  cancelTimer(who.scope.id);
  await deletePrompts(who.address,session?.prompt_ids);
  await change(root=>{const s=menus(root)[who.scope.id];if(s)s.prompt_ids=[];});
  let text;
  try { text=FORMATTERS[index](await fetchMenu(who.scope,who.phone,{env})); }
  catch { console.error(JSON.stringify({event:'finance_menu_query_failed',option:MENU_KEYS[index]})); text=MENU_ERROR_TEXT; }
  const answerIds=[];
  for(const part of splitMessage(text)){
   try { const id=await outbound(who,part); if(id)answerIds.push(id); } catch { console.error('finance_menu_reply_unconfirmed'); }
  }
  await change(root=>{const s=menus(root)[who.scope.id];if(s)s.answer_ids=[...(s.answer_ids || []),...answerIds];});
  const expires=now()+MENU_TTL,promptIds=[];
  await change(root=>{const s=menus(root)[who.scope.id];if(s){s.stage='continue';s.expires_at=new Date(expires).toISOString();s.prompt_ids=[];}});
  scheduleTimer(who.scope.id,new Date(expires).toISOString());
  try {
   const textId=await outbound(who,CONTINUE_TEXT);if(textId)promptIds.push(textId);
   const pollId=await outbound(who,new Poll('✨ Quer dar uma olhada em mais alguma coisa?',CONTINUE_OPTIONS,{allowMultipleAnswers:false}));if(pollId)promptIds.push(pollId);
  } catch { console.error('finance_menu_continue_failed'); }
  await change(root=>{const s=menus(root)[who.scope.id];if(s && s.stage==='continue')s.prompt_ids=promptIds;});
  return true;
 }

 async function finishContinue(who,answer) {
  const session=await sessionOf(who.scope.id);
  cancelTimer(who.scope.id);
  await deletePrompts(who.address,[...(session?.prompt_ids || []),...(session?.answer_ids || [])]);
  await change(root=>{const s=menus(root)[who.scope.id];if(s){s.prompt_ids=[];s.answer_ids=[];}});
  if(answer==='yes')return openMenu(who);
  await change(root=>{const s=menus(root)[who.scope.id];if(s){s.stage='closed';s.prompt_ids=[];s.answer_ids=[];}});
  try { await outbound(who,CLOSE_TEXT); } catch { console.error('finance_menu_reply_unconfirmed'); }
  return true;
 }

 async function closeExpired(scopeId,session) {
  cancelTimer(scopeId);
  await deletePrompts(session.address,[...(session.prompt_ids || []),...(session.answer_ids || [])]);
  await change(root=>{const s=menus(root)[scopeId];if(s){s.stage='closed';s.prompt_ids=[];s.answer_ids=[];}});
  try {
   const id=await sendRaw(session.address,TIMEOUT_TEXT);
   if(id)await change(root=>{const s=menus(root)[scopeId];if(s){s.outbound=[...(s.outbound || []),{id,at:now()}].slice(-80);}});
  } catch { console.error('finance_menu_timeout_notice_failed'); }
 }

 async function expireSession(scopeId) {
  const session=await sessionOf(scopeId);
  if(!active(session))return;
  if(!expired(session)){scheduleTimer(scopeId,session.expires_at);return;}
  await closeExpired(scopeId,session);
 }

 async function reconcile() {
  if(!config)return 0;
  const root=await repo.purchaseState();
  let closed=0;
  for(const [scopeId,session] of Object.entries(root.finance_menu?.sessions || {})){
   const legacy=!session?.stage && Array.isArray(session?.poll_ids);
   if(!active(session) && !legacy)continue;
   if(expired(session)){await closeExpired(scopeId,{...session,prompt_ids:session.prompt_ids || session.poll_ids || []});closed++;}
   else {
    if(legacy)await change(r=>{const s=menus(r)[scopeId];if(s && !s.stage){s.stage='menu';s.prompt_ids=s.poll_ids || [];}});
    scheduleTimer(scopeId,session.expires_at);
   }
  }
  return closed;
 }

 function stop() {
  stopped=true;
  for(const timer of timers.values())clearTimer(timer);
  timers.clear();
 }

 async function processMessage(message) {
  if(!config || stopped)return false;
  const text=String(message.body || '').trim();
  const trigger=isFinanceMenuTrigger(text),choice=financeMenuChoice(text),cont=continueAnswer(text);
  if(!trigger && choice===null && cont===null)return false;
  if(!Number.isFinite(message.timestamp) || Math.abs(now()/1000-message.timestamp)>MESSAGE_MAX_AGE/1000)return false;
  const id=serializedId(message.id);if(!id)return false;
  const who=await identify('message',message);if(!who)return false;
  if(await repo.knownBotMessage(id))return false;
  const session=await sessionOf(who.scope.id);
  if(session?.processed?.includes(id))return true;
  if(trigger) {
   if(await activeDraft(who.scope))return false;
   return openMenu(who,id);
  }
  if(!usable(session,who)) {
   if(active(session) && expired(session) && session.address===who.address)await expireSession(who.scope.id);
   return false;
  }
  if(await activeDraft(who.scope))return false;
  if(session.stage==='menu' && choice!==null) {
   await change(r=>{const s=menus(r)[who.scope.id];if(s)s.processed=[...(s.processed || []),id].slice(-50);});
   return answerOption(who,choice);
  }
  if(session.stage==='continue' && cont!==null) {
   await change(r=>{const s=menus(r)[who.scope.id];if(s)s.processed=[...(s.processed || []),id].slice(-50);});
   return finishContinue(who,cont);
  }
  return false;
 }

 async function processVote(vote) {
  if(!config || stopped)return false;
  const pollId=serializedId(vote.parentMessage?.id) || serializedId(vote.parentMsgKey);if(!pollId)return false;
  const who=await identify('vote',vote);if(!who)return false;
  const session=await sessionOf(who.scope.id);
  if(!session?.prompt_ids?.includes(pollId) && !session?.poll_ids?.includes(pollId))return false;
  if(session.address!==who.address)return false;
  const stage=session.stage || (Array.isArray(session.poll_ids)?'menu':null);
  if(!STAGES.includes(stage))return false;
  const answer=stage==='menu'?pollChoice(vote.selectedOptions):continuePollAnswer(vote.selectedOptions);
  if(answer===null)return false;
  if(!active(session) || expired(session) || session.version!==who.scope.version) {
   await expireSession(who.scope.id);
   return true;
  }
  if(await activeDraft(who.scope))return false;
  return stage==='menu'?answerOption(who,answer):finishContinue(who,answer);
 }

 function enqueue(action) {
  if(!config || queued>=8)return Promise.resolve(false);
  queued++;
  const task=tail.then(action).catch(()=>{console.error('finance_menu_processing_failed');return false;});
  tail=task.finally(()=>queued--);return task;
 }
 return {
  message:event=>enqueue(()=>processMessage(event)),
  vote:event=>enqueue(()=>processVote(event)),
  reconcile:()=>enqueue(()=>reconcile()),
  stop
 };
}
