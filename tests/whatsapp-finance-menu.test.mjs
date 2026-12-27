import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {recipientInput} from '../lib/domain.mjs';
import {VolumeRepository} from '../lib/volume-repository.mjs';
import {createWhatsAppPurchases} from '../worker/whatsapp-purchases.mjs';
import {createWhatsAppFinanceMenu,isFinanceMenuTrigger,financeMenuChoice,continueAnswer,splitMessage,financeMenuText,formatDebitoPix,formatDespesasFixas,formatPoupanca,formatResumoGeral,CLOSE_TEXT,TIMEOUT_TEXT,CONTINUE_TEXT,MENU_ERROR_TEXT,MESSAGE_LIMIT} from '../worker/whatsapp-finance-menu.mjs';
import {Poll} from '../worker/baileys-client.mjs';

const phone='+5511900000000',address='5511900000000@c.us',lid='123456789012345@lid';
const env={WHATSAPP_PURCHASE_ENABLED:'true',WHATSAPP_PURCHASE_CALLBACK_TOKEN:'test-purchase-token-at-least-32-characters',SUPERAPP_API_ORIGIN:'https://super.example',GROQ_API_KEY:'test-only-placeholder'};
const summary={ok:true,mes_ano:'2026-12',
 debito_pix:{total:420.25,quantidade:3,itens:[{descricao:'Mercado',valor:250.25,data:'2026-12-20'},{descricao:'Padaria',valor:150,data:'2026-12-18'},{descricao:'Farmácia',valor:20,data:'2026-12-02'}]},
 despesas_fixas:{total:1800.5,quantidade:3,pagas:{quantidade:1,total:1500},pendentes:{quantidade:2,total:300.5},itens:[{descricao:'Internet',valor:120.5,paga:false},{descricao:'Carro (3/12)',valor:180,paga:false},{descricao:'Aluguel',valor:1500,paga:true}]},
 gastos_mensais:{receitas:5000,despesas_fixas:1800.5,despesas_variadas:420.25,despesas_totais:2220.75,saldo:2779.25},
 poupanca:{configurada:true,total:3200,meta_ativa:{nome:'Viagem',valor_meta:8000,progresso:0.4,status:'em_execucao'}}};

async function fixture({authorized=true,data=summary}={}) {
 const dir=await mkdtemp(path.join(os.tmpdir(),'finance-menu-v2-'));
 const repo=await VolumeRepository.open(dir);
 const worker=randomUUID();await repo.lease(worker);
 const recipient=await repo.saveRecipient(recipientInput({name:'Autorizado',phone,audience:'perfil-a',events:authorized?[]:['financeiro.daily_summary'],permissions:authorized?['purchases.record']:[]}));
 let time=Date.parse('2026-12-26T15:00:00Z'),serial=0,extracts=0,queries=0,failMenu=false,failRevoke=false;
 const sent=[],deleted=[],timers=new Map();let timerSeq=0;
 const client={info:{wid:{_serialized:address,user:phone.slice(1)}},getContactLidAndPhone:async()=>[{pn:address,lid}]};
 const send=async(to,content)=>{const id='out-'+(++serial);sent.push({to,content,id});return {id:{$1:id}};};
 const purchases=createWhatsAppPurchases({client,repo,worker,env,Poll,now:()=>time,send,
  extract:async()=>{extracts++;return {status:'ready',reason:'none',date:'2026-12-26',items:[{description:'Padaria',amount_cents:2000,payment:'debito'}]};},
  transcribe:async()=>{extracts++;return 'gastei 20 na padaria';}});
 const makeMenu=()=>createWhatsAppFinanceMenu({client,repo,worker,env,Poll,now:()=>time,send,
  revoke:async(to,id)=>{if(failRevoke)throw new Error('revoke_failed');deleted.push({to,id});return {ok:true};},
  setTimer:(fn,ms)=>{const key=++timerSeq;timers.set(key,{fn,at:time+ms});return key;},
  clearTimer:key=>{timers.delete(key);},
  fetchMenu:async()=>{queries++;if(failMenu)throw new Error('finance_menu_unavailable');return structuredClone(data);}});
 let menu=makeMenu();
 const dispatch=async message=>{if(await menu.message(message))return 'menu';await purchases.message(message);return 'purchases';};
 const dispatchVote=async vote=>{if(await menu.vote(vote))return 'menu';await purchases.vote(vote);return 'purchases';};
 const message=(text='oi',changes={})=>({type:'chat',body:text,id:{_serialized:'in-'+(++serial)},to:address,from:address,fromMe:true,timestamp:time/1000,hasQuotedMsg:false,...changes});
 const menuState=async()=>(await repo.purchaseState()).finance_menu?.sessions?.[recipient.id] || null;
 const purchaseDraft=async()=>(await repo.purchaseState()).sessions?.[recipient.id]?.draft || null;
 const vote=(pollId,index,name)=>({voter:{$1:address},parentMessage:{to:address,id:{$1:pollId}},selectedOptions:[{localId:index,name}]});
 const promptPoll=async()=>{const s=await menuState();return s.prompt_ids.at(-1);};
 const fireTimers=async()=>{for(const [key,t] of [...timers])if(t.at<=time){timers.delete(key);t.fn();}await menu.reconcile();await new Promise(r=>setImmediate(r));};
 return {repo,recipient,worker,sent,deleted,timers,dispatch,dispatchVote,message,menuState,purchaseDraft,vote,promptPoll,fireTimers,purchases,
  get menu(){return menu;},restart(){menu.stop();menu=makeMenu();return menu;},
  get extracts(){return extracts;},get queries(){return queries;},setFailMenu(v){failMenu=v;},setFailRevoke(v){failRevoke=v;},advance(ms){time+=ms;},
  texts:()=>sent.filter(s=>typeof s.content==='string').map(s=>s.content),polls:()=>sent.filter(s=>s.content instanceof Poll),
  close:async()=>{menu.stop();await rm(dir,{recursive:true,force:true});}};
}

