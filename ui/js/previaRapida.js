import * as THREE from '../vendor/three/build/three.module.min.js';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from '../vendor/three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from '../vendor/three/examples/jsm/loaders/STLLoader.js';
import { FBXLoader } from '../vendor/three/examples/jsm/loaders/FBXLoader.js';
import { USDZLoader } from '../vendor/three/examples/jsm/loaders/USDZLoader.js';
import { PLYLoader } from '../vendor/three/examples/jsm/loaders/PLYLoader.js';
import { call } from './bridge.js';
import { t } from './i18n.js';
import * as fmt from './format.js';
import * as splats from './gaussianSplats.js';
import * as ambiente from './ambiente.js';
import * as controlesVideo from './controlesVideo.js';
import * as saidaAudio from './saidaAudio.js';
import * as previaPdf from './previaPdf.js';
import * as material3d from './material3d.js';
import * as materiais from './materiais.js';
import * as repeticaoTextura from './repeticaoTextura.js';
import * as deslocamentoTextura from './deslocamentoTextura.js';
import * as ajustesPrevia from './ajustesPrevia.js';
import * as texturaComprimida from './texturaComprimida.js';
import * as seletor from './seletor.js';
import * as ui from './ui.js';
import { CORES_CARTAO } from './coresCartao.js';

// ACES trabalha em luz linear e o renderer converte para sRGB na saída. O three r169
// já liga a gestão de cor; deixar explícito evita que uma configuração global mude
// a aparência do HDRI sem ninguém perceber.
THREE.ColorManagement.enabled = true;

// Shaders dos elementos de referência. Usam ACES e sRGB próprios (o material é um
// ShaderMaterial, então o renderer não injeta o tone mapping automaticamente).
const SHADER_MUNDO = `
  varying vec3 vNormalW;
  varying vec3 vPosW;

  void main() {
    vec4 mundo = modelMatrix * vec4(position, 1.0);
    vPosW = mundo.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * mundo;
  }
`;

const SHADER_MUNDO_UV = `
  varying vec3 vNormalW;
  varying vec3 vNormalLocal;
  varying vec3 vPosW;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mundo = modelMatrix * vec4(position, 1.0);
    vPosW = mundo.xyz;
    vNormalLocal = normalize(normal);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * mundo;
  }
`;

const SHADER_ACES = `
  uniform float uExposure;

  #define PI 3.141592653589793

  const mat3 ACES_INPUT = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777)
  );
  const mat3 ACES_OUTPUT = mat3(
    vec3(1.60475, -0.10208, -0.00327),
    vec3(-0.53108, 1.10813, -0.07276),
    vec3(-0.07367, -0.00605, 1.07602)
  );

  vec3 rrtAndOdtFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }

  vec3 acesFilmic(vec3 color) {
    color *= uExposure / 0.6;
    color = ACES_INPUT * color;
    color = rrtAndOdtFit(color);
    color = ACES_OUTPUT * color;
    return clamp(color, 0.0, 1.0);
  }

  vec3 linearToSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }
`;

const SHADER_CROMO = `
  uniform samplerCube uCubo;
  uniform float uTemAmbiente;
  uniform vec3 uCameraPos;
  varying vec3 vNormalW;
  varying vec3 vPosW;

  ${SHADER_ACES}

  void main() {
    vec3 cor = vec3(0.02);

    if (uTemAmbiente > 0.5) {
      vec3 n = normalize(vNormalW);
      vec3 incidente = normalize(vPosW - uCameraPos);
      cor = textureCube(uCubo, reflect(incidente, n)).rgb;
    }

    gl_FragColor = vec4(linearToSrgb(acesFilmic(cor)), 1.0);
  }
`;

const SHADER_CINZA = `
  uniform sampler2D uIrradiancia;
  uniform vec3 uAlbedo;
  uniform float uTemAmbiente;
  varying vec3 vNormalW;

  ${SHADER_ACES}

  void main() {
    vec3 prefil = vec3(0.5);

    if (uTemAmbiente > 0.5) {
      vec3 n = normalize(vNormalW);
      vec2 uv = vec2(
        atan(n.z, n.x) / (2.0 * PI) + 0.5,
        asin(clamp(n.y, -1.0, 1.0)) / PI + 0.5
      );
      prefil = texture2D(uIrradiancia, uv).rgb;
    }

    // prefil é E/π; multiplicar pelo albedo dá a radiação lambertiana.
    gl_FragColor = vec4(linearToSrgb(acesFilmic(uAlbedo * prefil)), 1.0);
  }
`;

const SHADER_CARTAO = `
  uniform sampler2D uCartao;
  uniform sampler2D uMascara;
  uniform sampler2D uIrradiancia;
  uniform samplerCube uCubo;
  uniform vec3 uCameraPos;
  uniform float uTemAmbiente;
  varying vec3 vNormalW;
  varying vec3 vNormalLocal;
  varying vec3 vPosW;
  varying vec2 vUv;

  ${SHADER_ACES}

  // As texturas do cartão vêm do canvas em sRGB: decodificar aqui mantém o albedo
  // igual ao de uma carta física, sem depender do formato interno da textura.
  vec3 srgbParaLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
  }

  vec2 uvEquirect(vec3 direcao) {
    return vec2(
      atan(direcao.z, direcao.x) / (2.0 * PI) + 0.5,
      asin(clamp(direcao.y, -1.0, 1.0)) / PI + 0.5
    );
  }

  void main() {
    vec3 albedo = srgbParaLinear(texture2D(uCartao, vUv).rgb);
    // 1 nas amostras de tinta (mate), 0 no corpo de plástico.
    float tinta = texture2D(uMascara, vUv).r;

    vec3 n = normalize(vNormalW);
    vec3 vista = normalize(uCameraPos - vPosW);

    // Quanto a normal sai da face do cartão: 0 no corpo, ~1 no chanfro e na lateral.
    // O abs() porque o cartão é girado 180° (o chanfro da extrusão fica do outro lado).
    float chanfro = clamp(1.0 - abs(dot(normalize(vNormalLocal), vec3(0.0, 0.0, 1.0))), 0.0, 1.0);

    vec3 difusa = vec3(0.5);
    vec3 brilho = vec3(0.0);

    if (uTemAmbiente > 0.5) {
      difusa = texture2D(uIrradiancia, uvEquirect(n)).rgb;

      // Plástico (IOR ~1.5, com o F0 baixo de um preto brilhante): quase nada de reflexo
      // de frente e tudo na raspagem — é o que desenha o fio claro do chanfro. A
      // irradiância entra só para dar o brilho fosco do plástico, não espelho.
      vec3 direcao = reflect(-vista, n);
      float cosT = clamp(dot(n, vista), 0.0, 1.0);
      float fresnel = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
      vec3 nitido = textureCube(uCubo, direcao).rgb;
      vec3 fosco = texture2D(uIrradiancia, uvEquirect(direcao)).rgb;
      // O chanfro é a única parte do corpo que vira para o lado: nele o plástico
      // espelha o que está em volta, e é essa linha que separa o cartão do fundo.
      brilho = mix(nitido, fosco, 0.3) * (fresnel + 0.7 * chanfro) * 0.6;
    }

    // Corpo quase preto e brilhante; os quadros são tinta mate.
    vec3 cor = albedo * difusa + brilho * (1.0 - tinta);
    gl_FragColor = vec4(linearToSrgb(acesFilmic(cor)), 1.0);
  }
`;

// Layout do cartão em pixels de textura (6 × 4 quadros com moldura).
const CARTAO = { colunas: 6, linhas: 4, celula: 64, vao: 6, margem: 26 };
const CARTAO_LARGURA = CARTAO.margem * 2 + CARTAO.colunas * CARTAO.celula + (CARTAO.colunas - 1) * CARTAO.vao;
const CARTAO_ALTURA = CARTAO.margem * 2 + CARTAO.linhas * CARTAO.celula + (CARTAO.linhas - 1) * CARTAO.vao;

