import { call } from './bridge.js';
import { t } from './i18n.js';
import * as fmt from './format.js';
import * as ui from './ui.js';
import * as thumbs from './thumbnails.js';
import * as saidaAudio from './saidaAudio.js';
import * as materiais from './materiais.js';
import * as material3d from './material3d.js';
import * as repeticaoTextura from './repeticaoTextura.js';
import * as deslocamentoTextura from './deslocamentoTextura.js';
import * as ajustesPrevia from './ajustesPrevia.js';
import * as texturaComprimida from './texturaComprimida.js';

const painel = document.getElementById('preview');
const divisor = document.getElementById('divisor-preview');
const nomeEl = document.getElementById('preview-nome');
const corpoEl = document.getElementById('preview-corpo');
const metaEl = document.getElementById('preview-meta');
const tileBtn = document.getElementById('preview-tile');
const resetBtn = document.getElementById('preview-reset');
const maxBtn = document.getElementById('preview-max');
const repeticaoCampo = document.getElementById('preview-repeticao-campo');
const repeticao = document.getElementById('preview-repeticao');
const repeticaoValor = document.getElementById('preview-repeticao-valor');
const relevoCampo = document.getElementById('preview-deslocamento-campo');
const relevo = document.getElementById('preview-deslocamento');
const relevoValor = document.getElementById('preview-deslocamento-valor');

/** Seleção atual do inspetor (para o "Tile" e para descartar detecções atrasadas). */
let selecaoToken = 0;
let imagemAtual = null;
let deteccaoAtual = null;
let modoTile = false;

/** Estado do painel: maximizado (cobre a janela) e se há algo para mostrar. */
let maximizada = false;
let temConteudo = false;

const IMAGENS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tif', 'tiff', 'psd', 'psb', 'exr', 'hdr', 'tx', 'tga', 'dpx', 'dds', 'ktx2', 'pkm'];

const LARGURA_PADRAO = 320;
const LARGURA_MINIMA = 240;
const CHAVE_ABERTO = 'cvexplorer:previewAberto';
const CHAVE_MUDO = 'cvexplorer:previaMudo';
// Chave nova: a versão anterior guardava o maximizado do painel lateral aqui mesmo e
// deixava o inspetor cobrindo a pasta; com outro nome o valor antigo é ignorado.
const CHAVE_MAXIMIZADA = 'cvexplorer:inspetorMaximizado';

function mudoAtual() {
  try {
    return localStorage.getItem(CHAVE_MUDO) === '1';
  } catch {
    return false;
  }
}

/**
 * O painel fica sempre no lugar: abrir/fechar sozinho mudava a largura da grade e,
 * ao tentar dar duplo clique num item, o alvo se movia. Quem decide é o usuário
 * (botão da barra, o ⟩ do painel ou o divisor).
 */
export function alternar(forcar) {
  const abrir = forcar === undefined ? painel.hidden : Boolean(forcar);
  painel.hidden = !abrir;
  document.getElementById('btn-preview')?.classList.toggle('ativo', abrir);

  try {
    localStorage.setItem(CHAVE_ABERTO, abrir ? '1' : '0');
  } catch {
    // sem localStorage: só não persiste
  }

  // Ao abrir com algo para mostrar o inspetor já vem maximizado (preferência do ⤢).
  if (!abrir) definirMaximizada(false);
  else if (prefereMaximizada() && temConteudo) definirMaximizada(true);

  divisor.hidden = !abrir || maximizada;
  document.dispatchEvent(new CustomEvent('layout'));
  return abrir;
}

export function estaAberto() {
  return !painel.hidden;
}

/**
 * O inspetor maximizado cobre a janela abaixo da barra de título, como uma janela
 * maximizada. É opcional (botão ⤢): o painel lateral é o estado normal e o que a
 * preferência guarda é se o usuário deixou o ⤢ ligado.
 */
function prefereMaximizada() {
  try {
    return localStorage.getItem(CHAVE_MAXIMIZADA) === '1';
  } catch {
    return false;
  }
}

function atualizarBotaoMaximizada() {
  if (!maxBtn) return;
  maxBtn.textContent = maximizada ? '⤡' : '⤢';
  maxBtn.title = maximizada ? t('preview.restaurarPainel') : t('preview.maximizar');
  maxBtn.classList.toggle('ativo', maximizada);
}

function definirMaximizada(valor, { persistir = false, redesenhar = true } = {}) {
  if (persistir) {
    try {
      localStorage.setItem(CHAVE_MAXIMIZADA, valor ? '1' : '0');
    } catch {
      // sem localStorage: vale só nesta sessão
    }
  }

  if (maximizada === valor) {
    atualizarBotaoMaximizada();
    return;
  }

  maximizada = valor;
  painel.classList.toggle('maximizada', maximizada);
  divisor.hidden = painel.hidden || maximizada;
  atualizarBotaoMaximizada();
  document.dispatchEvent(new CustomEvent('layout'));

  // O tile muda de tamanho junto com o painel (512 no lateral, 1024 maximizado).
  if (redesenhar && !painel.hidden && modoTile && deteccaoAtual) {
    mostrarTile(++selecaoToken, { manterImagem: true });
  }
}

