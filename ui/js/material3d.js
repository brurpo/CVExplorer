import * as THREE from '../vendor/three/build/three.module.min.js';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { CORES_CARTAO } from './coresCartao.js';

/**
 * Shaderball PBR dos materiais. Usado pela miniatura combinada (Web Worker) e pela
 * prévia que abre com espaço (thread da interface): o mesmo GLB, o mesmo HDRI e o
 * mesmo material construído a partir dos slots resolvidos pelo host.
 *
 * O HDRI passa por um PMREM uma única vez por arquivo — é o "prebake": todos os
 * níveis de rugosidade saem prontos num único cubemap com mips, então desenhar cada
 * shaderball é só trocar texturas e renderizar um quadro.
 */

export const URL_SHADERBALL = new URL('../assets/shaderball.glb', import.meta.url).href;

/**
 * Escala padrão do deslocamento como fração do raio do modelo. Precisa ser relativa: o
 * GLB tem raio ~10.5 em unidades próprias, então um valor absoluto de 0.035 não mexia
 * em nada que se visse. O mapa só empurra para fora: preto = nada deslocado.
 */
const DESLOCAMENTO = 0.08;

/**
 * Câmera da miniatura: azimute e elevação em graus (0° = de frente para o shaderball).
 * O ângulo mostra a concavidade do shaderball e o selo na mesma vista, como um render
 * de produto — é a vista fixa das telhas combinadas e do tile do inspetor.
 */
export const ANGULO_MINIATURA = { azimute: 42, elevacao: 16 };

/** Lado máximo das texturas levadas para o shaderball (a pasta pode ter 4k/8k). */
const LADO_TEXTURA_PADRAO = 1024;

let shaderball = null;
let rendererMini = null;
const ambientes = new WeakMap();
const texturas = new Map();
const MAX_TEXTURAS = 64;

// ---- shaderball ------------------------------------------------------------

/** Carrega o GLB uma vez e separa as malhas: a principal (MATERIAL) e a faixa de cores. */
export async function carregarShaderball(url = URL_SHADERBALL) {
  if (shaderball && shaderball.url === url) {
    return shaderball;
  }

  const gltf = await new GLTFLoader().loadAsync(url);
  const raiz = gltf.scene;
  const principais = [];
  const faixas = [];

  raiz.traverse((no) => {
    if (!no.isMesh) return;
    const materiais = Array.isArray(no.material) ? no.material : [no.material];
    if (materiais.some((m) => m?.name === 'MATERIAL')) principais.push(no);
    if (materiais.some((m) => m?.name === 'COLOR_STRIP')) faixas.push(no);
    no.geometry?.computeBoundingBox?.();
  });

  shaderball = { url, raiz, principais, faixas };
  return shaderball;
}

/**
 * ColorChecker em faixas verticais: 24 colunas, uma por quadro. Os UVs da faixa do
 * GLB percorrem U em 24 trechos (e V numa linha só), então a ordem 6 × 4 do cartão
 * clássico é o que aparece ao longo da fita.
 */
function texturaFaixaCores() {
  const colunas = CORES_CARTAO.length;
  const largura = colunas * 8;
  const altura = 8;
  const dados = new Uint8Array(largura * altura * 4);

  for (let y = 0; y < altura; y++) {
    for (let x = 0; x < largura; x++) {
      const [r, g, b] = CORES_CARTAO[Math.floor(x / 8)];
      const i = ((y * largura) + x) * 4;
      dados[i] = r;
      dados[i + 1] = g;
      dados[i + 2] = b;
      dados[i + 3] = 255;
    }
  }

  const textura = new THREE.DataTexture(dados, largura, altura, THREE.RGBAFormat);
  textura.colorSpace = THREE.SRGBColorSpace;
  textura.magFilter = THREE.LinearFilter;
  textura.minFilter = THREE.LinearFilter;
  textura.wrapS = THREE.ClampToEdgeWrapping;
  textura.wrapT = THREE.ClampToEdgeWrapping;
  textura.needsUpdate = true;
  return textura;
}

let texturaCores = null;