test('gatilhos: só "oi" abre; 1 a 4 escolhem; sim/não respondem continuação',()=>{
 for(const text of ['oi','Oi','OI','oi!','oi.',' oi '])assert.equal(isFinanceMenuTrigger(text),true,text);
 for(const text of ['oi gastei 20','ola','menu'])assert.equal(isFinanceMenuTrigger(text),false,text);
 assert.deepEqual(['1','2.','3)','4'].map(financeMenuChoice),[0,1,2,3]);
 assert.equal(financeMenuChoice('5'),null);
 assert.equal(continueAnswer('Sim'),'yes');assert.equal(continueAnswer('não!'),'no');assert.equal(continueAnswer('nao'),'no');
 assert.equal(continueAnswer('sim, gastei 10'),null);
});

test('"oi" abre menu com 4 opções, guarda prompt_ids, stage menu e agenda timeout',async()=>{
 const f=await fixture();try{
  assert.equal(await f.dispatch(f.message('Oi!')),'menu');
  assert.equal(f.extracts,0);
  assert.match(f.texts()[0],/1\. 💳 Débito \/ Pix\n2\. 📌 Despesas fixas\n3\. 🐷 Poupança\n4\. 📊 Resumo geral/);
  assert.deepEqual(f.polls()[0].content.pollOptions.map(o=>o.name),['Débito / Pix','Despesas fixas','Poupança','Resumo geral']);
  const s=await f.menuState();
  assert.equal(s.stage,'menu');assert.deepEqual(s.prompt_ids,f.sent.map(x=>x.id));
  assert.equal(Date.parse(s.expires_at)-Date.parse(s.opened_at),5*60*1000);
  assert.equal(f.timers.size,1);
 }finally{await f.close();}
});

test('as 4 opções por texto: apagam o menu, respondem e perguntam se quer mais',async()=>{
 const checks=[/Débito \/ Pix — dezembro\/2026[\s\S]*20\/12 · Mercado — R\$ 250,25[\s\S]*Farmácia — R\$ 20,00/,/Despesas fixas — dezembro\/2026[\s\S]*Aluguel — R\$ 1\.500,00/,/Poupança[\s\S]*R\$ 3\.200,00/,/Resumo geral — dezembro\/2026[\s\S]*Saldo do mês: \*R\$ 2\.779,25\*/];
 for(let i=0;i<4;i++){
  const f=await fixture();try{
   await f.dispatch(f.message('oi'));
   const menuIds=[...(await f.menuState()).prompt_ids];
   assert.equal(await f.dispatch(f.message(String(i+1))),'menu');
   assert.deepEqual(f.deleted.map(d=>d.id),menuIds);
   assert.ok(f.deleted.every(d=>d.to===address));
   const texts=f.texts();
   assert.match(texts[1],checks[i]);
   assert.equal(texts[2],CONTINUE_TEXT);
   assert.deepEqual(f.polls().at(-1).content.pollOptions.map(o=>o.name),['Sim','Não']);
   const s=await f.menuState();assert.equal(s.stage,'continue');assert.equal(s.prompt_ids.length,2);
   assert.ok(!s.prompt_ids.includes(f.sent[1].id),'a resposta fica no chat e não entra nos prompts');
   assert.deepEqual(s.answer_ids,[f.sent.find(x=>x.content===texts[1]).id],'a resposta fica registrada para ser apagada depois');
   assert.equal(f.extracts,0);
  }finally{await f.close();}
 }
});

