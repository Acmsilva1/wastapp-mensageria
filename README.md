# WhatsApp Mensageria

Projeto separado para receber notificacoes do Super App/Jarvis e envia-las pelo WhatsApp.
Painel administrativo em HTTPS, uma Function de controle e um Daemon Node.js com Chromium.

## O que esta implementado

- Login por chave administrativa; cookie HttpOnly, SameSite=Strict e Secure em HTTPS.
- Numero e nome da conta conectada, QR temporario, estado e backup da sessao.
- Cadastro/edicao de destinatarios, ativacao e selecao de agua, dieta e resumo financeiro.
- Separacao por perfil (`audience`) e autenticacao distinta para integracoes.
- Fila PostgreSQL com idempotencia, lease de worker unico e historico dos envios.
- Logs de conexao sem mensagens, QR ou credenciais em texto aberto.
- Backup RemoteAuth criptografado AES-256-GCM no banco.
- Migration manual Supabase, rollback e testes com PostgreSQL embarcado (PGlite).

O projeto esta preparado para validacao de deploy; a conexao no container Vercel nao foi comprovada.
Nenhuma migration ou alteracao de configuracao foi aplicada ao Supabase/Vercel automaticamente.
A integração de alertas e o retorno dos registros de água estão implementados no repositório separado `super-app-retorno-vercel`. O adaptador genérico de exemplo permanece em `examples/superapp-client.mjs`.

## Arquitetura

```text
cron-job.org -> Super App -> POST /api/control?action=event
                               | token de integracao
                               v
                     PostgreSQL/Supabase: fila
                               |
                     Daemon WhatsApp (1 instancia)
                               |
                     WhatsApp dos destinatarios

Painel HTTPS -> API autenticada -> configuracoes, estado e logs no mesmo banco
```

O Daemon nao recebe HTTP de entrada; busca a fila no banco.
HTTPS usa o dominio do projeto na porta padrao 443; nao e necessario abrir a porta 3337 na Vercel.

## 1. Criar tabelas manualmente no Supabase

1. Abra o SQL Editor do projeto Supabase escolhido.
2. Revise e execute `migrations/001_mensageria.sql`.
3. O script cria somente o schema `mensageria`, com sete tabelas, indices e RLS habilitada.
4. Nao exponha esse schema no PostgREST/Data API. O backend usa conexao PostgreSQL direta.
5. Use DATABASE_URL com o papel proprietario dessas tabelas (por exemplo, o mesmo usuario
   que executou a migration). Caso escolha outro papel, configure os grants/policies
   adequados manualmente; RLS sem policies nao permite acesso de um papel comum.

Tabelas:

| Tabela | Finalidade |
| --- | --- |
| recipients | Numeros, perfil, tipos de alerta e estado ativo |
| ingress | Chaves de idempotencia e hash do pedido |
| deliveries | Fila e resultado individual por destinatario |
| connection_state | Numero conectado, lease, heartbeat e QR criptografado temporario |
| session_backups | Arquivo RemoteAuth criptografado |
| connection_logs | Conexoes, desconexoes, QR renovado e backup salvo |
| login_limits | Limite persistente de tentativas de login |

`001_rollback.sql` e DESTRUTIVO. So executar com backup, aplicacao parada e autorizacao.
Ele remove apenas os objetos da migration; nao usa DROP SCHEMA CASCADE.

## 2. Variaveis de ambiente

Execute `npm run secrets` no seu computador. Isso cria `.env.local`, sem sobrescrever
arquivo existente e sem imprimir os segredos no terminal. Complete a conexao PostgreSQL.

No projeto Vercel, cadastre as variaveis abaixo em Production. Nao use prefixos publicos.

| Variavel | Conteudo |
| --- | --- |
| APP_ORIGIN | URL HTTPS canonica exata, sem barra final: https://seu-projeto.vercel.app |
| DATABASE_URL | Conexao PostgreSQL Supabase, preferencialmente pooler transacional porta 6543 |
| DATABASE_CA_CERT | Opcional: certificado CA do banco, se exigido pela cadeia TLS |
| ADMIN_TOKEN | Chave aleatoria de administracao com pelo menos 32 caracteres |
| INTEGRATION_TOKEN | Outra chave aleatoria, exclusiva do backend Super App/Jarvis |
| SESSION_ENCRYPTION_KEY | Chave de 32 bytes em hexadecimal (64 caracteres) |