/** Ajusta a faixa de cores do GLB para o ColorChecker (o material vem sem textura). */
export function aplicarFaixaDeCores(objeto) {
  texturaCores ??= texturaFaixaCores();

  objeto.traverse((no) => {
    if (!no.isMesh) return;

    const materiais = Array.isArray(no.material) ? no.material : [no.material];
    if (!materiais.some((m) => m?.name === 'COLOR_STRIP')) return;

    const trocar = (material) => {
      const novo = material.clone();
      novo.map = texturaCores;
      novo.color?.setRGB(1, 1, 1);
      novo.needsUpdate = true;
      return novo;
    };

    no.material = Array.isArray(no.material) ? no.material.map(trocar) : trocar(no.material);
  });
}

// ---- texturas dos slots ----------------------------------------------------

/**
 * Largura e altura lidas do cabeçalho (PNG / JPEG / WebP), só com os primeiros bytes.
 * Serve para reduzir a textura na decodificação — decodificar 4k/8k e reduzir depois
 * custa o mesmo, mas o bitmap e a subida para a GPU ficam 16× menores.
 */
async function dimensoesDaImagem(blob) {
  try {
    const buf = new Uint8Array(await blob.slice(0, 131072).arrayBuffer());
    const dv = new DataView(buf.buffer);

    // PNG: IHDR começa em 8 e as dimensões ficam em 16..24.
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
      return { largura: dv.getUint32(16), altura: dv.getUint32(20) };
    }

    // JPEG: percorre os segmentos até um SOFn (tem as dimensões).
    if (buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const marcador = buf[i + 1];
        if (marcador === 0xFF) { i++; continue; }
        if (marcador === 0xD8 || marcador === 0x01 || (marcador >= 0xD0 && marcador <= 0xD7)) { i += 2; continue; }
        const tamanho = dv.getUint16(i + 2);
        const ehSof = marcador >= 0xC0 && marcador <= 0xCF
          && marcador !== 0xC4 && marcador !== 0xC8 && marcador !== 0xCC;
        if (ehSof) {
          return { largura: dv.getUint16(i + 7), altura: dv.getUint16(i + 5) };
        }
        if (tamanho < 2) break;
        i += 2 + tamanho;
      }
      return null;
    }

    // WebP: RIFF....WEBP + VP8X (24 bits), VP8 (14 bits) ou VP8L (14 bits).
    if (buf.length > 32 && buf[0] === 0x52 && buf[8] === 0x57 && buf[9] === 0x45) {
      const tipo = String.fromCharCode(buf[12], buf[13], buf[14], buf[15]);
      if (tipo === 'VP8X') {
        return {
          largura: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
          altura: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        };
      }
      if (tipo === 'VP8 ') {
        return { largura: dv.getUint16(26, true) & 0x3FFF, altura: dv.getUint16(28, true) & 0x3FFF };
      }
      if (tipo === 'VP8L') {
        const bits = dv.getUint32(21, true);
        return { largura: (bits & 0x3FFF) + 1, altura: ((bits >> 14) & 0x3FFF) + 1 };
      }
    }
  } catch {
    // cabeçalho inesperado: segue sem reduzir
  }

  return null;
}

async function carregarTextura(url, limite) {
  const chave = `${url}|${limite}`;
  const emCache = texturas.get(chave);
  if (emCache) {
    // Mantém a entrada no fim da fila (LRU simples pelo Map).
    texturas.delete(chave);
    texturas.set(chave, emCache);
    return emCache;
  }

  const resposta = await fetch(url);
  if (!resposta.ok) throw new Error(`textura nao carregou: ${resposta.status}`);
  const blob = await resposta.blob();

  const opcoes = { premultiplyAlpha: 'none' };
  const dim = await dimensoesDaImagem(blob);
  if (dim && Math.max(dim.largura, dim.altura) > limite) {
    const fator = limite / Math.max(dim.largura, dim.altura);
    opcoes.resizeWidth = Math.max(1, Math.round(dim.largura * fator));
    opcoes.resizeHeight = Math.max(1, Math.round(dim.altura * fator));
    opcoes.resizeQuality = 'medium';
  }

  const bitmap = await createImageBitmap(blob, opcoes);

  const textura = new THREE.Texture(bitmap);
  // O shaderball vem do glTF (V para baixo): a imagem entra como está, sem inverter.
  textura.flipY = false;
  textura.colorSpace = THREE.NoColorSpace;
  textura.wrapS = THREE.RepeatWrapping;
  textura.wrapT = THREE.RepeatWrapping;
  textura.needsUpdate = true;

  texturas.set(chave, textura);
  if (texturas.size > MAX_TEXTURAS) {
    const [primeira, velha] = texturas.entries().next().value;
    texturas.delete(primeira);
    velha.dispose();
    velha.image?.close?.();
  }

  return textura;
}

