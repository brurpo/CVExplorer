import * as THREE from 'three';
import { call } from './bridge.js';
import { decodificarPkm } from './etc2.js';

/**
 * Texturas comprimidas (.ktx2 e .pkm) desenhadas no próprio WebView2.
 *
 * O host não tem decoder para Basis/ETC e o Magick não abre esses contêineres, então
 * as duas rotas possíveis são aqui: o KTX2 passa pelo KTX2Loader do three.js (com o
 * transcoder Basis) e o .pkm pelos blocos ETC1/ETC2/EAC em etc2.js. O resultado é
 * sempre um canvas — serve para a miniatura, para o inspetor e para a prévia do espaço.
 */

const EXTENSOES = ['ktx2', 'pkm'];

export function eh(nomeOuExt) {
  const texto = String(nomeOuExt ?? '').toLowerCase();
  const ext = texto.includes('.') ? texto.split('.').pop() : texto;
  return EXTENSOES.includes(ext);
}

let carregadorKtx2 = null;
let renderizador = null;
let semWebgl = false;

/** Renderizador mínimo só para desenhar a textura num canvas (sem cena nem luz). */
function obterRenderizador(largura, altura) {
  if (!renderizador) {
    const canvas = document.createElement('canvas');
    renderizador = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      depth: false,
      stencil: false,
    });
    renderizador.setClearColor(0x000000, 0);
  }

  renderizador.setSize(Math.max(1, largura), Math.max(1, altura), false);
  return renderizador;
}

function temWebgl() {
  if (semWebgl) return false;
  try {
    obterRenderizador(1, 1);
    return true;
  } catch {
    semWebgl = true;
    renderizador = null;
    return false;
  }
}

async function obterCarregador() {
  if (carregadorKtx2) return carregadorKtx2;

  const { KTX2Loader } = await import('../vendor/three/examples/jsm/loaders/KTX2Loader.js');

  const carregador = new KTX2Loader()
    .setTranscoderPath(new URL('../vendor/three/examples/jsm/libs/basis/', import.meta.url).href)
    .setWorkerLimit(1);

  if (temWebgl()) {
    carregador.detectSupport(obterRenderizador(1, 1));
  } else {
    // Sem WebGL nenhum formato comprimido serve: o transcoder cai para RGBA32 e a
    // textura é lida direto da memória, sem upload para a GPU.
    carregador.detectSupport({ extensions: { has: () => false } });
  }

  carregadorKtx2 = carregador;
  return carregador;
}

function carregarKtx2(buffer) {
  return obterCarregador().then((carregador) => new Promise((resolve, reject) => {
    carregador.parse(buffer, resolve, reject);
  }));
}

function dimensoes(textura) {
  const mip = Array.isArray(textura.mipmaps) && textura.mipmaps.length ? textura.mipmaps[0] : null;
  return {
    mip,
    largura: mip?.width ?? textura.image?.width ?? 0,
    altura: mip?.height ?? textura.image?.height ?? 0,
  };
}

/** Cópia em RGBA de um nível cru (RGBA/R/RG em 8 bits por canal). */
function rgbParaImageData(dados, largura, altura, canais, cinza) {
  const total = largura * altura;
  const saida = new Uint8ClampedArray(total * 4);

  for (let i = 0; i < total; i++) {
    const origem = i * canais;
    const destino = i * 4;

    if (canais === 4) {
      saida[destino] = dados[origem];
      saida[destino + 1] = dados[origem + 1];
      saida[destino + 2] = dados[origem + 2];
      saida[destino + 3] = dados[origem + 3];
    } else if (canais === 1) {
      saida[destino] = dados[origem];
      saida[destino + 1] = dados[origem];
      saida[destino + 2] = dados[origem];
      saida[destino + 3] = 255;
    } else {
      saida[destino] = dados[origem];
      saida[destino + 1] = cinza ? dados[origem] : dados[origem + 1];
      saida[destino + 2] = 0;
      saida[destino + 3] = 255;
    }
  }

  return new ImageData(saida, largura, altura);
}

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

function fragmento(canal) {
  const corpo = canal === 'r'
    ? 'gl_FragColor = vec4(cor.rrr, 1.0);'
    : canal === 'rg'
      ? 'gl_FragColor = vec4(cor.r, cor.g, 0.0, 1.0);'
      : 'gl_FragColor = vec4(cor.rgb, cor.a);';

  return `precision highp float; uniform sampler2D mapa; varying vec2 vUv;
    void main() {
      // KTX2 guarda a primeira linha no topo: o v do canvas é invertido em relação ao Y da GPU.
      vec4 cor = texture2D(mapa, vec2(vUv.x, 1.0 - vUv.y));
      ${corpo}
    }`;
}

/** Desenha a textura (comprimida ou não) num canvas via GPU. */
function desenharNaGpu(textura, largura, altura, alvoLargura, alvoAltura) {
  const renderizador = obterRenderizador(alvoLargura, alvoAltura);

  // Sem conversão de cor: os bytes do arquivo vão como estão para o canvas, que os
  // interpreta como sRGB do mesmo jeito que o resto da interface.
  textura.colorSpace = THREE.NoColorSpace;
  textura.flipY = false;
  textura.minFilter = THREE.LinearFilter;
  textura.magFilter = THREE.LinearFilter;
  textura.generateMipmaps = false;
  textura.needsUpdate = true;

  const canal = textura.format === THREE.RedFormat ? 'r'
    : textura.format === THREE.RGFormat ? 'rg'
      : 'rgb';

  const material = new THREE.ShaderMaterial({
    uniforms: { mapa: { value: textura } },
    vertexShader: VERTEX,
    fragmentShader: fragmento(canal),
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });

  const cena = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadrilatero = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quadrilatero.frustumCulled = false;
  cena.add(quadrilatero);

  renderizador.render(cena, camera);

  const canvas = document.createElement('canvas');
  canvas.width = alvoLargura;
  canvas.height = alvoAltura;
  canvas.getContext('2d').drawImage(renderizador.domElement, 0, 0);

  quadrilatero.geometry.dispose();
  material.dispose();

  return canvas;
}

