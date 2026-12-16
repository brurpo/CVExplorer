import { call, on } from './bridge.js';
import { t } from './i18n.js';
import * as fmt from './format.js';
import * as ui from './ui.js';
import * as thumbs from './thumbnails.js';
import * as preview from './preview.js';
import * as dialogs from './dialogs.js';
import * as lateral from './projects.js';
import * as projetoAtual from './projetoAtual.js';
import { icone, temIconeProprio } from './icons.js';
import * as icones from './icones.js';
import * as materiais from './materiais.js';
import { state, itensAtuais, selecionados, limparSelecao } from './state.js';

const area = document.getElementById('area-itens');
const vazio = document.getElementById('vazio');
const migalhas = document.getElementById('migalhas');
const buscaInput = document.getElementById('busca');
const btnVoltar = document.getElementById('btn-voltar');
const btnAvancar = document.getElementById('btn-avancar');
const btnLimparBusca = document.getElementById('busca-limpar');
const areaEndereco = document.getElementById('endereco-area');
const entradaEndereco = document.getElementById('endereco');
const pillDigitacao = document.getElementById('digitacao');
const cabecalhoEl = document.getElementById('cabecalho-lista');

const ORDENADOR = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const PAD = 12;
const GAP = 10;

let espacoVirtual = null;
let opDirAtual = null;
let agendado = false;
let temporizadorBusca = null;
let bufferDigitacao = '';
let horaDigitacao = 0;
let temporizadorDigitacao = null;

/** Renomeação inline em curso (edição dentro do próprio item). */
let renomeacao = null;

/** Clique simples que pode virar renomeação se o ponteiro ficar parado. */
let timerRenomearAtrasado = null;
let pontoRenomearAtrasado = null;

/** Último toque/clique, para reconhecer duplo clique sem depender do `dblclick`. */
let ultimoToque = null;
let toqueAtivo = null;
let suprimirCliqueAte = 0;
let suprimirDuploCliqueAte = 0;

export function iniciarExplorer() {
  espacoVirtual = document.createElement('div');
  espacoVirtual.style.cssText = 'position:absolute;left:0;top:0;width:1px;pointer-events:none;';
  area.appendChild(espacoVirtual);

  area.addEventListener('click', aoClicar);
  area.addEventListener('dblclick', aoDuploClique);
  area.addEventListener('contextmenu', aoMenuContexto);
  area.addEventListener('scroll', () => {
    cancelarRenomearAtrasado();
    // Rolar tira o editor da vista: confirma como clicar fora.
    if (renomeacao) renomeacao.input.blur();
    desenhar();
  }, { passive: true });
  document.addEventListener('keydown', aoTeclar);
  iniciarCliquesDeItem();
  iniciarSliderGrade();
  window.addEventListener('resize', () => {
    cancelarRenomearAtrasado();
    medirBarraRolagem();
    desenhar();
    if (state.caminho) atualizarMigalhas(state.caminho);
  });

  // A barra de rolagem aparece/desaparece conforme a lista: mantem o cabecalho alinhado.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => medirBarraRolagem()).observe(area);
  }

  // Abrir/fechar/arrastar a previa muda a largura disponivel: refaz o layout.
  document.addEventListener('layout', () => {
    medirBarraRolagem();
    desenhar();
  });

  btnVoltar.addEventListener('click', voltar);
  btnAvancar.addEventListener('click', avancar);
  document.getElementById('btn-subir').addEventListener('click', subir);
  document.getElementById('btn-atualizar').addEventListener('click', () => recarregar());
  document.getElementById('btn-visualizacao').addEventListener('click', alternarVisao);

  buscaInput.addEventListener('input', aoDigitarBusca);
  btnLimparBusca.addEventListener('click', () => {
    buscaInput.value = '';
    sairDaBusca();
  });

  carregarPreferencias();
  aplicarColunas();
  medirBarraRolagem();
  iniciarEndereco();

  on('dir.batch', (dados) => {
    if (dados.opId !== opDirAtual) return;
    state.itens.push(...dados.itens);
    desenhar();
  });

  on('dir.done', (dados) => {
    if (dados.opId !== opDirAtual) return;
    state.carregando = false;
    ordenarListas();
    desenhar();
  });

  on('search.batch', (dados) => {
    if (dados.opId !== state.busca.opId) return;
    state.busca.resultados.push(...dados.itens);
    desenhar();
  });

  on('search.progress', (dados) => {
    if (dados.opId !== state.busca.opId) return;
    state.busca.pastas = dados.pastas;
    atualizarStatus();
  });

  on('search.done', (dados) => {
    if (dados.opId !== state.busca.opId) return;
    state.busca.carregando = false;
    desenhar();
  });

  on('os.drop', async (dados) => {
    if (!dados?.caminhos?.length) return;

    // Solto do Explorer em cima dos Favoritos: vira favorito, não cola arquivo.
    if (Number.isFinite(dados.x) && Number.isFinite(dados.y)) {
      const escala = window.devicePixelRatio || 1;
      if (lateral.alvoFavoritos(dados.x / escala, dados.y / escala)) {
        lateral.destacarFavoritos(false);
        await lateral.adicionarFavoritos(dados.caminhos);
        return;
      }
    }

    lateral.destacarFavoritos(false);
    if (!state.caminho) return;

    // Mesmo comportamento do Explorer: arrastar dentro da mesma unidade move (Ctrl copia,
    // Shift move); vindo de outra unidade, copia.
    await colarCaminhos(dados.caminhos, dados.mover === true);
  });

  // Outra janela comecou um arraste: se o cursor estiver sobre esta, mostra o alvo.
  on('arraste.estado', (dados) => mostrarAlvoArraste(dados));
  on('arraste.erro', (dados) => {
    // Um arraste que falhou também deixa o ponteiro sem voltar: desarma o estado aqui para o
    // próximo clique não repetir a operação.
    arrasteAtivo = false;
    encerrarArraste?.();

    if (dados?.mensagem) ui.toast(dados.mensagem, 'erro', 7000);
  });
  on('dir.refresh', (dados) => {
    if (!dados?.caminho) return;
    const mesmo = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
    if (state.caminho && mesmo(dados.caminho, state.caminho)) recarregar();
  });

  iniciarArrasteExterno();
  ligarArrasteDeFora();
  iniciarLacoSelecao();

  on('op.progress', (dados) => {
    const card = ui.progresso({
      id: dados.OperacaoId,
      titulo: dados.Tipo === 'mover' ? t('progresso.movendo', { n: dados.ItensTotal }) : t('progresso.copiando', { n: dados.ItensTotal }),
    });
    card.aoCancelar = () => call('fs.cancelar', { opId: dados.OperacaoId }).catch(() => {});
    const pct = dados.BytesTotal > 0
      ? (dados.BytesConcluidos / dados.BytesTotal) * 100
      : (dados.ItensConcluidos / Math.max(1, dados.ItensTotal)) * 100;
    card.atualizar(pct, dados.ItemAtual || t('progresso.itens', { feitos: dados.ItensConcluidos, total: dados.ItensTotal }));
  });

  on('op.conflict', async (info) => {
    const decisao = await dialogs.conflito(info);
    const aplicarTodos = decisao.aplicarTodos ?? false;
    const chave = { substituir: 'substituir', manterAmbos: 'manterAmbos', pular: 'pular' }[decisao.escolha] ?? 'cancelar';
    await call('fs.conflict', { id: info.Id, decisao: chave, aplicarTodos }).catch(() => {});
  });
}

// ---------- arraste (dentro, entre janelas e para fora do app) ----------

/**
 * Arraste vindo de fora (Explorer ou outro app). O Chromium entrega os eventos HTML5, mas
 * esconde o caminho do arquivo do JavaScript: quem sabe o caminho e o host, que recebe os
 * arquivos anexados na mensagem (`postMessageWithAdditionalObjects` -> CoreWebView2File).
 * O host decide copiar ou mover (Ctrl copia, Shift move, mesma unidade move) e devolve o
 * `os.drop` de sempre, entao o resto da interface nao muda.
 */
function ligarArrasteDeFora() {
  const temArquivos = (evento) => [...(evento.dataTransfer?.types ?? [])].includes('Files');

  document.addEventListener('dragover', (evento) => {
    // Todo arraste sobre a janela é interceptado: sem o preventDefault o Chromium
    // navegaria para o arquivo/link solto em vez de soltar.
    evento.preventDefault();

    if (!temArquivos(evento)) {
      evento.dataTransfer.dropEffect = 'none';
      return;
    }

    // Sempre "copiar": quem executa a operação é o host (copiar ou mover, conforme a
    // unidade), e informar "mover" aqui faria o app de origem apagar os arquivos por
    // conta própria — a origem só pode sair quando somos nós que movemos.
    evento.dataTransfer.dropEffect = 'copy';

    lateral.destacarFavoritos(lateral.alvoFavoritos(evento.clientX, evento.clientY));
  });

  document.addEventListener('dragleave', (evento) => {
    if (evento.clientX <= 0 && evento.clientY <= 0) lateral.destacarFavoritos(false);
  });

  document.addEventListener('drop', (evento) => {
    evento.preventDefault();

    if (!temArquivos(evento)) return;

    lateral.destacarFavoritos(false);

    const arquivos = [...(evento.dataTransfer?.files ?? [])];
    if (arquivos.length === 0) return;

    const escala = window.devicePixelRatio || 1;
    const mensagem = {
      id: Date.now(),
      cmd: 'os.arquivos',
      args: {
        // O host compara o ponto com a lista em pixels fisicos (como o resto do app).
        x: Math.round(evento.clientX * escala),
        y: Math.round(evento.clientY * escala),
        ctrl: evento.ctrlKey,
      },
    };

    try {
      window.chrome?.webview?.postMessageWithAdditionalObjects?.(JSON.stringify(mensagem), arquivos);
    } catch {
      ui.toast(t('erro.geral', { mensagem: 'arraste nao suportado' }), 'erro');
    }
  });
}

/**
 * Um arraste comeca em cada botao esquerdo apertado sobre um item, mas o "soltar" so
 * decide o que fazer depois do movimento. Quando o host avisa que o arraste virou um
 * arraste do Windows (cursor saiu do app), o ponteiro nao volta mais: este sinalizador
 * impede que o proximo clique solto no app dispare um move/copia fantasma.
 */
let arrasteAtivo = false;

/** Encerra o arraste em curso (tira os listeners). O host chama quando o arraste sai do app. */
let encerrarArraste = null;

/**
 * Arrastar entre janelas nao pode ser HTML5 drag-and-drop: cada WebView2 e um
 * navegador separado e captura o mouse no mousedown, entao o "soltar" nunca chega
 * na outra janela. O host acompanha o cursor de verdade e entrega os arquivos na
 * pasta atual da janela alvo; aqui so avisamos o inicio/fim do arraste.
 * Saindo de todas as janelas do app, o host troca por um arraste do Windows
 * (CF_HDROP com os caminhos reais), que e o que faz soltar no Explorer funcionar.
 */