test('as 4 opções por voto na enquete do menu',async()=>{
 for(let i=0;i<4;i++){
  const f=await fixture();try{
   await f.dispatch(f.message('oi'));
   const pollId=await f.promptPoll();
   assert.equal(await f.dispatchVote(f.vote(pollId,i,['Débito / Pix','Despesas fixas','Poupança','Resumo geral'][i])),'menu');
   assert.equal(f.queries,1);assert.equal((await f.menuState()).stage,'continue');
   assert.equal(f.deleted.length,2);
  }finally{await f.close();}
 }
});

test('"Sim" por texto e por enquete apaga a pergunta e a resposta e reabre o menu',async()=>{
 for(const via of ['texto','enquete']){
  const f=await fixture();try{
   await f.dispatch(f.message('oi'));await f.dispatch(f.message('4'));
   const before=await f.menuState();
   const contIds=[...before.prompt_ids],answerIds=[...before.answer_ids];
   assert.equal(answerIds.length,1);
   f.deleted.length=0;
   if(via==='texto')assert.equal(await f.dispatch(f.message('sim')),'menu');
   else assert.equal(await f.dispatchVote(f.vote(contIds[1],0,'Sim')),'menu');
   assert.deepEqual(f.deleted.map(d=>d.id),[...contIds,...answerIds]);
   const s=await f.menuState();assert.equal(s.stage,'menu');assert.equal(s.prompt_ids.length,2);assert.deepEqual(s.answer_ids,[]);
   assert.match(f.texts().at(-1),/O que vamos conferir no seu financeiro agora/);
   assert.equal(f.polls().length,3);
  }finally{await f.close();}
 }
});

test('"Não" por texto e por enquete apaga a pergunta e a resposta, manda saudação e encerra',async()=>{
 for(const via of ['texto','enquete']){
  const f=await fixture();try{
   await f.dispatch(f.message('oi'));await f.dispatch(f.message('2'));
   const before=await f.menuState();
   const contIds=[...before.prompt_ids],answerIds=[...before.answer_ids];
   assert.equal(answerIds.length,1);
   f.deleted.length=0;
   if(via==='texto')assert.equal(await f.dispatch(f.message('Não')),'menu');
   else assert.equal(await f.dispatchVote(f.vote(contIds[1],1,'Não')),'menu');
   assert.deepEqual(f.deleted.map(d=>d.id),[...contIds,...answerIds]);
   assert.equal(f.texts().at(-1),CLOSE_TEXT);
   assert.equal((await f.menuState()).stage,'closed');
   assert.equal(f.timers.size,0);
   assert.equal(await f.menu.message(f.message('1')),false);
  }finally{await f.close();}
 }
});

test('timeout ativo de 5 min no menu apaga a pergunta e envia encerramento automático',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  const ids=[...(await f.menuState()).prompt_ids];
  f.advance(4*60*1000);await f.fireTimers();
  assert.equal(f.deleted.length,0);
  f.advance(61*1000);await f.fireTimers();
  assert.deepEqual(f.deleted.map(d=>d.id),ids);
  assert.equal(f.texts().at(-1),TIMEOUT_TEXT);
  assert.equal((await f.menuState()).stage,'closed');
 }finally{await f.close();}
});

test('timeout ativo de 5 min na continuação apaga a pergunta e a resposta entregue',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('1'));
  const before=await f.menuState();
  const contIds=[...before.prompt_ids],answerIds=[...before.answer_ids];
  assert.equal(answerIds.length,1);
  f.deleted.length=0;
  f.advance(5*60*1000+1000);await f.fireTimers();
  assert.deepEqual(f.deleted.map(d=>d.id),[...contIds,...answerIds]);
  assert.equal(f.texts().at(-1),TIMEOUT_TEXT);
  assert.ok(!f.deleted.some(d=>d.id===f.sent.at(-1).id),'o encerramento automático fica no chat');
 }finally{await f.close();}
});

test('varredura ao reconectar apaga pergunta e resposta de sessão expirada na continuação',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('3'));
  const before=await f.menuState();
  f.deleted.length=0;
  f.menu.stop();f.advance(6*60*1000);
  await f.restart().reconcile();
  assert.deepEqual(f.deleted.map(d=>d.id),[...before.prompt_ids,...before.answer_ids]);
  assert.equal(f.texts().at(-1),TIMEOUT_TEXT);
 }finally{await f.close();}
});