/**
 * Fecha o player se ele estiver a segurar um dos arquivos (o ffmpeg mantém o
 * arquivo aberto e o Windows recusa apagar/mover enquanto isso).
 */
export function liberar(caminhos) {
  const lista = (Array.isArray(caminhos) ? caminhos : [caminhos])
    .filter(Boolean)
    .map((c) => String(c).toLowerCase());

  if (!jogador || !lista.includes(String(jogador.caminho).toLowerCase())) {
    return false;
  }

  fecharJogador();
  limpar();
  return true;
}

/** Esconde o botão do tile e esquece o material da seleção anterior. */
function limparMaterial() {
  imagemAtual = null;
  deteccaoAtual = null;
  modoTile = false;
  if (tileBtn) {
    tileBtn.hidden = true;
    tileBtn.classList.remove('ativo');
  }
  if (repeticaoCampo) repeticaoCampo.hidden = true;
  if (relevoCampo) relevoCampo.hidden = true;
}

/**
 * Ajustes do tile (repetir a textura e, quando o material tem mapa de deslocamento,
 * a força do relevo): valem só com o tile na tela — a imagem crua não tem nem um nem outro.
 */
function atualizarRepeticaoUi() {
  if (repeticaoCampo) repeticaoCampo.hidden = !modoTile;
  if (repeticao) {
    repeticao.value = String(repeticaoTextura.ler());
    if (repeticaoValor) repeticaoValor.textContent = `${repeticao.value}×`;
  }

  const temRelevo = Boolean(modoTile && deteccaoAtual?.material?.slots?.some((slot) => slot.papel === 'displacement'));
  if (relevoCampo) relevoCampo.hidden = !temRelevo;
  if (relevo) {
    relevo.value = String(deslocamentoTextura.ler());
    if (relevoValor) relevoValor.textContent = `${relevo.value}%`;
  }
}

function atualizarBotaoTile() {
  if (!tileBtn) return;
  tileBtn.hidden = !deteccaoAtual;
  tileBtn.textContent = modoTile ? t('preview.verImagem') : t('preview.verTile');
  tileBtn.classList.toggle('ativo', modoTile);
  tileBtn.title = modoTile ? t('preview.tileVoltar') : t('preview.tileDica');
}

/**
 * Desenha o tile (shaderball) do material no corpo do inspetor. Maximizado o desenho
 * vai para 1024 px (o dobro do painel lateral); com `manterImagem` o tile que já está
 * na tela só é trocado quando o novo fica pronto.
 */
async function mostrarTile(token, { manterImagem = false } = {}) {
  if (!manterImagem || !corpoEl.querySelector('img.preview-tile')) {
    corpoEl.replaceChildren(spinner());
  }
  try {
    // EXR/TIF/TX são convertidos pelo host aqui, em paralelo.
    await materiais.garantirUrls(deteccaoAtual.material);
    if (token !== selecaoToken) return;

    const slots = deteccaoAtual.material.slots.filter((slot) => slot.url);
    if (slots.length === 0) throw new Error('material sem mapa legivel');

    const blob = await material3d.renderizarMiniatura(
      {
        lado: maximizada ? 1024 : 512,
        ladoTextura: 1024,
        slots,
        hdri: deteccaoAtual.hdri,
        exposicao: deteccaoAtual.exposicao ?? 0,
        repeticao: repeticaoTextura.ler(),
        deslocamento: deslocamentoTextura.ler() / 100,
      },
      (lado) => {
        const canvas = document.createElement('canvas');
        canvas.width = lado;
        canvas.height = lado;
        return canvas;
      },
    );

    if (token !== selecaoToken) return;

    const img = document.createElement('img');
    img.className = 'preview-tile';
    img.alt = deteccaoAtual.material.nome;
    img.src = URL.createObjectURL(blob);
    corpoEl.replaceChildren(img);
    atualizarRepeticaoUi();
  } catch (erro) {
    if (token === selecaoToken) {
      corpoEl.replaceChildren(placeholder(t('preview.semPreview')));
    }
    console.error('tile do material', erro?.message ?? erro);
  }
}

/** Troca o corpo do inspetor entre a imagem crua e o tile (shaderball) do material. */
async function alternarTile() {
  if (!deteccaoAtual || !imagemAtual) return;

  const token = ++selecaoToken;
  modoTile = !modoTile;
  atualizarBotaoTile();
  atualizarRepeticaoUi();

  if (!modoTile) {
    await mostrarImagem(imagemAtual.caminho, imagemAtual.nome);
    return;
  }

  await mostrarTile(token);
}

