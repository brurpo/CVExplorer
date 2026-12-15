import { call } from './bridge.js';

/**
 * Miniaturas combinadas de material (shaderball).
 *
 * O host diz quais texturas da pasta formam cada material e se a miniatura já está no
 * cache da pasta; as que faltam são desenhadas em Web Workers (um shaderball PBR com
 * o HDRI pré-cozido em níveis de rugosidade) e gravadas de volta na pasta pelo host.
 */

const estado = {
  pasta: null,
  assinatura: null,
  grupos: [],
  hdri: null,
  exposicao: 0,
};

const emCache = new Map();
const falhas = new Set();
const pendentes = new Map();
const fila = [];
const renderizados = new Map();

let ativos = 0;
const MAX_SIMULTANEAS = 2;

// ---- grupos ----------------------------------------------------------------

export function pronto(pasta, assinatura) {
  return estado.pasta === pasta && estado.assinatura === assinatura;
}

export function grupos() {
  return estado.grupos;
}

export function grupoDoCaminho(caminho) {
  const alvo = (caminho ?? '').toLowerCase();
  return estado.grupos.find((g) => g.arquivos.some((a) => a.toLowerCase() === alvo)) ?? null;
}

/** Pede ao host o agrupamento da pasta e guarda o resultado. */
export async function carregar(pasta, assinatura) {
  const resposta = await call('mat.pasta', { pasta });
  estado.pasta = pasta;
  estado.assinatura = assinatura;
  estado.hdri = resposta?.hdri ?? null;
  estado.exposicao = resposta?.exposicao ?? 0;
  estado.grupos = (resposta?.grupos ?? []).map((g) => ({
    ...g,
    arquivos: g.arquivos ?? [],
    slots: g.slots ?? [],
  }));

  for (const grupo of estado.grupos) {
    if (grupo.cacheUrl) {
      emCache.set(chaveDoGrupo(grupo), grupo.cacheUrl);
    }
  }

  return estado;
}

export function limpar() {
  emCache.clear();
  falhas.clear();
  pendentes.clear();
  fila.length = 0;
  estado.pasta = null;
  estado.assinatura = null;
  estado.grupos = [];
}

/** Monta a lista da grade: um item por material + o que sobrou de arquivo comum. */
export function combinar(itens, ordenar) {
  const consumidos = new Set();
  const materiais = [];

  for (const grupo of estado.grupos) {
    for (const arquivo of grupo.arquivos) consumidos.add(arquivo.toLowerCase());

    materiais.push({
      __material: grupo,
      Caminho: grupo.principal,
      Nome: grupo.nome,
      Pasta: false,
      Tamanho: grupo.arquivos.length,
      Modificado: null,
    });
  }

  const soltos = itens.filter((item) => {
    const caminho = item.Caminho ?? item.caminho;
    return !consumidos.has((caminho ?? '').toLowerCase());
  });

  return [...soltos, ...materiais].sort(ordenar);
}

// ---- miniaturas ------------------------------------------------------------

function chaveDoGrupo(grupo) {
  return `${grupo.id}|${grupo.chave}`;
}

/** Drop-in de `thumbs.solicitar` para as telhas de material. */
export function solicitar(grupo, tamanho, aoPronto, aoFalhar) {
  const chave = chaveDoGrupo(grupo);

  if (grupo.cacheUrl) {
    aoPronto(grupo.cacheUrl, grupo);
    return;
  }

  const pronto = emCache.get(chave);
  if (pronto) {
    aoPronto(pronto, grupo);
    return;
  }

  if (falhas.has(chave)) {
    aoFalhar?.();
    return;
  }

  const emAndamento = pendentes.get(chave);
  if (emAndamento) {
    emAndamento.aoPronto = aoPronto;
    emAndamento.aoFalhar = aoFalhar;
    return;
  }

  pendentes.set(chave, { grupo, tamanho, aoPronto, aoFalhar });
  fila.push(chave);
  bombear();
}

function concluir(chave, url, grupo) {
  const pedido = pendentes.get(chave);
  pendentes.delete(chave);
  emCache.set(chave, url);
  pedido?.aoPronto(url, grupo ?? pedido.grupo);
}