Use valores diferentes para ADMIN_TOKEN e INTEGRATION_TOKEN.
No local, APP_ORIGIN deve ser http://127.0.0.1:3338.
O driver verifica certificados TLS. Nao configurar rejectUnauthorized=false.
Para senhas com caracteres especiais, use a string de conexao corretamente codificada
fornecida pelo Supabase, sem imprimir sua URL em logs.

Guarde SESSION_ENCRYPTION_KEY em local seguro. Perde-la impede recuperar o backup
e exige novo pareamento. Nao trocar a chave sem um plano de migracao das sessoes.
O backup inicial RemoteAuth acontece cerca de um minuto depois do pareamento;
espere o painel confirmar o backup antes de reiniciar o worker. Backups seguintes: 5 minutos.
O snapshot criptografado tem limite de 128 MiB. Monitore o espaco do banco.

## 3. Importar o repositorio na Vercel

1. Versione codigo/configuracao; nunca envie `.env.local`, `.runtime`, `.wwebjs_auth`
   ou a sessao que ficou na pasta original de testes.
2. Importe `Acmsilva1/wastapp-mensageria` como projeto independente.
3. Root Directory: raiz do repositorio, sem subpasta. Node.js: 24.x. Framework: Other.
4. `vercel.json` define build `npm run build`, saida estatica `public`, uma Function
   `api/control.mjs` e um Daemon `whatsapp` usando `Dockerfile.whatsapp`, com uma instancia.
5. Configure as variaveis e confirme o APP_ORIGIN com o dominio atribuido ao projeto.
   Alteracoes de variaveis exigem novo deploy.
6. Publique em Production: Daemons nao rodam nos previews durante a beta.
7. Confira os logs da Function/Daemon, abra a URL e entre com ADMIN_TOKEN.
8. Escaneie o QR e aguarde numero conectado + backup remoto confirmado.

O container instala Chromium do Debian, executa como usuario nao root e mantem
o sandbox do navegador habilitado. Sua compatibilidade com o runtime Vercel precisa
ser validada no primeiro deploy. Nao ha enfraquecimento automatico do sandbox.

Se a Vercel rejeitar a configuracao beta ou o Chromium nao iniciar, nao considere
o deploy validado; revise os logs sanitizados e os requisitos atuais do provedor.
Um build estatico concluido nao prova que o WhatsApp ficou conectado.

## 4. Cadastrar destinatarios e integrar o app

O campo Perfil do Super App deve receber o mesmo identificador enviado em `audience`.
Para agua/dieta, use o ID do perfil de saude correspondente, exatamente como enviado pelo Super App (numerico na versao atual, por exemplo `1`). Para financeiro,
use o identificador do proprietario correspondente ao resumo; o adaptador do app
deve fazer esse mapeamento explicitamente. Nao habilite perfis gerais implicitamente.

O mesmo telefone pode estar associado a mais de um perfil. Para editar nome,
tipos de alerta ou ativacao, use Editar. Para um telefone/perfil diferente, adicione
outro cadastro e desative o antigo se necessario.

API de integracao, somente pelo BACKEND:

```http
POST https://seu-projeto.vercel.app/api/control?action=event
Authorization: Bearer <INTEGRATION_TOKEN>
Content-Type: application/json

{
  "source": "superapp",
  "event_type": "health.water_progress",
  "audience": "1",
  "idempotency_key": "agua:2026-10-23:10:00:1",
  "title": "Lembrete de agua",
  "message": "Seu lembrete do Super App."
}
```

Tipos aceitos: `health.water_progress`, `health.diet_menu`, `financeiro.daily_summary`.
`source` aceita `superapp` ou `jarvis`. Use chave unica por ocorrencia e reenvie
a MESMA chave/conteudo ao repetir uma requisicao que sofreu timeout.
HTTP 202 significa enfileirado, nao entregue. HTTP 422 significa que nenhum
destinatario ativo foi autorizado para aquele perfil/tipo. HTTP 409 indica
reuso da chave com conteudo diferente.