function spinner() {
  const el = document.createElement('div');
  el.className = 'spinner';
  return el;
}

/** A seleção é o conjunto inteiro de um material (a telha da visão combinada)? */
function cobreMaterial(items, material) {
  const arquivos = new Set((material.arquivos ?? []).map((a) => a.toLowerCase()));
  return items.length > 1 && items.every((i) => arquivos.has(String(i.Caminho ?? i.caminho).toLowerCase()));
}

/** A seleção são todos os quadros de uma sequência (a telha da visão combinada)? */
function cobreSequencia(items, sequencia) {
  const arquivos = new Set((sequencia.arquivos ?? []).map((a) => a.toLowerCase()));
  return items.length > 1 && items.every((i) => arquivos.has(String(i.Caminho ?? i.caminho).toLowerCase()));
}

/** Mostra o material selecionado por inteiro: o tile já aberto, com o botão para a imagem. */
async function mostrarMaterial(deteccao, items, token) {
  const material = deteccao.material;
  const modificado = items
    .map((i) => i.Modificado ?? i.modificado)
    .filter(Boolean)
    .sort()
    .pop();

  const item = {
    Nome: material.nome,
    Pasta: false,
    Tamanho: items.reduce((soma, i) => soma + (i.Tamanho ?? i.tamanho ?? 0), 0),
    Modificado: modificado,
  };

  fecharJogador();
  corpoEl.classList.remove('com-player');
  corpoEl.replaceChildren();
  metaEl.replaceChildren();
  limparMaterial();

  nomeEl.textContent = material.nome;
  nomeEl.title = material.principal;
  deteccaoAtual = deteccao;
  imagemAtual = { caminho: material.principal, nome: fmt.nomearArquivo(material.principal) };
  modoTile = true;
  atualizarBotaoTile();

  await mostrarTile(token);
  if (token !== selecaoToken) return;
  await preencherMeta(item, material.principal, fmt.extensao(material.principal));
}

/**
 * Sequência de imagens (telha da visão combinada): mostra o primeiro quadro e a faixa
 * de quadros na ficha, como se fosse um arquivo só.
 */
async function mostrarSequencia(sequencia, items, token) {
  const primeiro = sequencia.principal;
  const nome = materiais.nomeDaSequencia(sequencia);
  const caminho = `${fmt.pastaDe(primeiro)}\\${nome}`;

  fecharJogador();
  corpoEl.classList.remove('com-player');
  corpoEl.replaceChildren();
  metaEl.replaceChildren();
  limparMaterial();

  nomeEl.textContent = nome;
  nomeEl.title = caminho;
  imagemAtual = { caminho: primeiro, nome };

  await mostrarImagem(primeiro, nome);
  if (token !== selecaoToken) return;

  const modificado = items
    .map((i) => i.Modificado ?? i.modificado)
    .filter(Boolean)
    .sort()
    .pop();

  const item = {
    Nome: nome,
    Pasta: false,
    Tamanho: items.reduce((soma, i) => soma + (i.Tamanho ?? i.tamanho ?? 0), 0),
    Modificado: modificado,
  };

  await preencherMeta(item, caminho, fmt.extensao(nome), [
    [
      t('preview.faixaQuadros'),
      t('preview.quadrosValor', { faixa: faixaDaSequencia(sequencia), n: sequencia.quadros }),
    ],
  ]);
}

/** Faixa de quadros como aparece no nome: `0001–0010`. */
function faixaDaSequencia(sequencia) {
  const primeiro = String(sequencia.primeiro).padStart(sequencia.digitos, '0');
  const ultimo = String(sequencia.ultimo).padStart(sequencia.digitos, '0');
  return primeiro === ultimo ? primeiro : `${primeiro}–${ultimo}`;
}

/** Estado vazio: nada selecionado (o painel continua visível). */
export function limpar() {
  selecaoToken++;
  temConteudo = false;
  fecharJogador();
  corpoEl.classList.remove('com-player');
  nomeEl.textContent = '';
  nomeEl.title = '';
  corpoEl.replaceChildren(placeholder(t('preview.selecione')));
  metaEl.replaceChildren();
  limparMaterial();
  definirMaximizada(false);
}