test('novo "oi" com sessão aberta apaga pergunta e resposta anteriores',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('2'));
  const before=await f.menuState();
  f.deleted.length=0;
  assert.equal(await f.dispatch(f.message('oi')),'menu');
  assert.deepEqual(f.deleted.map(d=>d.id),[...before.prompt_ids,...before.answer_ids]);
  const s=await f.menuState();assert.equal(s.stage,'menu');assert.deepEqual(s.answer_ids,[]);
 }finally{await f.close();}
});

test('resposta dividida em várias partes registra e apaga todas as partes',async()=>{
 const data=structuredClone(summary);
 data.debito_pix.itens=Array.from({length:220},(_,i)=>({descricao:'Lançamento detalhado número '+i,valor:12.5,data:'2026-12-10'}));
 const f=await fixture({data});try{
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('1'));
  const before=await f.menuState();
  assert.ok(before.answer_ids.length>=2);
  const partIds=f.sent.filter(x=>typeof x.content==='string' && x.content.includes('Lançamento detalhado')).map(x=>x.id);
  assert.deepEqual(before.answer_ids,partIds);
  f.deleted.length=0;
  await f.dispatch(f.message('não'));
  assert.deepEqual(f.deleted.map(d=>d.id),[...before.prompt_ids,...partIds]);
 }finally{await f.close();}
});

test('saudação de encerramento e respostas de outros fluxos nunca são apagadas',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('4'));
  await f.dispatch(f.message('não'));
  const closeId=f.sent.at(-1).id;
  await f.dispatch(f.message('oi'));await f.dispatch(f.message('não'));
  assert.ok(!f.deleted.some(d=>d.id===closeId));
  assert.ok(f.deleted.every(d=>d.to===address));
 }finally{await f.close();}
});

test('responder reinicia a contagem: timer antigo não encerra a etapa nova',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  f.advance(4*60*1000);
  await f.dispatch(f.message('3'));
  assert.equal(f.timers.size,1);
  f.advance(2*60*1000);await f.fireTimers();
  assert.equal((await f.menuState()).stage,'continue');
  assert.ok(!f.texts().includes(TIMEOUT_TEXT));
 }finally{await f.close();}
});

test('boot encerra sessão de menu expirada no JSON e reagenda a que ainda vale',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  const ids=[...(await f.menuState()).prompt_ids];
  f.menu.stop();f.advance(6*60*1000);
  const fresh=f.restart();
  await fresh.reconcile();
  assert.deepEqual(f.deleted.map(d=>d.id),ids);
  assert.equal(f.texts().at(-1),TIMEOUT_TEXT);
  assert.equal((await f.menuState()).stage,'closed');
 }finally{await f.close();}
 const g=await fixture();try{
  await g.dispatch(g.message('oi'));
  g.menu.stop();g.advance(60*1000);
  const fresh=g.restart();await fresh.reconcile();
  assert.equal(g.timers.size,1);assert.equal(g.deleted.length,0);
 }finally{await g.close();}
});

test('falha ao apagar pergunta não quebra o fluxo',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));f.setFailRevoke(true);
  assert.equal(await f.dispatch(f.message('2')),'menu');
  assert.match(f.texts()[1],/Despesas fixas/);assert.equal(f.texts()[2],CONTINUE_TEXT);
 }finally{await f.close();}
});

test('listas grandes saem inteiras e são divididas em várias mensagens',async()=>{
 const data=structuredClone(summary);
 data.debito_pix.itens=Array.from({length:220},(_,i)=>({descricao:'Lançamento detalhado número '+i,valor:12.5,data:'2026-12-10'}));
 data.debito_pix.quantidade=220;
 data.despesas_fixas.itens=Array.from({length:150},(_,i)=>({descricao:'Conta fixa número '+i,valor:50,paga:i%2===0}));
 data.despesas_fixas.quantidade=150;
 for(const [choice,count,label] of [['1',220,'Lançamento detalhado número'],['2',150,'Conta fixa número']]){
  const f=await fixture({data});try{
   await f.dispatch(f.message('oi'));
   await f.dispatch(f.message(choice));
   const parts=f.texts().slice(1).filter(t=>t!==CONTINUE_TEXT);
   assert.ok(parts.length>=2,'deveria dividir');
   for(const part of parts){assert.ok(part.length<=MESSAGE_LIMIT);assert.match(part,/^(💰|📊|🐷)/u);}
   const joined=parts.join('\n');
   assert.equal(joined.split(label).length-1,count);
   assert.ok(!joined.includes('e mais'));
   assert.equal(f.texts().at(-1),CONTINUE_TEXT);
  }finally{await f.close();}
 }
});