function iniciarArrasteExterno() {
  // Arrastar item é do app (quem entrega o arquivo é o host). O Chromium, sozinho,
  // começaria um arraste nativo da miniatura (<img>) e cancelaria o ponteiro — era por
  // isso que vídeo e imagem não arrastavam.
  area.addEventListener('dragstart', (evento) => {
    if (evento.target.closest?.('[data-caminho]')) evento.preventDefault();
  });

  area.addEventListener('pointerdown', (evento) => {
    if (evento.button !== 0) return;

    const alvo = evento.target.closest('[data-caminho]');
    if (!alvo || evento.target.closest('button, input, .alca')) return;

    const inicio = { x: evento.clientX, y: evento.clientY };
    const limite = limiarArrasto(evento.pointerType);
    let caminhos = [];
    let copiar = false;

    const mover = (e) => {
      if (!arrasteAtivo) {
        if (Math.abs(e.clientX - inicio.x) < limite && Math.abs(e.clientY - inicio.y) < limite) return;

        const caminhoAlvo = alvo.dataset.caminho;
        if (!state.selecao.has(caminhoAlvo)) {
          state.selecao.clear();
          state.selecao.add(caminhoAlvo);
          aplicarSelecao();
        }

        caminhos = selecionados().map((i) => i.Caminho ?? i.caminho).filter(Boolean);
        if (caminhos.length === 0) return;

        copiar = e.ctrlKey;
        arrasteAtivo = true;
        document.body.classList.add('arrastando');
        call('arraste.iniciar', { caminhos, copiar }).catch(() => {});
      }

      lateral.destacarFavoritos(lateral.alvoFavoritos(e.clientX, e.clientY));
    };

    const soltar = (e) => {
      const estavaAtivo = arrasteAtivo;
      encerrar();
      if (!estavaAtivo || caminhos.length === 0) return;

      // Soltou em cima dos Favoritos: fixa o item em vez de mover na pasta.
      if (lateral.alvoFavoritos(e.clientX, e.clientY)) {
        call('arraste.cancelar').catch(() => {});
        lateral.adicionarFavoritos(caminhos);
        return;
      }

      // Soltou fora da lista (barra de título, lateral, barra de status): só cancela. Mover
      // arquivo tem de ser sempre um gesto explícito sobre a grade ou sobre uma pasta.
      if (!area.contains(document.elementFromPoint(e.clientX, e.clientY))) {
        call('arraste.cancelar').catch(() => {});
        return;
      }

      // Soltou dentro desta janela, sobre uma pasta: move/copia para ela.
      const sobCursor = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-caminho]');
      const item = sobCursor
        ? itensAtuais().find((i) => (i.Caminho ?? i.caminho) === sobCursor.dataset.caminho)
        : null;

      if (item && (item.Pasta ?? item.pasta)) {
        call('arraste.cancelar').catch(() => {});
        const destino = item.Caminho ?? item.caminho;

        // Mesma unidade move; outra unidade copia — e a conversão de vídeo entra nos dois
        // casos, porque a operação passa pelo mesmo caminho do colar.
        const mover = !(e.ctrlKey || copiar) && mesmaUnidade(caminhos[0], destino);
        colarCaminhos(caminhos, mover, destino).catch(() => {});
      } else {
        // Deixa o host decidir: outra janela sob o cursor recebe os arquivos.
        call('arraste.soltar').catch(() => {});
      }
    };

    const cancelar = () => {
      const estavaAtivo = arrasteAtivo;
      encerrar();
      if (estavaAtivo) call('arraste.cancelar').catch(() => {});
    };

    function encerrar() {
      arrasteAtivo = false;
      encerrarArraste = null;
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      window.removeEventListener('pointercancel', cancelar);
      document.body.classList.remove('arrastando');
      lateral.destacarFavoritos(false);
    }

    encerrarArraste = encerrar;
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
    window.addEventListener('pointercancel', cancelar);
  });
}

/**
 * O arraste move **dentro da mesma unidade** e copia entre unidades, como o Explorer.
 * Mover entre volumes é, por baixo, uma cópia seguida de apagar o original: se algo falhar
 * no meio (disco cheio, rede caindo) o arquivo pode sumir. Sem raiz reconhecível, o
 * palpite seguro é copiar.
 */
function mesmaUnidade(origem, destino) {
  const raiz = (caminho) => {
    if (!caminho) return null;

    const limpo = String(caminho).replace(/\//g, '\\');

    if (limpo.startsWith('\\\\')) {
      const partes = limpo.slice(2).split('\\').filter(Boolean);
      return partes.length >= 2 ? `\\\\${partes[0]}\\${partes[1]}`.toLowerCase() : null;
    }

    const disco = /^([a-z]):/i.exec(limpo);
    return disco ? `${disco[1].toLowerCase()}:` : null;
  };

  const a = raiz(origem);
  return Boolean(a) && a === raiz(destino);
}

function mostrarAlvoArraste(dados) {
  const overlay = document.getElementById('arraste-alvo');
  const meuId = state.info?.janela;

  if (!dados?.ativo) {
    if (overlay) overlay.hidden = true;

    // Qualquer fim de arraste (saiu do app, foi solto numa pasta daqui, foi cancelado) chega
    // assim: o ponteiro nao volta para a interface, entao o estado do arraste tem de ser
    // encerrado aqui. Sem isso ele ficava armado e o proximo clique solto — arrastar a janela,
    // por exemplo — movia os arquivos do arraste anterior de novo.
    arrasteAtivo = false;
    encerrarArraste?.();

    if (dados?.externo && dados.moveu) recarregar();

    return;
  }

  if (!dados.alvo || dados.alvo !== meuId) {
    if (overlay) overlay.hidden = true;
    return;
  }

  if (!overlay) return;

  overlay.hidden = false;
  overlay.querySelector('.arraste-texto').textContent = dados.copiar
    ? t('arraste.copiarAqui')
    : t('arraste.moverAqui');
  overlay.querySelector('.arraste-pasta').textContent = dados.pasta ?? '';
}

// ---------- navegação ----------

export async function navegar(caminho, { historico = true } = {}) {
  if (!caminho) return;

  cancelarRenomearAtrasado();
  sairDaBusca({ silencioso: true });
  state.caminho = caminho;
  state.itens = [];
  state.carregando = true;
  limparSelecao();
  preview.limpar();
  area.scrollTop = 0;
  desenhar();

  const opId = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  opDirAtual = opId;

  try {
    await call('fs.list', {
      caminho,
      mostrarOcultos: Boolean(state.config.MostrarOcultos),
      opId,
    });
  } catch (erro) {
    state.carregando = false;
    ui.toast(t('erro.pasta', { mensagem: erro.message }), 'erro');
    desenhar();
    return;
  }

  state.carregando = false;
  ordenarListas();
  desenhar();
  atualizarMigalhas(caminho);

  if (historico) {
    state.historico = state.historico.slice(0, state.indiceHistorico + 1);
    if (state.historico[state.historico.length - 1] !== caminho) state.historico.push(caminho);
    state.indiceHistorico = state.historico.length - 1;
  }

  atualizarBotoesNav();
  atualizarEspaco(caminho);
  projetoAtual.atualizar(caminho).catch(() => {});

  document.dispatchEvent(new CustomEvent('explorer:navegou', { detail: { caminho } }));
  call('app.ultimaPasta', { caminho }).catch(() => {});
}

/** Estado que uma aba precisa guardar para ser restaurada depois. */
export function estadoAba() {
  return {
    caminho: state.caminho,
    historico: [...state.historico],
    indiceHistorico: state.indiceHistorico,
    selecao: [...state.selecao],
  };
}

/** Restaura uma aba: histórico, pasta e seleção. */
export async function aplicarAba(estado) {
  if (!estado?.caminho) return;

  state.historico = [...(estado.historico ?? [])];
  state.indiceHistorico = estado.indiceHistorico ?? -1;

  await navegar(estado.caminho, { historico: false });

  if (Array.isArray(estado.selecao) && estado.selecao.length > 0) {
    state.selecao = new Set(estado.selecao);
    aplicarSelecao();
    preview.mostrar(selecionados()).catch(() => {});
  }
}

export function recarregar() {
  if (state.caminho) navegar(state.caminho, { historico: false });
}

export function subir() {
  if (!state.caminho) return;
  const pai = fmt.pastaDe(state.caminho);
  if (pai && pai !== state.caminho) navegar(pai);
}

function voltar() {
  if (state.indiceHistorico <= 0) return;
  state.indiceHistorico--;
  navegar(state.historico[state.indiceHistorico], { historico: false });
  atualizarBotoesNav();
}

function avancar() {
  if (state.indiceHistorico >= state.historico.length - 1) return;
  state.indiceHistorico++;
  navegar(state.historico[state.indiceHistorico], { historico: false });
  atualizarBotoesNav();
}

function atualizarBotoesNav() {
  btnVoltar.disabled = state.indiceHistorico <= 0;
  btnAvancar.disabled = state.indiceHistorico >= state.historico.length - 1;
}

async function atualizarEspaco(caminho) {
  try {
    const espaco = await call('fs.free', { caminho });
    document.getElementById('status-espaco').textContent = t('status.espacoLivre', { livre: espaco.livreTexto });
  } catch {
    document.getElementById('status-espaco').textContent = '';
  }
}

function atualizarMigalhas(caminho) {
  entradaEndereco.hidden = true;
  migalhas.hidden = false;
  const partes = partesDeCaminho(caminho);

  desenharMigalhas(partes, false);

  // Em janelas estreitas, colapsa o meio (como o Explorer) em vez de picar todo nome.
  requestAnimationFrame(() => {
    if (migalhas.scrollWidth > migalhas.clientWidth + 2 && partes.length > 4) {
      desenharMigalhas(partes, true);
    }
  });
}

function desenharMigalhas(partes, compacto) {
  migalhas.replaceChildren();

  const visiveis = compacto && partes.length > 4
    ? [partes[0], null, partes[partes.length - 2], partes[partes.length - 1]]
    : partes;

  visiveis.forEach((parte, indice) => {
    if (indice > 0) {
      const sep = document.createElement('span');
      sep.className = 'migalha-sep';
      sep.textContent = '›';
      migalhas.appendChild(sep);
    }

    if (parte === null) {
      const reticencias = document.createElement('button');
      reticencias.className = 'migalha';
      reticencias.textContent = '…';
      reticencias.title = t('endereco.editar');
      reticencias.addEventListener('click', entrarEdicaoEndereco);
      migalhas.appendChild(reticencias);
      return;
    }

    const botao = document.createElement('button');
    botao.className = `migalha${indice === visiveis.length - 1 ? ' atual' : ''}`;
    botao.textContent = parte.nome;
    botao.title = parte.caminho;
    botao.addEventListener('click', () => navegar(parte.caminho));
    migalhas.appendChild(botao);
  });
}

function partesDeCaminho(caminho) {
  const normalizado = caminho.replace(/\//g, '\\');

  if (normalizado.startsWith('\\\\')) {
    const resto = normalizado.slice(2).split('\\').filter(Boolean);
    if (resto.length < 2) return [{ nome: normalizado, caminho: normalizado }];

    const raiz = `\\\\${resto[0]}\\${resto[1]}`;
    const partes = [{ nome: raiz, caminho: raiz }];
    let atual = raiz;
    for (const nome of resto.slice(2)) {
      atual = `${atual}\\${nome}`;
      partes.push({ nome, caminho: atual });
    }
    return partes;
  }

  const pedacos = normalizado.split('\\').filter(Boolean);
  const partes = [];
  let atual = '';
  for (const pedaco of pedacos) {
    atual = atual ? `${atual}\\${pedaco}` : `${pedaco}\\`;
    partes.push({ nome: pedaco, caminho: atual });
  }

  return partes;
}

// ---------- renderização ----------

function desenhar() {
  if (agendado) return;
  agendado = true;
  requestAnimationFrame(() => {
    agendado = false;
    renderizar();
  });
}

function ordenar(a, b) {
  const pastaA = a.Pasta ?? a.pasta;
  const pastaB = b.Pasta ?? b.pasta;
  if (pastaA !== pastaB) return pastaA ? -1 : 1;

  const { campo, desc } = state.ordenacao;
  const nomeA = a.Nome ?? a.nome;
  const nomeB = b.Nome ?? b.nome;

  let comparacao;
  if (campo === 'tamanho') {
    comparacao = (a.Tamanho ?? a.tamanho ?? 0) - (b.Tamanho ?? b.tamanho ?? 0);
  } else if (campo === 'modificado') {
    comparacao = new Date(a.Modificado ?? a.modificado) - new Date(b.Modificado ?? b.modificado);
  } else if (campo === 'criado') {
    comparacao = new Date(a.Criacao ?? a.criacao) - new Date(b.Criacao ?? b.criacao);
  } else if (campo === 'tipo') {
    comparacao = ORDENADOR.compare(rotuloTipo(a), rotuloTipo(b));
  } else {
    comparacao = ORDENADOR.compare(nomeA, nomeB);
  }

  if (comparacao === 0) {
    comparacao = ORDENADOR.compare(nomeA, nomeB);
  }

  return desc ? -comparacao : comparacao;
}

function rotuloTipo(item) {
  const nome = item.Nome ?? item.nome ?? '';
  if (item.Pasta ?? item.pasta) return t('coluna.pasta');
  const ext = fmt.extensao(nome);
  const categoria = fmt.categoria(ext);

  const nomeCategoria = {
    imagem: t('coluna.tipoImagem'),
    video: t('coluna.tipoVideo'),
    audio: t('coluna.tipoAudio'),
    modelo3d: t('coluna.tipo3d'),
    documento: t('coluna.tipoDocumento'),
    projeto: t('coluna.tipoProjeto'),
    outro: t('coluna.tipoArquivo'),
  }[categoria] ?? t('coluna.tipoArquivo');

  return ext ? `${nomeCategoria} ${ext.toUpperCase()}` : nomeCategoria;
}

function ordenarListas() {
  state.itens.sort(ordenar);
  state.busca.resultados.sort(ordenar);
}

function aplicarOrdenacao() {
  ordenarListas();
  localStorage.setItem('cvexplorer:ordenacao', JSON.stringify(state.ordenacao));
  atualizarSetasOrdenacao();
  desenhar();
}

function alternarOrdenacao(campo) {
  if (!campo) return;

  if (state.ordenacao.campo === campo) {
    state.ordenacao.desc = !state.ordenacao.desc;
  } else {
    state.ordenacao.campo = campo;
    state.ordenacao.desc = campo !== 'nome';
  }

  aplicarOrdenacao();
}

function atualizarSetasOrdenacao() {
  if (!cabecalhoEl.querySelector('[data-campo]')) return;

  for (const celula of cabecalhoEl.querySelectorAll('[data-campo]')) {
    const ativo = celula.dataset.campo === state.ordenacao.campo;
    celula.classList.toggle('ordenado', ativo);
    const seta = celula.querySelector('.seta');
    if (seta) {
      seta.textContent = ativo ? (state.ordenacao.desc ? '▼' : '▲') : '';
    }
  }
}

// ---------- colunas redimensionáveis ----------

const COLUNAS = {
  nome: { min: 120, max: 2400, padrao: 340, variavel: '--w-nome' },
  tipo: { min: 70, max: 400, padrao: 96, variavel: '--w-tipo' },
  tamanho: { min: 64, max: 600, padrao: 92, variavel: '--w-tam' },
  data: { min: 88, max: 600, padrao: 132, variavel: '--w-data' },
  criado: { min: 88, max: 600, padrao: 132, variavel: '--w-criado' },
};

function aplicarColunas() {
  // Na raiz: vale para o cabecalho (fora do scroller) e para as linhas.
  const raiz = document.documentElement;
  for (const [chave, def] of Object.entries(COLUNAS)) {
    raiz.style.setProperty(def.variavel, `${state.colunas[chave]}px`);
  }
}

/**
 * O cabecalho fica fora do scroller, entao a barra de rolagem vertical
 * encurta as linhas sem encurtar o cabecalho: sem isso a alca fica alguns
 * pixels a direita da divisoria real.
 */
function medirBarraRolagem() {
  const largura = area.clientWidth > 0 ? Math.max(0, area.offsetWidth - area.clientWidth) : 0;
  document.documentElement.style.setProperty('--sbw', `${Math.round(largura)}px`);
}

function garantirAlca(coluna) {
  const def = COLUNAS[coluna];
  const alca = document.createElement('div');
  alca.className = 'alca';
  alca.dataset.coluna = coluna;
  alca.title = t('coluna.redimensionar');
  alca.setAttribute('role', 'separator');
  alca.setAttribute('aria-orientation', 'vertical');

  // Captura de ponteiro: os eventos continuam chegando mesmo se o mouse
  // sair do cabecalho durante o arraste.
  alca.addEventListener('pointerdown', (evento) => {
    if (evento.button !== 0) return;
    evento.preventDefault();
    evento.stopPropagation();

    // clientX ja vem em px de CSS: independe da escala do Windows.
    const inicioX = evento.clientX;
    const larguraInicial = state.colunas[coluna];
    let larguraAtual = larguraInicial;
    let arrastou = false;

    alca.classList.add('ativa');
    document.body.classList.add('redimensionando');
    try { alca.setPointerCapture(evento.pointerId); } catch { /* ponteiro sintetico */ }

    const mover = (e) => {
      const delta = e.clientX - inicioX;
      if (!arrastou && Math.abs(delta) < 2) return;
      arrastou = true;

      // limite: nunca deixa a coluna empurrar tamanho/data para fora da area
      const limiteArea = Math.max(def.min, area.clientWidth - 40);
      larguraAtual = Math.min(def.max, Math.max(def.min, larguraInicial + delta));
      if (coluna === 'nome') {
        larguraAtual = Math.min(larguraAtual, limiteArea);
      }

      state.colunas[coluna] = Math.round(larguraAtual);
      aplicarColunas();
    };

    const soltar = () => {
      alca.removeEventListener('pointermove', mover);
      alca.removeEventListener('pointerup', soltar);
      alca.removeEventListener('pointercancel', soltar);
      alca.classList.remove('ativa');
      document.body.classList.remove('redimensionando');
      try { alca.releasePointerCapture(evento.pointerId); } catch { /* ja liberado */ }

      if (arrastou) {
        localStorage.setItem('cvexplorer:colunas', JSON.stringify(state.colunas));
        medirBarraRolagem();
        desenhar();
      }
    };

    alca.addEventListener('pointermove', mover);
    alca.addEventListener('pointerup', soltar);
    alca.addEventListener('pointercancel', soltar);
  });

  // Duplo clique volta ao padrao da coluna.
  alca.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.colunas[coluna] = def.padrao;
    aplicarColunas();
    localStorage.setItem('cvexplorer:colunas', JSON.stringify(state.colunas));
    desenhar();
  });

  alca.addEventListener('click', (e) => e.stopPropagation());
  return alca;
}