export async function mostrar(items) {
  selecaoToken++;
  const token = selecaoToken;

  temConteudo = items.length > 0;
  if (temConteudo && !painel.hidden && prefereMaximizada()) {
    // O conteúdo ainda vai ser trocado: quem desenha é o fluxo desta seleção.
    definirMaximizada(true, { redesenhar: false });
  }

  if (items.length !== 1) {
    limparMaterial();
    if (items.length > 1) {
      // Vários itens: se são as texturas de um mesmo material (telha combinada),
      // o inspetor mostra o tile; se são os quadros de uma sequência, mostra o
      // primeiro quadro; senão cai no aviso de seleção múltipla.
      const caminho = items[0].Caminho ?? items[0].caminho;
      const deteccao = await call('mat.detectar', { caminho }).catch(() => null);
      if (token !== selecaoToken) return;

      if (deteccao?.material && cobreMaterial(items, deteccao.material)) {
        await mostrarMaterial(deteccao, items, token);
        return;
      }

      const sequencia = materiais.sequenciaDoCaminho(caminho);
      if (sequencia && cobreSequencia(items, sequencia)) {
        await mostrarSequencia(sequencia, items, token);
        return;
      }

      fecharJogador();
      corpoEl.classList.remove('com-player');
      nomeEl.textContent = `${items.length} itens`;
      nomeEl.title = '';
      corpoEl.replaceChildren(placeholder(t('preview.somenteUm')));
      metaEl.replaceChildren();
    } else {
      limpar();
    }
    return;
  }

  const item = items[0];
  const caminho = item.Caminho ?? item.caminho;
  const nome = item.Nome ?? item.nome;
  const ehPasta = item.Pasta ?? item.pasta;
  const ext = fmt.extensao(nome);

  nomeEl.textContent = nome;
  nomeEl.title = caminho;
  fecharJogador();
  corpoEl.classList.remove('com-player');
  corpoEl.replaceChildren();
  metaEl.replaceChildren();
  limparMaterial();

  if (ehPasta) {
    corpoEl.appendChild(placeholder(t('preview.selecione')));
    return;
  }

  corpoEl.appendChild(spinner());

  let dimensoes = null;

  if (IMAGENS.includes(ext)) {
    dimensoes = await mostrarImagem(caminho, nome);
    imagemAtual = { caminho, nome };

    // Textura que faz parte de um material: habilita o "Tile" (shaderball) e mostra
    // os mapas do conjunto na ficha, como o resto dos metadados.
    if (token === selecaoToken) {
      const deteccao = await call('mat.detectar', { caminho }).catch(() => null);
      if (token !== selecaoToken) return;
      deteccaoAtual = deteccao?.material ? deteccao : null;
      atualizarBotaoTile();
    }
  } else if (fmt.ehVideo(nome)) {
    await mostrarVideo(item, caminho, nome);
  } else {
    corpoEl.replaceChildren(placeholder(t('preview.semPreview')));
  }

  if (token !== selecaoToken) return;
  const extras = dimensoes
    ? [[t('preview.dimensoes'), `${dimensoes.largura} × ${dimensoes.altura}`]]
    : [];
  await preencherMeta(item, caminho, ext, extras);
}

async function mostrarImagem(caminho, nome) {
  try {
    // .ktx2/.pkm são texturas comprimidas: Magick não abre esses contêineres, então a
    // imagem é desenhada aqui (KTX2Loader/ETC2) e devolve também as dimensões reais.
    if (texturaComprimida.eh(nome)) {
      const previa = await texturaComprimida.previaDoCaminho(caminho, 1800);
      const img = document.createElement('img');
      img.src = previa.dataUrl;
      img.alt = nome;
      corpoEl.replaceChildren(img);
      return { largura: previa.largura, altura: previa.altura };
    }

    // O host devolve bytes já redimensionados: funciona com PSD, EXR, TIFF, SVG...
    const resposta = await call('fs.preview', { caminho, max: 1800 });
    if (!resposta?.dados) {
      corpoEl.replaceChildren(placeholder(t('preview.semPreview')));
      return null;
    }

    const img = document.createElement('img');
    img.src = `data:${resposta.mime};base64,${resposta.dados}`;
    img.alt = nome;
    corpoEl.replaceChildren(img);
    return null;
  } catch {
    corpoEl.replaceChildren(placeholder(t('preview.semPreview')));
    return null;
  }
}