O envio revalida as permissoes do destinatario antes de chamar WhatsApp.
Desativar destinatario cancela seus envios pendentes, mas nao desfaz envio em andamento.
Nao existem endpoints publicos de envio arbitrario para qualquer numero.
O cron atual continua no Super App; nao cadastre outro cron para duplicar os alertas.

## Operacao e privacidade

- Logs de conexao e historico de envios: retencao automatica de 30 dias.
- Conteudo da notificacao: somente enquanto pendente; removido apos processamento.
- Pendencias com mais de 24 horas sao canceladas para evitar alertas atrasados.
- `sent` significa aceito pela biblioteca; nao confirma entrega/leitura no celular.
- Falha depois de iniciar o envio fica `uncertain`; nao ha reenvio automatico, pois
  a mensagem pode ter sido enviada. O operador deve conferir antes de novo disparo.
- A sessao do navegador pode conter dados de autenticacao do WhatsApp: e criptografada
  antes de sair do worker. ADMIN_TOKEN da acesso ao painel/QR; mantenha-o privado.
- Configure apenas uma instancia/regiao. O lease de banco tambem evita dois workers
  ativos em deploys sobrepostos; uma instancia substituta aguarda ate 90 segundos.
- A conta pode ser desvinculada pelo WhatsApp em Aparelhos conectados.
- Daemons estao em beta; cotas sao compartilhadas por equipe, inclusive entre projetos.