function carregarPreferencias() {
  try {
    const colunas = JSON.parse(localStorage.getItem('cvexplorer:colunas') ?? 'null');
    if (colunas) {
      for (const [chave, def] of Object.entries(COLUNAS)) {
        if (typeof colunas[chave] === 'number') {
          state.colunas[chave] = Math.min(def.max, Math.max(def.min, colunas[chave]));
        }
      }
    }

    const ordenacao = JSON.parse(localStorage.getItem('cvexplorer:ordenacao') ?? 'null');
    if (ordenacao && ['nome', 'tamanho', 'modificado', 'tipo', 'criado'].includes(ordenacao.campo)) {
      state.ordenacao = { campo: ordenacao.campo, desc: Boolean(ordenacao.desc) };
    }
  } catch {
    // preferencias corrompidas: segue com os padroes
  }
}

function garantirCabecalho() {
  if (cabecalhoEl.querySelector('[data-campo]')) {
    atualizarSetasOrdenacao();
    return;
  }

  const colunas = [
    { campo: null, texto: '' },
    { campo: 'nome', texto: t('coluna.nome'), redimensionavel: 'nome' },
    { campo: 'tipo', texto: t('coluna.tipo'), redimensionavel: 'tipo' },
    { campo: 'tamanho', texto: t('preview.tamanho'), redimensionavel: 'tamanho' },
    { campo: 'modificado', texto: t('preview.modificado'), redimensionavel: 'data' },
    { campo: 'criado', texto: t('coluna.criado'), redimensionavel: 'criado' },
    { campo: null, texto: '' },
  ];

  cabecalhoEl.replaceChildren();

  for (const coluna of colunas) {
    if (!coluna.campo) {
      cabecalhoEl.appendChild(document.createElement('span'));
      continue;
    }

    const celula = document.createElement('button');
    celula.className = 'cabecalho-celula';
    if (coluna.campo === 'nome') celula.classList.add('inicio');
    celula.dataset.campo = coluna.campo;
    celula.type = 'button';
    celula.title = t('coluna.ordenar', { coluna: coluna.texto });
    celula.append(document.createTextNode(coluna.texto));

    const seta = document.createElement('span');
    seta.className = 'seta';
    celula.appendChild(seta);

    celula.addEventListener('click', () => alternarOrdenacao(coluna.campo));

    if (coluna.redimensionavel) {
      celula.appendChild(garantirAlca(coluna.redimensionavel));
    }

    cabecalhoEl.appendChild(celula);
  }

  atualizarSetasOrdenacao();
}

function renderizar() {
  // O editor de nome faz parte da lista: redesenhar apagaria o campo aberto.
  if (renomeacao) return;

  const itens = itensAtuais();
  const total = itens.length;

  vazio.hidden = total > 0 || state.carregando;
  cabecalhoEl.hidden = state.visao !== 'lista' || total === 0;

  if (state.visao === 'lista') {
    renderizarLista(itens);
  } else if (state.visao === 'combinado') {
    renderizarCombinado(itens);
  } else {
    renderizarGrade(itens);
  }

  atualizarStatus();
}

let assinaturaCombinada = null;

function assinaturaDaLista(itens) {
  let saida = '';
  for (const item of itens) {
    saida += `${item.Caminho ?? item.caminho}|${item.Tamanho ?? item.tamanho ?? 0}|`
      + `${item.Modificado ?? item.modificado ?? ''};`;
  }
  return saida;
}

/**
 * Visão combinada: cada conjunto de texturas do mesmo material vira uma telha só, com
 * o shaderball desenhado a partir dos mapas. O agrupamento vem do host (sufixos).
 */
function renderizarCombinado(itens) {
  if (state.busca.ativa || !state.caminho) {
    renderizarGrade(itens);
    return;
  }

  const assinatura = assinaturaDaLista(itens);
  if (!materiais.pronto(state.caminho, assinatura)) {
    // A listagem chega em lotes: agrupar a cada lote pediria o mesmo trabalho ao host
    // várias vezes (e a assinatura nunca bate). Espera o diretório terminar de carregar.
    if (state.carregando) {
      renderizarGrade(itens);
      return;
    }

    // Enquanto o host agrupa, a grade normal segura a tela.
    const chave = `${state.caminho}|${assinatura}`;
    if (chave !== assinaturaCombinada) {
      assinaturaCombinada = chave;
      materiais.carregar(state.caminho, assinatura)
        .then(() => {
          if (state.visao === 'combinado') desenhar();
        })
        .catch((erro) => console.error('materiais', erro?.message ?? erro));
    }

    renderizarGrade(itens);
    return;
  }

  assinaturaCombinada = `${state.caminho}|${assinatura}`;
  renderizarGrade(materiais.combinar(itens, ordenar));
}

function renderizarGrade(itens) {
  const disponivel = Math.max(120, area.clientWidth - PAD * 2);
  const larguraMinima = Math.max(96, state.grade);
  const colunas = Math.max(1, Math.floor((disponivel + GAP) / (larguraMinima + GAP)));

  // As colunas preenchem exatamente a largura visivel: sem barra horizontal.
  const larguraTelha = Math.max(72, (disponivel - (colunas - 1) * GAP) / colunas);
  const alturaTelha = larguraTelha + 38;
  const alturaLinha = alturaTelha + GAP;
  const linhas = Math.ceil(itens.length / colunas);

  espacoVirtual.style.height = `${PAD * 2 + linhas * alturaLinha}px`;

  const topo = area.scrollTop;
  const primeiraLinha = Math.max(0, Math.floor((topo - PAD) / alturaLinha) - 1);
  const ultimaLinha = Math.min(linhas - 1, Math.ceil((topo + area.clientHeight) / alturaLinha) + 1);

  const fragmento = document.createDocumentFragment();
  for (let linha = primeiraLinha; linha <= ultimaLinha; linha++) {
    for (let coluna = 0; coluna < colunas; coluna++) {
      const indice = linha * colunas + coluna;
      if (indice >= itens.length) break;
      fragmento.appendChild(criarTelha(itens[indice], coluna, linha, larguraTelha, alturaTelha, alturaLinha));
    }
  }

  area.querySelectorAll('.tile,.row,.col-cabecalho').forEach((el) => el.remove());
  area.appendChild(fragmento);
}