/**
 * Duas texturas desenhadas em canvas: o albedo (tinta dos quadros sobre o plástico
 * preto) e a máscara que separa a tinta mate do corpo brilhante. A luz não vem daqui:
 * vem do mapa de irradiância, então o cartão responde ao ambiente como o resto da cena.
 */
function criarTexturasCartao() {
  const desenhar = () => {
    const canvas = document.createElement('canvas');
    canvas.width = CARTAO_LARGURA;
    canvas.height = CARTAO_ALTURA;
    return canvas;
  };

  const albedo = desenhar();
  const ctx = albedo.getContext('2d');
  // Corpo de plástico quase preto (o brilho vem do shader, não da cor).
  ctx.fillStyle = '#0e0e10';
  ctx.fillRect(0, 0, CARTAO_LARGURA, CARTAO_ALTURA);

  const mascara = desenhar();
  const ctxMascara = mascara.getContext('2d');
  ctxMascara.fillStyle = '#000000';
  ctxMascara.fillRect(0, 0, CARTAO_LARGURA, CARTAO_ALTURA);
  ctxMascara.fillStyle = '#ffffff';

  CORES_CARTAO.forEach((cor, indice) => {
    const coluna = indice % CARTAO.colunas;
    const linha = Math.floor(indice / CARTAO.colunas);
    const x = CARTAO.margem + coluna * (CARTAO.celula + CARTAO.vao);
    const y = CARTAO.margem + linha * (CARTAO.celula + CARTAO.vao);

    ctx.fillStyle = `rgb(${cor[0]}, ${cor[1]}, ${cor[2]})`;
    ctx.fillRect(x, y, CARTAO.celula, CARTAO.celula);
    ctxMascara.fillRect(x, y, CARTAO.celula, CARTAO.celula);
  });

  const texturaAlbedo = new THREE.CanvasTexture(albedo);
  texturaAlbedo.colorSpace = THREE.NoColorSpace;
  const texturaMascara = new THREE.CanvasTexture(mascara);
  texturaMascara.colorSpace = THREE.NoColorSpace;
  return { albedo: texturaAlbedo, mascara: texturaMascara };
}

/**
 * Geometria do cartão: tampo plano (com a textura) e um chanfro mitrado em volta,
 * com normais próprias — é o chanfro que recebe o reflexo do plástico. A placa é
 * sempre vista de frente (a câmera do overlay acompanha a câmera principal), então
 * lateral e fundo não existem: só o que aparece.
 */
function criarGeometriaCartao(largura, altura, chanfro) {
  const meiaLargura = largura / 2;
  const meiaAltura = altura / 2;
  const tampoLargura = meiaLargura - chanfro;
  const tampoAltura = meiaAltura - chanfro;
  const profundidade = chanfro * 0.75;

  const posicoes = [];
  const normais = [];
  const uvs = [];

  const uvDe = (x, y) => [(x + meiaLargura) / largura, (y + meiaAltura) / altura];

  const triangulo = (a, b, c, normal) => {
    for (const p of [a, b, c]) {
      posicoes.push(p[0], p[1], p[2]);
      normais.push(normal[0], normal[1], normal[2]);
      const [u, v] = uvDe(p[0], p[1]);
      uvs.push(u, v);
    }
  };

  const normalDe = (a, b, c) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    const t = Math.hypot(...n) || 1;
    return [n[0] / t, n[1] / t, n[2] / t];
  };

  // Trapézio do chanfro: aresta do tampo (a→b) e aresta da borda (d→c).
  const trapezio = (a, b, c, d, esperado) => {
    let normal = normalDe(a, b, c);
    if (normal[0] * esperado[0] + normal[1] * esperado[1] + normal[2] * esperado[2] < 0) {
      [b, d] = [d, b];
      normal = normalDe(a, b, c);
    }
    triangulo(a, b, c, normal);
    triangulo(a, c, d, normal);
  };

  const z = profundidade;
  // Tampo (frente do cartão), normal para a câmera.
  triangulo([-tampoLargura, -tampoAltura, z], [tampoLargura, -tampoAltura, z], [tampoLargura, tampoAltura, z], [0, 0, 1]);
  triangulo([-tampoLargura, -tampoAltura, z], [tampoLargura, tampoAltura, z], [-tampoLargura, tampoAltura, z], [0, 0, 1]);

  const bisel = Math.SQRT1_2;
  // Cima, baixo, direita, esquerda — o chanfro desce da aresta do tampo até a borda.
  trapezio(
    [-tampoLargura, tampoAltura, z], [tampoLargura, tampoAltura, z],
    [meiaLargura, meiaAltura, 0], [-meiaLargura, meiaAltura, 0], [0, bisel, bisel],
  );
  trapezio(
    [-tampoLargura, -tampoAltura, z], [tampoLargura, -tampoAltura, z],
    [meiaLargura, -meiaAltura, 0], [-meiaLargura, -meiaAltura, 0], [0, -bisel, bisel],
  );
  trapezio(
    [tampoLargura, -tampoAltura, z], [tampoLargura, tampoAltura, z],
    [meiaLargura, meiaAltura, 0], [meiaLargura, -meiaAltura, 0], [bisel, 0, bisel],
  );
  trapezio(
    [-tampoLargura, -tampoAltura, z], [-tampoLargura, tampoAltura, z],
    [-meiaLargura, meiaAltura, 0], [-meiaLargura, -meiaAltura, 0], [-bisel, 0, bisel],
  );

  const geometria = new THREE.BufferGeometry();
  geometria.setAttribute('position', new THREE.Float32BufferAttribute(posicoes, 3));
  geometria.setAttribute('normal', new THREE.Float32BufferAttribute(normais, 3));
  geometria.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geometria;
}

/**
 * Prévia rápida: uma janela mínima com o item escolhido (barra de espaço no explorador).
 * Imagem, vídeo, modelo 3D ou a mesma imagem aberta como ambiente lat-long.
 *
 * No 3D: arrastar com o esquerdo orbita, com o meio desloca e com o direito (ou a roda)
 * aproxima. A cena usa tone mapping ACES com exposição ajustável — é o que faz um HDR
 * aparecer como HDR em vez de estourar em branco.
 */
let atual = null;

const raiz = () => document.getElementById('previa-rapida-corpo');
const CHAVE_PREFERENCIAS = 'cvexplorer:previa3d';

// Exposição em stops (EV): 0 EV = fator 1. O slider guarda centésimos de EV e o
// renderer recebe o fator linear, que é o que o tone mapping espera.
const EV_MIN = -12;
const EV_MAX = 12;
const limitarEv = (ev) => Math.min(EV_MAX, Math.max(EV_MIN, ev));
const fatorDeEv = (ev) => 2 ** ev;
const evDeFator = (fator) => Math.log2(Math.max(2 ** EV_MIN, Number(fator) || 1));
const formatarEv = (ev) => {
  const arredondado = Math.abs(ev) < 0.05 ? 0 : ev;
  const texto = `${arredondado > 0 ? '+' : ''}${arredondado.toFixed(1).replace('.', ',')}`;
  return t('previa.exposicaoValor', { ev: texto });
};

let preferencias = { ambiente: 'estudio', ambienteMaterial: 'material', exposicao: 1 };
try {
  const salvo = JSON.parse(localStorage.getItem(CHAVE_PREFERENCIAS) ?? 'null');
  if (salvo) preferencias = { ...preferencias, ...salvo };
} catch {
  // preferências antigas inválidas: segue no padrão
}
preferencias.exposicao = fatorDeEv(limitarEv(evDeFator(preferencias.exposicao)));

const salvarPreferencias = () => localStorage.setItem(CHAVE_PREFERENCIAS, JSON.stringify(preferencias));