/** Carrega (com cache por URL + tamanho) as texturas de todos os slots, em paralelo. */
export async function carregarTexturas(slots, limite = LADO_TEXTURA_PADRAO) {
  const mapa = new Map();
  const pedidos = [];

  for (const slot of slots ?? []) {
    if (!slot?.url || mapa.has(slot.url)) continue;
    mapa.set(slot.url, null);
    pedidos.push(carregarTextura(slot.url, limite).then((textura) => mapa.set(slot.url, textura)));
  }

  await Promise.all(pedidos);
  return mapa;
}

/** Mesmo regex que o WebGLProgram do three usa para resolver os chunks de shader. */
const INCLUDE_DE_CHUNK = /^[ \t]*#include +<([\w\d./]+)>/gm;

/**
 * Resolve os `#include <chunk>` do shader antes do three, para os trocas de canal
 * encontrarem o texto real das amostras. Include desconhecido fica como está (o three
 * resolve ou reclama).
 */
function expandirIncludes(fonte, profundidade = 0) {
  if (profundidade > 8 || !fonte.includes('#include')) {
    return fonte;
  }

  return fonte.replace(INCLUDE_DE_CHUNK, (linha, nome) => {
    const trecho = THREE.ShaderChunk[nome];
    return trecho === undefined ? linha : expandirIncludes(trecho, profundidade + 1);
  });
}

/** Mapas de textura que o material usa (na ordem em que a repetição é aplicada). */
const MAPAS_DO_MATERIAL = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'displacementMap',
];

/**
 * Repete as texturas do material `repeticao` vezes (o slider de "repetir" do tile).
 * As texturas vindas de `carregarTexturas` são compartilhadas pelo cache — mexer no
 * `repeat` delas mudaria todos os desenhos — então a primeira mudança clona o mapa e
 * o material passa a usar a cópia.
 */
export function definirRepeticao(material, repeticao) {
  if (!material) return;
  const n = Math.max(0.01, Number(repeticao) || 1);
  const proprias = material.userData.texturasRepetidas ?? (material.userData.texturasRepetidas = []);
  let trocou = false;

  for (const propriedade of MAPAS_DO_MATERIAL) {
    const mapa = material[propriedade];
    if (!mapa) continue;

    if (!proprias.includes(mapa)) {
      const copia = mapa.clone();
      copia.needsUpdate = true;
      material[propriedade] = copia;
      proprias.push(copia);
      trocou = true;
    }

    material[propriedade].repeat.set(n, n);
  }

  // Trocar as instâncias dos mapas pede recompor o programa; só o `repeat` não.
  if (trocou) material.needsUpdate = true;
}

/** Descarta o material e as texturas clonadas que a repetição criou. */
export function descartarMaterial(material) {
  for (const textura of material?.userData?.texturasRepetidas ?? []) {
    textura.dispose();
  }
  material?.dispose?.();
}

/**
 * Força do relevo no shaderball já montado (o slider de deslocamento): `forca` é a
 * fração do raio, e o viés fica em zero — preto no mapa continua sem deslocar nada.
 */
export function definirDeslocamento(material, forca, raioModelo = 1) {
  if (!material?.displacementMap) return;
  material.displacementScale = Math.max(0, Number(forca) || 0) * (raioModelo || 1);
  material.displacementBias = 0;
}

/**
 * Constrói o MeshPhysicalMaterial a partir dos slots: mapa por papel, troca de canal
 * (ORM/RMA) e inversão (gloss) pelo `onBeforeCompile`. `raioModelo` é o raio da malha
 * em unidades do arquivo: o deslocamento é uma fração dele (`deslocamento`, padrão
 * DESLOCAMENTO).
 */