/** Converte a textura do three num canvas do tamanho pedido (mantendo a proporção). */
function texturaParaCanvas(textura, ladoMaximo) {
  const { mip, largura, altura } = dimensoes(textura);
  if (!largura || !altura) {
    throw new Error('textura sem dimensões');
  }

  const escala = Math.min(1, ladoMaximo / Math.max(largura, altura));
  const alvoLargura = Math.max(1, Math.round(largura * escala));
  const alvoAltura = Math.max(1, Math.round(altura * escala));

  const dados = textura.isDataTexture ? textura.image?.data : mip?.data;

  if (dados instanceof Uint8Array && textura.type === THREE.UnsignedByteType) {
    const canais = textura.format === THREE.RGBAFormat ? 4
      : textura.format === THREE.RGFormat ? 2
        : (textura.format === THREE.RedFormat || textura.format === THREE.AlphaFormat) ? 1
          : 0;

    if (canais && dados.length >= largura * altura * canais) {
      const imagem = rgbParaImageData(dados, largura, altura, canais, textura.format !== THREE.RGFormat);
      const inteiro = document.createElement('canvas');
      inteiro.width = largura;
      inteiro.height = altura;
      inteiro.getContext('2d').putImageData(imagem, 0, 0);
      return reduzir(inteiro, alvoLargura, alvoAltura);
    }
  }

  return desenharNaGpu(textura, largura, altura, alvoLargura, alvoAltura);
}

function reduzir(canvas, largura, altura) {
  if (canvas.width === largura && canvas.height === altura) return canvas;

  const saida = document.createElement('canvas');
  saida.width = largura;
  saida.height = altura;
  const contexto = saida.getContext('2d');
  contexto.imageSmoothingQuality = 'high';
  contexto.drawImage(canvas, 0, 0, largura, altura);
  return saida;
}

function paraCanvasPkm(bytes, ladoMaximo) {
  const { largura, altura, dados } = decodificarPkm(bytes);

  const inteiro = document.createElement('canvas');
  inteiro.width = largura;
  inteiro.height = altura;
  inteiro.getContext('2d').putImageData(new ImageData(dados, largura, altura), 0, 0);

  const escala = Math.min(1, ladoMaximo / Math.max(largura, altura));
  return {
    largura,
    altura,
    canvas: reduzir(
      inteiro,
      Math.max(1, Math.round(largura * escala)),
      Math.max(1, Math.round(altura * escala)),
    ),
  };
}

async function paraCanvasKtx2(bytes, ladoMaximo) {
  const textura = await carregarKtx2(bytes);
  try {
    const { largura, altura } = dimensoes(textura);
    return { largura, altura, canvas: texturaParaCanvas(textura, ladoMaximo) };
  } finally {
    textura.dispose();
  }
}

/**
 * Decodifica a textura servida em `url` e devolve o canvas já reduzido.
 * @param {string} url URL do arquivo (host local do app).
 * @param {string} ext extensão sem ponto (ktx2/pkm).
 * @param {number} ladoMaximo maior lado em pixels do resultado.
 * @returns {Promise<{ largura: number, altura: number, canvas: HTMLCanvasElement }>}
 */
export async function abrir(url, ext, ladoMaximo = 1600) {
  const resposta = await fetch(url);
  if (!resposta.ok) {
    throw new Error(`textura indisponível (${resposta.status})`);
  }

  const bytes = new Uint8Array(await resposta.arrayBuffer());
  const tipo = String(ext ?? '').toLowerCase();

  if (tipo === 'pkm') {
    return paraCanvasPkm(bytes, ladoMaximo);
  }

  return paraCanvasKtx2(bytes.buffer, ladoMaximo);
}

/** Miniatura (data URL WebP) para a grade do explorador e do seletor de arquivos. */
export async function miniatura(url, ext, tamanho = 256) {
  const { canvas } = await abrir(url, ext, Math.max(64, Math.round(tamanho)));
  return canvas.toDataURL('image/webp', 0.9);
}

/** Prévia em tamanho grande (data URL) + dimensões originais da textura. */
export async function previa(url, ext, ladoMaximo = 1600) {
  const { largura, altura, canvas } = await abrir(url, ext, ladoMaximo);
  return { largura, altura, dataUrl: canvas.toDataURL('image/webp', 0.92) };
}

function extensaoDe(caminho) {
  const nome = String(caminho ?? '');
  const ponto = nome.lastIndexOf('.');
  return ponto > 0 ? nome.slice(ponto + 1).toLowerCase() : '';
}

async function urlDoCaminho(caminho) {
  const resposta = await call('fs.arquivoUrl', { caminho });
  if (!resposta?.url) {
    throw new Error('arquivo indisponível');
  }
  return resposta.url;
}

/** Canvas da textura do disco (o mesmo servidor local que o three.js usa nos modelos). */
export async function abrirDoCaminho(caminho, ladoMaximo = 1600) {
  return abrir(await urlDoCaminho(caminho), extensaoDe(caminho), ladoMaximo);
}

/** Prévia de uma textura do disco como data URL + dimensões originais. */
export async function previaDoCaminho(caminho, ladoMaximo = 1600) {
  return previa(await urlDoCaminho(caminho), extensaoDe(caminho), ladoMaximo);
}