/**
 * Troca o desenho de tipo pelo icone real do Windows, que o host extrai em 256 px.
 * O elemento hospedeiro continua no DOM: a miniatura, quando chegar, substitui ele
 * inteiro (replaceChild), entao o icone nao atrapalha.
 * Roda tambem quando a telha e criada fora do documento (rolagem): trocar o conteudo
 * de um no solto e valido e evita o icone "voltar" ao desenho antigo ao rolar.
 */
function aplicarIconeReal(item, hospedeiro) {
  icones.solicitar(item, (url) => {
    // Se a miniatura ja tomou o lugar, nao ha o que trocar.
    if (!hospedeiro.querySelector('svg, img.icone-tipo')) return;

    const img = document.createElement('img');
    img.className = 'icone-real';
    img.src = url;
    img.alt = '';
    img.draggable = false;
    hospedeiro.replaceChildren(img);
  });
}

function criarTelha(item, coluna, linha, largura, altura, alturaLinha) {
  const caminho = item.Caminho ?? item.caminho;
  const nome = item.Nome ?? item.nome;
  const ehPasta = item.Pasta ?? item.pasta;
  const grupo = item.__material ?? null;
  const sequencia = item.__sequencia ?? null;
  // A telha da sequência mostra o primeiro quadro: miniatura, ícone e ações usam ele.
  const base = item.__base ?? item;
  const ext = grupo ? '' : fmt.extensao(nome);
  const cat = ehPasta ? 'pasta' : (grupo ? 'imagem' : fmt.categoria(ext));

  const telha = document.createElement('div');
  telha.className = `tile${state.selecao.has(caminho) ? ' selecionado' : ''}${state.cortados.has(caminho) ? ' cortado' : ''}`;
  telha.dataset.caminho = caminho;
  telha.style.left = `${PAD + coluna * (largura + GAP)}px`;
  telha.style.top = `${PAD + linha * alturaLinha}px`;
  telha.style.width = `${largura}px`;
  telha.style.height = `${altura}px`;
  telha.style.setProperty('--lado-telha', `${Math.round(largura)}px`);

  const thumb = document.createElement('div');
  thumb.className = 'tile-thumb';

  // Documento comum fica no ícone; PDF e AI não — o pdf.js desenha a página inicial.
  const usarMiniatura = !ehPasta
    && !['audio', 'outro'].includes(cat)
    && (cat !== 'documento' || ext === 'pdf' || ext === 'ai');

  const mostrarMiniatura = (url) => {
    const atual = thumb.querySelector('.tile-icone');
    if (!telha.isConnected || !atual) return;

    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    // Troca só o ícone: replaceChildren apagaria o selo de formato.
    thumb.replaceChild(img, atual);
  };

  const emCache = grupo ? grupo.cacheUrl : (usarMiniatura ? thumbs.emCache(base) : null);

  if (emCache) {
    const img = document.createElement('img');
    img.src = emCache;
    img.alt = '';
    img.loading = 'lazy';
    thumb.appendChild(img);
  } else {
    const iconeEl = document.createElement('div');
    iconeEl.className = 'tile-icone';
    iconeEl.dataset.cat = cat;
    iconeEl.innerHTML = icone(cat, ext || 'png');
    thumb.appendChild(iconeEl);

    if (!grupo && !temIconeProprio(cat, ext)) {
      // Sem miniatura, quem aparece é o icone do Windows (256 px, o mesmo do Explorer) —
      // menos nos tipos que já têm desenho próprio (compactado, PDF, videoclipe…).
      aplicarIconeReal(base, iconeEl);
    }

    if (usarMiniatura) {
      const tamanho = Math.round(largura * (window.devicePixelRatio || 1));
      const semMiniatura = () => {
        const atual = thumb.querySelector('.tile-icone');
        if (atual && !grupo && !temIconeProprio(cat, ext)) aplicarIconeReal(base, atual);
      };

      if (grupo) {
        materiais.solicitar(grupo, tamanho, mostrarMiniatura, semMiniatura);
      } else {
        thumbs.solicitar(base, tamanho, mostrarMiniatura, semMiniatura);
      }
    }
  }

  if (!ehPasta) {
    const badge = document.createElement('span');
    badge.className = 'tile-badge';
    badge.textContent = grupo ? t('tile.material') : (ext || '•');
    thumb.appendChild(badge);
  }

  const rotulo = document.createElement('div');
  rotulo.className = 'tile-nome';
  rotulo.textContent = nome;
  rotulo.title = grupo
    ? `${nome} — ${grupo.slots.map((s) => s.papel).join(', ')}`
    : (sequencia ? `${nome} — ${t('tile.sequencia', { n: sequencia.quadros })}` : nome);

  telha.append(thumb, rotulo);
  return telha;
}

function renderizarLista(itens) {
  garantirCabecalho();

  const alturaLinha = 28;
  espacoVirtual.style.height = `${itens.length * alturaLinha + 20}px`;

  const topo = area.scrollTop;
  const primeira = Math.max(0, Math.floor(topo / alturaLinha) - 1);
  const ultima = Math.min(itens.length - 1, Math.ceil((topo + area.clientHeight) / alturaLinha) + 1);

  const fragmento = document.createDocumentFragment();
  for (let indice = primeira; indice <= ultima; indice++) {
    const item = itens[indice];
    if (!item) continue;

    const caminho = item.Caminho ?? item.caminho;
    const nome = item.Nome ?? item.nome;
    const ehPasta = item.Pasta ?? item.pasta;
    const ext = fmt.extensao(nome);

    const linha = document.createElement('div');
    linha.className = `row${state.selecao.has(caminho) ? ' selecionado' : ''}${state.cortados.has(caminho) ? ' cortado' : ''}`;
    linha.dataset.caminho = caminho;
    linha.style.top = `${indice * alturaLinha}px`;

    const iconeEl = document.createElement('span');
    iconeEl.className = 'row-icone';
    iconeEl.dataset.cat = ehPasta ? 'pasta' : fmt.categoria(ext);
    iconeEl.innerHTML = icone(ehPasta ? 'pasta' : fmt.categoria(ext), ext);

    if (!ehPasta && !temIconeProprio(fmt.categoria(ext), ext)) aplicarIconeReal(item, iconeEl);

    const nomeEl = document.createElement('span');
    nomeEl.className = 'row-nome';
    nomeEl.textContent = nome;
    nomeEl.title = caminho;

    const tamanhoEl = document.createElement('span');
    tamanhoEl.className = 'row-tamanho';
    tamanhoEl.textContent = ehPasta ? '' : fmt.bytes(item.Tamanho ?? item.tamanho);

    const tipoEl = document.createElement('span');
    tipoEl.className = 'row-tipo';
    tipoEl.textContent = rotuloTipo(item);

    const dataEl = document.createElement('span');
    dataEl.className = 'row-data';
    dataEl.textContent = fmt.dataCurta(item.Modificado ?? item.modificado);

    const criadoEl = document.createElement('span');
    criadoEl.className = 'row-criado';
    criadoEl.textContent = fmt.dataCurta(item.Criacao ?? item.criacao);

    linha.append(iconeEl, nomeEl, tipoEl, tamanhoEl, dataEl, criadoEl);
    fragmento.appendChild(linha);
  }

  area.querySelectorAll('.tile,.row').forEach((el) => el.remove());
  area.appendChild(fragmento);
}

// ---------- tamanho das miniaturas ----------

let salvarGradeAgendado = null;

function iniciarSliderGrade() {
  const slider = document.getElementById('slider-grade');
  if (!slider) return;

  slider.value = String(state.grade ?? 168);

  slider.addEventListener('input', () => {
    const valor = Number(slider.value);
    if (!Number.isFinite(valor)) return;

    state.grade = valor;
    // Só a grade usa o tamanho: em lista o slider não muda nada, mas o valor fica guardado.
    if (state.visao !== 'lista') desenhar();

    if (salvarGradeAgendado) clearTimeout(salvarGradeAgendado);
    salvarGradeAgendado = setTimeout(() => {
      state.config.TamanhoGrade = state.grade;
      call('settings.save', state.config).catch(() => {});
    }, 500);
  });
}

function atualizarStatus() {  const itens = itensAtuais();
  document.getElementById('status-itens').textContent = state.carregando
    ? t('status.carregando')
    : t('status.itens', { n: itens.length });

  document.getElementById('status-selecao').textContent = state.selecao.size > 0
    ? t('status.selecao', { n: state.selecao.size })
    : '';

  const statusBusca = document.getElementById('status-busca');
  if (state.busca.ativa) {
    statusBusca.textContent = state.busca.carregando
      ? t('busca.buscando')
      : t('busca.contagem', { n: state.busca.resultados.length });
    statusBusca.classList.add('destaque');
  } else {
    statusBusca.textContent = '';
    statusBusca.classList.remove('destaque');
  }
}

// ---------- clique, duplo clique e renomeação ----------

/**
 * O `dblclick` do Chromium não é confiável com caneta: o limiar é fixo e o toque
 * pode chegar com alguns pixels de erro. O duplo clique é reconhecido aqui pelos
 * eventos de ponteiro (mesmo item + intervalo/distância), com tolerância extra
 * para caneta e toque. O `dblclick` nativo continua como reserva.
 */
function parametrosDuploClique(tipo) {
  const ms = Number(state.config?.DuploCliqueMs);
  const px = Number(state.config?.DuploCliqueDistancia);
  const tempoBase = Number.isFinite(ms) ? ms : 500;
  const distanciaBase = Number.isFinite(px) ? px : 8;
  const aproximado = tipo === 'pen' || tipo === 'touch';

  return {
    intervalo: Math.max(200, Math.min(1500, aproximado ? tempoBase + 250 : tempoBase)),
    distancia: Math.max(2, Math.min(48, aproximado ? distanciaBase * 2 : distanciaBase)),
  };
}

/** Caneta e toque tremem no contato: o arraste só começa depois de um movimento maior. */
function limiarArrasto(tipo) {
  return tipo === 'pen' || tipo === 'touch' ? 12 : 6;
}

function iniciarCliquesDeItem() {
  // Qualquer clique em qualquer lugar cancela a espera; o clique no item agenda de novo.
  document.addEventListener('pointerdown', cancelarRenomearAtrasado, true);

  area.addEventListener('pointerdown', (evento) => {
    if (evento.button !== 0) {
      toqueAtivo = null;
      return;
    }

    cancelarRenomearAtrasado();

    const alvo = evento.target.closest('[data-caminho]');
    if (!alvo || evento.target.closest('input, textarea, select, button, .alca')) {
      ultimoToque = null;
      toqueAtivo = null;
      return;
    }

    // Dois dedos na tela não formam duplo clique: o segundo contato é gesto.
    if (toqueAtivo) {
      toqueAtivo.multiplo = true;
      return;
    }

    toqueAtivo = {
      id: evento.pointerId,
      caminho: alvo.dataset.caminho,
      x: evento.clientX,
      y: evento.clientY,
      tipo: evento.pointerType || 'mouse',
      anterior: ultimoToque,
      moveu: false,
    };
  });

  // Listeners permanentes: um pointerup pode chegar fora da janela e o estado do
  // toque não pode ficar armado para o próximo clique.
  window.addEventListener('pointermove', aoMoverToque, { passive: true });
  window.addEventListener('pointerup', aoSoltarToque);
  window.addEventListener('pointercancel', aoCancelarToque);

  // Mexeu o ponteiro depois do clique simples: não é mais "clicar e esperar".
  // Caneta flutua e treme — só cancela num afastamento maior.
  window.addEventListener('pointermove', (evento) => {
    if (!pontoRenomearAtrasado) return;
    const limite = evento.pointerType === 'pen' ? 32 : 5;
    if (Math.abs(evento.clientX - pontoRenomearAtrasado.x) > limite
      || Math.abs(evento.clientY - pontoRenomearAtrasado.y) > limite) {
      cancelarRenomearAtrasado();
    }
  }, { passive: true });

  window.addEventListener('blur', cancelarRenomearAtrasado);
  area.addEventListener('wheel', cancelarRenomearAtrasado, { passive: true });
}