export function construirMaterial(
  slots,
  mapaTexturas,
  raioModelo = 1,
  repeticao = 1,
  deslocamento = DESLOCAMENTO,
) {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.55,
    metalness: 0,
    envMapIntensity: 1,
  });

  const porPapel = new Map();
  for (const slot of slots ?? []) {
    if (!porPapel.has(slot.papel)) porPapel.set(slot.papel, slot);
  }

  const trocas = [];
  const trocasVertice = [];
  // O .tx que o maketx gera guarda a cor ja linearizada (ele converte a sRGB na
  // escrita): marcar como sRGB no three aplicaria o gama de novo e escureceria o mapa.
  const ehTx = (slot) => /\.tx$/i.test(slot.arquivo ?? slot.url ?? '');

  const pedir = (slot, srgb) => {
    const textura = mapaTexturas.get(slot.url);
    if (!textura) return null;
    if (srgb) textura.colorSpace = ehTx(slot) ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    return textura;
  };

  const albedo = porPapel.get('albedo');
  if (albedo) {
    material.map = pedir(albedo, true);
    material.roughness = 0.55;
  }

  const normal = porPapel.get('normal');
  if (normal) {
    material.normalMap = pedir(normal, false);
    // Normal map em convenção DirectX tem o verde invertido em relação ao OpenGL.
    material.normalScale = new THREE.Vector2(1, normal.inverterY ? -1 : 1);
  }

  /**
   * Canal que este slot amostra — quem decide é o host, ao resolver o material:
   *  - 'r' | 'g' | 'b' | 'a': o arquivo guarda VÁRIOS mapas empacotados nos canais
   *    (ARM/ORM/RMA, "_ao_rough_metal"...) e cada slot tem o seu (roughness no G do ARM,
   *    metallic no B, ao no R — ou o que a ordem do arquivo mandar);
   *  - 'l': o arquivo traz SÓ este mapa (mapa dedicado) — o valor está no canal R.
   * Mapas cinzentos têm R=G=B, mas um EXR/TX de um canal só deixa G e B zerados: ler o G
   * ali dava roughness 0 (peça de espelho). Por isso o dedicado cai no R, e o empacotado
   * continua no canal que o host mandou.
   */
  const canalDe = (slot) => {
    const canal = slot.canal ?? '';
    return canal === '' || canal === 'l' ? 'r' : canal;
  };

  const rough = porPapel.get('roughness');
  if (rough) {
    material.roughnessMap = pedir(rough, false);
    material.roughness = 1;
    const canal = canalDe(rough);
    const amostra = rough.inverter ? `(1.0 - texelRoughness.${canal})` : `texelRoughness.${canal}`;
    trocas.push(['roughnessFactor *= texelRoughness.g;', `roughnessFactor *= ${amostra};`]);
  }

  const metal = porPapel.get('metallic');
  if (metal) {
    material.metalnessMap = pedir(metal, false);
    material.metalness = 1;
    const canal = canalDe(metal);
    trocas.push(['metalnessFactor *= texelMetalness.b;', `metalnessFactor *= texelMetalness.${canal};`]);
  }

  const ao = porPapel.get('ao');
  if (ao) {
    material.aoMap = pedir(ao, false);
    material.aoMapIntensity = 1;
    const canal = canalDe(ao);
    trocas.push(['texture2D( aoMap, vAoMapUv ).r', `texture2D( aoMap, vAoMapUv ).${canal}`]);
  }

  const emissive = porPapel.get('emissive');
  if (emissive) {
    material.emissiveMap = pedir(emissive, true);
    material.emissive = new THREE.Color(0xffffff);
    material.emissiveIntensity = 1;
  }

  const opacity = porPapel.get('opacity');
  if (opacity) {
    material.transparent = true;
    const textura = pedir(opacity, false);
    if (opacity.canal === 'a' && opacity.url === albedo?.url) {
      // O alfa já vem do próprio albedo; três multiplica pelo canal A do `map`.
    } else if (textura) {
      material.alphaMap = textura;
      const canal = canalDe(opacity);
      trocas.push(['texture2D( alphaMap, vAlphaMapUv ).g', `texture2D( alphaMap, vAlphaMapUv ).${canal}`]);
    }
  }

  const displacement = porPapel.get('displacement');
  if (displacement) {
    material.displacementMap = pedir(displacement, false);
    // Preto = nada deslocado: o mapa só empurra a superfície para fora (sem viés).
    material.displacementScale = (deslocamento ?? DESLOCAMENTO) * (raioModelo || 1);
    material.displacementBias = 0;

    // O three amostra sempre o canal R do mapa; um deslocamento empacotado noutro
    // canal (o mesmo arquivo do ARM, por exemplo) precisa da troca no vertex shader.
    const canal = canalDe(displacement);
    if (canal !== 'r') {
      trocasVertice.push([
        'texture2D( displacementMap, vDisplacementMapUv ).x',
        `texture2D( displacementMap, vDisplacementMapUv ).${canal}`,
      ]);
    }
  }

  if (trocas.length > 0 || trocasVertice.length > 0) {
    const antes = material.onBeforeCompile?.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
      antes?.(shader, renderer);

      // Neste ponto o three ainda nao resolveu os `#include <...>`: o texto dos chunks
      // (onde estao as amostras que queremos trocar) so aparece depois. Expandimos aqui
      // com o mesmo regex do three; os includes que nao conhecermos ficam para ele.
      if (trocas.length > 0) {
        shader.fragmentShader = expandirIncludes(shader.fragmentShader);
        for (const [de, para] of trocas) {
          shader.fragmentShader = shader.fragmentShader.split(de).join(para);
        }
      }
      if (trocasVertice.length > 0) {
        shader.vertexShader = expandirIncludes(shader.vertexShader);
        for (const [de, para] of trocasVertice) {
          shader.vertexShader = shader.vertexShader.split(de).join(para);
        }
      }
    };
    material.customProgramCacheKey = () => trocas.map((t) => t[1]).join('|')
      + trocasVertice.map((t) => t[1]).join('|');
  }

  if (repeticao && repeticao !== 1) {
    definirRepeticao(material, repeticao);
  }

  return material;
}