export function iniciar(caminho) {
  if (!caminho) return;

  encerrar();
  const ext = fmt.extensao(caminho);
  const categoria = fmt.categoria(ext);

  atual = { caminho, ext, categoria, modo: categoria === 'video' ? 'video' : 'imagem' };

  const secao = document.getElementById('previa-rapida');
  if (secao) secao.hidden = false;

  document.title = `${fmt.nomearArquivo(caminho)} — CV Explorer`;
  const nome = document.getElementById('previa-rapida-nome');
  if (nome) nome.textContent = fmt.nomearArquivo(caminho);

  prepararBarra();
  prepararSom(null);

  // PDF fica com uma barra própria (páginas, zoom e as edições). O `.pdf.bak` que o
  // próprio app cria também abre aqui.
  if (ext === 'pdf' || caminho.toLowerCase().endsWith('.pdf.bak')) {
    const acoes = document.getElementById('previa-rapida-acoes');
    if (acoes) acoes.hidden = true;
    abrirPdf(caminho).catch(falhou);
    return;
  }

  if (categoria === 'modelo3d') {
    abrirModelo(caminho, ext).catch(falhou);
    return;
  }

  if (categoria === 'video') {
    mostrarVideo(caminho).catch(falhou);
    return;
  }

  abrirImagem(caminho).catch(falhou);
}

async function abrirPdf(caminho) {
  atual.modo = 'pdf';
  atual.limpar = () => previaPdf.fechar();
  await previaPdf.abrir(caminho);
}

function encerrar() {
  if (atual?.limpar) {
    try {
      atual.limpar();
    } catch {
      // silencioso
    }
  }

  atual = null;
  raiz()?.replaceChildren();
}

function falhou(erro) {
  const aviso = document.createElement('div');
  aviso.className = 'previa-rapida-falha';
  aviso.textContent = t('previa.falhou', { mensagem: erro?.message ?? '—' });
  raiz()?.replaceChildren(aviso);
}

// ---- barra de controles --------------------------------------------------

/**
 * Saída de áudio do vídeo. Fica na linha do nome do arquivo (nada flutua por cima da
 * imagem) e só aparece quando há vídeo tocando.
 */
function prepararSom(video) {
  const caixa = document.getElementById('previa-rapida-som');
  if (!caixa) return;

  caixa.replaceChildren();
  caixa.hidden = !video;
  if (!video) return;

  caixa.append(saidaAudio.montarSeletor({ video }));
}

function prepararBarra() {
  const acoes = document.getElementById('previa-rapida-acoes');
  if (!acoes || !atual) return;

  const controles = document.getElementById('previa-rapida-controles');
  const grupoAmbiente = document.getElementById('previa-grupo-ambiente');
  const grupoMaterial = document.getElementById('previa-grupo-material');
  const separadorAcoes = document.getElementById('previa-acoes-sep');
  const seletorAmbiente = document.getElementById('previa-ambiente');
  const hdri = document.getElementById('previa-hdri');
  const exposicao = document.getElementById('previa-exposicao');
  const exposicaoValor = document.getElementById('previa-exposicao-valor');
  const exposicaoReset = document.getElementById('previa-exposicao-reset');
  const campoExposicao = document.getElementById('previa-exposicao-campo');
  const resetar = document.getElementById('previa-reset');
  const latlong = document.getElementById('previa-latlong');
  const tile = document.getElementById('previa-tile');
  const repeticaoCampo = document.getElementById('previa-repeticao-campo');
  const repeticao = document.getElementById('previa-repeticao');
  const repeticaoValor = document.getElementById('previa-repeticao-valor');
  const relevoCampo = document.getElementById('previa-deslocamento-campo');
  const relevo = document.getElementById('previa-deslocamento');
  const relevoValor = document.getElementById('previa-deslocamento-valor');
  const dica = document.querySelector('.previa-rapida-dica');

  const eh3d = atual.categoria === 'modelo3d';
  const ehMaterial = atual.modo === 'material';
  const ehImagem = atual.categoria !== 'modelo3d' && atual.categoria !== 'video';
  // Exposição só existe onde há renderer: modelos, splats, o ambiente lat-long e o material.
  const podeExpor = eh3d || atual.modo === 'ambiente' || ehMaterial;
  // O shaderball também escolhe o ambiente: o HDRI do app, um preset ou um arquivo do usuário.
  const podeAmbiente = eh3d || ehMaterial;

  /** Reflete o fator salvo no slider (EV), no texto e no botão de reset. */
  const atualizarExposicaoUi = () => {
    const ev = limitarEv(evDeFator(preferencias.exposicao));
    if (exposicao) exposicao.value = String(Math.round(ev * 10) * 10);
    if (exposicaoValor) exposicaoValor.textContent = formatarEv(ev);
    if (exposicaoReset) exposicaoReset.disabled = Math.abs(preferencias.exposicao - 1) < 1e-6;
  };

  if (seletorAmbiente && seletorAmbiente.options.length === 0) {
    // "HDRI do material" (o mesmo que desenha as miniaturas) só existe no shaderball.
    const opcaoMaterial = document.createElement('option');
    opcaoMaterial.value = 'material';
    opcaoMaterial.textContent = t('previa.ambienteMaterial');
    opcaoMaterial.hidden = true;
    seletorAmbiente.appendChild(opcaoMaterial);

    for (const preset of ambiente.PRESETS) {
      const opcao = document.createElement('option');
      opcao.value = preset.chave;
      opcao.textContent = preset.rotulo;
      seletorAmbiente.appendChild(opcao);
    }

    // HDRI carregado pelo usuário entra como opção extra.
    const opcao = document.createElement('option');
    opcao.value = 'hdri';
    opcao.textContent = t('previa.ambienteHdri');
    opcao.hidden = true;
    seletorAmbiente.appendChild(opcao);
  }

  if (seletorAmbiente) {
    const opcaoMaterial = seletorAmbiente.querySelector('option[value="material"]');
    const opcaoNenhum = seletorAmbiente.querySelector('option[value="nenhum"]');
    const opcaoHdri = seletorAmbiente.querySelector('option[value="hdri"]');

    // "Sem ambiente" deixaria o shaderball preto (o material vive só do ambiente).
    if (opcaoMaterial) opcaoMaterial.hidden = !ehMaterial;
    if (opcaoNenhum) opcaoNenhum.hidden = ehMaterial;

    if (ehMaterial) {
      const escolha = preferencias.ambienteMaterial ?? 'material';
      const temCustom = escolha === 'hdri' && Boolean(atual.hdriFonte || preferencias.hdriMaterial);
      seletorAmbiente.value = temCustom ? 'hdri' : (escolha === 'material' || escolha === 'hdri' ? 'material' : escolha);
      if (opcaoHdri) opcaoHdri.hidden = !temCustom;
    } else {
      seletorAmbiente.value = atual.hdriTextura ? 'hdri' : preferencias.ambiente;
      if (opcaoHdri) opcaoHdri.hidden = !atual.hdriTextura;
    }
  }

  if (grupoAmbiente) grupoAmbiente.hidden = !podeAmbiente;
  if (hdri) hdri.hidden = !podeAmbiente;
  if (campoExposicao) campoExposicao.hidden = !podeExpor;
  if (exposicaoReset) exposicaoReset.hidden = !podeExpor;
  if (resetar) {
    resetar.hidden = !podeExpor;
    resetar.onclick = () => resetarAjustes();
  }
  if (controles) controles.hidden = !podeExpor;
  atualizarExposicaoUi();

  if (dica) {
    dica.dataset.original ??= dica.textContent;
    if (eh3d || ehMaterial) {
      dica.textContent = dica.dataset.original;
      dica.style.display = '';
    } else if (atual.ext === 'pdf') {
      dica.textContent = t('pdf.dica');
      dica.style.display = '';
    } else {
      dica.style.display = 'none';
    }
  }

  acoes.hidden = !eh3d && !ehImagem;

  // Quantas vezes a textura se repete no shaderball (o mapa em si pode ser um detalhe
  // pequeno da peça): só faz sentido no material.
  if (repeticaoCampo) repeticaoCampo.hidden = !ehMaterial;
  if (repeticao) {
    const mostrarValor = () => {
      if (repeticaoValor) repeticaoValor.textContent = `${repeticao.value}×`;
    };
    repeticao.value = String(repeticaoTextura.ler());
    mostrarValor();
    repeticao.oninput = () => {
      const vezes = repeticaoTextura.salvar(repeticao.value);
      repeticao.value = String(vezes);
      mostrarValor();
      atual?.ajustarRepeticao?.(vezes);
    };
  }

  // Força do relevo: só existe quando o material tem mapa de deslocamento.
  const temRelevo = ehMaterial && (atual.material?.slots ?? []).some((slot) => slot.papel === 'displacement');
  if (relevoCampo) relevoCampo.hidden = !temRelevo;
  if (relevo) {
    const mostrarValor = () => {
      if (relevoValor) relevoValor.textContent = `${relevo.value}%`;
    };
    relevo.value = String(deslocamentoTextura.ler());
    mostrarValor();
    relevo.oninput = () => {
      const forca = deslocamentoTextura.salvar(relevo.value);
      relevo.value = String(forca);
      mostrarValor();
      atual?.ajustarDeslocamento?.(forca);
    };
  }

  if (grupoMaterial) {
    const temAlgum = Boolean(repeticaoCampo && !repeticaoCampo.hidden)
      || Boolean(relevoCampo && !relevoCampo.hidden);
    grupoMaterial.hidden = !temAlgum;
  }

  if (latlong) {
    latlong.hidden = !ehImagem || ehMaterial;
    const emAmbiente = atual.modo === 'ambiente';
    latlong.classList.toggle('ativo', emAmbiente);
    latlong.textContent = emAmbiente ? t('previa.imagemNormal') : t('previa.latlong');
    latlong.onclick = () => {
      const caminho = atual?.caminho;
      if (!caminho) return;
      if (atual.modo === 'ambiente') abrirImagem(caminho).catch(falhou);
      else abrirAmbiente(caminho).catch(falhou);
    };
  }

  // Arquivo que faz parte de um material: alterna entre a imagem crua e o tile
  // (shaderball) na mesma janela.
  if (tile) {
    const temMaterial = Boolean(atual.material);
    tile.hidden = !ehMaterial && !(ehImagem && temMaterial && atual.modo !== 'ambiente');
    tile.classList.toggle('ativo', ehMaterial);
    tile.textContent = ehMaterial ? t('previa.imagemNormal') : t('previa.verTile');
    tile.onclick = () => {
      const caminho = atual?.caminho;
      if (!caminho) return;
      if (atual.modo === 'material') {
        abrirImagem(caminho, true).catch(falhou);
        return;
      }

      call('mat.detectar', { caminho })
        .then((deteccao) => (deteccao?.material ? abrirMaterial(caminho, deteccao) : null))
        .catch(falhou);
    };
  }

  if (seletorAmbiente) {
    seletorAmbiente.onchange = () => {
      if (ehMaterial) {
        preferencias.ambienteMaterial = seletorAmbiente.value;
        salvarPreferencias();
        atual?.aplicarAmbiente?.();
        return;
      }

      preferencias.ambiente = seletorAmbiente.value;
      salvarPreferencias();
      atual?.aplicarAmbiente?.();
    };
  }

  // A divisória antes do "Redefinir" só faz sentido com outro botão do lado esquerdo.
  if (separadorAcoes) {
    const temOutroBotao = Boolean(tile && !tile.hidden) || Boolean(latlong && !latlong.hidden);
    separadorAcoes.hidden = resetar?.hidden !== false || !temOutroBotao;
  }

  if (hdri) {
    hdri.onclick = async () => {
      try {
        const escolha = await seletor.escolherArquivo({
          titulo: t('previa.carregarHdri'),
          extensoes: ['hdr', 'exr', 'tx'],
          inicial: atual?.caminho ?? '',
        });
        if (!escolha?.caminho) return;

        try {
          await atual?.carregarHdri?.(escolha.caminho);
        } catch (falha) {
          // Arquivo que não é HDR (o "Mostrar todos" deixa escolher qualquer um): avisa
          // e a cena atual continua na tela, em vez de trocar a prévia por um erro.
          ui.toast(t('previa.hdriFalhou', { mensagem: falha?.message ?? '—' }), 'erro', 5000);
          return;
        }

        prepararBarra();
      } catch (erro) {
        falhou(erro);
      }
    };
  }

  if (exposicao) {
    exposicao.oninput = () => {
      const ev = limitarEv(Number(exposicao.value) / 100);
      preferencias.exposicao = fatorDeEv(ev);
      salvarPreferencias();
      atualizarExposicaoUi();
      atual?.aplicarExposicao?.(preferencias.exposicao);
    };
  }

  if (exposicaoReset) {
    exposicaoReset.onclick = () => {
      preferencias.exposicao = 1;
      salvarPreferencias();
      atualizarExposicaoUi();
      atual?.aplicarExposicao?.(1);
    };
  }
}