function aoMoverToque(evento) {
  if (!toqueAtivo || evento.pointerId !== toqueAtivo.id) return;
  const limite = limiarArrasto(toqueAtivo.tipo);
  if (Math.abs(evento.clientX - toqueAtivo.x) > limite
    || Math.abs(evento.clientY - toqueAtivo.y) > limite) {
    toqueAtivo.moveu = true;
  }
}

function aoSoltarToque(evento) {
  if (!toqueAtivo || evento.pointerId !== toqueAtivo.id) return;
  if (evento.button !== 0) {
    toqueAtivo = null;
    return;
  }

  const toque = toqueAtivo;
  toqueAtivo = null;

  if (toque.multiplo || toque.moveu || arrasteAtivo) {
    ultimoToque = null;
    return;
  }

  const { intervalo, distancia } = parametrosDuploClique(toque.tipo);
  const anterior = toque.anterior;
  const agora = performance.now();
  const duplo = anterior
    && anterior.caminho === toque.caminho
    && agora - anterior.tempo <= intervalo
    && Math.hypot(toque.x - anterior.x, toque.y - anterior.y) <= distancia;

  if (!duplo) {
    ultimoToque = { tempo: agora, x: toque.x, y: toque.y, caminho: toque.caminho };
    return;
  }

  ultimoToque = null;
  cancelarRenomearAtrasado();

  // O clique sintetizado depois deste pointerup não pode selecionar de novo
  // (a pasta nova já vai estar aberta).
  suprimirCliqueAte = performance.now() + 500;
  suprimirDuploCliqueAte = performance.now() + 500;

  const item = itensAtuais().find((i) => (i.Caminho ?? i.caminho) === toque.caminho);
  if (item) abrir(item);
}

function aoCancelarToque(evento) {
  if (!toqueAtivo || evento.pointerId !== toqueAtivo.id) return;
  toqueAtivo = null;
}

function agendarRenomearAtrasado(caminho, evento) {
  cancelarRenomearAtrasado();

  const atraso = Number(state.config?.RenomearAtrasoMs);
  const ativo = state.config?.RenomearCliqueAtrasado !== false;
  if (!ativo || !Number.isFinite(atraso) || atraso <= 0) return;
  if (fmt.dentroDeCompactado(state.caminho)) return;

  // A espera nunca pode ser menor que a janela do duplo clique: senão o editor
  // abriria no meio do segundo toque.
  const espera = Math.max(atraso, parametrosDuploClique('pen').intervalo + 150);

  pontoRenomearAtrasado = { x: evento.clientX, y: evento.clientY };
  timerRenomearAtrasado = setTimeout(() => {
    timerRenomearAtrasado = null;
    pontoRenomearAtrasado = null;

    if (state.selecao.size !== 1 || !state.selecao.has(caminho)) return;
    if (document.getElementById('modal-raiz')?.firstElementChild) return;

    iniciarRenomeacaoInline(caminho);
  }, espera);
}

function cancelarRenomearAtrasado() {
  if (timerRenomearAtrasado) {
    clearTimeout(timerRenomearAtrasado);
    timerRenomearAtrasado = null;
  }

  pontoRenomearAtrasado = null;
}

/**
 * Renomear no próprio item. `true` quando o editor abriu; `false` quando o item
 * não está desenhado (lista virtualizada) — aí quem chamou decide o que fazer.
 */
function iniciarRenomeacaoInline(caminho, valorInicial = null) {
  cancelarRenomearAtrasado();
  if (renomeacao || !caminho) return false;
  if (fmt.dentroDeCompactado(state.caminho)) return false;

  const item = itensAtuais().find((i) => (i.Caminho ?? i.caminho) === caminho);
  if (!item) return false;

  const alvo = area.querySelector(`[data-caminho="${CSS.escape(caminho)}"]`);
  const rotulo = alvo?.querySelector('.tile-nome, .row-nome');
  if (!alvo || !rotulo) return false;

  const nomeAtual = item.Nome ?? item.nome ?? '';
  const texto = valorInicial ?? nomeAtual;
  const input = document.createElement('input');
  input.className = 'renomear-input';
  input.type = 'text';
  input.value = texto;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', t('menu.renomear'));

  // Como no Explorer: a extensão fica fora da seleção inicial.
  const temExtensao = !(item.Pasta ?? item.pasta) && /^[^.].*\.[^.]+$/.test(texto);
  const fimSelecao = temExtensao ? texto.lastIndexOf('.') : texto.length;

  const edicao = { caminho, nomeAtual, input, alvo, finalizando: false };
  renomeacao = edicao;

  rotulo.replaceWith(input);
  alvo.classList.add('renomeando');

  const concluir = (salvar) => {
    if (edicao.finalizando) return;
    edicao.finalizando = true;
    renomeacao = null;

    const novo = input.value.trim();
    alvo.classList.remove('renomeando');
    input.remove();

    if (!salvar || !novo || novo === nomeAtual) {
      desenhar();
      return;
    }

    aplicarRenomeacao(edicao, novo);
  };

  input.addEventListener('keydown', (evento) => {
    evento.stopPropagation();
    if (evento.key === 'Enter') {
      evento.preventDefault();
      concluir(true);
    } else if (evento.key === 'Escape') {
      evento.preventDefault();
      concluir(false);
    }
  });
  input.addEventListener('blur', () => concluir(true));
  input.addEventListener('pointerdown', (evento) => evento.stopPropagation());
  input.addEventListener('click', (evento) => evento.stopPropagation());
  input.addEventListener('dblclick', (evento) => evento.stopPropagation());

  requestAnimationFrame(() => {
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, Math.max(0, Math.min(fimSelecao, input.value.length)));
  });

  return true;
}

async function aplicarRenomeacao(edicao, novo) {
  let final = null;

  try {
    preview.liberar([edicao.caminho]);
    await call('fs.liberar', { caminhos: [edicao.caminho] }).catch(() => {});
    const resultado = await call('fs.rename', { caminho: edicao.caminho, novoNome: novo });
    final = resultado?.caminho ?? novo;
    ui.toast(t('toast.renomeado', { nome: fmt.nomearArquivo(final) }), 'ok');
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
    desenhar();
    // O Explorer mantém o campo aberto quando o nome não vale: aqui também.
    requestAnimationFrame(() => iniciarRenomeacaoInline(edicao.caminho, novo));
    return;
  }

  await navegar(state.caminho, { historico: false });

  if (!final) return;
  state.selecao = new Set([final]);
  state.ancora = itensAtuais().findIndex((i) => (i.Caminho ?? i.caminho) === final);
  aplicarSelecao();
  area.querySelector(`[data-caminho="${CSS.escape(final)}"]`)?.scrollIntoView({ block: 'nearest' });
  preview.mostrar(selecionados()).catch(() => {});
}

// ---------- seleção ----------

// ---------- seleção por laço (arrastar no vazio) ----------

let lacoAtivo = false;

function iniciarLacoSelecao() {
  area.addEventListener('pointerdown', (evento) => {
    if (evento.button !== 0) return;
    if (evento.target.closest('[data-caminho], button, input, .alca')) return;

    const inicio = { x: evento.clientX, y: evento.clientY };
    const base = evento.ctrlKey || evento.metaKey ? new Set(state.selecao) : new Set();
    const limiar = limiarArrasto(evento.pointerType);
    let mexeu = false;

    const caixa = document.createElement('div');
    caixa.className = 'laco-selecao';
    caixa.hidden = true;
    area.appendChild(caixa);

    const areaRect = () => area.getBoundingClientRect();

    const mover = (e) => {
      if (!mexeu) {
        if (Math.abs(e.clientX - inicio.x) < limiar && Math.abs(e.clientY - inicio.y) < limiar) return;
        mexeu = true;
        lacoAtivo = true;
        caixa.hidden = false;
      }

      const limite = areaRect();
      const x1 = Math.max(limite.left, Math.min(inicio.x, e.clientX));
      const y1 = Math.max(limite.top, Math.min(inicio.y, e.clientY));
      const x2 = Math.min(limite.right, Math.max(inicio.x, e.clientX));
      const y2 = Math.min(limite.bottom, Math.max(inicio.y, e.clientY));

      caixa.style.left = `${x1 - limite.left}px`;
      caixa.style.top = `${y1 - limite.top + area.scrollTop}px`;
      caixa.style.width = `${Math.max(0, x2 - x1)}px`;
      caixa.style.height = `${Math.max(0, y2 - y1)}px`;

      const novos = new Set(base);
      for (const el of area.querySelectorAll('[data-caminho]')) {
        const r = el.getBoundingClientRect();
        const cruza = r.left < x2 && r.right > x1 && r.top < y2 && r.bottom > y1;
        if (cruza) novos.add(el.dataset.caminho);
      }

      state.selecao = novos;
      aplicarSelecao();
    };

    const soltar = () => {
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      window.removeEventListener('pointercancel', soltar);
      caixa.remove();

      if (mexeu) {
        // Evita que o clique seguinte (no vazio) limpe o que acabou de ser selecionado.
        setTimeout(() => { lacoAtivo = false; }, 0);
        preview.mostrar(selecionados()).catch(() => {});
      } else {
        lacoAtivo = false;
      }
    };

    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
    window.addEventListener('pointercancel', soltar);
  });
}

/**
 * Caminhos que uma telha representa. Na visão combinada a telha do material vale por
 * todas as texturas do conjunto e a da sequência por todos os quadros: selecionar,
 * copiar ou apagar age sobre eles.
 */
function caminhosDaTelha(caminho) {
  if (state.visao !== 'combinado') return [caminho];
  const grupo = materiais.grupoDoCaminho(caminho);
  if (grupo) return [...grupo.arquivos];
  const sequencia = materiais.sequenciaDoCaminho(caminho);
  return sequencia ? [...sequencia.arquivos] : [caminho];
}

