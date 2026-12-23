# Android Auto e CarPlay — Bíblia Narrada

Este documento descreve a integração nativa do **Bíblia Narrada** com **Android Auto** e **Apple CarPlay**, além da correção do bug do botão de pausa no Android Auto.

## 1. Visão geral

O catálogo exibido no carro é sincronizado automaticamente pelo serviço Angular `CarCatalogSyncService` (`src/app/services/car-catalog-sync.service.ts`) para o arquivo `car-catalog.json` no armazenamento privado do app (`Directory.Data` no Android e `Directory.LibraryNoCloud` no iOS).

- Reflete o idioma, a versão, o narrador, o formato de áudio (`.mp3`/`.m4a`) e o último capítulo ouvido (guardado em `localStorage`, para o **Continuar** não sumir ao reabrir o app) e os textos da tela do carro no idioma da Bíblia em uso (`src/app/data/car-labels.ts`).
- Se o app ainda não tiver gravado `car-catalog.json`, tanto Android Auto quanto CarPlay usam um catálogo embutido com todos os 66 livros (OTB em português).
- A reprodução resolve **primeiro arquivos baixados offline** em `audios/` e faz fallback para a CDN R2.

### Planos de leitura

- Primeira aba, nos dois. Os planos em andamento vêm antes (o usado por último em cima), depois os outros; tocar num dia toca o que falta nele e segue pelos 7 dias seguintes.
- O capítulo de plano ouvido até o fim no carro vira um arquivo em `car-heard/`, escrito pela parte nativa, porque o app pode estar fechado e sem internet (Android: `BibleCarCatalog.writeHeard`, gravado em `.tmp`, sincronizado no disco e renomeado; iOS: `CarPlayBibleCatalog.writeHeard`, escrita `.atomic`). O nome começa pela hora em ms, então o app lê na ordem em que foi ouvido.
- O app o marca no plano ao abrir, ao voltar para a tela e logo depois de cada capítulo de plano que termina com ele aberto (`CarCatalogSyncService.collectHeard` → `drainCarHeard` em `src/app/utils/car-heard-drain.ts` → `PlanProgressService.heardInCar`), começando o plano se preciso. Até lá o carro já mostra o capítulo como ouvido.
- Um arquivo só é apagado depois que o capítulo foi salvo no plano e o catálogo do carro foi regravado. Se não der para salvar agora (erro no armazenamento, planos não carregados), o arquivo fica para a próxima vez: nada ouvido no carro se perde. Ler o mesmo arquivo duas vezes não muda nada (capítulo ouvido continua ouvido). Pedido enquanto já está lendo, ele lê de novo logo em seguida.
- O plano salvo entra na fila de sincronização (`SyncService`): sem internet fica no aparelho e vai para a nuvem quando a conexão volta, juntando com o que outro aparelho tiver ouvido (o progresso mais avançado vence).

## 2. Android Auto

- `android/app/src/main/res/xml/automotive_app_desc.xml`: declara suporte a mídia (`<uses name="media" />`).
- `android/app/src/main/AndroidManifest.xml`: registra o `meta-data` `com.google.android.gms.car.application` e expõe `BibleCarMediaService` com os intent filters `androidx.media3.session.MediaLibraryService` e `android.media.browse.MediaBrowserService`.
- `BibleCarMediaService` + `BibleCarCatalog`: abas **Planos**, **Início** (Continuar, Baixados, Salmos), **Antigo Testamento** e **Novo Testamento** (o Android Auto mostra quatro no máximo), além de busca por voz/texto (ex.: *"Salmos 23"*, *"João 3"*). Ao tocar um capítulo, o livro inteiro é enfileirado a partir daquele capítulo para avanço automático.

### Um player só, no celular e no carro

`BibleCarMediaService` não toca nada por conta própria. O capítulo escolhido no carro entra na fila do plugin de playlist (`PlaylistManager`), a mesma que o app usa, com ids `car:{livro}:{capítulo}`; o `NativeAudioEngine` reconhece esses ids e mostra o livro no player do app. O player do plugin só existe enquanto o `MediaService` dele está de pé, então a sessão do carro é reapontada quando ele nasce e antes de ser liberado (`PlaylistManager.playerObserver`, acrescentado por `scripts/patch-playlist-plugin.mjs`). A notificação é só a do plugin.