/**
 * Volta todos os ajustes da prévia ao padrão: exposição em 0 EV, ambiente padrão,
 * repetição em 1×, relevo em 8% e o HDRI/exposição do shaderball guardados no host.
 * Um HDRI carregado à mão sai de cena; o material, se for o caso, é detectado de novo.
 */
async function resetarAjustes() {
  preferencias.ambiente = 'estudio';
  preferencias.ambienteMaterial = 'material';
  delete preferencias.hdriMaterial;
  preferencias.exposicao = 1;
  salvarPreferencias();

  const mudouHost = await ajustesPrevia.restaurar();

  const opcao = document.getElementById('previa-ambiente')?.querySelector('option[value="hdri"]');
  if (opcao) opcao.hidden = true;

  if (atual) {
    atual.hdriTextura = null;
    atual.hdriFonte = null;
    atual.aplicarExposicao?.(1);
    atual.aplicarAmbiente?.();
    atual.ajustarRepeticao?.(repeticaoTextura.ler());
    atual.ajustarDeslocamento?.(deslocamentoTextura.ler());
  }

  // O material usa o HDRI/exposição que o host manda na detecção: se eles mudaram,
  // a cena é montada de novo com o ambiente padrão.
  if (mudouHost && atual?.modo === 'material' && atual.caminho) {
    const caminho = atual.caminho;
    const deteccao = await call('mat.detectar', { caminho }).catch(() => null);
    if (deteccao?.material) {
      await abrirMaterial(caminho, deteccao).catch(falhou);
      return;
    }
  }

  prepararBarra();
  ui.toast(t('previa.resetado'), 'ok', 2600);
}

// ---- imagem (plana e como ambiente lat-long) -----------------------------

async function abrirImagem(caminho, ignorarMaterial = false) {
  const ext = fmt.extensao(caminho);

  // Textura que faz parte de um material (albedo, roughness...): a prévia vira o
  // shaderball com todos os mapas do conjunto, navegável com o mouse — e o botão da
  // barra troca para a imagem crua (e de volta).
  const deteccao = await call('mat.detectar', { caminho }).catch(() => null);
  if (!ignorarMaterial && deteccao?.material) {
    await abrirMaterial(caminho, deteccao);
    return null;
  }

  // .ktx2/.pkm: o host não decodifica textura comprimida, quem desenha é a interface.
  let previa = null;
  let resposta = null;
  if (texturaComprimida.eh(ext)) {
    previa = await texturaComprimida.previaDoCaminho(caminho, 3200);
  } else {
    resposta = await call('fs.preview', { caminho, max: 3200 });
  }

  const img = document.createElement('img');
  img.className = 'previa-rapida-imagem';
  img.src = previa ? previa.dataUrl : `data:${resposta.mime};base64,${resposta.dados}`;
  img.alt = fmt.nomearArquivo(caminho);
  raiz().replaceChildren(img);

  atual = {
    caminho,
    ext,
    categoria: fmt.categoria(ext),
    modo: 'imagem',
    material: deteccao?.material ?? null,
  };
  prepararBarra();
  return resposta;
}