function aoClicar(evento) {
  if (lacoAtivo) return;

  // Duplo clique já abriu o item: o clique sintetizado não pode mexer na seleção
  // da pasta que acabou de entrar na tela.
  if (performance.now() < suprimirCliqueAte) {
    suprimirCliqueAte = 0;
    return;
  }

  const alvo = evento.target.closest('[data-caminho]');

  if (!alvo) {
    cancelarRenomearAtrasado();
    if (!evento.ctrlKey && !evento.metaKey) {
      limparSelecao();
      aplicarSelecao();
      preview.limpar();
    }
    return;
  }

  const caminho = alvo.dataset.caminho;
  const itens = itensAtuais();
  const indice = itens.findIndex((i) => (i.Caminho ?? i.caminho) === caminho);
  const caminhos = caminhosDaTelha(caminho);
  const ehMaterial = caminhos.length > 1 || (state.visao === 'combinado' && Boolean(materiais.grupoDoCaminho(caminho)));

  // Só vira renomeação quando o item já estava selecionado sozinho: o primeiro
  // clique apenas seleciona, como no Explorer/Finder.
  const jaSelecionadoSozinho = state.selecao.size === 1 && state.selecao.has(caminho);

  if (evento.ctrlKey || evento.metaKey) {
    if (state.selecao.has(caminho)) {
      for (const c of caminhos) state.selecao.delete(c);
    } else {
      for (const c of caminhos) state.selecao.add(c);
    }
    state.ancora = indice;
  } else if (evento.shiftKey && state.ancora !== null) {
    const inicio = Math.min(state.ancora, indice);
    const fim = Math.max(state.ancora, indice);
    for (let i = inicio; i <= fim; i++) {
      const item = itens[i];
      if (!item) continue;
      for (const c of caminhosDaTelha(item.Caminho ?? item.caminho)) state.selecao.add(c);
    }
  } else {
    state.selecao.clear();
    for (const c of caminhos) state.selecao.add(c);
    state.ancora = indice;
  }

  aplicarSelecao();
  prefetchSequencia(selecionados());
  preview.mostrar(selecionados()).catch(() => {});

  const cliqueSimples = !evento.ctrlKey && !evento.metaKey && !evento.shiftKey;
  const noNome = Boolean(evento.target.closest('.tile-nome, .row-nome'));
  if (cliqueSimples && noNome && jaSelecionadoSozinho && !ehMaterial) {
    agendarRenomearAtrasado(caminho, evento);
  } else {
    cancelarRenomearAtrasado();
  }
}

function aplicarSelecao() {
  for (const el of area.querySelectorAll('[data-caminho]')) {
    el.classList.toggle('selecionado', state.selecao.has(el.dataset.caminho));
    el.classList.toggle('cortado', state.cortados.has(el.dataset.caminho));
  }
  atualizarStatus();
}

function aoDuploClique(evento) {
  // O reconhecimento pelos eventos de ponteiro já abriu (e pediu para ignorar este).
  if (performance.now() < suprimirDuploCliqueAte) return;

  const alvo = evento.target.closest('[data-caminho]');
  if (!alvo) return;

  cancelarRenomearAtrasado();
  ultimoToque = null;

  const item = itensAtuais().find((i) => (i.Caminho ?? i.caminho) === alvo.dataset.caminho);
  if (item) abrir(item);
}