// ---- ambiente (HDRI pre-baked em níveis de rugosidade) ---------------------

async function carregarEquirect(url, extensao) {
  const resposta = await fetch(url);
  if (!resposta.ok) throw new Error(`HDRI nao carregou: ${resposta.status}`);
  const buffer = await resposta.arrayBuffer();

  let textura;
  if (extensao === 'exr') {
    const { EXRLoader } = await import('../vendor/three/examples/jsm/loaders/EXRLoader.js');
    textura = texturaDeDados(new EXRLoader().parse(buffer));
  } else if (extensao === 'hdr') {
    const { RGBELoader } = await import('../vendor/three/examples/jsm/loaders/RGBELoader.js');
    textura = texturaDeDados(new RGBELoader().parse(buffer));
  } else {
    const bitmap = await createImageBitmap(new Blob([buffer]));
    textura = new THREE.Texture(bitmap);
    textura.colorSpace = THREE.SRGBColorSpace;
    textura.needsUpdate = true;
  }

  textura.mapping = THREE.EquirectangularReflectionMapping;
  return textura;
}

/**
 * Os loaders de HDR (EXR/RGBE) devolvem os dados crus do arquivo, não uma Texture —
 * quem monta o DataTexture é o DataTextureLoader. Aqui lemos o arquivo direto, então
 * a montagem é nossa.
 */
function texturaDeDados(dados) {
  const textura = new THREE.DataTexture(
    dados.data,
    dados.width,
    dados.height,
    dados.format ?? THREE.RGBAFormat,
    dados.type ?? THREE.HalfFloatType,
  );
  textura.colorSpace = dados.colorSpace ?? THREE.LinearSRGBColorSpace;
  textura.mapping = THREE.EquirectangularReflectionMapping;
  textura.minFilter = THREE.LinearFilter;
  textura.magFilter = THREE.LinearFilter;
  textura.generateMipmaps = false;
  textura.needsUpdate = true;
  return textura;
}

/**
 * PMREM do HDRI: guarda o render target (com a cadeia de rugosidades) por renderer e
 * por URL. Trocar de material não regenera o ambiente; trocar o HDRI nas opções sim.
 */
export async function carregarAmbiente(renderer, hdri) {
  if (!hdri?.url) return null;

  let porRenderer = ambientes.get(renderer);
  if (!porRenderer) {
    porRenderer = new Map();
    ambientes.set(renderer, porRenderer);
  }

  const emCache = porRenderer.get(hdri.url);
  if (emCache) return emCache;

  const equirect = await carregarEquirect(hdri.url, hdri.extensao);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const alvo = pmrem.fromEquirectangular(equirect);
  pmrem.dispose();
  equirect.dispose?.();

  // `compartilhado`: o PMREM é do cache (por renderer), não de quem chamou. Quem aplica
  // o ambiente na cena não pode descartar este alvo ao trocar de ambiente — o mesmo
  // objeto volta do cache depois (descartado, a cena ficava sem luz).
  const pronto = { textura: alvo.texture, alvo, compartilhado: true };
  porRenderer.set(hdri.url, pronto);
  return pronto;
}

