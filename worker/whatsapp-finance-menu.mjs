import {serializedId} from './serialized-id-compat.mjs';
import {interactionRecipient,interactionVersion} from '../lib/domain.mjs';
import {actorPhone} from './water-replies.mjs';
import {purchaseConfig} from './whatsapp-purchases.mjs';

export const MENU_TTL=5*60*1000;
export const MENU_OPTIONS=['Despesas fixas','Gastos mensais','Poupança'];
const MENU_KEYS=['despesas_fixas','gastos_mensais','poupanca'];
const MESSAGE_MAX_AGE=15*60*1000;
const ACTIVE_DRAFTS=['draft','clarification','preparing','submitting','blocked'];

const plain=text=>String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
export function isFinanceMenuTrigger(text) {
 return /^oi[\s.!?…]*$/.test(plain(text));
}
export function financeMenuChoice(text) {
 const match=/^([123])[\s.!?)]*$/.exec(plain(text));
 return match?Number(match[1])-1:null;
}
export function pollChoice(selectedOptions) {
 if(!Array.isArray(selectedOptions) || selectedOptions.length!==1)return null;
 const option=selectedOptions[0] || {};
 const index=Number(option.localId);
 if(!Number.isInteger(index) || index<0 || index>=MENU_OPTIONS.length)return null;
 if(option.name && plain(option.name)!==plain(MENU_OPTIONS[index]))return null;
 return index;
}