## Rodar e testar localmente

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd test
npm.cmd run demo
```

Demo em http://127.0.0.1:3338, sem banco, conta real ou envio. Dados somem ao reiniciar.

Com banco e variaveis configurados em .env.local:

```powershell
npm.cmd start
# Outro terminal; mantenha a variavel PUPPETEER_CACHE_DIR quando usando o browser local:
$env:PUPPETEER_CACHE_DIR = Join-Path (Get-Location) '.browsers'
npm.cmd run worker:local
```

Validar container (Docker Desktop Linux precisa estar iniciado):

```powershell
docker build -f Dockerfile.whatsapp -t whatsapp-mensageria-worker .
docker run --rm --env-file .env.local whatsapp-mensageria-worker
```

Os exemplos antigos `npm run painel:legado`, `npm run webjs` e `npm run baileys`
continuam disponiveis para testes locais. Nao compartilham o backup RemoteAuth
deste novo worker. Nao executar instancias concorrentes da mesma sessao.

## Referencias

- https://vercel.com/docs/daemons
- https://vercel.com/docs/daemons/limits
- https://wwebjs.dev/guide/creating-your-bot/authentication.html

whatsapp-web.js e Baileys sao bibliotecas nao oficiais do WhatsApp.


## Gerar novo QR ou trocar o remetente

Execute manualmente `migrations/002_pairing_reset.sql` no SQL Editor do banco da mensageria antes de publicar esta versão. A migration adiciona apenas dois controles à conexão, sem apagar dados. Não foi executada no banco real.

Entre no painel e use **Gerar novo QR**. Confirme a troca e aguarde o daemon reiniciar; escaneie pelo WhatsApp → Aparelhos conectados → Conectar aparelho. A ação encerra a sessão deste serviço, remove somente o backup de pareamento dessa conta e mantém destinatários, fila e histórico. O número remetente é o número que escaneia o QR; não precisa cadastrá-lo como destinatário se não receberá alertas.

A API registra o comando no PostgreSQL e o worker o consulta a cada três segundos, inclusive durante a inicialização do navegador. Se o daemon estiver parado, o pedido continua pendente até ele iniciar; atualizar a página não inicia o daemon. O logout detectado no celular solicita novo pareamento automaticamente; desconexões transitórias preservam o backup. **Sair** no cabeçalho encerra apenas a sessão administrativa. O novo QR exige worker ativo, banco disponível e Chromium funcionando.

Após desconexão confirmada pelo celular, o pareamento é reiniciado automaticamente e os códigos são renovados sem limite de tentativas até alguém conectar. Um watchdog reinicia a tentativa se o QR parar de atualizar por 90 segundos; ele não atua em uma conta autenticada/conectada. QR vencido não é exibido.

## Destinatarios em grupos

Antes de publicar, execute manualmente as migrations 002_pairing_reset.sql e 003_group_recipients.sql no banco da mensageria, nessa ordem. Nao foram executadas no banco real.

Conecte seu WhatsApp no painel. Em Adicionar destinatario, escolha Grupo do WhatsApp e selecione pelo nome o grupo criado. O worker consulta os grupos da conta conectada e guarda somente ID/nome, sem conteudo das conversas. A lista e atualizada ao conectar e aproximadamente a cada minuto; Atualizar grupos recarrega o catalogo do servidor. Nao e necessario copiar ID ou informar numeros dos participantes.

Cadastre o mesmo grupo uma vez para cada perfil que deve enviar alertas para ele; escolha os eventos de cada cadastro. O Financeiro usa WHATSAPP_FINANCE_PROFILE_ID do Super App. Se quiser somente o grupo, desative os destinatarios individuais antigos para esses perfis. O Super App continua usando a mesma API e o mesmo audience, sem nova Function nem variavel de grupo.

Todos os participantes do grupo podem ver os alertas enviados. A entrega confere se o grupo pertence ao catalogo da sessao atual e consulta novamente o chat antes do envio. Grupo indisponivel ou sem permissao de publicar resulta em erro no historico, sem redirecionar a mensagem para um numero individual.

O rollback 003 recusa execucao enquanto houver destinatarios grupo, preservando os registros e seu historico. Testes locais nao comprovam pareamento ou entrega reais.

## Atualizar o catalogo de grupos

O botao Atualizar grupos solicita ao worker uma nova consulta de metadados do WhatsApp e aguarda a conclusao. O painel distingue offline, pendente, falha e consulta concluida sem resultados. Lista vazia nao comprova ausencia da conta no grupo. Esta correcao nao altera pareamento, nao reinicia sessao e nao exige migration adicional: utiliza os logs existentes para coordenar a atualizacao sob o lease do worker atual. A consulta armazena somente IDs e nomes de grupos.

## Registrar água pelo WhatsApp

Para lançamentos de compras por texto e áudio, veja [o fluxo de compras](docs/whatsapp-compras.md). A chave Groq fica somente no worker e toda compra exige confirmação.

O lembrete é uma única enquete nativa de escolha única, com o resumo do dia (nome, barra, percentual, total e quanto falta) na própria pergunta e só as opções **500 ml, 1 L ou 2 L**. Também é possível usar **Responder** na enquete e escrever `200 ml`, `1 L` etc. O consumo é enviado ao Super App; a confirmação mostra o total do dia e quanto falta para a meta, ou que a meta foi atingida. Cada lembrete aceita um registro; alterar o voto não cria outro consumo. Para beber novamente, use outro lembrete ou o próprio app.

Para ativar:

1. No modo PostgreSQL, aplicar manualmente `migrations/004_water_replies.sql` depois das migrations 001–003. O modo volume persiste os campos no arquivo existente e não usa SQL.
2. Definir **WHATSAPP_WATER_CALLBACK_TOKEN**, segredo exclusivo com pelo menos 32 caracteres, nos backends dos dois projetos, com o mesmo valor. Não reutilizar ADMIN_TOKEN ou INTEGRATION_TOKEN. Definir **SUPERAPP_API_ORIGIN** no worker com a origem HTTPS do Super App.
3. No repositório `super-app-retorno-vercel`, aplicar a migration `20261025_whatsapp_water_day_guard.sql`; a migration de água em ml `20261013_saude_agua_ml.sql` também precisa já estar aplicada. Publicar as duas pontas e reiniciar o worker. Manter a integração de alertas existente, os destinatários de água ativos e a meta em ml configurada no Super App.
4. Validar um lembrete novo e sua resposta real. Lembretes antigos enviados sem metadado assinado não se tornam interativos retroativamente.

Contrato: o evento `health.water_progress` pode conter `water_prompt: {profile_id,date,dedupe_key,signature}`. O Super App assina HMAC-SHA256 de `JSON.stringify([profile_id,date,dedupe_key])` com o segredo de callback. A mensageria guarda esse metadado e os IDs reais das mensagens, sem expô-los no painel. O retorno é `POST /api/saude?resource=whatsapp-water`, Bearer com o segredo de callback, body `{water_prompt,amount_ml}`. O Super App valida assinatura, perfil, proprietário e dia em São Paulo, e deduplica pelo lembrete antes de somar os ml. O Telegram permanece independente.

Em grupos, somente um participante com **cadastro individual ativo para o mesmo perfil e evento de água** pode registrar. O cadastro do grupo sozinho autoriza receber o aviso, mas não autoriza qualquer participante a mudar o indicador. A confirmação aparece na mesma conversa. Identidades `@lid` são resolvidas pelo mapeamento oficial da biblioteca; sem resolução válida, a alteração é recusada. Cadastre o telefone individual para autorizar quem registra pelo grupo; esse cadastro também recebe os avisos individuais.

Sem configuração de callback, os avisos continuam em texto. Falhas de callback nunca geram confirmação de sucesso: o usuário recebe instrução para responder ao mesmo lembrete com o mesmo volume. Uma repetição mantém a chave e não duplica o consumo. A correlação continua após reiniciar o worker, e lembretes de outro dia são ignorados. O rollback 004 exige a aplicação parada e recusa remover correlações criadas nas últimas 48 horas.

Seleção usa [Poll](https://docs.wwebjs.dev/Poll.html), [vote_update/PollVote](https://docs.wwebjs.dev/PollVote.html) e [getContactLidAndPhone](https://docs.wwebjs.dev/Client.html#getContactLidAndPhone) da biblioteca instalada. Responder por texto é a alternativa se o evento da enquete não chegar. Testes locais/mocks não comprovam votação ou entrega no celular; nenhum envio, banco real ou deploy foi executado nesta implementação.

## Substituir o aviso anterior em conversas individuais

Ao enviar um novo aviso individual de água, dieta ou financeiro, o worker guarda o conjunto completo e só então solicita apagar para todos as mensagens do aviso anterior do **mesmo tipo, perfil e conversa**. Água inclui texto, enquete e os retornos de confirmação/erro acompanhados pelo serviço. As respostas escritas pelo usuário nunca são apagadas. Grupos não participam dessa substituição.

No PostgreSQL, aplicar manualmente `migrations/005_message_replacement.sql` antes de publicar. No modo volume, os campos são acrescentados ao arquivo existente, sem SQL. Não há nova variável nem outro cron. Os registros de consumo, histórico de entregas e chaves de idempotência permanecem. O primeiro aviso pode substituir o último aviso legado com status `sent` do mesmo destinatário/perfil/tipo, usando somente seus IDs já persistidos; mensagens legadas sem ID, retornos antigos sem correlação e envios `uncertain` não são procurados nem apagados. O serviço não varre o histórico das conversas.

Se o novo envio falhar ou ficar incompleto, o aviso anterior continua válido e não é apagado. Quando a troca completa termina, respostas ao aviso substituído são ignoradas. Um bloqueio compartilhado entre envio e resposta impede que uma confirmação antiga apareça depois da substituição. A informação necessária para apagar o conjunto anterior sobrevive ao reinício.

A exclusão verifica novamente ID exato, autoria do bot, conversa individual e permissão de revogar para todos. Na conversa **consigo mesmo**, identificada pelo número ou LID da própria conta conectada, usa a limpeza nativa dessa conversa (“apagar para mim”); só mensagens próprias com ID e destino exatos entram nessa exceção. Nas conversas com outras pessoas não existe alternativa de apagar somente no dispositivo quando a revogação é recusada. O WhatsApp pode manter o marcador de mensagem apagada. Uma exclusão recusada ou fora do prazo fica registrada, sem desfazer o novo aviso. Falhas transitórias de exclusão têm até seis tentativas com espera progressiva; somente a exclusão é repetida, nunca o envio. Um ID recusado não impede tentar os demais IDs do conjunto. Cada rodada processa no máximo dez IDs e cinco conjuntos.

`005_message_replacement_rollback.sql` exige aplicação parada e recusa remover correlações ativas nas últimas 48 horas ou exclusões ainda pendentes. A validação local cobre PostgreSQL em PGlite, volume, reinício, isolamento, envio parcial, feedback de água, corrida entre resposta e substituição, limpeza da própria conversa e recusa de exclusão local em conversas alheias. A validação no WhatsApp real depende da publicação e de avisos novos.

Referência para a limpeza da própria conversa e sincronização entre dispositivos: [excluir mensagens no WhatsApp](https://faq.whatsapp.com/1370476507114859/?cms_platform=web&helpref=faq_content).