test('splitMessage mantém texto curto intacto e divide por linha',()=>{
 assert.deepEqual(splitMessage('💰 oi'),['💰 oi']);
 const text='💰 título\n'+Array.from({length:50},(_,i)=>'linha '+i+' '+'.'.repeat(20)).join('\n');
 const parts=splitMessage(text,300);
 assert.ok(parts.length>1);
 assert.equal(parts.slice(1).every(p=>p.startsWith('💰 _(continuação)_')),true);
 assert.equal(parts.join('\n').split('linha ').length-1,50);
});

test('"oi gastei 20 reais" e áudio seguem para lançamento de compra',async()=>{
 const f=await fixture();try{
  assert.equal(await f.dispatch(f.message('oi gastei 20 reais')),'purchases');
  assert.equal(f.extracts,1);assert.equal(await f.menuState(),null);
  for(const type of ['ptt','audio'])assert.equal(await f.dispatch(f.message('',{type,hasMedia:true})),'purchases');
  assert.equal(await f.menuState(),null);
 }finally{await f.close();}
});

test('"sim"/"não"/"1" sem menu aberto não são consumidos; compra pendente segue regra atual',async()=>{
 const f=await fixture();try{
  for(const t of ['sim','não','1','4'])assert.equal(await f.menu.message(f.message(t)),false);
  await f.dispatch(f.message('gastei 20 na padaria'));
  assert.equal((await f.purchaseDraft()).status,'draft');
  assert.equal(await f.dispatch(f.message('oi')),'purchases');
  assert.equal((await f.purchaseDraft()).status,'cancelled');
  assert.equal(await f.menuState(),null);
 }finally{await f.close();}
});

test('voto em enquete de água/compras não é consumido e nada fora dos prompts é apagado',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));
  assert.equal(await f.menu.vote(f.vote('enquete-agua',0,'500 ml')),false);
  assert.equal(await f.menu.vote(f.vote('enquete-compra',0,'Sim')),false);
  assert.equal(f.deleted.length,0);
 }finally{await f.close();}
});

test('mensagem encaminhada, citada ou de não autorizado não abre menu',async()=>{
 const f=await fixture();try{
  await f.menu.message(f.message('oi',{isForwarded:true}));
  await f.menu.message(f.message('oi',{hasQuotedMsg:true}));
  assert.equal(await f.menuState(),null);
 }finally{await f.close();}
 const g=await fixture({authorized:false});try{
  assert.equal(await g.menu.message(g.message('oi')),false);assert.equal(g.sent.length,0);
 }finally{await g.close();}
});

test('erro do Super App responde mensagem amigável e segue para a continuação',async()=>{
 const f=await fixture();try{
  await f.dispatch(f.message('oi'));f.setFailMenu(true);
  await f.dispatch(f.message('4'));
  assert.equal(f.texts()[1],MENU_ERROR_TEXT);assert.equal(f.texts()[2],CONTINUE_TEXT);
  assert.equal(f.extracts,0);
 }finally{await f.close();}
});

test('respostas do bot começam com prefixo ignorado pelo fluxo de compras',()=>{
 const prefix=/^(?:🧾|🦉|🤖|✅|❌|💧|🍽️|📊|💰|🐷|🚗|🥗|💙|💪|✨|👋|🙌|⏳|⚠️)/u;
 for(const text of [financeMenuText(),formatDebitoPix(summary),formatDespesasFixas(summary),formatPoupanca(summary),formatResumoGeral(summary),CONTINUE_TEXT,CLOSE_TEXT,TIMEOUT_TEXT,MENU_ERROR_TEXT]){
  assert.match(text,prefix);
  assert.doesNotMatch(text,/🦉/u);
 }
});

test('filtro de mensagens próprias do fluxo de compras ignora os novos emojis do menu', async () => {
 const src = await readFile(new URL('../worker/whatsapp-purchases.mjs', import.meta.url), 'utf8');
 const literal = src.match(/const BOT_PREFIX=(\/.*\/u);/)[1];
 const prefix = new Function('return ' + literal)();
 for (const emoji of ['👋','🙌','⏳','⚠️','✨','💰','📊','🐷']) assert.ok(prefix.test(emoji + ' texto'), emoji);
 assert.ok(!prefix.test('oi'));
 assert.ok(!prefix.test('gastei 20 na padaria'));
});