Limite conhecido: com o app fechado, o que é ouvido no carro não atualiza o **Continuar**.

### Correção do bug do botão de pausa no Android Auto

- **Causa raiz**: o plugin `@dwbn/capacitor-plugin-playlist` (^8.4.3) usa `androidx.media3:media3-session:1.11.1`. Nessa versão do Media3, `MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)` concede apenas `DEFAULT_UNTRUSTED_PLAYER_COMMANDS` (somente leitura, **sem `COMMAND_PLAY_PAUSE`**) quando `controller.isTrusted()` é `false`. O `PlaylistMediaSessionCallback.onConnect` do plugin concedia comandos de reprodução apenas para `session.isMediaNotificationController(controller)` e delegava os demais controladores ao padrão. Assim, o Android Auto exibia o botão de pausa (a partir do estado publicado pela notificação), mas `MediaSessionLegacyStub.onPause()` descartava o comando silenciosamente.
- **Correção**:
  1. `scripts/patch-playlist-plugin.mjs` (executado automaticamente via `postinstall` no `npm ci`/`npm install`) ajusta `PlaylistMediaSessionCallback.kt` e `MediaService.kt` para conceder `COMMAND_PLAY_PAUSE` e os comandos de faixa também para `isAutoCompanionController`, `isAutomotiveController` e controladores legados (`LEGACY_CONTROLLER_VERSION`).
  2. `BibleCarMediaService` concede explicitamente `DEFAULT_SESSION_AND_LIBRARY_COMMANDS` e `DEFAULT_PLAYER_COMMANDS` (incluindo `COMMAND_PLAY_PAUSE`) para controladores de Android Auto, Automotive, notificação e legados.

## 3. Apple CarPlay

### O que já está pronto no código/projeto iOS

- `ios/App/App/Info.plist`: `UIApplicationSupportsMultipleScenes = true` e cena `CPTemplateApplicationSceneSessionRoleApplication` apontando para `CarPlaySceneDelegate`.
- `ios/App/App/AppDelegate.swift`: roteia `connectingSceneSession.role == .carTemplateApplication` para `CarPlaySceneDelegate`.
- `ios/App/App/CarPlaySceneDelegate.swift`: interface `CPTabBarTemplate` com abas **Planos**, **Início** (Continuar, Salmos, Baixados), **Antigo Testamento** e **Novo Testamento**, navegando até capítulos e abrindo `CPNowPlayingTemplate.shared`.
- `ios/App/App/CarPlayBibleCatalog.swift` e `CarPlayPlaybackManager.swift`: catálogo offline-first e reprodução via `AVPlayer` + `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`.
- `ios/App/App.xcodeproj/project.pbxproj`: novos arquivos Swift já incluídos no target `App`.

### Dois players no iPhone

No CarPlay o app pode abrir sem a WebView, então ele tem um player próprio. Os dois se avisam por `NotificationCenter` (`live.nlabs.bible.carPlayWillPlay` e `live.nlabs.bible.appWillPlay`; a metade do plugin vem do script de patch): quando um começa, o outro para e solta os botões do carro e da tela bloqueada.

### Permissão do CarPlay na Apple

- Pedido aprovado e **CarPlay Audio App** marcado no App ID `live.nlabs.bible` em 18/12/2026; `com.apple.developer.carplay-audio` ligado em `ios/App/App/App.entitlements`.
- Perfil de assinatura: **Biblia Narrada App Store CarPlay** (vence em 10/11/2027, com o certificado). O `ios-loja` baixa esse perfil da Apple pelo nome e falha se o IPA sair sem a permissão.
- Mudar as permissões do App ID invalida o perfil: recrie com o mesmo nome e o mesmo certificado.
- Falta testar num carro com CarPlay antes de enviar à App Store.