function abrir(item) {
  const caminho = item.Caminho ?? item.caminho;

  // Telha de material: abre o shaderball navegável em vez do arquivo cru. Telha de
  // sequência: abre o primeiro quadro na prévia rápida.
  if (state.visao === 'combinado') {
    const grupo = materiais.grupoDoCaminho(caminho);
    if (grupo) {
      call('app.previaRapida', { caminho: grupo.principal }).catch(() => {});
      return;
    }

    const sequencia = materiais.sequenciaDoCaminho(caminho);
    if (sequencia) {
      call('app.previaRapida', { caminho: sequencia.principal }).catch(() => {});
      return;
    }
  }

  // Arquivo compactado abre como pasta (o host lê o índice e lista as entradas).
  if (!(item.Pasta ?? item.pasta) && fmt.ehCompactado(item.Nome ?? item.nome ?? caminho)) {
    navegar(`${caminho}\\`);
    return;
  }

  if (item.Pasta ?? item.pasta) {
    navegar(caminho);
  } else {
    call('fs.open', { caminho })
      .catch((erro) => ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro'));
  }
}

// ---------- menu de contexto ----------

// Sequências são detectadas no host; guardamos o resultado por caminho para o menu
// já mostrar a contagem de quadros sem esperar o clique.
const sequencias = new Map();

function prefetchSequencia(lista) {
  if (lista.length !== 1) return;
  const item = lista[0];
  const caminho = item.Caminho ?? item.caminho;
  if (!caminho || !fmt.podeSerSequencia(item.Nome ?? item.nome) || sequencias.has(caminho)) return;

  sequencias.set(caminho, null);
  call('media.sequencia', { caminho })
    .then((dados) => sequencias.set(caminho, dados?.sequencia ?? false))
    .catch(() => sequencias.set(caminho, false));
}

function itensConverterPara(alvos) {
  return dialogs.PRESETS_CONVERSAO.flatMap((grupo) => [
    { cabecalho: grupo.grupo },
    ...grupo.itens.map((preset) => {
      const indisponivel = dialogs.presetIndisponivel(preset.chave);
      return {
        rotulo: indisponivel ? `${preset.rotulo} — ${t('menu.indisponivelCurto')}` : preset.rotulo,
        dica: indisponivel ? t('menu.indisponivelMotivo') : '',
        desabilitado: indisponivel,
        acao: () => dialogs.converterVideo(alvos, state.config, preset.chave),
      };
    }),
  ]);
}

async function aoMenuContexto(evento) {
  evento.preventDefault();
  const alvo = evento.target.closest('[data-caminho]');

  if (alvo && !state.selecao.has(alvo.dataset.caminho)) {
    state.selecao.clear();
    state.selecao.add(alvo.dataset.caminho);
    aplicarSelecao();
    preview.mostrar(selecionados()).catch(() => {});
  }

  const selecao = selecionados();
  const primeiro = selecao[0];
  const umSo = selecao.length === 1;
  const ehPasta = primeiro ? (primeiro.Pasta ?? primeiro.pasta) : false;
  const temVideo = selecao.some((i) => fmt.ehVideo(i.Nome ?? i.nome));

  // Telha de sequência na visão combinada: a seleção são todos os quadros, mas as ações
  // de sequência (converter em vídeo) olham o primeiro quadro, como se fosse um arquivo.
  const grupoSequencia = state.visao === 'combinado' && selecao.length > 1 && primeiro
    ? materiais.sequenciaDoCaminho(primeiro.Caminho ?? primeiro.caminho)
    : null;
  const primeiroQuadro = grupoSequencia
    ? (itensAtuais().find((i) => (i.Caminho ?? i.caminho) === grupoSequencia.principal) ?? primeiro)
    : primeiro;

  prefetchSequencia(grupoSequencia ? [primeiroQuadro] : selecao);

  const itens = [];

  if (primeiro) {
    const compactadoAqui = fmt.dentroDeCompactado(state.caminho);

    itens.push(
      { rotulo: t('menu.abrir'), acao: () => abrir(primeiro) },
      { rotulo: t('menu.abrirExplorer'), acao: () => call('fs.reveal', { caminho: primeiro.Caminho ?? primeiro.caminho }) },
      { separador: true },      { rotulo: t('menu.copiar'), atalho: 'Ctrl+C', acao: copiar },
      { rotulo: t('menu.recortar'), atalho: 'Ctrl+X', desabilitado: compactadoAqui, acao: recortar },
      { rotulo: t('menu.renomear'), atalho: 'F2', desabilitado: !umSo || compactadoAqui, acao: renomearSelecionado },
      { rotulo: t('menu.excluir'), atalho: 'Del', perigo: true, desabilitado: compactadoAqui, acao: excluirSelecionado },
      { separador: true },
    );

    if (compactadoAqui) {
      itens.push({ rotulo: t('menu.extrairSelecionadosAqui'), acao: () => extrairCompactado(selecao, { aqui: true }) });
      itens.push({ rotulo: t('menu.extrairParaPasta'), acao: () => extrairCompactado(selecao, { aqui: false }) });
      itens.push({ separador: true });
    }

    if (temVideo) {
      const videos = selecao.filter((i) => !(i.Pasta ?? i.pasta) && fmt.ehVideo(i.Nome ?? i.nome));

      itens.push({
        rotulo: videos.length > 1 ? t('menu.converterVarios', { n: videos.length }) : t('menu.converter'),
        acao: () => dialogs.converterVideo(videos, state.config),
      });

      itens.push({
        rotulo: t('menu.converterPara'),
        submenu: itensConverterPara(videos),
      });
    }

    const caminhoSequencia = primeiroQuadro.Caminho ?? primeiroQuadro.caminho;
    const sequencia = sequencias.get(caminhoSequencia);
    const podeSequencia = (umSo || Boolean(grupoSequencia))
      && fmt.podeSerSequencia(primeiroQuadro.Nome ?? primeiroQuadro.nome)
      && sequencia !== false;

    if (podeSequencia) {
      itens.push({
        rotulo: sequencia?.quadros
          ? t('menu.converterSequencia', { n: sequencia.quadros })
          : t('menu.converterSequenciaGenerica'),
        acao: () => dialogs.converterSequencia(primeiroQuadro, state.config),
      });
    }

    if (ehPasta && umSo) {
      itens.push(
        { rotulo: t('menu.registrarProjeto'), acao: () => dialogs.registrarProjeto(primeiro.Caminho ?? primeiro.caminho) },
        { rotulo: t('menu.pastasMaiores'), acao: () => call('app.novaJanela', { relatorio: primeiro.Caminho ?? primeiro.caminho }) },
        { rotulo: t('menu.criarPastasModelo'), acao: () => dialogs.pastasModelo(primeiro.Caminho ?? primeiro.caminho, recarregar) },
        { rotulo: t('menu.novo'), submenu: await submenuNovo(primeiro.Caminho ?? primeiro.caminho) },
      );
    }

    // Compactado: abrir como pasta e extrair (o arquivo continua no disco).
    const compactados = selecao.filter((i) => !(i.Pasta ?? i.pasta) && fmt.ehCompactado(i.Nome ?? i.nome));
    if (compactados.length > 0) {
      itens.push({ separador: true });

      if (umSo) {
        itens.push({
          rotulo: t('menu.abrirComoPasta'),
          acao: () => navegar(`${compactados[0].Caminho ?? compactados[0].caminho}\\`),
        });
      }

      itens.push({
        rotulo: t('menu.extrairAqui'),
        acao: () => extrairCompactado(compactados, { aqui: true }),
      });

      itens.push({
        rotulo: t('menu.extrairParaPasta'),
        acao: () => extrairCompactado(compactados, { aqui: false }),
      });
    }

    itens.push({ separador: true });
    itens.push({
      rotulo: t('menu.copiarCaminho'),
      acao: () => navigator.clipboard?.writeText(selecao.map((i) => i.Caminho ?? i.caminho).join('\n')),
    });
  } else {
    // Dentro de um compactado não se cria nem se cola: só se extrai.
    const compactado = fmt.dentroDeCompactado(state.caminho);

    if (compactado) {
      itens.push({ rotulo: t('menu.extrairTudoAqui'), acao: () => extrairCompactado([{ caminho: state.caminho }], { aqui: true }) });
      itens.push({ rotulo: t('menu.extrairParaPasta'), acao: () => extrairCompactado([{ caminho: state.caminho }], { aqui: false }) });
    } else {
      itens.push({ rotulo: t('menu.novaPasta'), acao: () => novaPasta() });
      itens.push({ rotulo: t('menu.colar'), atalho: 'Ctrl+V', acao: colar });
    }

    itens.push({ separador: true });

    if (state.caminho && !compactado) {
      itens.push({ rotulo: t('menu.registrarProjeto'), acao: () => dialogs.registrarProjeto(state.caminho) });
      itens.push({ rotulo: t('menu.pastasMaiores'), acao: () => call('app.novaJanela', { relatorio: state.caminho }) });
      itens.push({ rotulo: t('menu.novoProjeto'), acao: () => dialogs.novoProjeto(state.caminho, criado) });
      itens.push({ rotulo: t('menu.novo'), submenu: await submenuNovo(state.caminho) });
    }
  }

  ui.menuContexto(evento.clientX, evento.clientY, itens);
}

function criado(caminho) {
  recarregar();
  if (caminho) navegar(caminho);
}

// ---------- ações ----------

/** "Extrair aqui" ou "extrair em pasta nova" de dentro de um compactado. */
async function extrairCompactado(itens, { aqui }) {
  const caminhos = itens.map((i) => i.Caminho ?? i.caminho);
  const alvo = caminhos[0];
  if (!alvo) return;

  let nomePasta = null;
  if (!aqui) {
    const sugestao = fmt.nomearArquivo(alvo).replace(/\.[^.\\]+$/, '');
    nomePasta = await dialogs.pedirTexto({
      titulo: t('menu.extrairParaPasta'),
      rotulo: t('pasta.nome'),
      valor: sugestao,
    });
    if (!nomePasta) return;
  }

  try {
    const resultado = await call('fs.extrair', { caminho: alvo, caminhos, nomePasta });
    if (!resultado?.ok) {
      ui.toast(resultado?.erro ?? t('erro.geral', { mensagem: '—' }), 'erro');
      return;
    }

    ui.toast(t('toast.extraido', { n: resultado.total, pasta: fmt.nomearArquivo(resultado.destino) }), 'ok', 5000);

    // Extraiu para a pasta que está aberta: a grade já pode mostrar.
    if (state.caminho && !fmt.dentroDeCompactado(state.caminho)) recarregar();
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }
}

async function novaPasta(pai = state.caminho) {
  if (!pai) return;

  try {
    // Como no Explorer: a pasta nasce como "Nova pasta" e o nome é editado nela.
    const resultado = await call('fs.mkdir', { pai, nome: '' });
    const caminho = resultado?.caminho;
    if (!caminho) return;

    await navegar(pai, { historico: false });

    state.selecao = new Set([caminho]);
    state.ancora = itensAtuais().findIndex((i) => (i.Caminho ?? i.caminho) === caminho);
    aplicarSelecao();

    if (!iniciarRenomeacaoInline(caminho)) {
      ui.toast(t('toast.pastaCriada', { nome: fmt.nomearArquivo(caminho) }), 'ok');
    }
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }
}

async function criarPasta(pai, nome) {
  try {
    const resultado = await call('fs.mkdir', { pai, nome });
    ui.toast(t('toast.pastaCriada', { nome: fmt.nomearArquivo(resultado.caminho) }), 'ok');
    recarregar();
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }
}

/** Submenu "Novo": pastas do modelo que fazem sentido dentro desta pasta. */
async function submenuNovo(pasta) {
  const itens = [{ rotulo: t('menu.pastaEmBranco'), acao: () => novaPasta(pasta) }];

  let filhos = [];
  let temQuadro = false;
  try {
    const resposta = await call('project.filhosModelo', { caminho: pasta });
    filhos = resposta?.filhos ?? [];
    temQuadro = resposta?.quadro === true;
  } catch {
    filhos = [];
  }

  // Quadro vale em qualquer pasta: o nome define a pasta e o diálogo deixa escolher o que vai dentro.
  if (temQuadro) {
    itens.push({ rotulo: t('menu.novoQuadro'), acao: () => dialogs.novoQuadro(pasta, recarregar) });
  }

  if (filhos.length) {
    itens.push({ separador: true });
    for (const filho of filhos) {
      itens.push({
        rotulo: filho.existe ? `${filho.nome} — ${t('menu.jaExiste')}` : filho.nome,
        desabilitado: filho.existe,
        acao: () => criarPasta(pasta, filho.nome),
      });
    }
  }

  return itens;
}

async function renomearSelecionado() {
  const [item] = selecionados();
  if (!item || selecionados().length !== 1) return;

  const caminho = item.Caminho ?? item.caminho;
  const nomeAtual = item.Nome ?? item.nome;

  cancelarRenomearAtrasado();
  if (iniciarRenomeacaoInline(caminho)) return;

  // Item fora da parte desenhada (lista virtualizada): o diálogo resolve.
  const novo = await dialogs.pedirTexto({
    titulo: t('menu.renomear'),
    rotulo: t('projeto.nome'),
    valor: nomeAtual,
  });

  if (!novo || novo === nomeAtual) return;

  try {
    preview.liberar([caminho]);
    await call('fs.liberar', { caminhos: [caminho] }).catch(() => {});
    await call('fs.rename', { caminho, novoNome: novo });
    ui.toast(t('toast.renomeado', { nome: novo }), 'ok');
    recarregar();
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }
}

async function excluirSelecionado() {
  const selecao = selecionados();
  if (selecao.length === 0) return;

  const ok = await dialogs.confirmar({
    titulo: t('menu.excluir'),
    mensagem: selecao.length === 1
      ? fmt.nomearArquivo(selecao[0].Caminho ?? selecao[0].caminho)
      : `${selecao.length} itens`,
    perigo: true,
  });

  if (!ok) return;

  const caminhos = selecao.map((i) => i.Caminho ?? i.caminho);

  try {
    // O player segura o arquivo aberto no ffmpeg: sem soltar, o Windows recusa.
    preview.liberar(caminhos);
    await call('fs.liberar', { caminhos }).catch(() => {});
    await new Promise((r) => setTimeout(r, 150));

    await call('fs.delete', { caminhos });
    ui.toast(t('toast.excluido', { n: selecao.length }), 'ok');
    limparSelecao();
    preview.limpar();
    recarregar();
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }
}

function copiar() {
  const selecao = selecionados();
  if (selecao.length === 0) return;
  const caminhos = selecao.map((i) => i.Caminho ?? i.caminho);

  // De dentro de um compactado: o host extrai para um temporário e o resto do app
  // (colar, arrastar, converter) segue trabalhando com arquivos de verdade.
  if (fmt.dentroDeCompactado(state.caminho)) {
    copiarDeCompactado(caminhos, selecao.length).catch((erro) => {
      ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
    });
    return;
  }

  state.clip = { caminhos, recortar: false };
  state.cortados.clear();
  aplicarSelecao();
  call('fs.clipboardSet', { caminhos: state.clip.caminhos }).catch(() => {});
  ui.toast(t('toast.copiado', { n: selecao.length }), 'ok', 2200);
}

async function copiarDeCompactado(caminhos, quantidade) {
  ui.toast(t('toast.extraindoCopia', { n: quantidade }), 'info', 1800);

  const resposta = await call('fs.extrairTemporario', { caminhos });
  const reais = resposta?.caminhos ?? [];
  if (reais.length === 0) return;

  state.clip = { caminhos: reais, recortar: false };
  state.cortados.clear();
  aplicarSelecao();
  call('fs.clipboardSet', { caminhos: reais }).catch(() => {});
  ui.toast(t('toast.copiado', { n: reais.length }), 'ok', 2200);
}

function recortar() {
  const selecao = selecionados();
  if (selecao.length === 0) return;

  // Não existe "recortar" dentro de um compactado: o conteúdo é somente leitura.
  if (fmt.dentroDeCompactado(state.caminho)) {
    copiar();
    return;
  }

  const caminhos = selecao.map((i) => i.Caminho ?? i.caminho);
  state.clip = { caminhos, recortar: true };
  state.cortados = new Set(caminhos);
  aplicarSelecao();
  call('fs.clipboardSet', { caminhos }).catch(() => {});
  ui.toast(t('toast.copiado', { n: selecao.length }), 'ok', 2200);
}

export async function colar() {
  if (!state.caminho) return;

  let caminhos = state.clip.caminhos;
  let recortarItens = state.clip.recortar;

  if (caminhos.length === 0) {
    try {
      const resposta = await call('fs.clipboardGet');
      caminhos = resposta?.caminhos ?? [];
    } catch {
      caminhos = [];
    }
    recortarItens = false;
  }

  if (caminhos.length === 0) {
    ui.toast(t('toast.nadaParaColar'), 'aviso');
    return;
  }

  await colarCaminhos(caminhos, recortarItens);
}

async function colarCaminhos(caminhos, recortarItens, destinoExplicito = null) {
  const destino = destinoExplicito ?? state.caminho;
  const opId = `colar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const videos = caminhos.filter((c) => fmt.ehVideo(c));
  const converterConfigurado = videos.length > 0 && state.config.ConverterVideoAoColar !== false;

  let converter = converterConfigurado;

  if (converterConfigurado && state.config.PerguntarAntesDeConverter !== false) {
    const escolha = await dialogs.confirmarConversao(videos, caminhos.length, state.config);
    if (!escolha) return;

    if (escolha.naoPerguntar) {
      state.config.PerguntarAntesDeConverter = false;
      call('settings.save', state.config).catch(() => {});
    }

    // "Colar original": o arquivo entra como está, sem reencode.
    converter = escolha.acao === 'converter';
  }

  try {
    if (converter) {
      const card = ui.progresso({ id: opId, titulo: t('progresso.convertendo'), subtitulo: '' });
      card.aoCancelar = () => call('media.cancel', { opId }).catch(() => {});

      try {
        const resultado = await call('media.paste', { origens: caminhos, destino, opId });
        card.fechar(400);

        if (resultado?.erros?.length) {
          ui.toast(resultado.erros[0], 'erro', 9000);
        }

        const convertidos = resultado?.convertidos?.length ?? 0;
        const copiados = resultado?.copiados?.length ?? 0;
        if (convertidos + copiados > 0) {
          ui.toast(t('toast.colado', { n: convertidos + copiados }), 'ok', 2600);
        }

        // Recortar + converter: o original sai depois que a conversao deu certo.
        if (recortarItens && convertidos > 0 && copiados === 0) {
          await call('fs.delete', { caminhos }).catch(() => {});
        }
      } finally {
        // Nunca deixa card pendurado, mesmo se a chamada falhar.
        card.fechar(600);
      }
    } else if (recortarItens) {
      const card = ui.progresso({ id: opId, titulo: t('progresso.movendo', { n: caminhos.length }) });
      card.aoCancelar = () => call('fs.cancelar', { opId }).catch(() => {});

      // Solta o arquivo que a prévia estiver a usar, senão o Windows recusa mover.
      preview.liberar(caminhos);
      await call('fs.liberar', { caminhos }).catch(() => {});
      await new Promise((r) => setTimeout(r, 150));

      const resultado = await call('fs.move', { origens: caminhos, destino, opId });
      card.fechar(0);

      const movidos = resultado?.movidos ?? 0;
      const erros = resultado?.erros ?? [];

      if (movidos > 0) {
        ui.toast(t('toast.colado', { n: movidos }), 'ok', 2600);
      }

      if (erros.length > 0) {
        ui.toast(t('erro.mover', { n: erros.length, erro: erros[0] }), 'erro', 9000);
      }
    } else {
      const card = ui.progresso({ id: opId, titulo: t('progresso.copiando', { n: caminhos.length }) });
      card.aoCancelar = () => call('fs.cancelar', { opId }).catch(() => {});
      const resultado = await call('fs.copy', { origens: caminhos, destino, opId });
      card.fechar(0);

      const erros = resultado?.erros ?? [];
      if (erros.length > 0) {
        ui.toast(t('erro.copiar', { n: erros.length, erro: erros[0] }), 'erro', 9000);
      }
    }
  } catch (erro) {
    ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
  }

  state.clip = { caminhos: [], recortar: false };
  state.cortados.clear();
  recarregar();

  // A operação terminou (e ela pode ter aberto diálogos): agora as outras janelas podem
  // se atualizar. A origem de um arraste só vê o que saiu da pasta dela depois disto.
  call('dir.atualizarTudo').catch(() => {});
}

// ---------- busca ----------

function aoDigitarBusca() {
  const termo = buscaInput.value.trim();
  btnLimparBusca.hidden = termo.length === 0;

  clearTimeout(temporizadorBusca);
  temporizadorBusca = setTimeout(() => {
    if (termo.length === 0) {
      sairDaBusca();
    } else {
      iniciarBusca(termo);
    }
  }, 320);
}

async function iniciarBusca(termo) {
  if (state.busca.opId) {
    call('search.cancel', { opId: state.busca.opId }).catch(() => {});
  }

  const opId = `busca-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  state.busca = { ativa: true, termo, opId, resultados: [], pastas: 0, carregando: true };
  state.selecao.clear();
  area.scrollTop = 0;
  desenhar();
  atualizarStatus();

  try {
    await call('search.start', { raiz: state.caminho, texto: termo, opId });
  } catch (erro) {
    if (!String(erro.message).includes('cancelada')) {
      ui.toast(t('erro.geral', { mensagem: erro.message }), 'erro');
    }
  } finally {
    if (state.busca.opId === opId) {
      state.busca.carregando = false;
      ordenarListas();
      desenhar();
    }
  }
}

function sairDaBusca({ silencioso = false } = {}) {
  if (state.busca.opId && !silencioso) {
    call('search.cancel', { opId: state.busca.opId }).catch(() => {});
  }

  const estavaAtiva = state.busca.ativa;
  state.busca = { ativa: false, termo: '', opId: null, resultados: [], pastas: 0, carregando: false };
  buscaInput.value = state.busca.termo;
  btnLimparBusca.hidden = true;

  if (estavaAtiva && !silencioso) {
    ordenarListas();
    desenhar();
  }
}

// ---------- visualização ----------

const VISOES = ['grade', 'combinado', 'lista'];

const ICONES_VISAO = {
  lista: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16" /></svg>',
  grade: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  // Shaderball: a esfera com a concavidade e o pé — bem diferente da grade de quadrados.
  combinado: '<svg viewBox="0 0 24 24"><circle cx="12" cy="10" r="7.6"/><path d="M8.4 7.6a5.4 5.4 0 0 1 3.6-2.4"/><path d="M8.8 19.8h6.4"/></svg>',
};

/** O ícone do botão é o da visão atual (lista, miniaturas ou combinada). */
export function aplicarIconeVisao() {
  const botao = document.getElementById('btn-visualizacao');
  if (!botao) return;

  botao.innerHTML = ICONES_VISAO[state.visao] ?? ICONES_VISAO.grade;
  botao.classList.toggle('ativo', state.visao === 'lista');
  botao.title = t(`acoes.visualizacao.${state.visao}`);
}

function alternarVisao() {
  const proxima = VISOES[(VISOES.indexOf(state.visao) + 1) % VISOES.length];
  state.visao = proxima;
  localStorage.setItem('cvexplorer:visao', proxima);
  aplicarIconeVisao();

  if (proxima !== 'lista') {
    cabecalhoEl.hidden = true;
  }

  area.scrollTop = 0;
  desenhar();
}

// ---------- teclado ----------

function aoTeclar(evento) {
  // Diálogo aberto: as teclas são dele (Enter confirma, Escape fecha) — sem abrir arquivos por baixo.
  if (document.getElementById('modal-raiz')?.firstElementChild) {
    return;
  }

  cancelarRenomearAtrasado();

  const alvo = evento.target;
  const digitando = alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.isContentEditable);

  if (evento.key === 'F2' && !digitando) {
    evento.preventDefault();
    renomearSelecionado();
    return;
  }

  if (digitando) return;

  const ctrl = evento.ctrlKey || evento.metaKey;

  if (ctrl && evento.key.toLowerCase() === 'l') {
    evento.preventDefault();
    entrarEdicaoEndereco();
    return;
  }

  if (ctrl && evento.key.toLowerCase() === 'c') { evento.preventDefault(); copiar(); return; }
  if (ctrl && evento.key.toLowerCase() === 'x') { evento.preventDefault(); recortar(); return; }
  if (ctrl && evento.key.toLowerCase() === 'v') { evento.preventDefault(); colar(); return; }
  if (ctrl && evento.key.toLowerCase() === 'a') {
    evento.preventDefault();
    state.selecao = new Set(itensAtuais().map((i) => i.Caminho ?? i.caminho));
    aplicarSelecao();
    return;
  }
  if (ctrl && evento.key.toLowerCase() === 'f') {
    evento.preventDefault();
    buscaInput.focus();
    buscaInput.select();
    return;
  }
  if (evento.key === 'Delete') { evento.preventDefault(); excluirSelecionado(); return; }
  if (evento.key === 'Enter') {
    const [primeiro] = selecionados();
    if (primeiro) { evento.preventDefault(); abrir(primeiro); }
    return;
  }
  if (evento.key === 'Backspace') { evento.preventDefault(); subir(); return; }

  // Barra de espaço: prévia rápida do item selecionado (o último, se houver vários).
  if (evento.key === ' ' && !ctrl && !evento.altKey) {
    const caminhos = [...state.selecao];
    const alvo = caminhos[caminhos.length - 1];
    if (!alvo) return;

    const item = itensAtuais().find((i) => (i.Caminho ?? i.caminho) === alvo);
    if (!item || item.Pasta) return;

    evento.preventDefault();
    call('app.previaRapida', { caminho: alvo }).catch(() => {});
    return;
  }
  if (evento.key === 'Escape') {
    if (state.busca.ativa) { buscaInput.value = ''; sairDaBusca(); }
    else { limparSelecao(); aplicarSelecao(); preview.limpar(); }
    return;
  }

  if (evento.key.startsWith('Arrow')) {
    moverSelecao(evento);
    return;
  }

  // Type-ahead: digitar vai direto para o item que combina (como no Explorer).
  if (!ctrl && !evento.altKey && evento.key.length === 1 && evento.key !== ' ') {
    evento.preventDefault();
    tratarDigitacao(evento.key);
  }
}

