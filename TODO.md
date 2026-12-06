# TODO

Pendências da sessão de 2026-12-06 sobre o texto da Bíblia OTB.

## Contexto

- O OTB original (`OpenTranslationBible/open-bible`) não recebe commits desde 19/09/2026. Nossos PRs #3 a #7 estão sem resposta.
- A partir de agora, a fonte do texto é o nosso fork `ArielAleksandrus/open-bible`, branch `main`. Ele já contém:
  - os branches dos PRs;
  - as correções italianas do fork `hooloovoochimico` (HBible);
  - as correções que só existiam no JSON do app no R2;
  - a revisão do francês.
- As ferramentas de revisão estão no fork, em `tools/review/`. O `README.md` dessa pasta explica o uso.
- **O texto do app no R2 estava à frente do repositório.** Para pt, en, ja e zh, o fork agora tem o mesmo texto do app. Nesses idiomas o áudio não precisa ser refeito.

## 1. Espanhol: o texto do R2 não bate com o áudio (urgente)

Em 2026-12-06 o arquivo `jsons/es-otb.json` do R2 foi substituído pelo texto revisado do fork, que inclui a revisão completa do PR #6.

- O `textRev` do `es` no `catalog.json` **não** foi alterado e continua em 2. Por isso, aparelhos que já tinham o espanhol continuam com o texto antigo.
- Quem baixar o espanhol agora recebe o texto novo **com o áudio antigo**.
- O texto mudou em **1.083 dos 1.189 capítulos**, cerca de 3,5 milhões de caracteres. A lista está em `docs/es-renarrate-chapters.json`: são 33 livros inteiros, mais capítulos avulsos.

Próximo passo: regravar o áudio do espanhol.

- [ ] Regravar o áudio do espanhol:
  1. Usar o mesmo script, voz e modelo do Fish Audio que geraram o áudio do pt (vozes `ariel` e `lucas`) e o do es (voz `narrador`). Esse script não está no notebook.
  2. Seguir o mesmo formato do áudio atual:
     - gerar `.m4a` (Opus) e `.mp3`, lado a lado;
     - manter o silêncio no início de cada capítulo, igual ao do "rev 2";
     - caminho de cada arquivo: `audios/es/OTB/{ISO}/{ISO} {cap}.{ext}`.
  3. Começar por 2 ou 3 capítulos e comparar com o áudio atual antes de gerar o resto. O custo é alto e sai do saldo do Fish Audio.
  4. Enviar os arquivos ao bucket `bible`, endpoint `https://e811b984f911f3508be5fcf657eac730.r2.cloudflarestorage.com`. As credenciais ficam em `~/.cloudflare-env`. Comando:
     `curl --aws-sigv4 "aws:amz:auto:s3" --user "$KEY:$SECRET" -T <arquivo> "<endpoint>/bible/<caminho>"`
  5. Atualizar o `catalog.json` do R2:
     - para os livros inteiros, subir `rev`;
     - para os outros capítulos, adicionar `chapterRev` (por exemplo `{ "JER": { "51": 2 } }`);
     - subir o `textRev` do `es` para 3;
     - atualizar o campo `bytes`.

## 2. Revisar os outros idiomas do fork

O fr-FR já foi revisado. A ordem sugerida para os próximos:

- [ ] de-DE
- [ ] it-IT
- [ ] ru-RU
- [ ] ko-KR
- [ ] id-ID
- [ ] nl-NL
- [ ] sv-SE
- [ ] da-DK
- [ ] nb-NO
- [ ] fi-FI
- [ ] is-IS
- [ ] ar-EG
- [ ] fa-IR
- [ ] he-IL
- [ ] ml-IN
- [ ] so-SO
- [ ] sw-TZ
- [ ] hi-IN (por último: Gênesis, Levítico e Números estão resumidos e com versículos desalinhados, o que pede uma revisão mais profunda)

Método usado no francês, que custou cerca de 270 mil tokens:

1. Rodar `tools/review/flag.py` para o idioma, em 4 trechos: livros 1–9, 10–19, 20–39 e 40–66.
2. Disparar 4 agentes, um por trecho. Cada agente corrige os versículos marcados comparando com o en-GB e o pt-BR já corrigidos. Para editar, usa `setverse.py`; para renumerar capítulos, `setchapter.py`.
3. O agente do trecho 20–39 deve **retraduzir Jeremias 47:2–7 e Jeremias 51 inteiro** a partir do en-GB. Esses trechos estavam errados no inglês de origem.
4. Corrigir 1 Cr 11:21, que tinha o sentido invertido no inglês de origem.
5. Ajustar a numeração para a do app: 1 Sm 20 com 43 versículos, 1 Rs 22 com 54 e 2 Co 13 com 13.
6. Conferir que cada JSON tem a sequência de versículos certa e que os cabeçalhos do `.md` batem com os do JSON. Depois, fazer o commit no fork.

## 3. Decisões pendentes

- [ ] **1 Jo 5:7–8:** manter ou não o trecho "[no céu: o Pai, a Palavra e o Espírito Santo…]", conhecido como *Comma Johanneum*. Hoje ele está entre colchetes em en, pt, ja, zh e fr.
- [ ] **1 Sm 20:30 em francês:** "la honte de la nudité de ta mère" virou "au déshonneur de ta mère". Pode voltar atrás, porque a forma antiga era uma tradução literal, não um erro.
- [ ] **App:** quem já baixou uma Bíblia só recebe o texto novo se o `textRev` subir. Lembrar disso sempre que o texto de algum idioma for corrigido no R2.

## 4. Estatísticas, pedido de avaliação e relatos (versão 3.4.0)

Feito em 2026-12-06. O código do app está no branch `analytics-avaliacao-relatos` (versão 3.4.0, ainda **não** está no `master`). O servidor e o painel estão no repositório privado `ArielAleksandrus/analytics-bible-audio2`.

Já pronto e conferido:

- Servidor `analytics-bible` rodando no `nlabs@nlabs.live` (127.0.0.1:3793, atrás do nginx), com o código igual ao do repositório.
- DNS `admin.biblia.nlabs.live` → `191.252.220.183` e HTTPS funcionando.
- Painel em https://admin.biblia.nlabs.live com 1 usuário. Para criar outro, rodar no servidor:
  `~/opt/node/bin/node --disable-warning=ExperimentalWarning ~/analytics-bible-audio2/servidor/server.js usuario EMAIL`
- Para publicar mudanças no servidor: `servidor/publicar.sh` no repositório de analytics (rsync + reinício, sem sudo).

Falta:

- [ ] **Atualizar os formulários de privacidade das lojas antes de liberar a 3.4.0.** A política de privacidade do branch já foi atualizada.
  - Google Play (Segurança dos dados):
    - Atividade no app (interações), para análise.
    - ID do dispositivo: é o id aleatório da instalação, para análise.
    - Informações e desempenho do app (outros dados de diagnóstico): vão junto com os relatos.
    - Outro conteúdo gerado pelo usuário: o texto do relato, opcional.
    - Tudo sem compartilhamento, com criptografia em trânsito e com exclusão por e-mail.
  - App Store (Privacidade do app):
    - Dados de uso (interação com o produto).
    - Identificadores (ID do dispositivo).
    - Diagnóstico (outros dados de diagnóstico).
    - Conteúdo do usuário (suporte ao cliente).
    - Tudo "não vinculado à identidade" e "sem rastreamento".
- [ ] **Confirmar onde fica o servidor do nLabs.** A política diz "Brasil" porque o IP parece ser da Locaweb.
- [ ] **Juntar `analytics-avaliacao-relatos` ao `master`.** Isso publica na Vercel e manda a 3.4.0 pelo ar para os apps. Revisar antes pelo PR: https://github.com/ArielAleksandrus/bible-audio2/pull/new/analytics-avaliacao-relatos
- [ ] Depois de publicar, confirmar no painel que chegam aparelhos, eventos e o sinal de "usando agora".
- [ ] **Próximo build das lojas:** ligar o pedido de avaliação no iOS com a caixa nativa (`SKStoreReviewController`, via plugin). A regra 5.6.1 da App Store não aceita outra forma, então hoje o pedido só aparece no Android.