async function mostrarVideo(item, caminho, nome) {
  fecharJogador();

  const poster = thumbs.emCache(item);

  const container = document.createElement('div');
  container.className = 'player';
  corpoEl.classList.add('com-player');

  const video = document.createElement('video');
  video.preload = 'auto';
  video.playsInline = true;
  // Sem `loop` nativo: o fluxo é uma sessão de uso único e reler a URL já encerrada
  // derruba a reprodução. O reinício é feito em `abrirFluxo` no evento `ended`.
  video.loop = false;
  if (poster) video.poster = poster;

  const controles = document.createElement('div');
  controles.className = 'player-controles';

  const botaoTocar = document.createElement('button');
  botaoTocar.className = 'player-btn';
  botaoTocar.title = t('player.tocar');
  botaoTocar.textContent = '▶';

  const barra = document.createElement('input');
  barra.type = 'range';
  barra.className = 'player-barra';
  barra.min = '0';
  barra.max = '1000';
  barra.value = '0';
  barra.step = '1';

  const tempo = document.createElement('span');
  tempo.className = 'player-tempo';
  tempo.textContent = '00:00 / 00:00';

  const botaoSom = document.createElement('button');
  botaoSom.className = 'player-btn';
  botaoSom.title = t('player.som');
  botaoSom.textContent = '🔊';

  const seletorSaida = saidaAudio.montarSeletor({ video });

  const externo = document.createElement('button');
  externo.className = 'player-btn';
  externo.title = t('preview.abrirPlayer');
  externo.textContent = '↗';
  externo.addEventListener('click', () => call('fs.open', { caminho }).catch(() => {}));

  // Quadro que aparece no lugar do vídeo enquanto a barra é arrastada.
  const quadro = document.createElement('img');
  quadro.className = 'player-quadro';
  quadro.alt = '';

  controles.append(botaoTocar, barra, tempo, botaoSom, seletorSaida, externo);
  container.append(video, quadro, controles);
  corpoEl.replaceChildren(container);

  video.muted = mudoAtual();
  saidaAudio.aplicar(video, saidaAudio.escolhida());

  const atualizarSom = () => {
    if (video.muted) {
      botaoSom.textContent = '🔇';
      botaoSom.title = t('player.semSom');
    } else {
      botaoSom.textContent = '🔊';
      botaoSom.title = t('player.som');
    }
    botaoSom.classList.toggle('ativo', video.muted);
  };

  botaoSom.addEventListener('click', () => {
    video.muted = !video.muted;
    try {
      localStorage.setItem(CHAVE_MUDO, video.muted ? '1' : '0');
    } catch {
      // sem localStorage: só não persiste
    }
    atualizarSom();
  });

  video.addEventListener('volumechange', atualizarSom);
  atualizarSom();

  jogador = {
    caminho,
    video,
    quadro,
    id: null,
    midiaId: null,
    nativo: false,
    inicio: 0,
    duracao: 0,
    tocando: false,
    reinicios: 0,
    botao: botaoTocar,
    barra,
    tempo,
  };

  botaoTocar.addEventListener('click', () => {
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  });

  video.addEventListener('play', () => atualizarBotao(true));
  video.addEventListener('pause', () => atualizarBotao(false));
  video.addEventListener('ended', () => {
    if (jogador?.video === video) abrirFluxo(jogador.caminho, 0, true);
  });
  video.addEventListener('timeupdate', () => atualizarTempo());
  video.addEventListener('durationchange', () => {
    // No modo direto a duração vem do próprio arquivo.
    if (jogador?.nativo && Number.isFinite(video.duration)) {
      jogador.duracao = video.duration;
    }
    atualizarTempo();
  });
  video.addEventListener('error', () => {
    // Um tropeço no fluxo (trecho perto do fim, pedaço truncado) não pode derrubar a
    // prévia inteira: reabre no ponto pedido e só desiste se repetir.
    const total = jogador?.duracao || 0;
    if (jogador?.video !== video || jogador.nativo || total <= 0 || jogador.reinicios >= 2) {
      corpoEl.replaceChildren(placeholder(t('preview.previaFalhou', { erro: 'fluxo de vídeo' })));
      corpoEl.appendChild(botaoExterno(caminho));
      return;
    }

    jogador.reinicios += 1;
    const pedido = (Number(barra.value) / 1000) * total;
    abrirFluxo(caminho, Math.min(pedido, Math.max(0, total - 1)), jogador.tocando).catch(() => {});
  });

  // Arrastar a barra atualiza o quadro na hora: dentro do trecho já baixado o próprio
  // <video> pula (o fluxo é all-intra); fora dele, um quadro do ffmpeg aparece por cima
  // — reiniciar o fluxo a cada movimento seria caro e aos trancos. Ao soltar, o vídeo
  // assume o ponto de vez.
  barra.addEventListener('input', () => {
    const total = jogador?.duracao || jogador?.video?.duration || 0;
    if (!total) return;

    const alvo = (Number(barra.value) / 1000) * total;
    jogador.arrastando = true;
    if (jogador.tempo) jogador.tempo.textContent = `${relogio(alvo)} / ${relogio(total)}`;

    if (jogador.nativo) {
      video.currentTime = alvo;
      return;
    }

    const deslocamento = alvo - jogador.inicio;
    if (deslocamento >= 0 && estaNoBuffer(deslocamento)) {
      video.currentTime = deslocamento;
      jogador.quadro.classList.remove('visivel');
      return;
    }

    pedirQuadro(alvo);
  });

  barra.addEventListener('change', async () => {
    const total = jogador.duracao || video.duration || 0;
    if (!total) return;

    const alvo = (Number(barra.value) / 1000) * total;
    jogador.arrastando = false;

    if (jogador.nativo) {
      video.currentTime = alvo;
      jogador.quadro.classList.remove('visivel');
      atualizarTempo();
      return;
    }

    const deslocamento = alvo - jogador.inicio;
    if (deslocamento >= 0 && estaNoBuffer(deslocamento)) {
      video.currentTime = deslocamento;
      jogador.quadro.classList.remove('visivel');
      atualizarTempo();
      return;
    }

    await abrirFluxo(caminho, alvo, !video.paused);
    jogador.quadro.classList.remove('visivel');
  });

  mostrarCarregando(t('preview.iniciando'));
  await abrirFluxo(caminho, 0, false);
}