const brl=value=>Number(value || 0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
const MONTHS=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
function monthLabel(mesAno) {
 const match=/^(\d{4})-(\d{2})$/.exec(String(mesAno || ''));
 return match?`${MONTHS[Number(match[2])-1]}/${match[1]}`:String(mesAno || '');
}
const plural=(n,one,many)=>`${n} ${n===1?one:many}`;

export function financeMenuText() {
 return '💰 *Menu financeiro do Super App*\n\n1. 💰 Despesas fixas\n2. 📊 Gastos mensais e saldo\n3. 🐷 Poupança\n\nVote na enquete abaixo ou responda com *1*, *2* ou *3* nos próximos 5 minutos.';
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
  if(fixas.itens_omitidos>0)lines.push(`… e mais ${plural(fixas.itens_omitidos,'conta','contas')} no Super App.`);
 }
 return lines.join('\n');
}
export function formatGastosMensais(data) {
 const g=data.gastos_mensais || {};
 return [`📊 *Gastos mensais — ${monthLabel(data.mes_ano)}*`,'',
  `Receitas: ${brl(g.receitas)}`,
  `Despesas fixas: ${brl(g.despesas_fixas)}`,
  `Despesas variáveis: ${brl(g.despesas_variadas)}`,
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
const FORMATTERS=[formatDespesasFixas,formatGastosMensais,formatPoupanca];
export const MENU_ERROR_TEXT='🦉 Não consegui consultar o financeiro do Super App agora. Tente de novo em instantes ou veja direto no Super App.';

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
 const {client,repo,worker,Poll,env=process.env,fetchMenu=fetchFinanceMenu,now=()=>Date.now(),send=(address,content)=>client.sendMessage(address,content,{linkPreview:false,waitUntilMsgSent:true})}=options;
 let tail=Promise.resolve(),queued=0;
 const config=purchaseConfig(env);
 const change=fn=>repo.changePurchaseState(worker,root=>{root.finance_menu ||= {};return fn(root);});
 const menus=root=>root.finance_menu.sessions ||= {};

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
 async function outbound(who,content) {
  if(!await authorized(who))throw new Error('finance_menu_forbidden');
  const message=await send(who.address,content),id=serializedId(message?.id);
  if(id)await change(root=>{const s=menus(root)[who.scope.id];if(s){s.outbound=[...(s.outbound || []),{id,at:now()}].filter(item=>item.at>now()-24*60*60*1000).slice(-50);}});
  return id;
 }
 const openMenu=menu=>Boolean(menu && menu.version && Date.parse(menu.expires_at)>now());

 async function activeDraft(scope) {
  const root=await repo.purchaseState();
  const draft=root.sessions?.[scope.id]?.draft;
  return Boolean(draft && ACTIVE_DRAFTS.includes(draft.status));
 }

 async function answer(who,index) {
  let text;
  try { text=FORMATTERS[index](await fetchMenu(who.scope,who.phone,{env})); }
  catch { console.error(JSON.stringify({event:'finance_menu_query_failed',option:MENU_KEYS[index]})); text=MENU_ERROR_TEXT; }
  try { await outbound(who,text); } catch { console.error('finance_menu_reply_unconfirmed'); }
  return true;
 }

 async function processMessage(message) {
  if(!config)return false;
  const text=String(message.body || '').trim();
  const trigger=isFinanceMenuTrigger(text),choice=financeMenuChoice(text);
  if(!trigger && choice===null)return false;
  if(!Number.isFinite(message.timestamp) || Math.abs(now()/1000-message.timestamp)>MESSAGE_MAX_AGE/1000)return false;
  const id=serializedId(message.id);if(!id)return false;
  const who=await identify('message',message);if(!who)return false;
  if(await repo.knownBotMessage(id))return false;
  if(trigger) {
   if(await activeDraft(who.scope))return false;
   const reserved=await change(root=>{
    const sessions=menus(root),previous=sessions[who.scope.id];
    if(previous?.processed?.includes(id) || previous?.outbound?.some(item=>item.id===id))return false;
    sessions[who.scope.id]={version:who.scope.version,address:who.address,opened_at:new Date(now()).toISOString(),expires_at:new Date(now()+MENU_TTL).toISOString(),poll_ids:[],processed:[...(previous?.processed || []),id].slice(-50),outbound:previous?.outbound || []};
    return true;
   });
   if(!reserved)return true;
   try {
    await outbound(who,financeMenuText());
    const pollId=await outbound(who,new Poll('💰 Menu financeiro: o que você quer consultar?',MENU_OPTIONS,{allowMultipleAnswers:false}));
    if(pollId)await change(root=>{const s=menus(root)[who.scope.id];if(s)s.poll_ids=[...(s.poll_ids || []),pollId].slice(-5);});
   } catch { console.error('finance_menu_open_failed'); }
   return true;
  }
  const root=await repo.purchaseState(),menu=root.finance_menu?.sessions?.[who.scope.id];
  if(menu?.processed?.includes(id))return true;
  if(!openMenu(menu) || menu.version!==who.scope.version || menu.address!==who.address)return false;
  if(await activeDraft(who.scope))return false;
  await change(r=>{const s=menus(r)[who.scope.id];if(s)s.processed=[...(s.processed || []),id].slice(-50);});
  return answer(who,choice);
 }

 async function processVote(vote) {
  if(!config)return false;
  const index=pollChoice(vote.selectedOptions);if(index===null)return false;
  const pollId=serializedId(vote.parentMessage?.id) || serializedId(vote.parentMsgKey);if(!pollId)return false;
  const who=await identify('vote',vote);if(!who)return false;
  const root=await repo.purchaseState(),menu=root.finance_menu?.sessions?.[who.scope.id];
  if(!menu?.poll_ids?.includes(pollId))return false;
  if(!openMenu(menu) || menu.version!==who.scope.version || menu.address!==who.address) {
   try { await outbound(who,'🦉 Esse menu expirou. Envie *oi* para abrir o menu financeiro de novo.'); } catch {}
   return true;
  }
  return answer(who,index);
 }

 function enqueue(action) {
  if(!config || queued>=8)return Promise.resolve(false);
  queued++;
  const task=tail.then(action).catch(()=>{console.error('finance_menu_processing_failed');return false;});
  tail=task.finally(()=>queued--);return task;
 }
 return {message:event=>enqueue(()=>processMessage(event)),vote:event=>enqueue(()=>processVote(event))};
}