/**
 * Prévia de material (barra de espaço numa textura): o shaderball do app com os slots
 * resolvidos pelo host, o HDRI das opções pré-cozido em níveis de rugosidade e a
 * mesma órbita dos modelos 3D.
 */
async function abrirMaterial(caminho, deteccao) {
  const { material, hdri, exposicao } = deteccao;
  const ext = fmt.extensao(caminho);

  atual = { caminho, ext, categoria: 'imagem', modo: 'material', material };

  if (typeof exposicao === 'number' && Number.isFinite(exposicao)) {
    preferencias.exposicao = fatorDeEv(limitarEv(exposicao));
  }

  iniciarCena({
    semModelo: true,
    semReferencias: true,
    semLuzes: true,
    aoPreparar: async (contexto) => {
      const base = await material3d.carregarShaderball();
      const objeto = base.raiz.clone(true);
      material3d.aplicarFaixaDeCores(objeto);

      // Os mapas em EXR/TIF/TX são convertidos pelo host (em paralelo) só agora,
      // quando o shaderball vai mesmo ser montado.
      await materiais.garantirUrls(material);
      const slots = material.slots.filter((slot) => slot.url);

      const texturas = await material3d.carregarTexturas(slots);

      // Raio da malha em unidades do arquivo: o deslocamento é proporcional a ele.
      objeto.updateMatrixWorld(true);
      const caixa = new THREE.Box3().setFromObject(objeto, true);
      const raio = caixa.getBoundingSphere(new THREE.Sphere()).radius || 1;
      const mat = material3d.construirMaterial(
        slots,
        texturas,
        raio,
        repeticaoTextura.ler(),
        deslocamentoTextura.ler() / 100,
      );
      objeto.traverse((no) => {
        if (no.isMesh && no.material?.name === 'MATERIAL') no.material = mat;
      });

      contexto.definirObjeto(objeto);
      contexto.aoLimpar(() => material3d.descartarMaterial(mat));

      // Slider de repetir a textura: muda o tiling das texturas e redesenha.
      atual.ajustarRepeticao = (vezes) => {
        material3d.definirRepeticao(mat, vezes);
        contexto.redesenhar();
      };

      // Slider do relevo: força do deslocamento em % do raio (0 desliga).
      atual.ajustarDeslocamento = (porcento) => {
        material3d.definirDeslocamento(mat, porcento / 100, raio);
        contexto.redesenhar();
      };

      // Ambiente do shaderball: o HDRI do app (o mesmo das miniaturas), um dos presets
      // gerados na hora ou um HDRI carregado pelo usuário — a escolha é da barra.
      const aplicarAmbiente = async () => {
        const escolha = preferencias.ambienteMaterial ?? 'material';

        if (escolha === 'hdri') {
          try {
            let fonte = atual.hdriFonte;
            if (!fonte && preferencias.hdriMaterial) {
              const preparado = await call('fs.hdriUrl', { caminho: preferencias.hdriMaterial });
              if (preparado?.url) {
                fonte = { url: preparado.url, extensao: preparado.extensao };
                atual.hdriFonte = fonte;
              }
            }
            if (!fonte) throw new Error(t('previa.semHdr'));
            const pronto = await material3d.carregarAmbiente(contexto.renderizador, fonte);
            if (pronto) contexto.definirAmbiente(pronto);
            return;
          } catch (erro) {
            console.error('HDRI do material', erro?.message ?? erro);
            preferencias.ambienteMaterial = 'material';
            salvarPreferencias();
            prepararBarra();
          }
        }

        if (escolha && escolha !== 'material' && escolha !== 'hdri') {
          const gerado = ambiente.gerarPreset(contexto.renderizador, escolha);
          if (gerado.textura) {
            contexto.definirAmbiente(gerado);
            return;
          }
        }

        const pronto = await material3d.carregarAmbiente(contexto.renderizador, hdri).catch(() => null);
        if (pronto) contexto.definirAmbiente(pronto);
      };

      atual.aplicarAmbiente = () => aplicarAmbiente();
      await aplicarAmbiente();
    },
  });

  prepararBarra();
}

async function abrirAmbiente(caminho) {
  const ext = fmt.extensao(caminho);
  const categoria = fmt.categoria(ext);
  // .tx guarda a mesma faixa do .hdr/.exr, mas dentro de um TIFF: o host converte para
  // um formato que o three.js abra sem achatar os realces.
  const ehHdri = ext === 'hdr' || ext === 'exr' || ext === 'tx';

  // Textura comprimida também vira panorama, mas decodificada na interface.
  const comprimida = texturaComprimida.eh(ext);

  // Guarda o que precisa antes de `iniciarCena` trocar o `atual`.
  const dados = ehHdri || comprimida
    ? null
    : await call('fs.preview', { caminho, max: 3200 });

  atual = { caminho, ext, categoria, modo: 'ambiente' };

  iniciarCena({
    semModelo: true,
    aoPreparar: async (contexto) => {
      let textura;
      if (ehHdri) {
        const preparado = await call('fs.hdriUrl', { caminho });
        if (!preparado?.url) throw new Error(t('previa.semHdr'));
        textura = await ambiente.carregarHdri(preparado.url, preparado.extensao);
      } else if (comprimida) {
        const { canvas } = await texturaComprimida.abrirDoCaminho(caminho, 3200);
        textura = new THREE.Texture(canvas);
        textura.needsUpdate = true;
      } else {
        textura = await new THREE.TextureLoader().loadAsync(`data:${dados.mime};base64,${dados.dados}`);
      }

      contexto.definirPanorama(textura);
    },
  });

  prepararBarra();
}

// ---- vídeo --------------------------------------------------------------

async function mostrarVideo(caminho) {
  const corpo = raiz();
  const video = document.createElement('video');
  video.className = 'previa-rapida-video';
  // Sem `autoplay`: cada reabertura do fluxo (busca, laço) decide se toca ou fica pausada.
  video.autoplay = false;
  // Só o arquivo original (Range no próprio arquivo) ganha o controle nativo: no fluxo
  // do ffmpeg a duração é desconhecida e a barra nativa se comporta como transmissão ao
  // vivo, com o cabeçote pulando. Nesse caso usamos os controles da casa.
  video.controls = false;
  video.loop = false;
  corpo.replaceChildren(video);

  let sessao = null;
  let base = 0; // instante do arquivo em que o fluxo atual começa
  let total = 0;
  let reabrindo = false;
  let fechado = false;
  let controles = null;

  const fecharSessao = () => {
    if (!sessao) return;
    call('media.playFechar', { id: sessao.id ?? undefined, midiaId: sessao.midiaId ?? undefined })
      .catch(() => {});
    sessao = null;
  };

  const tocar = async (inicio, continuar) => {
    fecharSessao();

    const resposta = await call('media.play', { caminho, inicio });
    if (!resposta?.ok) {
      throw new Error(resposta?.erro ?? '—');
    }

    sessao = resposta;
    base = resposta.nativo ? 0 : Number(resposta.inicio ?? inicio) || 0;
    total = total || resposta.duracao || 0;
    // O loop do elemento só serve para o arquivo original; o fluxo é sessão única e
    // releria a mesma URL já morta, então a volta é pedida de novo (evento `ended`).
    video.loop = Boolean(resposta.nativo);
    video.controls = Boolean(resposta.nativo);
    video.src = resposta.url;
    video.load();

    if (!continuar) return;

    // Autoplay com som pode ser barrado quando a janela nasce de um atalho de outra janela.
    // Nesse caso toca sem som (o usuário liga no controle) em vez de ficar parado.
    video.play().catch(() => {
      video.muted = true;
      video.play().catch(() => {});
    });
  };

  await tocar(0, true);

  // A escolha da saída de áudio fica no cabeçalho, junto do nome — vale para os dois
  // modos (controle nativo e barra da casa).
  prepararSom(video);

  if (!video.controls) {
    controles = controlesVideo.montarControles({
      video,
      hospedeiro: corpo,
      caminho,
      total,
      obterInicio: () => base,
      aoBuscar: (alvo, continuar) => tocar(alvo, continuar),
    });
  }

  video.addEventListener('ended', async () => {
    if (reabrindo || fechado) return;
    reabrindo = true;
    try {
      await tocar(0, true);
    } catch {
      // sem fluxo novo: mantém o último quadro em vez de derrubar a janela
    } finally {
      reabrindo = false;
    }
  });

  atual.limpar = () => {
    fechado = true;
    controles?.destruir();
    fecharSessao();
    video.pause();
    video.removeAttribute('src');
  };
}

