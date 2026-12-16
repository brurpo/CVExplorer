import { call } from './bridge.js';

/**
 * Miniaturas combinadas de material (shaderball).
 *
 * O host diz quais texturas da pasta formam cada material e se a miniatura já está no
 * cache da pasta; as que faltam são desenhadas em Web Workers (um shaderball PBR com
 * o HDRI pré-cozido em níveis de rugosidade) e gravadas de volta na pasta pelo host.
 *
 * O host manda também as sequências de imagens da pasta (render, EXR de composição):
 * na visão combinada cada uma vira uma telha só, como se fosse um arquivo.
 */

const estado = {
  pasta: null,
  assinatura: null,
  grupos: [],
  sequencias: [],
  hdri: null,
  exposicao: 0,
};

const emCache = new Map();
const falhas = new Set();
const pendentes = new Map();
const fila = [];
const renderizados = new Map();

// URL de cada mapa já convertido pelo host (por caminho). O host devolve null para o
// que o navegador lê direto, e o slot já vem com a URL nesse caso.
const conversoes = new Map();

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

/** Sequência de imagens da pasta a que o caminho pertence (visão combinada). */
export function sequenciaDoCaminho(caminho) {
  const alvo = (caminho ?? '').toLowerCase();
  return estado.sequencias.find((s) => s.arquivos.some((a) => a.toLowerCase() === alvo)) ?? null;
}

/** Nome da telha da sequência, com a faixa de quadros: `shot_0001-0010.exr`. */
export function nomeDaSequencia(sequencia) {
  const primeiro = String(sequencia.primeiro).padStart(sequencia.digitos, '0');
  const ultimo = String(sequencia.ultimo).padStart(sequencia.digitos, '0');
  const faixa = primeiro === ultimo ? primeiro : `${primeiro}-${ultimo}`;
  return `${sequencia.prefixo ?? sequencia.nome}${faixa}${sequencia.extensao}`;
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
  estado.sequencias = (resposta?.sequencias ?? []).map((s) => ({
    ...s,
    arquivos: s.arquivos ?? [],
  }));

  // Listagem nova: os arquivos podem ter mudado, então as URLs de conversão antigas
  // não valem mais como atalho (o host recalcula pela data do arquivo de qualquer forma).
  conversoes.clear();

  for (const grupo of estado.grupos) {
    if (grupo.cacheUrl) {
      emCache.set(chaveDoGrupo(grupo), grupo.cacheUrl);
    }
  }

  // Já começa a converter os mapas pesados (EXR/TIF/TX) em segundo plano: quando a
  // telha da vez chegar, a conversão já está pronta ou em andamento.
  preConverter();

  // E abre a cena no worker ao mesmo tempo: GLB e PMREM ficam prontos enquanto o host
  // converte os mapas, então a primeira miniatura só paga as texturas e o desenho.
  aquecer();

  return estado;
}

/** Aquece um worker (GLB + HDRI em PMREM) quando há alguma telha para desenhar. */
function aquecer() {
  if (typeof Worker === 'undefined' || !estado.hdri) return;
  if (!estado.grupos.some((g) => !g.cacheUrl)) return;

  try {
    const entrada = escolherWorker();
    entrada.pronto
      .then(() => entrada.worker.postMessage({ tipo: 'aquecer', pedido: { hdri: estado.hdri } }, []))
      .catch(() => {});
  } catch {
    // sem worker: o desenho segue pelo caminho normal
  }
}

export function limpar() {
  emCache.clear();
  falhas.clear();
  pendentes.clear();
  conversoes.clear();
  fila.length = 0;
  estado.pasta = null;
  estado.assinatura = null;
  estado.grupos = [];
  estado.sequencias = [];
}

// ---- conversão sob demanda ---------------------------------------------------

function urlDoMapa(arquivo) {
  let promessa = conversoes.get(arquivo);
  if (promessa) return promessa;

  promessa = call('mat.textura', { caminho: arquivo })
    .then((resposta) => (resposta?.ok ? resposta.url ?? null : null))
    .catch(() => null);

  conversoes.set(arquivo, promessa);
  return promessa;
}

/**
 * Garante que cada slot do material tem uma URL que o navegador lê. Devolve o próprio
 * material (os slots são atualizados no lugar) para encadear sem copiar.
 */
export async function garantirUrls(material) {
  if (!material?.slots) return material;

  await Promise.all(material.slots.map(async (slot) => {
    if (slot.url) return;
    const url = await urlDoMapa(slot.arquivo);
    if (url) slot.url = url;
  }));

  return material;
}

/** Converte em segundo plano os mapas que ainda faltam, 2 de cada vez. */
function preConverter() {
  const pendentesDeConversao = [];
  for (const grupo of estado.grupos) {
    if (grupo.cacheUrl) continue;
    for (const slot of grupo.slots) {
      if (!slot.url) pendentesDeConversao.push(slot);
    }
  }

  let emCurso = 0;
  const bombearConversao = () => {
    while (emCurso < 2 && pendentesDeConversao.length > 0) {
      const slot = pendentesDeConversao.shift();
      emCurso++;
      urlDoMapa(slot.arquivo)
        .then((url) => {
          if (url) slot.url = url;
        })
        .finally(() => {
          emCurso--;
          bombearConversao();
        });
    }
  };

  bombearConversao();
}

