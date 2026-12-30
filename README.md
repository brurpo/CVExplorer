# CV Explorer

Explorador de arquivos e gerenciador de projetos para produção audiovisual.
Windows, tema escuro, interface em português, atualização automática pelo GitHub.

Feito para o fluxo de pós-produção: abrir projeto, criar só as pastas necessárias,
achar mídia rápido, ver miniatura de tudo (inclusive PSD, AI, SVG, EXR, Blender, OBJ/FBX/GLB)
e — ao colar um vídeo — entregar já em formato de edição para o After Effects.

---

## Requisitos

| Item | Detalhe |
|---|---|
| Sistema | Windows 10/11 (x64) |
| WebView2 | Runtime **Evergreen** (já vem no Windows 11; no 10 instale o *Evergreen WebView2 Runtime*) |
| .NET | Nada a instalar para o app publicado — o build é **self-contained** |
| ffmpeg | Necessário apenas para converter vídeo. Veja [Vídeo](#vídeo) |

## Rodar a partir do código

**Duplo clique em `CVExplorer.cmd`** na raiz — ele baixa o SDK na primeira vez, compila e abre.
Se já existir uma janela aberta, ela é fechada antes (o `.exe` fica travado durante o build).

Pelo terminal, se preferir:

```powershell
.\scripts\setup.ps1              # baixa o SDK .NET 10 para .tools\dotnet e restaura pacotes
.\scripts\run.ps1                # compila e abre o app
.\scripts\run.ps1 -Pasta "T:\..."  # abre já numa pasta
.\scripts\run.ps1 -SemBuild      # usa o build atual, sem recompilar
```

## Gerar e publicar uma release

```powershell
# 1) empacota (portatil, com o ffmpeg que tem DXV3 alpha e NNEDI)
.\scripts\publish.ps1 -Versao 0.1.1 -IncluirFfmpeg

# 2) publica no GitHub usando o token do cofre do Windows
.\scripts\publish.ps1 -Versao 0.1.1 -IncluirFfmpeg -Publicar
```

Saída em `.\releases`: `CVExplorer-win-Portable.zip` (é o que se distribui — extrair e rodar,
sem instalador), `CVExplorer-<versao>-full.nupkg`, `releases.win.json` e `RELEASES` (feed que o
app lê para se atualizar).

`-IncluirFfmpeg` copia `.tools\ffmpeg-dxv\bin` para `publish\ffmpeg`; sem a flag o pacote sai
leve e o app procura o ffmpeg no PATH. Com `-Publicar` o script ainda:

- cria a tag `v<versao>` e a release publicada (pelo `vpk upload github`);
- escreve as notas de [.github/notas-release.md](.github/notas-release.md);
- anexa `ffmpeg-<sha>-fonte.tar.gz`, o snapshot do FFmpeg que gerou o binário distribuído
  (exigência da GPL — o commit usado fica em `-FfmpegRef`, igual ao `FFMPEG_REF` do workflow).

O app verifica essa release sozinho (`Velopack` + `GithubSource`) e mostra o botão **Atualizar**
quando há versão nova. **Verificar atualizações vem ligado por padrão**
(`VerificarAtualizacoes = true`); desligar é uma escolha em Configurações, não o contrário. Para
procurar na hora, o **último ícone da barra** — uma **seta para dentro de uma bandeja**, de propósito
diferente do ↻ de atualizar a pasta — faz a mesma verificação do menu (baixa, aplica e reinicia), e
pulsa enquanto procura.

Quando o `Update.exe` **não consegue aplicar** o pacote (o Windows recusa renomear a pasta de
instalação porque algum programa está com os arquivos abertos), o app não finge que atualizou: a
versão baixada fica marcada como pendente, um aviso aparece na abertura dizendo o motivo e a pasta
envolvida, e o botão **Atualizar** passa a aplicar o pacote que já está no disco. A execução também
roda fora da pasta de instalação (`Environment.CurrentDirectory` = pasta de dados): os processos
filhos (WebView2, ffmpeg) herdam o diretório corrente e, se ele fosse a pasta do app, travariam a
troca de arquivos do atualizador.

> O workflow [.github/workflows/release.yml](.github/workflows/release.yml) faz o mesmo numa
> máquina limpa, mas só roda por `workflow_dispatch` (Actions ▸ release ▸ Run workflow). Ele não
> tem gatilho por tag de propósito: a tag criada pelo `vpk upload` republicaria a release por
> cima, e o build do runner (que compila o ffmpeg do zero, com cache) não é o mesmo da máquina
> local.

### Criar o repositório e o primeiro push

```powershell
$env:GITHUB_TOKEN = "ghp_..."      # token com escopo "repo"
.\scripts\publicar-repo.ps1 -Nome CVExplorer -Visibilidade private
```

O script consulta a conta autenticada, cria o repositório se ainda não existir, aponta o `origin`,
faz o push e troca o `RepositorioUrl` padrão do `.csproj` para o repositório real (é de lá que o app
lê as atualizações). O token não é gravado: vai num credential store temporário que o script apaga.

Sem token, o caminho manual é o de sempre:

```powershell
git remote add origin https://github.com/SEU-USUARIO/CVExplorer.git
git push -u origin HEAD
```

---

## Funcionalidades
### Barra lateral

No estilo do Explorer, sem lista de projetos:

- **Favoritos**: pastas e arquivos que você fixa. Arraste itens da lista para cá (ou use o `+`) e
  remova pelo menu de contexto — ou pela **lixeira vermelha** que aparece na linha ao passar o
  mouse. Pasta abre na navegação; arquivo abre no app padrão. Ficam em `config.json` → `Favoritos`.
- **Este Computador**: unidades com **letra**, rótulo, espaço livre, **ícone** (disco empilhado em
  **amarelo** para local, globo em azul para rede) e o **tipo** (`Rede` para mapeadas/UNC, `Local`
  para fixas). Unidades de **rede** também mostram o **espaço livre** (`GetDiskFreeSpaceEx` responde
  em unidade mapeada como em disco local); só cai no rótulo `Rede` quando a unidade não responde.
  Pastas adicionadas em *Raízes* aparecem como pastas. Antes delas vêm as pastas do
  perfil com ícone e **cor próprios** (nenhuma amarela, que é das pastas, nem azul, que é seleção):
  **Pessoal** violeta, **Área de Trabalho** verde, **Documentos** terracota, **Downloads** turquesa,
  **Imagens** rosa e **Vídeos** oliva.
- Ícone de pasta em **amarelo**: com o acervo em tons de cinza, a pasta desaparecia no meio das
  miniaturas coloridas.

### Projetos
- **Marcador de raiz**: arquivo oculto `.cvproj` (JSON) na raiz do projeto. É o que define,
  sem ambiguidade, que a pasta é um projeto.
- **Detecção pela pasta atual**: projetos ficam em qualquer lugar, então a cada navegação o app
  sobe pelos pais procurando o `.cvproj`. O chip no topo mostra **em qual projeto você está**
  (ou "Sem projeto") e, ao clicar, abre os atalhos das pastas reais daquele projeto —
  `ELEMENTOS`, `PREVIEW` e `PROJETOS` → **AE, PSD, AI, BLENDER, MAYA**, `EDITORIA` → quadros.
- **Recent projects**: os últimos 12 projetos visitados ficam guardados e alimentam o chip do topo
  quando você abre uma pasta sem marcador por perto. A barra lateral **não** lista projetos: com
  milhares deles, uma lista ali vira ruído — quem responde "onde estou" é a detecção pela pasta atual.
- **Definir projeto na pasta atual**: pelo próprio chip, ou com o botão direito em qualquer pasta
  → **Definir essa pasta como projeto…** (também no vazio da grade, valendo para a pasta aberta),
  sem mover nem criar nada — só grava o marcador. Também funciona em pasta já existente com
  estrutura antiga.
- **Criar projeto**: cria a pasta, grava o marcador e monta **somente as pastas marcadas**
  na árvore do modelo. Nada é duplicado, nada é sobrescrito — rodar duas vezes não cria nada novo.
- **Auto-detecção opcional**: raízes configuradas são varridas em busca de `.cvproj` e de
  estruturas antigas reconhecíveis (`PACOTE_GRAFICO`, `CHAMADAS`, `ELEMENTOS`, `PROJETOS`…),
  marcadas como *sem marcador*. É complemento, não requisito.
- **Modelo editável**: a árvore padrão fica em `%LOCALAPPDATA%\CVExplorer\modelo-projeto.json` — é o
  único lugar onde a estrutura das pastas é definida (nada disso é fixo no código). Editar o arquivo
  vale na hora, sem reiniciar o app, e a mesma árvore pode ser editada em **Configurações → Estrutura
  do projeto** (adicionar, renomear, reordenar e remover pastas, ou restaurar o padrão). O token
  `{QUADRO}` é substituído pelos nomes informados (ex.: `CHAMADA 01`, `CHAMADA 02`).

### Explorador
- **Três visões** no botão da barra (o ícone é o da visão atual): **lista**, **miniaturas** e **combinada**. A combinada junta as texturas de cada material num único quadro com o shaderball e agrupa cada sequência de imagens numa telha só, com a faixa de quadros no nome. Todas virtualizadas (pastas com milhares de itens continuam fluidas).
- **Barra de título própria**: a moldura do Windows sai de cena e entra uma faixa fina (30 px) com o
  logo, o nome do app e minimizar/maximizar/fechar. Arrasta pela faixa, duplo clique maximiza.
- **Encaixe do Windows (Aero Snap)**: mesmo sem moldura nativa, a janela devolve `WS_THICKFRAME` nos
  `CreateParams` — é isso que habilita encaixar nas metades/quartos da tela pelas bordas. Maximizada
  respeita a barra de tarefas (`WM_GETMINMAXINFO` na área de trabalho do monitor).
- **Redimensionar pelas bordas**: o `WM_NCHITTEST` do formulário cobre 8 px lógicos e, como o WebView2
  fica por cima, a interface também detecta a faixa (10 px CSS nos lados e no fundo, 6 px no topo para
  não comer a área de arrastar da barra de título) e pede ao host (`app.janelaRedimensionar`) o loop
  nativo de redimensionamento, com o cursor certo em cada borda e canto.
- **Arraste de arquivos só solta onde é gesto explícito**: o fim de qualquer arraste é desarmado pelo
  evento `arraste.estado`, e soltar fora da lista (barra de título, lateral, barra de status) apenas
  cancela — nenhum clique posterior repete o move da última vez.
- **Seleção em azul-claro e hover com contorno**: item selecionado usa o acento (`rgba(90,169,230,.26)`
  + contorno interno), não cinza; o hover clareia o fundo e desenha o mesmo contorno, na grade e na lista.
- **Seleção por laço**: arraste no vazio para marcar vários itens de uma vez (com `Ctrl` soma à
  seleção atual). A caixa respeita a área visível e ignora o que está fora dela.
- **Barra de endereço editável**: clique duplo no caminho (ou `Ctrl+L`) para digitar, colar ou
  copiar um caminho; `Enter` vai para a pasta, `Esc` cancela. Clicar nas migalhas também navega.
- **Escolher arquivo e pasta é dentro do app**: o HDRI do shaderball (prévia do espaço e
  Configurações → Materiais), as pastas de projeto, as raízes de busca e os favoritos abrem um
  diálogo do próprio app (`ui/js/seletor.js`) em vez da janela do Windows: locais (unidades e
  favoritos) na lateral, migalhas clicáveis, a mesma lista do explorador (`fs.list` em lotes,
  pastas primeiro, ordenação natural), filtro por extensão com **Mostrar todos os arquivos**,
  setas e `Backspace` pelo teclado, duplo clique entra na pasta (ou confirma o arquivo), `Esc`
  cancela. O botão de visão alterna **lista ↔ miniaturas** (as mesmas imagens do explorador, pela
  mesma fila e cache de miniaturas) e a escolha fica guardada. Os diálogos **empilham** (`ui.modal`
  cria uma camada por diálogo): o seletor aberto de dentro das Configurações fecha só a si mesmo e
  o diálogo de baixo continua intacto.
- **Renomear no próprio item**: `F2`, *Renomear* no menu de contexto ou um clique simples já com o
  item selecionado e o ponteiro parado (atraso configurável) abrem o editor sobre o nome, com a
  extensão fora da seleção; `Enter` confirma, `Esc` cancela e clicar fora confirma, como no Explorer.
  Pasta nova (`Novo → Nova pasta`) já nasce com o cursor no nome.
- **Clique, toque e caneta**: o duplo clique é reconhecido pelos eventos de ponteiro, com intervalo e
  distância configuráveis — caneta e toque ganham tolerância extra (mais tempo e mais pixels), porque
  o `dblclick` do Chromium falhava com stylus. O arraste também só começa depois de um movimento maior
  para caneta/toque. Tudo ajustável em **Configurações → Clique, toque e caneta**.
- **Type-ahead**: comece a digitar e a seleção pula para o item que combina (com indicador na tela) — e a grade/lista **rola até ele**, mesmo com milhares de itens.
- **Colunas ordenáveis**: clique em *Nome*, *Tipo*, *Tamanho*, *Modificado* ou *Criado em* para
  ordenar; clique de novo inverte. A escolha é lembrada.
- **Colunas redimensionáveis**: as **cinco** colunas têm alça — arraste a divisória no cabeçalho
  (inclusive *Nome*, que é a mais larga). Duplo clique na alça volta ao padrão. O cabeçalho
  compensa a barra de rolagem (`--sbw`), então a divisória fica exatamente sobre a coluna dos itens.
- **Abas**: cada aba guarda pasta, histórico e seleção. `Ctrl+T` abre, `Ctrl+W` fecha,
  `Ctrl+Tab`/`Ctrl+Shift+Tab` andam entre elas; o **+** da barra abre outra. `Ctrl+clique` soma ou
  tira uma aba da seleção e `Shift+clique` seleciona o intervalo. Arrastar as abas dentro da barra
  **reordena na hora**, com a etiqueta do que está sendo levado colada no cursor. **Saindo da barra**
  (para a grade, para outra janela ou para fora do app) a janela nova nasce já ali, embaixo do
  cursor, e **continua acompanhando o mouse** enquanto o botão estiver apertado — o cursor mantém a
  mesma pega dentro da janela, como uma aba destacada do Chrome; soltar sobre a barra de outra janela
  junta as abas lá. Arrastar a **barra de
  título** de uma janela sobre a barra de abas de outra funde as duas (a janela arrastada some e as
  abas dela entram na outra). A interface de origem perde o ponteiro quando a janela nova é ativada
  (o navegador manda `pointercancel`); nesse ponto quem manda no arraste é o host, então o
  "cancelar" que chega atrasado é ignorado — antes ele encerrava o arraste e a janela congelava no
  lugar onde nasceu.
- **Pastas maiores**: clique com o botão direito numa pasta → **Pastas maiores…** abre uma janela
  com o tamanho de cada subpasta direta, do maior para o menor (barra, tamanho, % do total e
  contagem de arquivos). A varredura roda em paralelo no host; duplo clique numa linha abre aquela
  pasta numa janela nova.
- **Janelas múltiplas**: `Ctrl+N` (ou o ícone no topo) abre outra janela na pasta atual, com
  histórico e seleção independentes. Configuração, miniaturas e projetos são compartilhados.
- **Arrastar entre janelas**: arraste itens de uma janela e solte em outra — a janela de destino
  mostra *"Solte para mover aqui"* (ou *copiar*, com `Ctrl`) e a operação roda com progresso.
  Também move/copia para uma pasta solta dentro da mesma janela. Como cada WebView2 captura o
  mouse, quem acompanha o cursor é o host (`GetCursorPos`), não o navegador. Quem faz a operação é a
  **janela de destino**, pelo mesmo caminho do colar — então vídeo passa pelo diálogo de conversão e
  nome repetido passa pelo diálogo de conflito, sem nada ser sobrescrito. **A lista da janela de
  origem se atualiza sozinha quando a operação termina** (`dir.atualizarTudo`): atualizar na hora do
  soltar não adiantava, porque os arquivos ainda estavam lá (a janela alvo podia estar esperando uma
  resposta do diálogo).
- **Mover só dentro da mesma unidade**: arrastar **entre unidades é sempre cópia** (mesmo com
  `Shift`). Mover entre volumes é, por baixo, uma cópia seguida de apagar o original: se algo falhar
  no meio (disco cheio, rede caindo) o arquivo iria junto. A regra vale para os três caminhos de
  arraste (entre janelas do app, para uma pasta dentro da janela e vindo do Explorer) e mora em um
  lugar só (`Volumes.MesmaUnidade`), com testes. Caminho de rede compara servidor +
  compartilhamento; caminho sem raiz reconhecível nunca move.
- **Arrastar para fora do app**: levando os itens para **outra janela do app** o arraste continua
  interno; saindo de todas as janelas, o host entrega o arraste ao Windows com os **caminhos reais**
  (`CF_HDROP`) e você solta no Explorer, no After Effects, no Blender, em qualquer app — sem cópia
  temporária e com pastas, vários itens e atalhos intactos. O arraste do Chromium não serve para
  isso (ele copiaria o arquivo para a pasta temporária), então o host assume: toma a captura do
  mouse do WebView2 e chama o `DoDragDrop` com o mesmo caminho que o item tem no disco. Se o destino
  **mover** os arquivos, a lista se atualiza sozinha; soltar de volta na janela de origem é recusado
  (os arquivos já estão lá). Para o arraste sair do app, o cursor precisa ficar **fora das janelas
  por um instante** (~270 ms): sem isso, cruzar o vão entre duas janelas do app entregava o arraste
  ao Windows e o soltar se perdia. Arrastar item cujo cartão mostra miniatura (`<img>`) não dispara
  mais o arraste nativo de imagem do Chromium — era o que impedia vídeo e imagem de arrastar.
- Navegação por migalhas, histórico, teclado (`Enter`, `Backspace`, `F2`, `Delete`, setas, `Ctrl+A`).
- Copiar / recortar / colar, arrastar do Explorer, conflitos com decisão explícita
  (*substituir / manter ambos / pular / cancelar*, com "aplicar a todos").
- **Arrastar de fora para dentro** (Explorer, outro app): solte arquivos ou pastas na janela e eles
  entram na pasta aberta como se fossem colados — com o **diálogo de conflito** quando o nome já
  existe (nada é sobrescrito sem você escolher), progresso e o mesmo diálogo de conversão de vídeo.
  **Ctrl copia**; sem `Ctrl`, move na mesma unidade e **copia entre unidades** (regra igual à do
  arraste interno). O caminho real do arquivo não existe no JavaScript do
  navegador, então a página manda os `File` soltos anexados na mensagem
  (`postMessageWithAdditionalObjects`) e o host lê `CoreWebView2File.Path` — por isso o app usa o
  drop do próprio Chromium (`AllowExternalDrop = true`) em vez do arraste do Windows Forms, que
  nunca chegaria ao formulário (o alvo de drop fica na janela filha do WebView2, em outro processo).
  O cursor mostra sempre *"copiar"*: quem executa a operação é o app, e informar *move* ao programa
  de origem faria ele apagar os arquivos por conta própria. A janela que recebe o drop só é trazida
  para frente (`Activate`), **sem mexer no tamanho**: antes o app chamava `ShowWindow(SW_RESTORE)`,
  que devolvia ao tamanho normal uma janela maximizada — soltar um arquivo "redimensionava" a janela.
- Cópia progressiva com cancelamento; nomes nunca colidem (`arquivo (2).ext`). O card de progresso
  desaparece ao terminar — operação encerrada não pode ser "ressuscitada" por um evento atrasado do
  host (era o que deixava *"Movendo 1 item"* parado em 100%).
- Exclusão vai para a **Lixeira**.
- **Arquivos compactados abrem como pasta**: duplo clique num `.zip`, `.7z`, `.rar`, `.tar`, `.gz`,
  `.bz2`, `.xz` (e afins) lista o conteúdo como se fosse uma pasta, com migalhas, ordenação e
  colunas. Dá para **copiar de dentro** (o host extrai para um temporário e o resto do app segue
  trabalhando com arquivos de verdade) e clicar com o botão direito em **Extrair aqui** ou
  **Extrair em pasta…** (pergunta o nome e cria ao lado do arquivo). Dentro do compactado é
  somente leitura: criar, renomear, recortar e excluir ficam desligados, com aviso claro. O
  arquivo compactado usa ícone próprio (caixa amarela), não a miniatura do Windows.
- **Prévia rápida com a barra de espaço**: `Espaço` abre o item selecionado (ou o último, se houver
  vários) numa janela mínima, só com o nome e a mídia. Imagem, vídeo (sempre **em loop**) e **modelo
  3D** — no 3D, arrastar com o **esquerdo orbita**, com o **meio desloca** e com o **direito (ou a
  roda) dá zoom** — inclusive no panorama, onde o zoom mexe no campo de visão. A órbita não tem trava de elevação: dá para passar por cima dos polos e olhar o
  modelo de cabeça para baixo. A janela é reaproveitada: apertar espaço noutro item troca o conteúdo
  em vez de abrir outra janela.
- **PDF na mesma janela do espaço**: o `Espaço` num `.pdf` abre o documento com **pdf.js** —
  `◀ 3 / 12 ▶`, **zoom com o nível à mostra** (`− 135% +`), **Ajustar** (largura da janela) e
  **Original** (100%), e a **roda do mouse dá zoom** mantendo sob o ponteiro o mesmo ponto da
  página. O texto da página é **selecionável e copiável** (camada `TextLayer` do pdf.js por cima do
  desenho, com a variável `--scale-factor` que o pdf.js espera — sem ela a seleção pega a linha
  errada; `Ctrl+C` e **Copiar texto** no botão direito) e **duplo clique numa linha edita o texto no
  lugar**. A substituição mantém o desenho do documento: o fundo da própria linha cobre o texto
  antigo (cor amostrada do desenho) e o texto novo sai com a **mesma fonte, o mesmo corpo e a mesma
  cor** do original. Como os PDFs de escritório normalmente **não embutem o programa da fonte**
  (só o nome: `ArialMT`, `TimesNewRomanPSMT`…), o texto novo é desenhado num canvas com a fonte
  **instalada no sistema** que a página usa e entra no PDF como imagem em 6× — mesmas curvas, mesmo
  espaçamento, em vez de uma Helvetica parecida. Fonte que não existe nesta máquina cai na
  equivalente mais próxima (Arial, Times New Roman ou Courier New).
  Dá também para **Adicionar texto…** (clique define a posição) — útil em contrato
  escaneado/assinado — e os **campos de formulário** ficam editáveis na própria página. As
  operações de página ficam no menu
  **Páginas** (e no botão direito): **Girar**, mover a página para a esquerda/direita, **Excluir** e
  **Extrair** (gera `nome - página N.pdf` ao lado). **Salvar** grava por cima deixando
  `nome.pdf.bak`; **Descartar** volta ao arquivo original. Não é reescrita de texto (reflow): é
  conteúdo novo, páginas e valores de formulário.
- **Ambiente e tone mapping na prévia 3D**: presets de HDRI **gerados na hora** (Estúdio, Pôr do sol,
  Noite, Neve — nada é baixado), **Carregar HDRI…** para um `.hdr`/`.exr`/`.tx` do usuário e o botão
  **Ver como ambiente**, que abre a imagem atual como panorama lat-long (equiretangular) com a câmera
  dentro dele. O `.tx` do maketx guarda os mesmos valores HDR num TIFF (ou EXR) tiled: o app converte
  uma vez para `.hdr`/`.exr` num cache em `%LOCALAPPDATA%\CVExplorer\hdri`, então o sol do panorama
  continua acima de 1 e o **ACES** tem o que comprimir. A cena renderiza com **ACES** (HDR linear,
  sRGB na saída) e **exposição em EV de −12 a +12** em passos de 0,1, com
  leitura do valor e botão **0 EV** para voltar ao padrão. Na prévia 3D, três referências ficam fixas
  à direita do quadro para conferir reflexo, exposição e cor sem sair do enquadramento: a esfera
  **cromo** (espelho exato do cubemap), a esfera **cinza** (difusa, ~18% de refletância) e um
  **cartão ColorChecker de 24 quadros**, de frente para a câmera. Esferas e cartão não usam o PMREM do
  modelo: a luz vem de um mapa de irradiância convoluído por cosseno, então a resposta difusa bate
  com a de um path tracer — e o cartão mostra o albedo de cada quadro multiplicado por essa mesma
  luz. O corpo do cartão é uma placa de plástico quase preto com chanfro mitrado: as normais
  inclinadas do chanfro pegam o reflexo do ambiente com Fresnel (quase nada de frente, quase tudo
  raspando), que é o fio de luz que separa o cartão do fundo; os 24 quadros são tinta mate.
- **Pré-visualização lateral sempre no lugar**: o painel abre junto com o app e fica visível (com
  estado vazio) até você recolher — pelo **⟩** do painel ou pelo botão no topo. Nada de abrir/fechar
  sozinho: era isso que roubava largura da grade e fazia o duplo clique acertar outro arquivo
  (a linha se mexia embaixo do cursor). Mostra imagem em tamanho real (PSD, EXR, HDR, TX, TIFF, SVG…),
  player de vídeo (com o quadro centralizado na vertical) e metadados: tamanho, dimensões, duração,
  bitrate, **codec**, **entrelaçado (sim/não)**, **canal alpha (sim/não)**, modificado, criado em,
  tipo e caminho. A largura é arrastável (divisória à esquerda; duplo clique volta ao padrão) e o
  estado é lembrado.
- **Slider de miniaturas no rodapé**: controla o tamanho das telhas da grade ao vivo (96–340 px),
  e o valor fica salvo em `TamanhoGrade`.
- **Menu "Novo" nas pastas**: ao clicar com o botão direito numa pasta — ou na área vazia — o submenu
  **Novo ▸** lista as subpastas que o *modelo do projeto* prevê para aquele lugar: na raiz de um
  projeto (pasta com `.cvproj`) são as de primeiro nível (`PACOTE_GRAFICO`, `CHAMADAS`, `ABERTURA`,
  `EDITORIA`, `SAIDA`, `REFERENCIAS`); dentro de uma pasta do modelo são as filhas dela; e dentro de um
  **quadro** são as do token `{QUADRO}`. O que já existe aparece como *"já existe"* e desabilitado,
  então não há duplicata. Sempre há também *Pasta em branco…* e *Novo quadro…* — este último pede o
  nome e abre a árvore do quadro com **só PROJETOS, SAIDA e ELEMENTOS marcados** (o padrão); o resto
  (`REFERENCIAS`, subpastas de `PROJETOS`/`ELEMENTOS`…) só nasce se for marcado. Pode ser usado em
  qualquer pasta, não só dentro de `EDITORIA`.
- Escalas de Windows são respeitadas: o app é *per monitor v2*, então arraste de coluna, divisória
  e cursor usam as mesmas unidades (px de CSS) em 100%, 150% ou 200%.

### Busca
- Busca **paralela** (workers configuráveis) — pensada para latência de rede (SMB), não só disco local.
- Resultados chegam em lotes, com contagem de pastas varridas e cancelamento imediato ao digitar de novo.
- Sintaxe: `ext:psd,ai`, `tipo:video|imagem|audio|3d|documento|projeto`, `nome:"shot 01"`, `pasta:"chamadas"`.

### Miniaturas

Ícones de tipo usam o acervo do BRP_CHROMA (`ui/img/tipos/*.png`, 256px, tons neutros) e
acompanham o tamanho da telha — antes eram 34 px fixos e ficavam minúsculos em tela com escala
alta. O selo de formato (PDF, AI, XML…) também escala junto e **continua visível depois que a
miniatura chega** (antes era apagado junto com o ícone).

**Ícone do Windows para os tipos sem arte própria**: `.txt`, `.doc`, `.csv`, `.exe`, `.bat`,
`.jsx` e companhia mostram o **ícone do próprio Windows**, extraído pelo `IShellItemImageFactory`
em **PNG de 256 px com transparência** — o maior tamanho que o Shell guarda, e o mesmo desenho
que o Explorer mostra. `.exe`, `.lnk`, `.ico`, `.msi` e `.dll` guardam **o ícone de dentro do
arquivo** (é assim que o `CvExplorer.exe` aparece com o logo do app, e não com o ícone genérico
de executável). Os desenhos próprios do app continuam mandando onde existem: pastas, compactados,
PDF, imagem, vetor, vídeo, áudio, modelo 3D e projeto.

O cache é separado: por **extensão** (mil `.txt` dividem um PNG) e por **caminho + data** quando
o ícone vem do arquivo — então recompilar um `.exe` troca o ícone sozinho. Os PNGs ficam em
`%LOCALAPPDATA%\CVExplorer\miniaturas\icone-*.png`, servidos pelo mesmo host virtual das
miniaturas, e a conversão mantém o canal alfa (o `Image.FromHbitmap` do GDI+ jogaria a
transparência fora e o ícone sairia com fundo preto).

Dentro de um compactado o caminho não existe no disco e o Shell só devolve o ícone do *tipo*
(era o caso do `.exe` aparecendo com o ícone genérico de aplicativo): a entrada é extraída uma
vez para o temporário, o ícone é lido do arquivo real e o temporário é apagado na hora — com
limite de 128 MB para não pagar esse custo à toa. Como reforço, quando o handler do Shell devolve
um ícone genérico o app lê o **grupo de ícones do próprio PE** (`PrivateExtractIcons`, 256 → 64 →
48 → 32).

| Formato | Como é gerada |
|---|---|
| JPG, PNG, WEBP, GIF, BMP, TIFF, TGA, DDS, HEIC, JXL | Shell do Windows → Magick.NET. O **DDS** (DXT1/3/5 e afins) não abre no Chromium: quem desenha miniatura, inspetor e prévia é o Magick, então o host converte; na visão combinada ele também entra como mapa de material (sufixo manda, como nos outros formatos) |
| **PSD / PSB** | handler do Photoshop (Shell) → Magick.NET (composição achatada) |
| **KTX2 / PKM** | textura comprimida, desenhada **na interface** (o host não tem decoder e o Magick não abre esses contêineres). O `.ktx2` passa pelo `KTX2Loader` do three.js com o **transcoder Basis** (`ui/vendor/three/.../libs/basis`): Base ETC1S/UASTC e os formatos crus suportados; no WebView2 o transcode sai em BC1/BC3/BC7 e a textura é desenhada num quad para virar imagem — sem formato comprimido disponível, o transcoder cai para RGBA32 e a leitura é direta da memória. O `.pkm` (ETC1, ETC2 RGB/RGBA/RGBA1 e EAC R/RG — `ui/js/etc2.js`) é decodificado bloco a bloco: o WebView2 no desktop não expõe as extensões ETC. Miniatura, inspetor, prévia do espaço e "ver como ambiente" usam os mesmos decoders, e o `.pkm`/`.ktx2` também abre na **visão em miniaturas do seletor** do app |
| **AI / PDF** | **pdf.js desenha a primeira página** (o `.ai` é um PDF por dentro). Os bytes vêm pelo bridge (`pdf.dados`), não pela URL de loopback — aquela é outra origem e o `fetch` do pdf.js é barrado. Sem página desenhável (protegido, corrompido), fica o **ícone de PDF** |
| **SVG** | Magick.NET |
| **EXR / HDR / TX** | HDR é luz linear: o ffmpeg reduz o arquivo durante a leitura (um panorama 16k não cabe inteiro na memória) e o Magick.NET realça a exposição e converte para sRGB. O `.tx` do maketx não tem coder próprio — o formato sai do cabeçalho (TIFF ou EXR). No **TIFF float tiled** (deflate + preditor de ponto flutuante) o Magick do app não serve: ele é Q8 e achataria tudo em [0,1] antes do realce, então esses arquivos são lidos por um decodificador próprio (`TiffFloatReader`: tiles, preditor 2/3, float32/half) que preserva os valores e alimenta tanto a miniatura quanto o visualizador de ambiente. A miniatura reduz em luz linear e expõe pela **mediana da luminância** (como uma câmera fotometrando a cena) — normalizar pelo pico escureceria tudo e, por canal, trocaria a cor do céu. O EXR tiled com mips, que o Magick recusa, é aberto pelo ffmpeg |
| **.blend** | **miniatura embutida no próprio arquivo** (bloco `TEST`), lida antes do Shell — instantânea, sem abrir o Blender. Funciona com arquivo comprimido (zstd, que é o padrão ao salvar) e com o cabeçalho novo do Blender 5 (`BLENDER17-01v0502`), por isso a leitura é por **varredura validada** do bloco, não por posição fixa |
| **OBJ, FBX, GLB, GLTF, STL, USDZ, DAE** | **render próprio em 3D** (three.js em Web Worker + WebGL), câmera em 3/4 |
| **PLY** | malha pelo `PLYLoader`; se o arquivo for de **Gaussian Splats** (`f_dc_`, `opacity`, `scale_`), o app desenha os splats com shader próprio (cor pelos coeficientes de SH, opacidade com queda gaussiana e tamanho projetado: `escala × focal / profundidade`, com o quad cobrindo 5σ do splat). A nuvem é **reordenada por profundidade a cada mudança de câmera** (counting sort, ~2 ms para 500 mil splats): sem isso o alpha blending desenha splat de trás por cima dos da frente |
| **USD (.usd/.usda/.usdc) e Alembic (.abc)** | não têm loader no navegador: o app chama o **Blender instalado** uma vez (`-b --factory-startup`), converte para GLB num cache em `%LOCALAPPDATA%\CVExplorer\modelos` e serve o GLB. Sem Blender, fica o ícone do tipo |
| MP4, MOV, MXF, AVI, MKV… | frame extraído com ffmpeg → Shell |
| USD, USDA, USDC, ABC, MA, MB, 3DS, DAE… | ícone do tipo (sem loader no app) |

Cache em disco (`%LOCALAPPDATA%\CVExplorer\miniaturas`), chaveado por **caminho + tamanho + data
+ tamanho pedido + versão do pipeline** — quando o pipeline muda, o cache antigo é invalidado
sozinho em vez de servir miniatura velha. A versão é **global ou por formato**: mexer só no desenho
dos splats sobe a revisão do `.ply` e deixa o resto do cache em paz (subir a versão global obrigaria
a regerar toda a grade de modelos, que fica mostrando o ícone de 3D enquanto a fila roda).

### Materiais (visão combinada)

O botão de visualização da barra agora cicla **lista → miniaturas → combinada**, e o desenho do
botão muda junto. Na visão **combinada**, as texturas de cada material da pasta viram **uma telha
só**: um shaderball PBR (o `ui/assets/shaderball.glb`) com albedo, rugosidade, metal, normal,
oclusão, emissão, opacidade e deslocamento aplicados, iluminado pelo HDRI das opções.

**Quem é quem: o sufixo manda.** O nome do arquivo é lido de trás para frente: o sufixo conhecido
mais ao fim define o papel (`albedo`, `roughness`, `normal`, `emission`, `ao`, `height`, `opacity`…)
e o que sobra é a chave do material — `parede_albedo.png` e `parede_roughness.png` pertencem a
`parede`. O parser ignora resolução e convenção no fim (`_4k`, `_nor_gl_4k`), quebra camelCase
(`BrickWallBaseColor` → `brick_wall`), aceita os apelidos de cada estúdio (`basecolor`, `diff`,
`colour`, `metalness`, `gloss`, `emmit`/`emission`, `disp`, `occ`…) e **arquivos com vários mapas
em canais**: `_orm`/`_arm` = R ao, G roughness, B metallic; `_rma`/`_mra` na ordem deles; e nomes
como `rock_ao_rough_metal` recebem R, G, B na ordem do nome.

Quando dois arquivos disputam o mesmo slot, a prioridade decide: **albedo vence diffuse**,
**roughness vence gloss** (gloss sozinho entra invertido), **roughness dedicado vence o G do
ARM/ORM**, e o **canal alfa do albedo/diffuse vale como opacidade** (abaixo de uma máscara
dedicada). Arquivos que não terminam em papel nenhum ficam como itens comuns da grade.

**Canal dos mapas cinzentos.** Os slots de um valor só — roughness, metallic, AO, opacidade,
deslocamento — são lidos no **canal R**. Mapas cinzentos têm R=G=B, mas EXR/TX de um canal só
(comum nas bibliotecas, tipo `*_rough_4k.exr`) deixam G e B zerados: amostrar o G ali dava
rugosidade 0 e a peça virava espelho. Quem manda no canal é o host: um arquivo empacotado
(`_arm`, `_orm`, `_rma` ou nomes com vários papéis) entrega `r`/`g`/`b`/`a` por slot, e o
resto é `l`, que o shader resolve como R.

A troca de canal acontece no `onBeforeCompile` — e aí tem uma pegadinha do three: nesse ponto
o shader ainda está com os `#include <...>` crus, o texto dos chunks (onde ficam as amostras)
só existe depois que o WebGLProgram resolve os includes. O material expande os includes com o
mesmo regex do three antes de aplicar as trocas; sem isso nenhuma troca casava e todo material
cinzento continuava lendo o G (por isso o bug sobrevivia à correção do canal).

**Normal DX x GL.** `*_nor_dx_*` tem o verde invertido em relação ao OpenGL, que é o que o
three desenha: quando a pasta traz as duas convenções, a `_gl_` ganha; quando só existe a
`_dx_`, o slot marca `inverterY` e o `normalScale` entra com Y negativo.

**.tx do maketx.** O `.tx` aparece em duas naturezas: TIFF com floats (lidos pelo leitor próprio,
com o preditor de ponto flutuante) e **EXR ladrilhado com a cadeia de mips** (o container desta
pasta do Chaos). O segundo o Magick recusa (`Unsupported number of levels`), então vai direto
para o ffmpeg, que lê o nível maior, e o PNG resultante é reempacotado em WebP — o arquivo de
cache é WebP de verdade, como os outros mapas. Além disso, o `.tx` que o maketx grava com cor
**já vem linearizado** (ele converte a sRGB na escrita): quando um `.tx` alimenta um slot de cor
(albedo/emissivo), a textura entra no three como linear — marcá-la como sRGB aplicaria o gama
duas vezes e o mapa sairia escuro. Com isso o mesmo material com os `.jpg`/`.exr` de origem ou
com os `.tx` fica praticamente idêntico (medido: diferença média 2,8/255 no shaderball).

**Cache na pasta do material.** A miniatura do shaderball é gravada ao lado das texturas como
`<material>.cvmat.webp` + `<material>.cvmat.json` (ocultos); quando a pasta não tem escrita, cai
para `%LOCALAPPDATA%\CVExplorer\miniaturas`. Os dois são cache do app, não conteúdo: ficam
**fora das listagens e da busca** mesmo com "mostrar ocultos" ligado. A chave inclui tamanho e
data de **todas** as texturas do conjunto, o HDRI e a exposição: mudou qualquer um, a miniatura é
refeita sozinha; voltar à pasta com tudo igual mostra a do cache na hora.

**Rápido por construção.** O GLB e o HDRI são carregados uma vez por Web Worker (dois workers,
cada um com seu renderizador); o HDRI vira um PMREM uma única vez (o "prebake": todos os níveis
de rugosidade no cubemap) e os shaderballs seguintes só trocam texturas — medido ~18 ms por
miniatura depois do primeiro desenho. EXR, TIFF, HDR, TX e PSD, que o Chromium não abre, são
convertidos pelo host **sob demanda** (listar a pasta e detectar um material não converte nada:
só a miniatura que vai ser desenhada, ou a prévia aberta, pede o mapa) para WebP em cache
(`map-*.webp`), com leitura própria dos floats do `.tx` e sem tone map (são dados de mapa, não
foto). As conversões correm em paralelo (2 a 4 de cada vez, com deduplicação por arquivo) e a
fila já começa a pré-converter os mapas mais próximos do topo da pasta; as texturas são baixadas
em paralelo e, acima de 1024 px, reduzidas no `createImageBitmap` (a GPU não recebe um 4K que
nunca vai aparecer inteiro). A faixa de cores do GLB (material `COLOR_STRIP`) recebe o
ColorChecker em faixas verticais — os UVs da malha já distribuem as 24 cores.

**Primeira miniatura: onde foi o tempo.** Com a pasta parada e o cache vazio, um material com
dois EXR 4k levava ~4,7 s para aparecer. As três mudanças que mais pesaram:

1. **Reduzir com `Scale` (caixa) em vez de `Thumbnail`** na conversão do host: um normal EXR 4k
   caía de ~1050 ms de redução para ~360 ms, e um EXR cinzento de ~575 ms para ~180 ms
   (a leitura do EXR — DWAA, 3 canais, 4k — continua sendo o custo dominante, ~1 s).
2. **Worker aquecido durante a conversão**: ao entrar na visão combinada, o worker já abre a
   cena (GLB 7 MB + PMREM do HDRI, ~0,3 s) enquanto o host converte os mapas, em vez de esperar
   a conversão terminar para começar.
3. **Texturas em paralelo** (~320 ms para os seis mapas de um material 4k, incluindo um PNG de
   29 MB e um normal EXR já convertido).

O `Scale` vale para os mapas do shaderball (1024 px, são dados); miniaturas de arquivo continuam
com o `Thumbnail` de sempre. `VersaoTextura` 3 refaz o cache dos mapas convertidos.

**Câmera da miniatura.** O ângulo é fixo (42° de azimute, 16° de elevação, em
`ANGULO_MINIATURA` no `material3d.js`), o mesmo desenho da telha combinada e do inspetor. No
shaderball navegável os planos da câmera passam a acompanhar o modelo (`near` = 2% do raio,
`far` = 40×): com o `near` minúsculo de antes o buffer de profundidade perdia precisão e as
superfícies coladas do GLB brigavam (o z-fighting que aparecia na prévia).

**Deslocamento.** O papel `displacement`/`height` entra pelo vertex shader do three, com a
escala proporcional ao raio da malha (8% do raio por padrão) — o GLB tem raio ~10,5 em
unidades próprias, então um valor absoluto de 0,035 não mexia em nada visível. O relevo é só
**positivo**: preto no mapa = nada deslocado, branco = o raio para fora na medida da força
(o viés ficava em -escala/2 e afundava metade do mapa). Se o mapa de deslocamento estiver
empacotado noutro canal (o mesmo arquivo do ARM, por exemplo), o `x` do shader é trocado pelo
canal certo, como nos demais mapas. A força tem um **slider "Relevo"** (0–20% do raio, 0
desliga) ao lado do "Repetir", no inspetor e na prévia do espaço; é preferência do app
(`cvexplorer:deslocamentoTextura`) e só aparece quando o material tem mapa de deslocamento.

**Opções**: em **Configurações → Materiais** dá para escolher o **HDRI** (padrão `studio.exr`
embutido) e a **exposição em EV** do shaderball; trocar qualquer uma refaz as miniaturas.

**Espaço abre o shaderball navegável.** Pressionar espaço numa textura de material (ou duplo
clique na telha combinada) abre a prévia 3D com o shaderball já montado, com a mesma órbita dos
modelos (esquerdo orbita, meio desloca, direito/roda dá zoom) e o controle de exposição da barra
partindo do valor configurado. Nessa janela o botão **Ver imagem** troca entre o
shaderball e a textura crua.

**Barra de controles da prévia do espaço.** São duas linhas, em vez de tudo dividindo o mesmo
espaço: na de cima ficam o **nome** do arquivo, a dica de órbita e as ações que agem sobre o
arquivo (**Ver imagem**, **Redefinir** — ↺ com rótulo, no canto direito). Na de baixo, em grupos
com rótulo e divisória, ficam os ajustes: **AMBIENTE** (lista + `Carregar HDRI…`), **EXPOSIÇÃO**
(slider + valor + botão `0 EV` da própria exposição) e, no material, **Repetir** e **Relevo**.
O **Redefinir** deixou de ficar colado no `0 EV` (parecia outro botão de exposição) e passou a
limpar tudo de uma vez.

**Ambiente do shaderball.** A lista de ambiente vale também para o material: `HDRI do material`
(o mesmo `studio.exr` que desenha as miniaturas), os presets gerados na hora (**Estúdio**,
**Pôr do sol**, **Noite**, **Neve / nublado**) ou um **HDRI carregado** pelo usuário
(`.hdr/.exr/.tx`, pelo `Carregar HDRI…`). O arquivo escolhido fica em
`cvexplorer:previa3d` (`ambienteMaterial`, `hdriMaterial`) e vale para as próximas prévias de
material; o `Sem ambiente` não aparece no shaderball (o material vive só do ambiente e ficaria
preto). O **Redefinir** volta para `HDRI do material` e esquece o arquivo carregado.

**Tile no inspetor.** Selecionar uma textura que pertence a um material acrescenta o botão
**Tile** no topo do painel da direita (e as linhas `Material` e `Mapas` na ficha): ele desenha o
shaderball ali mesmo, no tamanho do painel, sem abrir a prévia. Selecionar a telha inteira da
visão combinada já abre o painel no tile, com o botão para voltar à imagem. O botão da barra
também mudou: a visão combinada ganhou um ícone próprio (esfera com pé), distinto da grade.

**Sequências de imagens na visão combinada.** Os quadros de uma sequência (render, EXR de
composição, DPX…) viram **uma telha só**, como se fossem um arquivo: o nome mostra a faixa
(`shot_0001-0010.exr`), a miniatura é a do primeiro quadro e selecionar a telha seleciona todos
os quadros — copiar, apagar e **Converter sequência** agem sobre eles. A ficha do inspetor ganha
a linha `Quadros` com a faixa e a contagem. Os arquivos que já são mapa de material ficam de fora
do agrupamento (o host manda as sequências junto de `mat.pasta`, em `ImageSequence.Listar`).

**"Redefinir" nos dois lugares.** O botão ↺ do inspetor lateral e o **Redefinir** da barra da
prévia do espaço fazem a mesma coisa: repetição em 1×, relevo em 8 %, exposição em 0 EV, ambiente
padrão, um HDRI carregado à mão sai de cena e o HDRI/exposição do shaderball guardados no host
(`MatHdri` e `MatExposicao`) voltam ao padrão; no inspetor a largura do painel também volta
(320 px). Os valores moram num lugar só (`ajustesPrevia.js`), então os dois botões limpam as
mesmas preferências.

**Inspetor lateral maximizado (opcional).** O painel da direita abre **lateral**, como sempre; o
botão ⤢ (ou duplo clique na prévia, ou Esc) alterna para maximizado — o painel cobre a janela
abaixo da barra de título — e a escolha fica guardada (`cvexplorer:inspetorMaximizado`). Maximizado
o shaderball é desenhado em 1024 px em vez de 512, e sem seleção o painel não cobre a pasta.

**A prévia do espaço abre maximizada.** A janela da barra de espaço nasce com o `WindowState`
maximizado (o tamanho de 900×640 continua sendo o de restaurar); o ⤡ da barra de título devolve
a janela ao tamanho pedido. O ícone de maximizar da barra própria já nasce no estado certo
(`janelaMaximizada` em `app.info`).

**Slider "Repetir" (tiling).** Com o tile na tela — no inspetor e na prévia do espaço — aparece
o slider **Repetir** (1× a 16×), que multiplica o UV de todos os mapas do material (albedo,
normal, rugosidade, AO, deslocamento…): serve para ver um detalhe pequeno repetido na peça sem
sair do shaderball. É uma preferência do app (`cvexplorer:repeticaoTextura`), então o mesmo valor
vale para os dois lugares e fica guardado; o valor 1× é o mapa exatamente como está no arquivo.
As texturas originais são compartilhadas pelo cache, então o primeiro ajuste clona os mapas do
material antes de mexer no `repeat` — as miniaturas da pasta não são afetadas.

### Como as miniaturas são paralelas

Tudo que decodifica roda fora da thread da interface, em três filas independentes:

| Etapa | Onde roda | Paralelismo |
|---|---|---|
| Decoders do host (Shell, Magick, .blend, ffmpeg) | pool de tarefas com `SemaphoreSlim` | `núcleos / 4`, entre **4 e 12** (era 6 no seu 32-núcleos; agora 8) |
| `.glb/.obj/.stl/.usdz` | **Web Workers** com OffscreenCanvas | 2–3 workers (`hardwareConcurrency - 2`) || `.ai/.pdf` | pdf.js | 3 por vez |
| `.fbx` | thread da interface (FBXLoader usa `document` para texturas) | 1 por vez |
| `.dae` | thread da interface (ColladaLoader é carregado sob demanda, com o TGALoader junto) | 1 por vez |

Medido no app com um **GLB de 225 MB**: miniatura pronta em **1,57 s**, com o pior intervalo
entre quadros da interface em **19 ms** — ou seja, a janela não congela enquanto o modelo é
lido. Quatro modelos diferentes (FBX, OBJ, GLB) renderizados ao mesmo tempo: **640 ms** no total.

Requisições repetidas do mesmo arquivo são deduplicadas por chave (uma geração só, mesmo com a
grade pedindo duas vezes), e o arquivo 3D é servido ao renderizador por HTTP em loopback, sem
copiar bytes para a memória do app.

Bibliotecas embarcadas para desenhar miniaturas: **three.js** (MIT, ~1 MB em `ui/vendor/three`),
**pdf.js** (Apache-2.0, ~1,6 MB em `ui/vendor/pdfjs`) e o **transcoder Basis Universal** que o
`KTX2Loader` carrega (`basis_transcoder.js` + `.wasm`, Apache-2.0, ~580 KB). Todas ficam no
repositório — nada de CDN, então miniatura de 3D/PDF/KTX2 funciona offline.

---

## Vídeo

Regra central: **colar vídeo não copia o original.** O arquivo é transcodificado direto na pasta
de destino e é esse `.mov` que entra no projeto. O original permanece intacto onde estava.

Na hora de colar aparece uma confirmação — **Converter** ou **Colar original** — com formato de
destino e tamanho estimado. "Colar original" copia o arquivo como está (sem perda, sem economia).
A caixa *Não perguntar de novo* grava a escolha daquele momento em `config.json`
(`PerguntarAntesDeConverter`); a opção pode ser reativada em **Configurações**. Arquivos que já
estão em codec de edição (ProRes, DNxHR, CineForm…) não geram pergunta: são sempre copiados.

### Player embutido (prévia de vídeo)

**Primeiro caminho: tocar o original.** Quando o Chromium do WebView2 decodifica o codec — H.264
(8 bits), AV1, VP8/VP9 em `.mp4`, `.m4v`, `.mov` ou `.webm`, com áudio AAC/MP3/Opus/Vorbis/FLAC —
o `<video>` recebe o **arquivo original** por HTTP em `127.0.0.1`, com suporte a `Range`. Quem
decodifica é o próprio navegador: **nenhum processo de ffmpeg** é aberto, o arquivo começa na hora e
o seek é **instantâneo**, inclusive com o vídeo pausado (a barra pula e continua pausado).

**Segundo caminho: ffmpeg em fluxo.** MXF, ProRes, DNxHR, DXV, R3D e afins não existem no Chromium,
então o ffmpeg decodifica e entrega um fluxo H.264 fragmentado pelo mesmo servidor loopback (com
token aleatório na URL):

- **Nada é gravado em disco** e nada é esperado: o ffmpeg começa a decodificar e o player toca em
  ~1 segundo, mesmo em arquivo de 300 MB.
- **O fluxo é all-intra** (`-g 1 -bf 0`): todo quadro é keyframe. Isso custa bitrate — que aqui é
  loopback — e compra o que importa: dentro do trecho já baixado o `<video>` pula para qualquer
  instante sem esperar GOP, e um fluxo reaberto mostra o primeiro quadro na hora.
- **Scrub em tempo real**: arrastar a barra atualiza a imagem a cada movimento. No arquivo que o
  navegador toca, é seek nativo; no fluxo do ffmpeg, o ponto já baixado é seek nativo no `<video>`
  (o fluxo é all-intra) e, fora do trecho baixado, aparece um **quadro extraído na hora** por cima
  do vídeo — um pedido por vez, sempre o mais recente. O fluxo só é reiniciado quando você solta a
  barra, então nada de reabrir ffmpeg a cada movimento.
- Soltar a barra reinicia o fluxo no ponto escolhido (`-ss` antes de `-i`, busca por keyframe) e o
  fluxo novo entra no mesmo `<video>`, sem dar play sozinho. A barra de tempo usa a duração real do
  `ffprobe`.
- **Controles próprios** (play/pause, linha do tempo, tempo, abrir no player externo) porque um
  fluxo contínuo não tem duração de arquivo. A **prévia rápida** (barra de espaço) usa esses mesmos
  controles quando o vídeo vem em fluxo: com o controle nativo, a duração é desconhecida, o
  navegador desenha a barra como *transmissão ao vivo* e o cabeçote fica pulando de um lado para o
  outro. Nos arquivos que o navegador decodifica sozinho, os controles nativos continuam (duração
  exata e seek nativo).
- **Loop que não quebra o fluxo**: no fluxo o `<video>` não usa `loop` — a URL é de uso único e
  relê-la daria erro de rede e vídeo parado. Ao terminar, o app pede um fluxo novo do zero. No
  arquivo original o loop é o do próprio navegador.
- **Tropeço no fluxo não derruba a prévia**: se o `<video>` der erro (acontece ao pular para o
  extremo do fim de um fluxo já encerrado), o app reabre no ponto pedido — até duas vezes — antes de
  mostrar a falha.
- **Som**: a prévia lateral tem botão de mudo (o estado fica guardado entre vídeos) e, nos dois
  players — lateral e prévia rápida —, um **seletor de saída de áudio** com as caixas instaladas no
  computador (`setSinkId`). Na prévia rápida o seletor fica na linha do nome do arquivo, nunca por
  cima da imagem. A escolha vale para os vídeos seguintes; para o Chromium listar as saídas, o
  WebView2 recebe permissão de microfone para a própria interface — o microfone nunca é aberto, a
  permissão só destrava a lista de dispositivos.
- O processo do ffmpeg morre ao trocar de arquivo, ao fechar a prévia e ao fechar a janela — e o
  app **espera** o processo sair antes de seguir, para o arquivo não ficar travado.

O servidor de mídia abre o arquivo com `FileShare.ReadWrite | Delete`: mover ou apagar um vídeo que
está na prévia funciona (o app também encerra a prévia e as miniaturas em geração antes de mexer no
arquivo).

Encoder do fluxo: o primeiro H.264 disponível (`libx264` → `h264_nvenc` → `h264_qsv` →
`h264_amf` → `h264_mf` → `libopenh264`), cada um com o **seu** preset — passar `-preset speed` para
NVENC, por exemplo, faz o encoder recusar abrir o fluxo, e aí o app tenta o próximo. Antes de
desistir, ele ainda repete a lista com ajustes conservadores: uma opção que o ffmpeg do usuário não
aceite (aconteceu com `-rate_control cbr_lowdelay`, que só existe em algumas versões do `h264_mf`)
degradaria o scrub, não o player inteiro.

### Por que o arquivo cresce (e como evitar)

ProRes é **intra-frame**: cada quadro é comprimido sozinho. MXF/H.264 de câmera são **long-GOP**:
um quadro "cheio" a cada ~12 e os outros guardados como diferenças. É por isso que o mesmo material
ocupa muito mais em ProRes — e é exatamente esse custo que dá *scrub* instantâneo no After Effects.

Medição real (MXF XDCAM HD422, 1080p29.97, 45 s, 50 Mbps — 322,9 MB):

| Destino | Tamanho | vs MXF | vs ProRes HQ | Encode |
|---|---|---|---|---|
| ProRes 422 HQ (220 Mbps) | 1.206 MB | 3,7× | 100% | 25 s |
| **ProRes 422 LT (102 Mbps)** | **591 MB** | 1,8× | **49%** | 29 s |
| DNxHR LB (~45 Mbps) | 292 MB | **0,90×** | 24% | 12 s |
| ProRes 422 Proxy (38 Mbps) | 282 MB | 0,87× | 23% | 21 s |

Conclusão prática: para origem de ~50 Mbps em 8 bits, **ProRes 422 HQ é desperdício** — ele gasta
4,4× mais bits para guardar exatamente a mesma informação. O app não usa mais HQ como padrão.

### Escolha automática (a partir da origem)

O alvo é o menor perfil intra-frame que ainda entregue **~2× o bitrate de vídeo da origem**
(margem prática de transparência):

| Origem | Perfil escolhido |
|---|---|
| 8 bits, ≤ ~22 Mbps | DNxHR LB |
| 8 bits, ~22–50 Mbps (o caso do MXF) | **ProRes 422 LT** |
| 8 bits, ~50–73 Mbps | ProRes 422 |
| 8 bits, > ~73 Mbps | ProRes 422 HQ |
| 10 bits, HDR, alpha ou 4:4:4/RGB | ProRes 422 HQ / ProRes 4444 |
| Sem espaço em disco | cai para o menor perfil que cabe |

O diálogo de conversão mostra o tamanho estimado de **cada** perfil e a porcentagem em relação ao
arquivo atual, então a decisão de espaço é consciente. Perfis disponíveis: `Automático`,
`ProRes 422 Proxy/LT/422/HQ/4444` e `DNxHR LB/SQ/HQX`.

### Conversão manual (menu de contexto)

Clique com o botão direito em um vídeo → **Converter para ▸** e escolha o formato exato. Cada preset
define codec, container e áudio:

| Grupo | Preset | Codec | Container | Áudio |
|---|---|---|---|---|
| MOV | ProRes 422 | `prores_ks -profile:v 2` | `.mov` | PCM 24 bits |
| MOV | ProRes 4444 (alpha) | `prores_ks -profile:v 4 -alpha_bits 16` | `.mov` | PCM 24 bits |
| MOV | DNxHR SQ | `dnxhd -profile:v dnxhr_sq` | `.mov` | PCM 24 bits |
| MOV | DNxHR HQ | `dnxhd -profile:v dnxhr_hq` | `.mov` | PCM 24 bits |
| MOV | DXV3 | `dxv -format dxt1` | `.mov` | PCM 16 bits |
| MOV | DXV3 (alpha) | `dxv -format dxt5` | `.mov` | PCM 16 bits |
| MOV | HAP Alpha | `hap -format hap_alpha` | `.mov` | PCM 16 bits |
| MXF | DNxHR SQ / HQ | `dnxhd` | `.mxf` (OP1a) | PCM 24 bits |
| MXF | XDCAM HD422 50 Mbps | `mpeg2video` CBR 50 Mbps, 4:2:2 | `.mxf` (OP1a) | PCM 24 bits |
| MP4 | H.264 — automático | encoder H.264 disponível, bitrate acompanha a origem | `.mp4` | AAC 320 kbps |
| MP4 | H.264 — 50 Mbps | mesmo encoder, **CBR 50 Mbps** (`-minrate/-maxrate/-bufsize`) | `.mp4` | AAC 320 kbps |
| MP4 | H.264 leve (WhatsApp) | **CBR 4 Mbps**, largura máxima 1920 px, `+faststart` | `.mp4` | AAC 128 kbps |

O preset *leve* existe para tirar o arquivo do estúdio: 4 Mbps com 1920 px de teto cabe nos limites
de anexo do WhatsApp sem virar sopa de blocos, mantém 30/60 fps e o áudio em 128 kbps. `-vf
scale='min(1920\,iw)':-2` só reduz o que passa de 1920 de largura (altura sempre par) — nada de
upscale.

Com **vários vídeos selecionados** o mesmo preset vale para todos: o menu mostra *Converter N
arquivos…* e a conversão roda em sequência com um card só (o original de cada um é preservado).

Detalhes que valem registro: `.mxf` recebe `-f mxf` e **não** recebe `-movflags`; XDCAM usa
`-b:v/-minrate/-maxrate 50M` com `-bufsize 17825792 -g 12 -bf 2` (é o que emissora espera, e o
bitrate é fixo — não acompanha resolução); H.264 resolve o encoder em tempo de execução
(`libx264` → `h264_nvenc` → `h264_qsv` → `h264_amf` → `h264_mf` → `libopenh264`). Preset escolhido à
mão nunca é trocado por falta de espaço — a escolha é do usuário; só o automático se ajusta. Se a
origem tem alpha e o preset não guarda (H.264, DNxHR, XDCAM, DXV3), o diálogo avisa que a
transparência será descartada e indica HAP Alpha ou ProRes 4444.

### Alpha em codec de playback (DXV3 e HAP)

DXV3 guarda alpha em texturas **DXT5**; DXT1 não. O encoder `dxv` do FFmpeg oficial só
implementa DXT1 — está assim no código-fonte (`dxvenc.c` tem `DXV_FMT_DXT1` como única opção) —,
mas o **decoder já entende DXT5** (na verdade DXT4: o alpha é armazenado pré-multiplicado).

Por isso o projeto traz um patch de ~80 linhas em
[`vendor/ffmpeg/0001-dxvenc-dxt5-alpha.patch`](./vendor/ffmpeg/0001-dxvenc-dxt5-alpha.patch) e um
script que compila o ffmpeg com ele:

```powershell
.\scripts\build-ffmpeg-dxv.ps1          # instala o toolchain em .tools\msys64 e compila
```

Ele instala MSYS2 **portátil** dentro de `.tools\msys64` (nada no sistema), baixa o FFmpeg,
aplica o patch, e deixa `ffmpeg.exe`/`ffprobe.exe` em `.tools\ffmpeg-dxv\bin`. Aponte
**Configurações → caminho do ffmpeg** para essa pasta. O resto do app não muda: o preset
"DXV3 (alpha)" se habilita sozinho, porque a capacidade é consultada em tempo de execução
(`ffmpeg -h encoder=dxv`, com cache, exposta em `app.info.ffmpeg.dxvAlpha`).

O que o patch faz: registra a opção `dxt5`, usa o compressor de blocos `dxt5_block` que o FFmpeg
já tem (é o mesmo do encoder DDS) com `tex_ratio = 16`, escreve um compressor de textura que
espelha o esquema do DXT1 em unidades de 4 dwords (alpha usa repetição/literal, cor usa
back-reference), e **pré-multiplica** o quadro antes de comprimir — exatamente o que o decoder
desfaz ao ler. Sem o patch o preset aparece desabilitado, com o motivo no tooltip.

Verificação feita com fonte ProRes 4444 com alpha (opaco à esquerda, 60/40% à direita):
saída `dxv`/tag `DXD3`, `pix_fmt rgba`, alpha **exato** em toda a amostragem (erro médio 0,00 e
máximo 0/255), RGB médio 2,7/255 de diferença (quantização DXT). Dimensão ímpar (1918×1078, fora
do múltiplo de 16 que o formato exige) também passa: alpha com erro máximo de 1/255.

Se algum dia o FFmpeg implementar DXT5 upstream, o build oficial passa a servir e o patch pode ser
jogado fora — a detecção em tempo de execução faz o preset funcionar nos dois casos. Vale mandar o
patch upstream: o decoder já suporta, então é uma lacuna clara.

### HAP Alpha (alternativa que não exige build)

`-c:v hap -format hap_alpha` (texturas DXT5) é playback em tempo real e o Resolume toca HAP
nativamente. Verificado ponta a ponta com a mesma fonte: saída `hap`/tag `Hap5`, `pix_fmt rgba`,
canal alpha com os mesmos níveis da origem.

### Sequência de imagens

Botão direito em qualquer quadro de uma sequência (PNG, JPG, TIF, EXR, DPX, TGA, BMP, HDR) →
**Converter sequência (N quadros)…**. O app reconhece os irmãos por *prefixo + numeração + extensão*
(mínimo de 3 quadros) e mostra quantos são, a faixa e o total em disco. Na visão **combinada** a
sequência inteira já aparece como uma telha só (com a faixa no nome) e o mesmo comando sai do
botão direito nela.

- **Furos na numeração não truncam o vídeo.** A entrada é uma lista do demuxer
  `concat` (`file '…'` + `duration 1/fps`), não o padrão `%04d` do image2 — que para no primeiro
  quadro faltante. Um still removido no meio simplesmente não entra.
- **O fps é escolha do usuário** (23.976 / 24 / 25 / 29.97 / 30 / 50 / 59.94 / 60): quadros soltos
  não carregam essa informação.
- Sem áudio (`-an`), e as tags de cor do primeiro quadro são ignoradas (PNG é RGB/"gbr", que o
  encoder recusa como `-colorspace`).
- Mesma tabela de presets do vídeo, e as imagens originais ficam intactas.

O app também preserva resolução, fps, **timecode**, tags de cor (primárias/transferência/matriz)
e áudio em PCM 24 bits/48 kHz; VFR (celular/tela) passa sem duplicar quadros. Avisa — sem fingir
que resolve — quando há **HDR10 estático** ou **Dolby Vision**: esses metadados não existem em ProRes.

### Desentrelaçamento automático

Origem entrelaçada (`field_order` tt/bb/tb/bt no `ffprobe`) é **desentrelaçada na conversão**, sem
pergunta: quadro entrelaçado em ProRes vira dois campos serrilhados no AE a cada movimento. O
diálogo avisa qual foi a origem e a cadeia de filtros vai junto com o resto (`-vf` único, combinado
com o ajuste de dimensão ímpar).

O filtro é escolhido por capacidade, em ordem de qualidade: `nnedi` → `bwdif` → `yadif`
(`deint=interlaced` só age em quadro marcado; `mode=send_frame` mantém o fps, então 25i vira 25p).

Sobre o **NNEDI**: o filtro do FFmpeg é **GPL** (`nnedi_filter_deps="gpl"`) e exige o arquivo
`nnedi3_weights.bin` (~13 MB, licença GPL). Por isso ele não existe em build LGPL nenhum — e é
justamente o build de `scripts\build-ffmpeg-dxv.ps1` que resolve: ele configura `--enable-gpl`,
baixa os pesos para `nnedi3_weights.bin` **ao lado do ffmpeg.exe** e o host roda o ffmpeg com o
diretório de trabalho nessa pasta, então o nome padrão do arquivo resolve sem escapar caminho em
`-vf`. Com um ffmpeg sem nnedi, o app cai para **bwdif** (motion-adaptive), que é o melhor nativo.

> Para economizar mais que o próprio MXF mantendo intra-frame, use **DNxHR LB** no diálogo
> (ficou em 292 MB, abaixo dos 323 MB do MXF). É 8 bits, então não adicione headroom de cor.

### ProRes ou DNxHR no After Effects (Windows)?

Pergunta justa, e o senso comum de que "DNx é mais rápido no Windows" **não se sustenta em dado**.
O que existe, medido e verificado:

**1. Os dois decodificam nativamente.** Verificado nos binários desta máquina: o AE 2026 traz
`ProResOpt.dll` (decoder ProRes da própria Adobe) e `DNxSDK-vs2019.dll` (SDK oficial da Avid 3.0).
Não existe mais dependência de QuickTime 7 no Windows para nenhum dos dois.

**2. A velocidade de decode acompanha o bitrate, não o codec.** Medição local, mesmo MXF, só decode
(`-f null`), 1.350 quadros 1080p:

| Arquivo | Tamanho | Decode | × tempo real |
|---|---|---|---|
| MXF origem (MPEG-2 long-GOP, 50 Mbps) | 322,9 MB | 1,8 s | 5,8× |
| **DNxHR LB** (~43 Mbps) | 242,6 MB | 0,45 s | **99×** |
| **ProRes 422 LT** (~102 Mbps) | 541,4 MB | 0,74 s | 61× |
| ProRes 422 HQ (~220 Mbps) | 1.156,3 MB | 1,21 s | 37× |
| DNxHR HQX (~208 Mbps) | 1.181,3 MB | 1,16 s | 39× |

Leitura: **DNxHR HQX e ProRes 422 HQ empatam** (mesma faixa de bitrate), **LB é o mais rápido dos
quatro** e **ProRes LT fica no meio**. Codec não muda a ordem — o que manda é quantos bytes por
segundo precisam ser lidos e as mesmas tabelas de decodificação.

**3. A especificação oficial confirma esse empate.**

| Faixa | DNxHR | ProRes |
|---|---|---|
| Menor | LB ≈ 43 Mbps (29,97p) | 422 Proxy 45 Mbps |
| Média | SQ ≈ 138 Mbps | 422 147 Mbps |
| Alta | HQ ≈ 208 Mbps · **HQX ≈ 208 Mbps (12 bits)** | 422 HQ 220 Mbps |
| 4:4:4 | 444 ≈ 417 Mbps | 4444 330 Mbps |

Fontes: [Avid — DNx naming scheme and data rates](https://kb.avid.com/pkb/articles/en_US/Knowledge/Avid-DNx-naming-scheme-and-data-rates)
e [Apple ProRes White Paper](https://www.apple.com/final-cut-pro/docs/Apple_ProRes.pdf).

**4. Não existe benchmark de scrub dentro do After Effects** — nem da Adobe, nem da Puget (o
Puget Bench for AE fixa a saída em ProRes 422 e varia hardware, não codec). O dado público mais
próximo é do Premiere em 4K ([Puget](https://www.pugetsystems.com/labs/articles/premiere-pro-cc-2017-mac-pro-vs-pc-performance-904/)):
DNxHR HQ e ProRes 422 HQ tocam em resolução cheia; só ProRes 4444 cai para 1/2 — coerente com o
bitrate 1,5× maior dele.

**5. Onde DNxHR leva desvantagem real:** a Adobe **não lista DNxHR** na
[página oficial de formatos do AE](https://helpx.adobe.com/after-effects/desktop/get-started/supported-file-formats/supported-file-formats.html)
(lista "Apple ProRes codec — Import and Export" explicitamente). Funciona — o SDK da Avid está lá —
mas ProRes é o único caminho *documentado*. Em compensação, os bugs ativos hoje (2021→2025) são de
**ProRes 4444 com alpha** na exportação do AE/AME.

**Conclusão adotada pelo app:** o padrão automático continua **ProRes**, porque bitrate igual =
desempenho igual no AE e ProRes é o formato documentado (melhor para round-trip e entrega). Para
tamanho, os perfis que realmente economizam são **DNxHR LB** e **ProRes 422 Proxy**; **HQ/4444 não
têm ganho nenhum sobre fonte 8-bit** — só custam 4× o disco. Trocar para DNxHR é uma escolha de
tamanho, não de velocidade.

### ffmpeg

O app **não** embute o ffmpeg no próprio executável. Ele procura, nesta ordem:

1. o caminho definido em **Configurações**;
2. a pasta `ffmpeg\` ao lado do `CvExplorer.exe` (é onde o pacote portátil publica coloca o ffmpeg);
3. o `PATH` do Windows.

Use um build **LGPL** (ex.: [BtbN `lgpl`](https://github.com/BtbN/FFmpeg-Builds)). Os encoders
`prores_ks`, `dnxhd` e `cfhd` são nativos do FFmpeg, então **não é preciso build GPL**. O ffmpeg
roda como processo separado — seu binário não é incorporado ao app.

Única exceção: **DXV com alpha** não existe em nenhum build oficial (o encoder `dxv` do FFmpeg só
implementa DXT1). Para isso existe `scripts\build-ffmpeg-dxv.ps1`, que compila um ffmpeg com o
patch de [`vendor/ffmpeg`](./vendor/ffmpeg) — ver [Alpha em codec de playback](#alpha-em-codec-de-playback-dxv3-e-hap).
Sem ele o app continua funcionando e o preset apenas fica indisponível.

Esse build é **GPL v2+** (o filtro `nnedi` de desentrelaçamento é GPL e entra junto), e é por isso que
ele fica em `.tools\ffmpeg-dxv\` e não dentro do app: o ffmpeg continua sendo um processo separado,
que o CV Explorer apenas executa. As releases publicadas com `-IncluirFfmpeg` levam esse build em
`ffmpeg\`, junto do snapshot de fonte do mesmo commit do FFmpeg (exigência da GPL).

---

## Onde ficam os dados

Tudo em `%LOCALAPPDATA%\CVExplorer`:

| Caminho | Conteúdo |
|---|---|
| `config.json` | preferências (raízes, perfil de vídeo, miniaturas, clique/caneta, janela) |
| `modelo-projeto.json` | árvore de pastas padrão (editável) |
| `miniaturas\` | cache de miniaturas (WebP) |
| `conversoes.jsonl` | histórico do que foi convertido, quando e com qual perfil |
| `logs\app.log` | log de erros |
| `webview2\` | dados do WebView2 |

O app **não grava nada** ao lado do executável (que pode estar em `Program Files`).

---

## Estrutura do código

```
src/CVExplorer.Host/        host C# (.NET 10, WinForms + WebView2)
  App/                      caminhos, configuração
  Features/Projects/        marcador .cvproj, modelo de pastas, detecção
  Features/FileSystem/      listagem em lotes, cópia/movimentação, conflitos
  Features/Search/          parser da busca + varredura paralela
  Features/Thumbnails/      cadeia de miniaturas, leitor de .blend
  Features/Media/           ffprobe, escolha de perfil, comando ffmpeg, transcodificação,
                            sequência de imagens, seleção de encoder H.264
  Ipc/                      ponte tipada host ↔ interface
  Native/                   interop: shell, espaço em disco, caminhos longos
  Commands.cs               contrato de comandos expostos à interface
ui/                         interface: HTML + CSS + ES modules (sem build)
  i18n/pt-BR.json           todos os textos
tests/CVExplorer.Tests/     testes de domínio + integração com ffmpeg real
```

A interface é **JS puro com módulos ES** e `// @ts-check` — sem Node, sem bundler.
O GitHub Action compila apenas o C#.

## Testes

```powershell
.\scripts\setup.ps1
.\.tools\dotnet\dotnet.exe test tests\CVExplorer.Tests\CVExplorer.Tests.csproj
```

Cobrem: idempotência do modelo de pastas (nada duplicado), marcador de projeto, detecção,
nomes duplicados, parser da busca, escolha de perfil/estimativa de tamanho, linha de comando
do ffmpeg (todos os presets e a entrada em sequência), detecção de sequência de imagens,
leitura do `.blend`, e duas garantias que valem por tudo:

- **toda chave de texto usada no JS existe em `pt-BR.json`**;
- **todo comando chamado pela interface existe no host**.

Com `CVX_FFMPEG` apontando para um `ffmpeg.exe`, rodam também testes de integração reais que
verificam que colar vídeo produz **apenas** um `.mov` ProRes no destino.

## Limitações conhecidas

- **USD/USDA/USDC, ABC, MA/MB, 3DS, DAE**: sem loader no app; caem no ícone do tipo.
  `.usdz` é renderizado, mas só quando o pacote é `usda` — `.usdz` com crate binário (usdc)
  é recusado pelo three.js.
- **FBX de animação sem malha** (ex.: clipes do Mixamo) não tem o que enquadrar: fica o ícone.
- **Blender sem "Save Preview Images"**: o `.blend` não tem miniatura embutida e cai no ícone
  do Blender. Renderizar abrindo o Blender seria dezenas de segundos por arquivo.
- **Dolby Vision** e metadados estáticos HDR10 não sobrevivem à conversão para ProRes (limite do formato/ffmpeg).
- ProRes 4444 no ffmpeg aceita entrada de até 10 bits.
- O instalador e os binários **não são assinados**; o SmartScreen pode avisar na primeira execução.