// ---- modelo 3D ----------------------------------------------------------

async function abrirModelo(caminho, ext) {
  if (ext === 'ply') {
    // PLY pode ser malha ou gaussian splats: o cabeçalho decide.
    const { url } = await call('fs.arquivoUrl', { caminho });
    const bruto = await (await fetch(url)).arrayBuffer();

    if (splats.ehSplat(bruto)) {
      iniciarCena({
        aoPreparar: async (contexto) => {
          const nuvem = await splats.carregar(url);
          contexto.definirObjeto(nuvem.objeto);
          // O tamanho em pixels depende da altura real do buffer (devicePixelRatio incluso)
          // e a ordem dos splats depende da câmera: as duas coisas são acertadas antes de
          // cada desenho.
          const tamanho = new THREE.Vector2();
          const acertarTela = () => {
            contexto.renderizador.getDrawingBufferSize(tamanho);
            nuvem.atualizarTela(tamanho.x, tamanho.y);
          };
          acertarTela();
          contexto.aoRedimensionar(acertarTela);
          contexto.aoRenderizar(() => nuvem.atualizarCamera(contexto.camera));
          contexto.aoLimpar(() => nuvem.dispose());
        },
      });
      return;
    }

    iniciarCena({
      aoPreparar: async (contexto) => {
        const loader = new PLYLoader();
        const geometria = await loader.loadAsync(url);
        geometria.computeVertexNormals();
        const temCor = Boolean(geometria.getAttribute('color'));
        contexto.definirObjeto(new THREE.Mesh(
          geometria,
          new THREE.MeshStandardMaterial({
            color: temCor ? 0xffffff : 0xb9c0c9,
            vertexColors: temCor,
            metalness: 0.1,
            roughness: 0.7,
          }),
        ));
      },
    });
    return;
  }

  const arquivo = await call('modelo.arquivo', { caminho });
  if (!arquivo?.ok) {
    throw new Error(arquivo?.erro ?? t('previa.semModelo', { ext }));
  }

  iniciarCena({
    aoPreparar: async (contexto) => {
      const loader = await criadorDeLoader(arquivo.ext ?? ext);
      if (!loader) throw new Error(t('previa.semModelo', { ext: arquivo.ext ?? ext }));
      contexto.definirObjeto(await carregarModelo(loader, arquivo.url, arquivo.ext ?? ext));
    },
  });
}

/**
 * Cena única de modelos, splats e panorama: renderer com tone mapping, luz de estúdio,
 * órbita com os três botões e ambiente que pode ser trocado sem recarregar o modelo.
 */