// ---- cena de miniatura (worker/thread) -------------------------------------

/**
 * Aquece o worker antes do primeiro pedido: cria o renderizador, lê o GLB e pré-cozinha
 * o HDRI em PMREM. Roda em paralelo às conversões do host, então a primeira miniatura
 * não paga abrir a cena (~0,3 s).
 */
export async function aquecerMiniatura(pedido, criarCanvas) {
  const renderizador = renderizadorMiniatura(criarCanvas, 96);
  await carregarShaderball(pedido?.shaderballUrl);
  await carregarAmbiente(renderizador, pedido?.hdri).catch(() => null);
}

function renderizadorMiniatura(criarCanvas, lado) {
  if (!rendererMini) {
    const canvas = criarCanvas(lado);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(1);
    renderer.setSize(lado, lado, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setClearColor(0x14151a, 1);
    rendererMini = { renderer, lado };
    return renderer;
  }

  if (rendererMini.lado !== lado) {
    rendererMini.renderer.setSize(lado, lado, false);
    rendererMini.lado = lado;
  }

  return rendererMini.renderer;
}

function paraBlob(canvas) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('falha ao gerar imagem'))),
      'image/webp',
      0.9,
    );
  });
}

/**
 * Desenha o shaderball com o material e devolve um Blob WebP.
 * @param {{slots: Array<{papel:string,url:string,canal?:string,inverter?:boolean}>,
 *          hdri?: {url:string,extensao:string}, exposicao?: number, lado?: number}} pedido
 * @param {(lado:number)=>any} criarCanvas OffscreenCanvas (worker) ou canvas do DOM.
 */
export async function renderizarMiniatura(pedido, criarCanvas) {
  // 512 é o teto das telhas; o inspetor maximizado pede 1024.
  const lado = Math.max(96, Math.min(1024, Math.round(pedido.lado ?? 256)));
  const renderer = renderizadorMiniatura(criarCanvas, lado);
  const modelo = await carregarShaderball(pedido.shaderballUrl);
  const cena = new THREE.Scene();
  cena.background = new THREE.Color(0x14151a);

  const objeto = modelo.raiz.clone(true);
  aplicarFaixaDeCores(objeto);

  // O deslocamento é uma fração do raio, então a medida da malha vem antes do material.
  objeto.updateMatrixWorld(true);
  const caixa = new THREE.Box3().setFromObject(objeto, true);
  const centro = caixa.getCenter(new THREE.Vector3());
  const esfera = caixa.getBoundingSphere(new THREE.Sphere());

  const mapaTexturas = await carregarTexturas(pedido.slots, pedido.ladoTextura ?? LADO_TEXTURA_PADRAO);
  const material = construirMaterial(
    pedido.slots,
    mapaTexturas,
    esfera.radius,
    pedido.repeticao ?? 1,
    pedido.deslocamento ?? DESLOCAMENTO,
  );
  objeto.traverse((no) => {
    if (no.isMesh && no.material?.name === 'MATERIAL') no.material = material;
  });

  cena.add(objeto);

  const ambiente = await carregarAmbiente(renderer, pedido.hdri).catch(() => null);
  if (ambiente) cena.environment = ambiente.textura;

  renderer.toneMappingExposure = 2 ** (pedido.exposicao ?? 0);

  // Centra o shaderball na origem e enquadra na diagonal.
  objeto.position.sub(centro);

  // Plano próximo encostado no objeto: com um `near` minúsculo o buffer de
  // profundidade perde precisão e as superfícies coladas do shaderball brigam.
  const camera = new THREE.PerspectiveCamera(32, 1, esfera.radius * 1.2, esfera.radius * 8);
  const distancia = (esfera.radius / Math.sin((32 * Math.PI) / 360)) * 0.92;
  const { azimute, elevacao } = pedido.angulo ?? ANGULO_MINIATURA;
  const az = (azimute * Math.PI) / 180;
  const el = (elevacao * Math.PI) / 180;
  camera.position.set(
    Math.sin(az) * Math.cos(el) * distancia,
    Math.sin(el) * distancia,
    Math.cos(az) * Math.cos(el) * distancia,
  );
  camera.lookAt(0, 0, 0);

  renderer.render(cena, camera);
  return paraBlob(renderer.domElement);
}