function registrarFalha(chave) {
  const pedido = pendentes.get(chave);
  pendentes.delete(chave);
  falhas.add(chave);
  pedido?.aoFalhar?.();
}

// ---- worker ----------------------------------------------------------------

let worker = null;
let prontoWorker = null;
let proximoId = 1;

function garantirWorker() {
  if (worker) return worker;

  worker = new Worker('./js/thumbMatWorker.js', { type: 'module' });
  prontoWorker = new Promise((resolve, reject) => {
    worker.onmessage = (evento) => {
      const { tipo, id, buffer, erro } = evento.data ?? {};
      if (tipo === 'pronto') {
        resolve(worker);
        return;
      }

      const pendente = renderizados.get(id);
      if (!pendente) return;
      renderizados.delete(id);

      if (erro) pendente.reject(new Error(erro));
      else pendente.resolve(buffer);
    };

    worker.onerror = (evento) => {
      const erro = new Error(evento.message || 'worker do shaderball falhou');
      reject(erro);
      for (const pendente of renderizados.values()) pendente.reject(erro);
      renderizados.clear();
      worker = null;
      prontoWorker = null;
    };

    setTimeout(() => reject(new Error('worker do shaderball sem resposta')), 20000);
  });

  return worker;
}

async function desenharNoWorker(pedido) {
  if (typeof Worker === 'undefined') {
    throw new Error('sem worker');
  }

  const w = garantirWorker();
  await prontoWorker;

  const id = proximoId++;
  const buffer = await new Promise((resolve, reject) => {
    renderizados.set(id, { resolve, reject });
    w.postMessage({ id, pedido }, []);
    setTimeout(() => {
      if (renderizados.has(id)) {
        renderizados.delete(id);
        reject(new Error('shaderball sem resposta'));
      }
    }, 120000);
  });

  return await paraDataUrl(buffer);
}

function paraDataUrl(buffer) {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(leitor.result);
    leitor.onerror = () => reject(leitor.error ?? new Error('falha ao converter miniatura'));
    leitor.readAsDataURL(new Blob([buffer], { type: 'image/webp' }));
  });
}

function bombear() {
  while (ativos < MAX_SIMULTANEAS && fila.length > 0) {
    const chave = fila.shift();
    const pedido = pendentes.get(chave);
    if (!pedido) continue;

    ativos++;
    renderizar(pedido)
      .then((url) => concluir(chave, url, pedido.grupo))
      .catch((erro) => {
        console.error('miniatura de material falhou', pedido.grupo?.nome, erro?.message ?? erro);
        registrarFalha(chave);
      })
      .finally(() => {
        ativos--;
        bombear();
      });
  }
}

async function renderizar(pedido) {
  const grupo = pedido.grupo;
  const lado = Math.max(96, Math.min(512, Math.round(pedido.tamanho || 256)));

  // EXR/TIF/TX não abrem no navegador: o host converte sob demanda (só quando a
  // miniatura vai mesmo ser desenhada) e guarda a URL no slot.
  const slots = [];
  for (const slot of grupo.slots) {
    if (slot.url) {
      slots.push(slot);
      continue;
    }

    const resposta = await call('mat.textura', { caminho: slot.arquivo });
    if (!resposta?.url) throw new Error(`mapa sem conversao: ${slot.papel}`);
    slot.url = resposta.url;
    slots.push(slot);
  }

  const dados = await desenharNoWorker({
    lado,
    slots,
    hdri: estado.hdri,
    exposicao: estado.exposicao,
  });

  const resposta = await call('mat.salvar', {
    pasta: estado.pasta,
    id: grupo.id,
    chave: grupo.chave,
    dados,
  });

  if (resposta?.ok && resposta.url) {
    grupo.cacheUrl = resposta.url;
    return resposta.url;
  }

  if (resposta?.desatualizado) {
    // Alguma textura (ou o HDRI/exposição) mudou durante o desenho: refaz o grupo.
    throw new Error('miniatura desatualizada');
  }

  throw new Error(resposta?.erro ?? 'nao salvou');
}