function iniciarCena({ aoPreparar, semModelo = false, semReferencias = false, semLuzes = false }) {
  const corpo = document.getElementById('previa-rapida-corpo');
  const canvas = document.createElement('canvas');
  canvas.className = 'previa-rapida-canvas';
  corpo.replaceChildren(canvas);

  const largura = corpo.clientWidth || 720;
  const altura = corpo.clientHeight || 520;

  const renderizador = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderizador.setPixelRatio(window.devicePixelRatio || 1);
  renderizador.setSize(largura, altura, false);
  renderizador.setClearColor(0x121316, 1);
  // Pipeline correto para ACES: texturas HDR entram lineares, o tone mapping
  // expõe em luz linear e a saída é convertida para sRGB pelo renderer.
  renderizador.outputColorSpace = THREE.SRGBColorSpace;
  renderizador.toneMapping = THREE.ACESFilmicToneMapping;
  renderizador.toneMappingExposure = preferencias.exposicao;

  const cena = new THREE.Scene();
  cena.background = new THREE.Color(0x121316);

  const ambienteLuz = new THREE.AmbientLight(0xffffff, 0.35);
  const principal = new THREE.DirectionalLight(0xffffff, 1.5);
  principal.position.set(3, 5, 4);
  const preenchimento = new THREE.DirectionalLight(0x9fc4e8, 0.5);
  preenchimento.position.set(-4, -2, -3);
  if (!semLuzes) {
    // Material vive só do HDRI: luz extra achataria o reflexo que ele está mostrando.
    cena.add(ambienteLuz, principal, preenchimento);
  }

  const camera = new THREE.PerspectiveCamera(40, largura / altura, 0.0001, 10000);

  // ---- referências fixas à direita: cromo, cinza e o cartão de cores ----
  // Cena separada desenhada por cima (clearDepth): elas não orbitam com o modelo nem
  // somem atrás dele. A câmera do overlay acompanha o giro da câmera principal, então
  // o cromo reflete a direção que está sendo olhada e o cartão recebe a luz do lado
  // para onde a vista aponta.
  const cenaBolas = new THREE.Scene();
  const cameraBolas = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  const grupoBolas = new THREE.Group();
  grupoBolas.position.z = -3;
  cameraBolas.add(grupoBolas);
  cenaBolas.add(cameraBolas);

  const RAIO_BOLA = 0.16;
  const geometriaBola = new THREE.SphereGeometry(RAIO_BOLA, 48, 32);

  const uniformesBolas = {
    uCubo: { value: null },
    uIrradiancia: { value: null },
    uTemAmbiente: { value: 0 },
    uExposure: { value: preferencias.exposicao },
    uCameraPos: { value: new THREE.Vector3() },
    uAlbedo: { value: new THREE.Color(0x7a7a7a) },
  };

  const materialCromo = new THREE.ShaderMaterial({
    uniforms: uniformesBolas,
    vertexShader: SHADER_MUNDO,
    fragmentShader: SHADER_CROMO,
    toneMapped: false,
  });

  const materialCinza = new THREE.ShaderMaterial({
    uniforms: uniformesBolas,
    vertexShader: SHADER_MUNDO,
    fragmentShader: SHADER_CINZA,
    toneMapped: false,
  });

  const bolaCromo = new THREE.Mesh(geometriaBola, materialCromo);
  const bolaCinza = new THREE.Mesh(geometriaBola, materialCinza);
  bolaCromo.position.y = 0.44;
  bolaCinza.position.y = 0.04;
  grupoBolas.add(bolaCromo, bolaCinza);

  // Cartão de cores: placa de plástico com chanfro, virada para a câmera. A frente leva
  // o albedo dos 24 quadros; o corpo, quase preto, pega o reflexo do ambiente com
  // fresnel — é o que desenha o fio de luz do chanfro.
  const texturasCartao = criarTexturasCartao();
  const materialCartao = new THREE.ShaderMaterial({
    uniforms: {
      ...uniformesBolas,
      uCartao: { value: texturasCartao.albedo },
      uMascara: { value: texturasCartao.mascara },
    },
    vertexShader: SHADER_MUNDO_UV,
    fragmentShader: SHADER_CARTAO,
    toneMapped: false,
  });

  const ALTURA_CARTAO = 0.34;
  const LARGURA_CARTAO = ALTURA_CARTAO * (CARTAO_LARGURA / CARTAO_ALTURA);
  const geometriaCartao = criarGeometriaCartao(LARGURA_CARTAO, ALTURA_CARTAO, 0.012);

  const cartaoCores = new THREE.Mesh(geometriaCartao, materialCartao);
  cartaoCores.position.y = -0.44;
  grupoBolas.add(cartaoCores);

  // Cubemap em resolução cheia (espelho exato) e mapa de irradiância convoluído
  // por cosseno (difusa). O PMREM do modelo não é usado nas esferas.
  let cuboBolas = null;
  let irradianciaBolas = null;

  const liberarMapasBolas = () => {
    if (cuboBolas) {
      cuboBolas.dispose();
      cuboBolas = null;
    }
    if (irradianciaBolas) {
      irradianciaBolas.dispose();
      irradianciaBolas = null;
    }
    uniformesBolas.uCubo.value = null;
    uniformesBolas.uIrradiancia.value = null;
    uniformesBolas.uTemAmbiente.value = 0;
  };

  const definirMapasBolas = (fonte) => {
    liberarMapasBolas();
    if (!fonte) return;

    const cubo = ambiente.criarCuboAmbiente(renderizador, fonte);
    const irradiancia =
      (fonte.textura && ambiente.criarIrradianciaDeTextura(fonte.textura)) ||
      ambiente.criarIrradianciaDeCubo(renderizador, cubo.texture);

    cuboBolas = cubo;
    irradianciaBolas = irradiancia;
    uniformesBolas.uCubo.value = cubo.texture;
    uniformesBolas.uIrradiancia.value = irradiancia;
    uniformesBolas.uTemAmbiente.value = 1;
  };

  const ajustarCameraBolas = () => {
    const aspecto = camera.aspect || 1;
    cameraBolas.left = -aspecto;
    cameraBolas.right = aspecto;
    cameraBolas.top = 1;
    cameraBolas.bottom = -1;
    cameraBolas.updateProjectionMatrix();
    // O cartão é o elemento mais largo da coluna: a folga da direita é pensada nele.
    grupoBolas.position.x = Math.max(0.2, aspecto - 0.42);
  };
  ajustarCameraBolas();

  // A órbita é um quaternion, não azimute/elevação: com ângulos esféricos a câmera
  // atravessa o polo e o mundo "vira" de lado. Com o giro acumulado (yaw no eixo
  // vertical do mundo + pitch no eixo horizontal da tela) a rotação continua de onde
  // parou e o modelo pode ficar de cabeça para baixo.
  const orbita = {
    rotacao: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, 0.7, 0, 'YXZ')),
    alvo: new THREE.Vector3(),
  };
  const eixoY = new THREE.Vector3(0, 1, 0);
  const eixoX = new THREE.Vector3(1, 0, 0);
  let raioModelo = 1;
  let distancia = 3.2 * raioModelo;
  let panorama = false;

  const aplicarCamera = () => {
    const d = panorama ? 0.0001 : distancia;
    camera.position.copy(orbita.alvo).add(new THREE.Vector3(0, 0, d).applyQuaternion(orbita.rotacao));
    // O "cima" da câmera acompanha o giro: sem isso o `lookAt` força o horizonte a
    // ficar nivelado e o modelo nunca aparece invertido.
    camera.up.copy(eixoY).applyQuaternion(orbita.rotacao);
    camera.lookAt(orbita.alvo);
    camera.updateMatrixWorld();
    uniformesBolas.uCameraPos.value.copy(camera.position);
    for (const acao of antesDoDesenho) acao();
    renderizador.render(cena, camera);

    // Overlay das esferas: acompanha a câmera e preserva a cor já desenhada,
    // limpando só a profundidade.
    if (semReferencias) return;

    cameraBolas.position.copy(camera.position);
    cameraBolas.quaternion.copy(camera.quaternion);
    cameraBolas.updateMatrixWorld();

    const autoLimpar = renderizador.autoClear;
    renderizador.autoClear = false;
    renderizador.clearDepth();
    renderizador.render(cenaBolas, cameraBolas);
    renderizador.autoClear = autoLimpar;
  };

  const redimensionar = () => {
    const l = corpo.clientWidth || largura;
    const a = corpo.clientHeight || altura;
    renderizador.setSize(l, a, false);
    camera.aspect = l / a;
    camera.updateProjectionMatrix();
    ajustarCameraBolas();
    aplicarCamera();
  };

  window.addEventListener('resize', redimensionar);

  // ---- mouse: esquerdo orbita, meio desloca, direito/roda dá zoom ----
  let botao = -1;
  let anterior = { x: 0, y: 0 };

  /**
   * Zoom em pixels de arraste. No modelo mexe na distância; no panorama (que fica
   * dentro da esfera) mexe no FOV — a distância ali é fixa e não mudaria nada.
   */
  const aplicarZoom = (deltaPx) => {
    if (!Number.isFinite(deltaPx) || deltaPx === 0) return;

    const fator = Math.exp(deltaPx * 0.006);
    if (panorama) {
      camera.fov = Math.min(110, Math.max(15, camera.fov * fator));
      camera.updateProjectionMatrix();
    } else {
      distancia = Math.min(raioModelo * 50, Math.max(raioModelo * 0.05, distancia * fator));
    }
  };

  canvas.addEventListener('pointerdown', (evento) => {
    botao = evento.button;
    anterior = { x: evento.clientX, y: evento.clientY };
    canvas.setPointerCapture?.(evento.pointerId);
    evento.preventDefault();
  });

  canvas.addEventListener('pointermove', (evento) => {
    if (botao < 0) return;

    const dx = evento.clientX - anterior.x;
    const dy = evento.clientY - anterior.y;
    anterior = { x: evento.clientX, y: evento.clientY };

    if (botao === 0) {
      // Yaw no eixo vertical do mundo, pitch no eixo horizontal da tela, sem limite.
      const giroY = new THREE.Quaternion().setFromAxisAngle(eixoY, -dx * 0.008);
      const giroX = new THREE.Quaternion().setFromAxisAngle(eixoX, -dy * 0.008);
      orbita.rotacao.premultiply(giroY).multiply(giroX);
    } else if (botao === 1) {
      const escala = Math.max(distancia, raioModelo) * 0.0016;
      const direita = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
      const cima = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
      orbita.alvo.addScaledVector(direita, -dx * escala);
      orbita.alvo.addScaledVector(cima, dy * escala);
    } else {
      // Direito (2) e qualquer outro botão: arrastar em qualquer eixo dá zoom.
      aplicarZoom(dx + dy);
    }

    aplicarCamera();
  });

  const soltar = (evento) => {
    botao = -1;
    canvas.releasePointerCapture?.(evento.pointerId);
  };

  canvas.addEventListener('pointerup', soltar);
  canvas.addEventListener('pointerleave', soltar);
  canvas.addEventListener('wheel', (evento) => {
    evento.preventDefault();
    aplicarZoom(Math.sign(evento.deltaY) * 18);
    aplicarCamera();
  }, { passive: false });
  canvas.addEventListener('mousedown', (evento) => evento.preventDefault());
  canvas.addEventListener('contextmenu', (evento) => evento.preventDefault());

  const alvos = [];
  const limpezas = [];
  const antesDoDesenho = [];
  let ambienteGerado = null;
  let texturaPanorama = null;

  /**
   * Descarta o ambiente atual da cena, se for nosso. O do shaderball vem do cache do
   * `material3d` (compartilhado entre materiais e trocas de ambiente) e não pode ser
   * descartado: ele volta do cache na próxima aplicação e, descartado, a cena ficava
   * sem luz — era o que acontecia ao clicar em "Redefinir" com o HDRI do material.
   */
  const descartarAmbiente = (gerado) => {
    if (gerado?.alvo && !gerado.compartilhado) gerado.alvo.dispose();
  };

  const contexto = {
    renderizador,
    canvas,
    camera,
    definirObjeto(objeto) {
      const grupo = new THREE.Group();
      grupo.add(objeto);
      cena.add(grupo);
      alvos.push(grupo);

      objeto.updateMatrixWorld(true);
      const caixa = new THREE.Box3().setFromObject(objeto, true);
      if (!caixa.isEmpty()) {
        const centro = caixa.getCenter(new THREE.Vector3());
        raioModelo = caixa.getBoundingSphere(new THREE.Sphere()).radius || 1;
        objeto.position.sub(centro);
        distancia = raioModelo * 2.4;

        // Planos da câmera colados no modelo: com `near` minúsculo o buffer de
        // profundidade perde precisão e as superfícies coladas do shaderball brigam
        // (z-fighting). O zoom mínimo do usuário é 0,05 do raio, então 0,02 cobre.
        camera.near = raioModelo * 0.02;
        camera.far = raioModelo * 40;
        camera.updateProjectionMatrix();
      }

      aplicarCamera();
    },
    definirPanorama(textura) {
      // Imagem comum vira sRGB antes de alimentar PMREM e o fundo; HDR/EXR já
      // chegam lineares dos loaders.
      if (textura.colorSpace === THREE.NoColorSpace) {
        textura.colorSpace = THREE.SRGBColorSpace;
      }

      texturaPanorama = textura;
      panorama = true;
      distancia = 0.0001;
      camera.fov = 75;
      camera.near = 0.0001;
      camera.far = 10000;
      camera.updateProjectionMatrix();
      cena.background = textura;
      cena.remove(principal, preenchimento, ambienteLuz);
      definirMapasBolas({ textura });
      contexto.definirAmbiente(ambiente.ambienteDeImagem(renderizador, textura));
      aplicarCamera();
    },
    definirAmbiente(gerado) {
      if (ambienteGerado !== gerado) {
        descartarAmbiente(ambienteGerado);
      }
      ambienteGerado = gerado;
      cena.environment = gerado.textura;
      aplicarCamera();
    },
    aoRedimensionar(acao) {
      const ouvinte = () => acao();
      window.addEventListener('resize', ouvinte);
      limpezas.push(() => window.removeEventListener('resize', ouvinte));
      acao();
    },
    /** Gancho antes de cada desenho (splats: reordenar pela câmera). */
    aoRenderizar(acao) {
      antesDoDesenho.push(acao);
    },
    aoLimpar(acao) {
      limpezas.push(acao);
    },
    /** Redesenha com a câmera e o ambiente atuais (mudanças no material). */
    redesenhar() {
      aplicarCamera();
    },
  };

  atual.aplicarExposicao = (valor) => {
    renderizador.toneMappingExposure = valor;
    uniformesBolas.uExposure.value = valor;
    aplicarCamera();
  };

  atual.aplicarAmbiente = () => {
    if (atual.modo === 'material') {
      // O ambiente do material é o HDRI das opções; não segue os presets dos modelos.
      return;
    }

    if (panorama || semModelo) {
      // Panorama já traz a própria luz na textura.
      if (texturaPanorama) {
        contexto.definirAmbiente(ambiente.ambienteDeImagem(renderizador, texturaPanorama));
      }
      return;
    }

    descartarAmbiente(ambienteGerado);
    ambienteGerado = null;

    if (preferencias.ambiente === 'nenhum') {
      cena.environment = null;
      liberarMapasBolas();
      cena.background = new THREE.Color(0x121316);
      aplicarCamera();
      return;
    }

    if (preferencias.ambiente === 'hdri' && atual?.hdriTextura) {
      definirMapasBolas({ textura: atual.hdriTextura });
      contexto.definirAmbiente(ambiente.ambienteDeImagem(renderizador, atual.hdriTextura));
      return;
    }

    const gerado = ambiente.gerarPreset(renderizador, preferencias.ambiente, (cenaPreset) => {
      definirMapasBolas({ cena: cenaPreset });
    });
    if (gerado.textura) {
      // O preset ilumina o modelo; o fundo continua o escuro do app (o cubemap difuso
      // do PMREM não serve como céu — vira uma mancha).
      contexto.definirAmbiente(gerado);
    } else {
      liberarMapasBolas();
    }
  };

  atual.carregarHdri = async (caminho) => {
    const preparado = await call('fs.hdriUrl', { caminho });
    if (!preparado?.url) throw new Error(t('previa.semHdr'));

    // Shaderball: o arquivo vira a fonte do ambiente do material (PMREM pelo
    // `material3d`), guardado na preferência para a próxima prévia de material.
    if (atual.modo === 'material') {
      atual.hdriFonte = { url: preparado.url, extensao: preparado.extensao };
      preferencias.ambienteMaterial = 'hdri';
      preferencias.hdriMaterial = caminho;
      salvarPreferencias();
      await atual.aplicarAmbiente?.();
      return;
    }

    atual.hdriTextura = await ambiente.carregarHdri(preparado.url, preparado.extensao);
    preferencias.ambiente = 'hdri';
    salvarPreferencias();

    const seletorAmbiente = document.getElementById('previa-ambiente');
    if (seletorAmbiente) {
      const opcao = seletorAmbiente.querySelector('option[value="hdri"]');
      if (opcao) opcao.hidden = false;
      seletorAmbiente.value = 'hdri';
    }

    contexto.definirAmbiente(ambiente.ambienteDeImagem(renderizador, atual.hdriTextura));
    definirMapasBolas({ textura: atual.hdriTextura });
    if (!panorama) cena.background = atual.hdriTextura;
  };

  atual.limpar = () => {
    window.removeEventListener('resize', redimensionar);
    limpezas.forEach((acao) => {
      try {
        acao();
      } catch {
        // silencioso
      }
    });
    descartarAmbiente(ambienteGerado);
    liberarMapasBolas();
    geometriaBola.dispose();
    bolaCromo.material.dispose();
    bolaCinza.material.dispose();
    geometriaCartao.dispose();
    materialCartao.dispose();
    texturasCartao.albedo.dispose();
    texturasCartao.mascara.dispose();
    renderizador.dispose();
    alvos.forEach((grupo) => {
      grupo.traverse?.((filho) => {
        filho.geometry?.dispose?.();
        const material = filho.material;
        if (Array.isArray(material)) material.forEach((m) => m?.dispose?.());
        else material?.dispose?.();
      });
    });
  };

  aplicarCamera();
  atual.aplicarAmbiente();

  Promise.resolve(aoPreparar(contexto))
    .then(() => aplicarCamera())
    .catch(falhou);
}