/**
 * Monta a lista da grade: um item por material, um por sequência de imagens e o que
 * sobrou de arquivo comum.
 */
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

  const porCaminho = new Map(itens.map((i) => [String(i.Caminho ?? i.caminho).toLowerCase(), i]));
  const sequencias = [];

  for (const sequencia of estado.sequencias) {
    // Um quadro que já é mapa de material não pode virar "sequência de um arquivo":
    // nesse caso a sequência inteira sai da visão combinada.
    if (sequencia.arquivos.some((arquivo) => consumidos.has(arquivo.toLowerCase()))) {
      continue;
    }

    for (const arquivo of sequencia.arquivos) consumidos.add(arquivo.toLowerCase());

    const base = porCaminho.get(sequencia.principal.toLowerCase()) ?? {
      Caminho: sequencia.principal,
      Nome: sequencia.principal.split(/[\\/]/).pop(),
      Pasta: false,
      Tamanho: 0,
      Modificado: null,
    };

    const modificado = sequencia.arquivos
      .map((arquivo) => {
        const item = porCaminho.get(arquivo.toLowerCase());
        return item?.Modificado ?? item?.modificado ?? null;
      })
      .filter(Boolean)
      .sort()
      .pop() ?? null;

    sequencias.push({
      __sequencia: sequencia,
      __base: base,
      Caminho: base.Caminho ?? base.caminho ?? sequencia.principal,
      Nome: nomeDaSequencia(sequencia),
      Pasta: false,
      Tamanho: sequencia.bytes ?? 0,
      Modificado: modificado,
    });
  }

  const soltos = itens.filter((item) => {
    const caminho = item.Caminho ?? item.caminho;
    return !consumidos.has((caminho ?? '').toLowerCase());
  });

  return [...soltos, ...materiais, ...sequencias].sort(ordenar);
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

const MAX_WORKERS = 2;
const workers = [];
let proximoId = 1;

function criarWorker() {
  const w = new Worker('./js/thumbMatWorker.js', { type: 'module' });
  const entrada = { worker: w, pronto: null, quebrado: false };

  entrada.pronto = new Promise((resolve, reject) => {
    w.onmessage = (evento) => {
      const { tipo, id, buffer, erro } = evento.data ?? {};
      if (tipo === 'pronto') {
        resolve(entrada);
        return;
      }

      const pendente = renderizados.get(id);
      if (!pendente) return;
      renderizados.delete(id);

      if (erro) pendente.reject(new Error(erro));
      else pendente.resolve(buffer);
    };

    w.onerror = (evento) => {
      const erro = new Error(evento.message || 'worker do shaderball falhou');
      entrada.quebrado = true;
      reject(erro);
      for (const [id, pendente] of renderizados) {
        if (pendente.worker === entrada) {
          renderizados.delete(id);
          pendente.reject(erro);
        }
      }
    };

    setTimeout(() => reject(new Error('worker do shaderball sem resposta')), 20000);
  });

  workers.push(entrada);
  return entrada;
}

/**
 * Escolhe um worker: reaproveita um livre (o que guarda a cena aquecida e as texturas
 * já decodificadas) e só abre outro — até o limite — quando todos estão ocupados.
 */
function escolherWorker() {
  const vivos = workers.filter((w) => !w.quebrado);
  const carga = (entrada) => {
    let total = 0;
    for (const pendente of renderizados.values()) {
      if (pendente.worker === entrada) total++;
    }
    return total;
  };

  if (vivos.length === 0) {
    return criarWorker();
  }

  const livre = vivos.find((entrada) => carga(entrada) === 0);
  if (livre) {
    return livre;
  }

  const limite = Math.min(MAX_WORKERS, Math.max(1, (navigator.hardwareConcurrency ?? 4) - 2));
  if (vivos.length < limite) {
    return criarWorker();
  }

  let escolhido = vivos[0];
  let menorCarga = Infinity;
  for (const entrada of vivos) {
    const c = carga(entrada);
    if (c < menorCarga) {
      menorCarga = c;
      escolhido = entrada;
    }
  }

  return escolhido;
}

async function desenharNoWorker(pedido, escolhido = null) {
  if (typeof Worker === 'undefined') {
    throw new Error('sem worker');
  }

  const entrada = escolhido ?? escolherWorker();

  try {
    await entrada.pronto;
  } catch (erro) {
    // Worker que não carregou: tenta de novo com um novo (a falha pode ser do módulo).
    entrada.quebrado = true;
    throw erro;
  }

  const id = proximoId++;
  const buffer = await new Promise((resolve, reject) => {
    renderizados.set(id, { resolve, reject, worker: entrada });
    entrada.worker.postMessage({ id, pedido }, []);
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

  // O worker que vai desenhar já começa a decodificar os mapas que o navegador lê
  // direto (JPG/PNG/WebP) enquanto o host converte os pesados — quem termina por
  // último manda no tempo, então os dois correm juntos.
  const entrada = escolherWorker();
  entrada.pronto
    .then(() => {
      const imediatos = grupo.slots.filter((slot) => slot.url);
      if (imediatos.length > 0) {
        entrada.worker.postMessage(
          { tipo: 'texturas', pedido: { ladoTextura: 512, slots: imediatos } },
          [],
        );
      }
    })
    .catch(() => {});

  // EXR/TIF/TX não abrem no navegador: o host converte sob demanda (em paralelo) e
  // guarda a URL no slot. A pré-conversão já adianta a maior parte desse trabalho.
  await garantirUrls(grupo);
  const slots = grupo.slots.filter((slot) => slot.url);
  if (slots.length === 0) {
    throw new Error(`mapa sem conversao em ${grupo.nome}`);
  }

  const dados = await desenharNoWorker({
    lado,
    ladoTextura: 512,
    slots,
    hdri: estado.hdri,
    exposicao: estado.exposicao,
  }, entrada);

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