let jogador = null;

function atualizarBotao(tocando) {
  if (!jogador) return;
  jogador.tocando = tocando;
  jogador.botao.textContent = tocando ? '❚❚' : '▶';
  jogador.botao.title = tocando ? t('player.pausar') : t('player.tocar');
}

function atualizarTempo() {
  if (!jogador?.video) return;
  const total = jogador.duracao || jogador.video.duration || 0;
  const atual = jogador.nativo
    ? (jogador.video.currentTime || 0)
    : Math.min(total, jogador.inicio + (jogador.video.currentTime || 0));
  jogador.tempo.textContent = `${relogio(atual)} / ${relogio(total)}`;
  if (total > 0) {
    jogador.barra.value = String(Math.round((atual / total) * 1000));
  }
}

/** O instante pedido já está no trecho que o navegador baixou? */
function estaNoBuffer(segundos) {
  const video = jogador?.video;
  if (!video?.buffered) return false;

  for (let i = 0; i < video.buffered.length; i++) {
    const inicio = video.buffered.start(i);
    const fim = video.buffered.end(i);
    // Margem no fim: o último pedaço pode ainda estar chegando.
    if (segundos >= inicio && segundos <= fim - 0.15) return true;
  }

  return false;
}

/**
 * Pede um quadro do instante e mostra por cima do vídeo. Um pedido por vez, sempre o
 * mais recente: durante o arraste o que importa é o último ponto, não a fila inteira.
 */
function pedirQuadro(segundos) {
  if (!jogador) return;

  jogador.quadroPendente = segundos;

  if (jogador.quadroEmCurso) {
    return;
  }

  const buscar = async () => {
    jogador.quadroEmCurso = true;
    try {
      while (jogador && jogador.quadroPendente !== null) {
        const alvo = jogador.quadroPendente;
        jogador.quadroPendente = null;

        const resposta = await call('media.quadro', { caminho: jogador.caminho, tempo: alvo, largura: 960 })
          .catch(() => null);

        if (!jogador || !resposta?.ok) break;

        jogador.quadro.src = `data:${resposta.mime};base64,${resposta.dados}`;
        jogador.quadro.classList.add('visivel');
      }
    } finally {
      if (jogador) jogador.quadroEmCurso = false;
    }
  };

  buscar().catch(() => {});
}