function moverSelecao(evento) {
  const itens = itensAtuais();
  if (itens.length === 0) return;
  evento.preventDefault();

  const selecao = selecionados();
  const atual = selecao.length > 0
    ? itens.findIndex((i) => (i.Caminho ?? i.caminho) === (selecao[0].Caminho ?? selecao[0].caminho))
    : -1;

  let incremento = 1;
  if (state.visao !== 'lista') {
    const largura = Math.max(96, state.grade);
    const colunas = Math.max(1, Math.floor((area.clientWidth - PAD * 2 - 8 + GAP) / (largura + GAP)));
    if (evento.key === 'ArrowUp') incremento = -colunas;
    if (evento.key === 'ArrowDown') incremento = colunas;
    if (evento.key === 'ArrowLeft') incremento = -1;
    if (evento.key === 'ArrowRight') incremento = 1;
  } else {
    if (evento.key === 'ArrowUp') incremento = -1;
    if (evento.key === 'ArrowDown') incremento = 1;
    if (evento.key === 'ArrowLeft') incremento = 0;
    if (evento.key === 'ArrowRight') incremento = 0;
  }

  const proximo = Math.max(0, Math.min(itens.length - 1, atual + incremento));
  const item = itens[proximo];
  if (!item) return;

  const caminho = item.Caminho ?? item.caminho;
  if (!evento.shiftKey) state.selecao.clear();
  state.selecao.add(caminho);
  state.ancora = proximo;

  aplicarSelecao();
  preview.mostrar(selecionados()).catch(() => {});

  const el = area.querySelector(`[data-caminho="${CSS.escape(caminho)}"]`);
  el?.scrollIntoView({ block: 'nearest' });
}

export function focoBusca() {
  buscaInput.focus();
  buscaInput.select();
}

// ---------- barra de endereço editável ----------

function iniciarEndereco() {
  const parametros = parametrosDuploClique('mouse');
  ui.duploClique(areaEndereco, () => entrarEdicaoEndereco(), {
    ms: parametros.intervalo,
    px: parametros.distancia,
    quando: (evento) => !evento.target.closest('.migalha, input'),
  });

  entradaEndereco.addEventListener('keydown', (evento) => {
    if (evento.key === 'Enter') {
      evento.preventDefault();
      irParaEndereco();
    } else if (evento.key === 'Escape') {
      evento.preventDefault();
      sairEdicaoEndereco();
    }
  });

  entradaEndereco.addEventListener('blur', sairEdicaoEndereco);
}

function entrarEdicaoEndereco() {
  if (!state.caminho) return;

  entradaEndereco.value = state.caminho;
  entradaEndereco.hidden = false;
  migalhas.hidden = true;
  entradaEndereco.focus();

  requestAnimationFrame(() => entradaEndereco.select());
}

function sairEdicaoEndereco() {
  entradaEndereco.hidden = true;
  migalhas.hidden = false;
}

async function irParaEndereco() {
  const bruto = entradaEndereco.value.trim().replace(/^"|"$/g, '');
  if (!bruto) {
    sairEdicaoEndereco();
    return;
  }

  try {
    const stat = await call('fs.stat', { caminho: bruto });
    if (!stat?.pasta) {
      ui.toast(t('endereco.invalido', { caminho: bruto }), 'aviso');
      return;
    }

    sairEdicaoEndereco();
    await navegar(bruto);
  } catch {
    ui.toast(t('endereco.invalido', { caminho: bruto }), 'aviso');
  }
}

// ---------- digitação rápida (type-ahead) ----------

function normalizarTexto(texto) {
  return (texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function tratarDigitacao(caractere) {
  const agora = Date.now();
  const novaSessao = agora - horaDigitacao > 900;

  bufferDigitacao = novaSessao ? caractere : bufferDigitacao + caractere;
  horaDigitacao = agora;
  mostrarPillDigitacao(bufferDigitacao);

  const itens = itensAtuais();
  if (itens.length === 0) return;

  const prefixo = normalizarTexto(bufferDigitacao);
  const atual = state.ancora ?? -1;
  // Primeira letra: avança para a próxima combinação. Refinando: mantém a atual.
  const inicio = atual < 0 ? 0 : (novaSessao ? atual + 1 : atual);

  for (let passo = 0; passo < itens.length; passo++) {
    const indice = (inicio + passo) % itens.length;
    const nome = normalizarTexto(itens[indice].Nome ?? itens[indice].nome);
    if (nome.startsWith(prefixo)) {
      selecionarIndice(indice);
      return;
    }
  }
}

function mostrarPillDigitacao(texto) {
  pillDigitacao.textContent = texto;
  pillDigitacao.hidden = false;

  clearTimeout(temporizadorDigitacao);
  temporizadorDigitacao = setTimeout(() => {
    pillDigitacao.hidden = true;
    bufferDigitacao = '';
  }, 1200);
}

function selecionarIndice(indice) {
  const itens = itensAtuais();
  const item = itens[indice];
  if (!item) return;

  const caminho = item.Caminho ?? item.caminho;
  state.selecao.clear();
  state.selecao.add(caminho);
  state.ancora = indice;

  rolarAteIndice(indice, itens, caminho);
  aplicarSelecao();
  preview.mostrar(selecionados()).catch(() => {});
}

/**
 * Traz o item para a área visível. A grade é virtualizada — o item pode nem existir no
 * DOM —, então a posição sai do índice; depois de rolar, o desenho é refeito para a
 * telha existir e o scrollIntoView só ajusta o resto.
 */
function rolarAteIndice(indice, itens, caminho) {
  const margem = 8;
  let topo = 0;
  let altura = 0;

  if (state.visao !== 'lista') {
    const disponivel = Math.max(120, area.clientWidth - PAD * 2);
    const larguraMinima = Math.max(96, state.grade);
    const colunas = Math.max(1, Math.floor((disponivel + GAP) / (larguraMinima + GAP)));
    const larguraTelha = Math.max(72, (disponivel - (colunas - 1) * GAP) / colunas);
    const alturaLinha = larguraTelha + 38 + GAP;

    topo = PAD + Math.floor(indice / colunas) * alturaLinha;
    altura = alturaLinha;
  } else {
    topo = PAD + indice * 28;
    altura = 28;
  }

  if (topo < area.scrollTop + margem) {
    area.scrollTop = Math.max(0, topo - margem);
  } else if (topo + altura > area.scrollTop + area.clientHeight - margem) {
    area.scrollTop = topo + altura - area.clientHeight + margem;
  }

  desenhar();
  area.querySelector(`[data-caminho="${CSS.escape(caminho)}"]`)?.scrollIntoView({ block: 'nearest' });
}