async function criadorDeLoader(ext) {
  switch (ext) {
    case 'glb':
    case 'gltf':
      return new GLTFLoader();
    case 'obj':
      return new OBJLoader();
    case 'stl':
      return new STLLoader();
    case 'fbx':
      return new FBXLoader();
    case 'usdz':
      return new USDZLoader();
    case 'ply':
      return new PLYLoader();
    case 'dae': {
      // Sob demanda: o ColladaLoader arrasta o TGALoader junto.
      const { ColladaLoader } = await import('../vendor/three/examples/jsm/loaders/ColladaLoader.js');
      return new ColladaLoader();
    }
    default:
      return null;
  }
}

function carregarModelo(loader, url, ext) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (resultado) => {
        if (!resultado) {
          reject(new Error(t('previa.semGeometria')));
        } else if (ext === 'glb' || ext === 'gltf') {
          resolve(resultado.scene);
        } else if (ext === 'stl') {
          resultado.computeVertexNormals();
          resolve(new THREE.Mesh(
            resultado,
            new THREE.MeshStandardMaterial({ color: 0xb9c0c9, metalness: 0.1, roughness: 0.7 }),
          ));
        } else {
          resolve(resultado.scene ?? resultado);
        }
      },
      undefined,
      (erro) => reject(erro instanceof Error ? erro : new Error('falha ao ler o modelo')),
    );
  });
}
