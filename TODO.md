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

## 1. Espanhol: texto do R2 × áudio (conferido em 2026-12-06, sem regravar)

A conta de "1.083 capítulos diferentes" comparava o texto **antigo** do R2 com o fork. O áudio es foi narrado em 22/11 sobre o texto
local `assets/text/es-otb.json`, já revisado e sem as cópias da RVR, e publicado nesse mesmo dia. Conferido:

- `narrar-fish.js es <ISO> <n> --verificar`: os 1.189 capítulos do áudio batem com o texto local.
- O texto que subiu hoje ao R2 difere do texto narrado em só **87 versículos (76 capítulos)**. Era o próprio fork que estava
  atrasado: o PR #6 (7fb73389) foi exportado antes das últimas trocas da RVR, e o sync trouxe de volta, por exemplo,
  Êx 20:8 "Acuérdate del día de reposo, para santificarlo" (RVR1960 literal).
- Fork: commit a1baa722 aplica os 87 versículos narrados. Agora fork = texto local = áudio.
- O `docs/es-renarrate-chapters.json` ficou sem uso.

- [x] O texto narrado de es e en subiu ao R2 com `textRev` 3 nos dois, com o ok do Ariel, em 2026-12-06. O en também estava
  sem 9 correções (1 Sm 4:3, 12:9, 25:38…). O áudio en já estava certo. Cópia do que estava antes:
  `assets/text/bak/2026-12-06-r2-antes-textrev3/`.

## 2. Revisar os outros idiomas do fork

O fr-FR já foi revisado. A ordem sugerida para os próximos:

- [x] fr-FR (PR #8)
- [x] de-DE (2026-12-06, PR #9, fork da83ebb8: 137 versículos, Jr 47:2–7 e Jr 51 retraduzidos, numeração 1 Sm 20 / 1 Rs 22 / 2 Co 13)
- [x] it-IT (2026-12-06, 07650be8: 132 versículos, PR #10, Jr 47:2–7 e 51 retraduzidos, numeração igual ao en-GB)
- [x] ru-RU (2026-12-06, b0c210ac: 156 versículos, PR #11, Jr 47:2–7 e 51 retraduzidos, Sl 19/20/100/128 com número de capítulo certo)
- [x] ko-KR (2026-12-06, 0f598e30: 146 versículos; PR #12)
- [x] id-ID (2026-12-06, a4f0c71c: 140 versículos; PR #13)
- [x] nl-NL (2026-12-06, 6bf2bb44: 144 versículos; PR #14)
- [x] sv-SE (2026-12-06: 150 versículos; PR #15)
- [x] da-DK (2026-12-06: 152 versículos; PR #16)
- [x] nb-NO (2026-12-06: 165 versículos; PR #17)
- [x] fi-FI (2026-12-06: 138 versículos; PR #18)
- [x] is-IS (2026-12-06: 223 versículos; PR #19)
- [x] ar-EG (2026-12-06: 171 versículos + "إله" (um deus) → "الله" (Deus) em ~1.800 versículos, ex. Jo 1:1; PR #20)
- [x] fa-IR (2026-12-06: 153 versículos; PR #21)
- [x] he-IL (2026-12-06: 180 versículos, Nm 6 com o nome do Senhor de volta; PR #22)
- [x] ml-IN (2026-12-06: 328 versículos, ~120 com trechos em outras línguas; PR #23)
- [x] so-SO (2026-12-06: 326 versículos, "Eebbe Eebbe" → "Rabbiga Ilaaha ah"; PR #24)
- [x] sw-TZ (2026-12-06: 192 versículos, Sl 37:28 com sentido invertido; PR #25)
- [x] hi-IN (2026-12-06: 1.223 versículos; Levítico e Números refeitos, Êx 30 realinhado, "भगवान" trocado; PR #26)

Método usado no francês, que custou cerca de 270 mil tokens:

1. Rodar `tools/review/flag.py` para o idioma, em 4 trechos: livros 1–9, 10–19, 20–39 e 40–66.
2. Disparar 4 agentes, um por trecho. Cada agente corrige os versículos marcados comparando com o en-GB e o pt-BR já corrigidos. Para editar, usa `setverse.py`; para renumerar capítulos, `setchapter.py`.
3. O agente do trecho 20–39 deve **retraduzir Jeremias 47:2–7 e Jeremias 51 inteiro** a partir do en-GB. Esses trechos estavam errados no inglês de origem.
4. Corrigir 1 Cr 11:21, que tinha o sentido invertido no inglês de origem.
5. Ajustar a numeração para a do app: 1 Sm 20 com 43 versículos, 1 Rs 22 com 54 e 2 Co 13 com 13.
6. Conferir que cada JSON tem a sequência de versículos certa e que os cabeçalhos do `.md` batem com os do JSON. Depois, fazer o commit no fork.

## 3. Decisões pendentes

- [x] **1 Jo 5:7–8:** decidido em 2026-12-06: fica entre colchetes, como está. manter ou não o trecho "[no céu: o Pai, a Palavra e o Espírito Santo…]", conhecido como *Comma Johanneum*. Hoje ele está entre colchetes em en, pt, ja, zh e fr.
- [x] **1 Sm 20:30 em francês:** voltou à forma literal "la honte de la nudité de ta mère" (não era erro). Fork 3fe56b20.
- [x] **1 Sm 4:3 e 12:9:** decidido em 2026-12-06: fica como está (suavizado em alguns idiomas, literal em outros); paráfrase com o sentido certo não é erro.
- [x] **Trocar idioma:** vários idiomas baixados e botão "Trocar" nas Configurações, testado pelo Ariel em servidor local com dados de produção; no master como 3.5.0 (pelo ar) em 2026-12-06.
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

- [x] **Formulários de privacidade das lojas** preenchidos pelo Ariel em 2026-12-06 (Google Play e App Store). O `PrivacyInfo.xcprivacy` foi acertado para bater com a App Store. A política de privacidade do branch já foi atualizada.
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
- [x] **Servidor do nLabs: Brasil.** O Registro.br dá o IP 191.252.220.183 à Locaweb (BR), e a máquina é uma VM Xen no fuso de São Paulo. A política está certa.
- [x] **3.4.0 no `master`** em 2026-12-06 (a19d467, Vercel ok). Política nova no ar; nginx do admin.biblia sem log de acesso (sem IP). Antes: Isso publica na Vercel e manda a 3.4.0 pelo ar para os apps. Revisar antes pelo PR: https://github.com/ArielAleksandrus/bible-audio2/pull/new/analytics-avaliacao-relatos
- [ ] Depois de publicar, confirmar no painel que chegam aparelhos, eventos e o sinal de "usando agora".
- [x] Pedido de avaliação no iOS com a caixa do sistema (`@capacitor-community/in-app-review`, 37d2fc1). Só vale nos builds que têm o plugin.
- [x] **iOS 3.4.0** (build 1) enviado para revisão em 2026-12-06 pela API (`scripts/lojas.py apple publicar 3.4.0`), com publicação automática depois da aprovação.
- [x] **Android 3.4.0** (versionCode 14) liberado em produção pelo Ariel em 2026-12-06 (em revisão na Google).