function relogio(segundos) {  const s = Math.max(0, Math.floor(segundos || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const resto = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(resto).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function mostrarCarregando(texto) {
  const caixa = document.createElement('div');
  caixa.className = 'previa-preparando';
  const rotulo = document.createElement('div');
  rotulo.className = 'placeholder';
  rotulo.textContent = texto;
  const spinner = document.createElement('div');
  spinner.className = 'spinner';
  caixa.append(spinner, rotulo);
  if (jogador?.video) {
    jogador.video.replaceWith(caixa);
    caixa.dataset.substituto = 'video';
  } else {
    corpoEl.replaceChildren(caixa);
  }
}

function restaurarVideo() {
  if (!jogador?.video) return;
  const substituto = corpoEl.querySelector('.previa-preparando');
  if (substituto) {
    substituto.replaceWith(jogador.video.closest('.player') ?? jogador.video);
  }
}

/** Pede ao host a mídia (original ou fluxo do ffmpeg) e liga no <video>. */
async function abrirFluxo(caminho, inicio, tocar) {
  if (jogador?.id) {
    call('media.playFechar', { id: jogador.id }).catch(() => {});
    jogador.id = null;
  }

  if (jogador?.midiaId) {
    call('media.playFechar', { midiaId: jogador.midiaId }).catch(() => {});
    jogador.midiaId = null;
  }

  const jaTemPlayer = Boolean(jogador?.video?.isConnected);
  if (!jaTemPlayer && !jogador?.video) mostrarCarregando(t('preview.iniciando'));

  let resposta;
  try {
    resposta = await call('media.play', { caminho, inicio });
  } catch (erro) {
    corpoEl.replaceChildren(placeholder(t('preview.previaFalhou', { erro: erro.message })));
    corpoEl.appendChild(botaoExterno(caminho));
    return;
  }

  if (!resposta?.ok) {
    corpoEl.replaceChildren(placeholder(t('preview.previaFalhou', { erro: resposta?.erro ?? '—' })));
    corpoEl.appendChild(botaoExterno(caminho));
    return;
  }

  jogador.nativo = Boolean(resposta.nativo);
  jogador.id = resposta.id ?? null;
  jogador.midiaId = resposta.midiaId ?? null;
  jogador.inicio = jogador.nativo ? 0 : inicio;
  jogador.duracao = resposta.duracao;
  restaurarVideo();

  const video = jogador.video;
  // Direto (Range no próprio arquivo) usa o loop do elemento; fluxo do ffmpeg é
  // sessão única e precisa de um novo pedido a cada volta (ver evento `ended`).
  video.loop = jogador.nativo;
  video.src = resposta.url;
  video.load();
  atualizarTempo();

  video.addEventListener('loadeddata', () => {
    if (jogador) jogador.reinicios = 0;
    if (tocar) video.play().catch(() => {});
  }, { once: true });
}

function fecharJogador() {
  if (jogador?.id) {
    call('media.playFechar', { id: jogador.id }).catch(() => {});
  }

  if (jogador?.midiaId) {
    call('media.playFechar', { midiaId: jogador.midiaId }).catch(() => {});
  }

  if (jogador?.video) {
    jogador.video.pause();
    jogador.video.removeAttribute('src');
    jogador.video.load();
  }

  jogador = null;
}

function botaoExterno(caminho) {
  const abrir = document.createElement('button');
  abrir.className = 'btn';
  abrir.textContent = t('preview.abrirPlayer');
  abrir.style.marginTop = '10px';
  abrir.addEventListener('click', () => call('fs.open', { caminho }).catch(() => {}));
  return abrir;
}

function placeholder(texto) {
  const el = document.createElement('div');
  el.className = 'placeholder';
  el.textContent = texto;
  return el;
}

function rotuloTipoPreview(item, ext) {
  if (item.Pasta ?? item.pasta) return t('coluna.pasta');
  return ext ? ext.toUpperCase() : '—';
}

async function preencherMeta(item, caminho, ext, extras = []) {
  const linhas = [];
  const tamanho = item.Tamanho ?? item.tamanho;
  const modificado = item.Modificado ?? item.modificado;

  if (!(item.Pasta ?? item.pasta)) {
    linhas.push([t('preview.tamanho'), fmt.bytes(tamanho)]);
  }

  linhas.push([t('preview.modificado'), fmt.data(modificado)]);

  const criado = item.Criacao ?? item.criacao;
  if (criado) linhas.push([t('coluna.criado'), fmt.data(criado)]);

  linhas.push([t('preview.tipo'), rotuloTipoPreview(item, ext)]);
  linhas.push(...extras);

  if (fmt.ehVideo(caminho)) {
    try {
      const info = await call('media.probe', { caminho });
      if (info?.info) {
        linhas.splice(1, 0, [t('preview.dimensoes'), `${info.info.Largura} × ${info.info.Altura}`]);
        linhas.splice(2, 0, [t('preview.duracao'), fmt.duracao(info.info.DuracaoSegundos)]);

        // Codec e o que ele carrega: é o que decide se dá para editar direto.
        const codec = [String(info.info.Codec ?? '').toUpperCase(), info.info.PixFmt]
          .filter(Boolean).join(' · ');
        if (codec) {
          linhas.push([t('preview.codec'), codec]);
        }
        linhas.push([t('preview.entrelacado'), info.info.Interlaced ? t('preview.sim') : t('preview.nao')]);
        linhas.push([t('preview.alpha'), info.info.TemAlpha ? t('preview.sim') : t('preview.nao')]);

        if (info.info.BitrateVideoMbps) {
          linhas.splice(3, 0, [t('preview.bitrate'), `${Number(info.info.BitrateVideoMbps).toFixed(0)} Mbps`]);
        }
      }
    } catch {
      // sem ffprobe: mostra o que já temos
    }
  }

  if (deteccaoAtual?.material) {
    linhas.push([t('preview.material'), deteccaoAtual.material.nome]);
    linhas.push([t('preview.mapas'), deteccaoAtual.material.slots.map((s) => s.papel).join(', ')]);
  }

  linhas.push([t('preview.caminho'), caminho]);

  for (const [rotulo, valor] of linhas) {
    const linha = document.createElement('div');
    linha.className = 'preview-linha';
    const a = document.createElement('span');
    a.textContent = rotulo;
    const b = document.createElement('span');
    b.textContent = valor ?? '—';
    linha.append(a, b);
    metaEl.appendChild(linha);
  }
}

/**
 * Volta os ajustes da prévia ao padrão: repetição, relevo, exposição/HDRI da prévia
 * 3D, HDRI/exposição do shaderball (gravados nas configurações do host) e a largura
 * do painel. O inspetor não muda de tamanho (maximizado/painel).
 */
async function resetarAjustes() {
  await ajustesPrevia.restaurar();
  aplicarLargura(LARGURA_PADRAO);

  atualizarRepeticaoUi();
  if (deteccaoAtual && modoTile) {
    mostrarTile(++selecaoToken);
  }

  ui.toast(t('preview.resetado'), 'ok', 2600);
}

export function iniciarPreview() {
  document.getElementById('preview-fechar').addEventListener('click', () => alternar(false));
  document.getElementById('btn-preview').addEventListener('click', () => alternar());
  tileBtn?.addEventListener('click', () => alternarTile());
  resetBtn?.addEventListener('click', () => resetarAjustes());

  // Maximizar/restaurar o inspetor (o estado fica guardado para a próxima abertura).
  maxBtn?.addEventListener('click', () => {
    const alvo = !maximizada;
    if (alvo && painel.hidden) alternar(true);
    definirMaximizada(alvo, { persistir: true });
  });

  // Duplo clique no conteúdo também maximiza/restaura, como numa janela (nos
  // controles do player e dos sliders o duplo clique é deles).
  corpoEl.addEventListener('dblclick', (evento) => {
    if (!temConteudo || evento.target.closest('button, input, select, label')) return;
    definirMaximizada(!maximizada, { persistir: true });
  });

  // Esc sai do maximizado antes de qualquer outra coisa (com o painel normal a tecla
  // continua indo para o explorador, que limpa a seleção).
  document.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Escape' || !maximizada) return;
    if (document.getElementById('modal-raiz')?.firstElementChild) return;
    evento.stopPropagation();
    definirMaximizada(false, { persistir: true });
  }, true);

  // Reprojeta a textura do shaderball: o tile é redesenhado com o novo tiling.
  repeticao?.addEventListener('input', () => {
    const vezes = repeticaoTextura.salvar(repeticao.value);
    repeticao.value = String(vezes);
    if (repeticaoValor) repeticaoValor.textContent = `${vezes}×`;
    if (deteccaoAtual && modoTile) {
      mostrarTile(++selecaoToken);
    }
  });

  // Força do relevo: também redesenha o tile com o novo deslocamento.
  relevo?.addEventListener('input', () => {
    const forca = deslocamentoTextura.salvar(relevo.value);
    relevo.value = String(forca);
    if (relevoValor) relevoValor.textContent = `${forca}%`;
    if (deteccaoAtual && modoTile) {
      mostrarTile(++selecaoToken);
    }
  });

  let abrir = true;
  try {
    abrir = localStorage.getItem(CHAVE_ABERTO) !== '0';
  } catch {
    // sem localStorage: abre por padrão
  }

  alternar(abrir);
  iniciarDivisor();
}

// ---------- largura da prévia ----------

function larguraMaxima() {
  return Math.max(LARGURA_MINIMA, window.innerWidth - 520);
}

function aplicarLargura(valor) {
  const largura = Math.min(larguraMaxima(), Math.max(LARGURA_MINIMA, valor));
  document.documentElement.style.setProperty('--w-preview', `${Math.round(largura)}px`);
  return largura;
}

function iniciarDivisor() {
  try {
    const salva = Number(localStorage.getItem(ajustesPrevia.CHAVE_LARGURA));
    if (Number.isFinite(salva) && salva > 0) {
      aplicarLargura(salva);
    }
  } catch {
    // preferencia corrompida: fica no padrao
  }

  divisor.addEventListener('pointerdown', (evento) => {
    if (evento.button !== 0) return;
    evento.preventDefault();
    evento.stopPropagation();

    const inicioX = evento.clientX;
    const larguraInicial = painel.getBoundingClientRect().width;
    let atual = larguraInicial;
    let arrastou = false;

    try { divisor.setPointerCapture(evento.pointerId); } catch { /* ponteiro sintetico */ }
    document.body.classList.add('redimensionando-preview');

    const mover = (e) => {
      const delta = inicioX - e.clientX;
      if (!arrastou && Math.abs(delta) < 2) return;
      arrastou = true;
      atual = aplicarLargura(larguraInicial + delta);
    };

    const soltar = () => {
      divisor.removeEventListener('pointermove', mover);
      divisor.removeEventListener('pointerup', soltar);
      divisor.removeEventListener('pointercancel', soltar);
      document.body.classList.remove('redimensionando-preview');
      try { divisor.releasePointerCapture(evento.pointerId); } catch { /* ja liberado */ }
      if (arrastou) {
        localStorage.setItem(ajustesPrevia.CHAVE_LARGURA, String(Math.round(atual)));
        document.dispatchEvent(new CustomEvent('layout'));
      }
    };

    divisor.addEventListener('pointermove', mover);
    divisor.addEventListener('pointerup', soltar);
    divisor.addEventListener('pointercancel', soltar);
  });

  divisor.addEventListener('dblclick', () => {
    localStorage.setItem(ajustesPrevia.CHAVE_LARGURA, String(LARGURA_PADRAO));
    aplicarLargura(LARGURA_PADRAO);
  });
}
