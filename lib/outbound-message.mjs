const HEALTH_HEADS = {
  'health.water_progress': '💧 Hora de beber água!',
  'health.diet_menu': '🍽️ Hora da sua refeição!'
};
const HEALTH_CLOSERS = {
  'health.water_progress': '💙 Um gole de cada vez. Você está cuidando de você.',
  'health.diet_menu': '💪 Cada refeição do plano conta. Constância ganha de pressa.'
};
const FINANCE_HEAD = '📊 Seu resumo financeiro';
const FINANCE_CLOSER = '✨ Clareza hoje, tranquilidade amanhã.';
const TELEGRAM_BUTTON = /\n*(?:Quanto você bebeu agora\?|Quer lançar água agora\?)[\s\S]*$/;
export const WATER_CLOSERS = [
  '💙 Um gole de cada vez, bora manter o ritmo!',
  '🎯 Cada copo conta pra meta. Bora pra cima!',
  '💪 Foco no dia e água no corpo!',
  '🚀 Um gole agora pra seguir firme!',
  '🥤 Garrafa cheia e dia produtivo!',
  '✨ Mais um copo pra conta de hoje!',
  '🧊 Água fresca e cabeça boa pra continuar.',
  '🌊 Hidratação em dia, foco total!'
];
const STYLED = /^(?:💧|🍽️|📊|💰|🐷|🚗|🥗|🦉|🧠|🌿|⚡|✨|☀️|🔋|🌵|🧘|🌱|👀|🥤|🏆)/;

function clean(value) {
  return String(value || '').replace(TELEGRAM_BUTTON, '').replace(/\n{3,}/g, '\n\n').trim();
}

function neutral(value) {
  return String(value || '').replace(/\n{3,}/g, '\n\n').trim();
}

function formatHealth({ event_type, title, message }) {
  const closer = HEALTH_CLOSERS[event_type];
  let body = clean(message);
  if (body.endsWith(closer)) body = body.slice(0, -closer.length).trim();
  const heading = clean(title);
  const text = STYLED.test(body)
    ? body
    : [HEALTH_HEADS[event_type], heading && heading !== body ? heading : '', body].filter(Boolean).join('\n\n');
  const hasCloser = text.includes(closer) || (event_type === 'health.water_progress' && WATER_CLOSERS.some(c => text.includes(c)));
  return (hasCloser ? text : `${text}\n\n${closer}`).slice(0, 4000);
}

function formatFinance({ title, message }) {
  let body = clean(message);
  if (body.endsWith(FINANCE_CLOSER)) body = body.slice(0, -FINANCE_CLOSER.length).trim();
  const heading = clean(title);
  const text = STYLED.test(body)
    ? body
    : [FINANCE_HEAD, heading && heading !== body ? heading : '', body].filter(Boolean).join('\n\n');
  return (text.includes(FINANCE_CLOSER) ? text : `${text}\n\n${FINANCE_CLOSER}`).slice(0, 4000);
}

function formatStore({ title, message }) {
  const body = neutral(message);
  const heading = neutral(title);
  if (!body) return heading.slice(0, 4000);
  return body.slice(0, 4000);
}

function formatAgent({ title, message, agent_project, agent_request }) {
  const reply = agent_request
    ? `Responda CITANDO este aviso ou envie /agente ${agent_request.request_id} seguido da sua orientação. A resposta vale somente para este projeto e esta pergunta.`
    : 'Aviso do projeto. O canal de resposta só abre quando o agente faz uma pergunta identificada.';
  return [`🦉 Agente · ${agent_project}`, neutral(title), neutral(message), reply].filter(Boolean).join('\n\n').slice(0, 4000);
}

function formatSystem({ title, message }) {
  const body = neutral(message);
  const heading = neutral(title);
  return [heading && heading !== body && !body.startsWith(heading) ? heading : '', body].filter(Boolean).join('\n\n').slice(0, 4000);
}

export const OUTBOUND_DOMAINS = Object.freeze({
  health: ['health.water_progress', 'health.diet_menu'],
  finance: ['financeiro.daily_summary'],
  store: ['pedido_realizado'],
  system: ['agent.notice', 'infra.vps_status']
});

export function whatsappOutbound(job = {}) {
  const { event_type } = job;
  if (event_type === 'agent.notice') return formatAgent(job);
  if (OUTBOUND_DOMAINS.health.includes(event_type)) return formatHealth(job);
  if (OUTBOUND_DOMAINS.finance.includes(event_type)) return formatFinance(job);
  if (OUTBOUND_DOMAINS.store.includes(event_type)) return formatStore(job);
  return formatSystem(job);
}
