import * as THREE from '../vendor/three/build/three.module.min.js';

/**
 * Ambiente/iluminação da prévia 3D.
 *
 * Os presets são gerados na hora (nada é baixado, nada pesa no pacote): uma cena com
 * gradiente de céu e "softboxes" emissivos vira environment map pelo PMREM, que é o
 * mesmo tipo de luz que um HDRI dá — com a vantagem de ser instantâneo e offline.
 * Também dá para carregar um .hdr/.exr do usuário ou usar a própria imagem aberta como
 * ambiente lat-long (equiretangular).
 */
export const PRESETS = [
  { chave: 'nenhum', rotulo: 'Sem ambiente' },
  { chave: 'estudio', rotulo: 'Estúdio' },
  { chave: 'porDoSol', rotulo: 'Pôr do sol' },
  { chave: 'noite', rotulo: 'Noite' },
  { chave: 'neve', rotulo: 'Neve / nublado' },
];

const perfil = (chave) => {
  switch (chave) {
    case 'estudio':
      return { ceu: [0x1a1c20, 0x2a2d33], caixas: [[0xffffff, 8, [3, 4, 2], 3], [0xc8d6ff, 4, [-4, 2, -2], 2.5], [0xffffff, 3, [0, -3, 3], 2.5]] };
    case 'porDoSol':
      return { ceu: [0x2a1a12, 0x8a4a1e], caixas: [[0xffb27a, 9, [4, 1, 1], 4], [0x5a6bb0, 2, [-4, 3, -2], 3]] };
    case 'noite':
      return { ceu: [0x05070d, 0x121a2c], caixas: [[0x8098d0, 2, [3, 4, 1], 2], [0x405070, 1, [-3, 2, -3], 2]] };
    case 'neve':
      return { ceu: [0x9aa4ad, 0xd6dde4], caixas: [[0xffffff, 6, [2, 5, 2], 5], [0xe8f0ff, 5, [-3, 3, -2], 4]] };
    default:
      return null;
  }
};

/**
 * Gera o environment map de um preset. Devolve { textura, fundo } onde `fundo` é o mesmo
 * mapa servindo de céu, ou null quando não há ambiente.
 *
 * `aoCriarCena` recebe a cena do preset antes de ela virar PMREM e antes de ser
 * descartada — é o gancho para capturar o cubemap das esferas de referência.
 */
export function gerarPreset(renderizador, chave, aoCriarCena) {
  const definicao = perfil(chave);
  if (!definicao) {
    return { textura: null, fundo: null };
  }

  const cena = new THREE.Scene();
  cena.background = new THREE.Color(definicao.ceu[0]);

  // Esfera invertida com gradiente vertical: dá o "céu" do ambiente.
  const ceu = new THREE.Mesh(
    new THREE.SphereGeometry(50, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uTopo: { value: new THREE.Color(definicao.ceu[1]) },
        uBase: { value: new THREE.Color(definicao.ceu[0]) },
      },
      vertexShader: `
        varying float vAltura;
        void main() {
          vAltura = normalize(position).y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTopo;
        uniform vec3 uBase;
        varying float vAltura;
        void main() {
          float t = clamp(vAltura * 0.5 + 0.5, 0.0, 1.0);
          gl_FragColor = vec4(mix(uBase, uTopo, pow(t, 1.4)), 1.0);
        }
      `,
    }),
  );
  cena.add(ceu);

  for (const [cor, intensidade, posicao, lado] of definicao.caixas) {
    const caixa = new THREE.Mesh(
      new THREE.PlaneGeometry(lado * 2, lado * 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(cor).multiplyScalar(intensidade), side: THREE.DoubleSide }),
    );
    caixa.position.set(...posicao);
    caixa.lookAt(0, 0, 0);
    cena.add(caixa);
  }

  aoCriarCena?.(cena);

  const gerador = new THREE.PMREMGenerator(renderizador);
  gerador.compileEquirectangularShader();
  const alvo = gerador.fromScene(cena, 0.04);
  gerador.dispose();

  ceu.geometry.dispose();
  ceu.material.dispose();
  for (const filho of cena.children) {
    filho.geometry?.dispose?.();
    filho.material?.dispose?.();
  }

  return { textura: alvo.texture, fundo: alvo.texture, alvo };
}

/** Carrega um HDRI do usuário (.hdr/.exr) e devolve a textura equiretangular. */
export async function carregarHdri(url, extensao) {
  if (extensao === 'exr') {
    const { EXRLoader } = await import('../vendor/three/examples/jsm/loaders/EXRLoader.js');
    const textura = await new EXRLoader().loadAsync(url);
    textura.mapping = THREE.EquirectangularReflectionMapping;
    return textura;
  }

  const { RGBELoader } = await import('../vendor/three/examples/jsm/loaders/RGBELoader.js');
  const textura = await new RGBELoader().loadAsync(url);
  textura.mapping = THREE.EquirectangularReflectionMapping;
  return textura;
}

/**
 * Usa uma imagem comum como ambiente lat-long. Para a luz, passa pelo PMREM (equiretangular);
 * para o fundo, a própria textura com mapeamento equiretangular — o three desenha o panorama
 * atrás de tudo e a câmera orbitando dá a sensação de estar dentro dele.
 */
export function ambienteDeImagem(renderizador, textura) {
  // Foto comum (PNG/JPEG) é sRGB; HDR/EXR já vêm lineares dos loaders. Sem isso o
  // PMREM trataria a foto como linear e o reflexo ficaria lavado.
  if (textura.colorSpace === THREE.NoColorSpace) {
    textura.colorSpace = THREE.SRGBColorSpace;
  }

  textura.mapping = THREE.EquirectangularReflectionMapping;

  const gerador = new THREE.PMREMGenerator(renderizador);
  const alvo = gerador.fromEquirectangular(textura);
  gerador.dispose();

  return { textura: alvo.texture, fundo: textura, alvo };
}

/**
 * Captura o ambiente num cubemap linear, sem tone mapping. É a fonte em resolução
 * cheia das esferas de referência (o PMREM continua sendo usado pelo modelo).
 *
 * `fonte` é `{ textura }` (equirect) ou `{ cena }` (preset).
 */
export function criarCuboAmbiente(renderizador, fonte, tamanho = 512) {
  const alvo = new THREE.WebGLCubeRenderTarget(tamanho, {
    type: THREE.HalfFloatType,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  alvo.texture.colorSpace = THREE.LinearSRGBColorSpace;

  const cena = fonte?.cena ?? new THREE.Scene();
  if (fonte?.textura) {
    fonte.textura.mapping = THREE.EquirectangularReflectionMapping;
    cena.background = fonte.textura;
  }

  const camera = new THREE.CubeCamera(0.1, 10000, alvo);
  const toneMapping = renderizador.toneMapping;
  renderizador.toneMapping = THREE.NoToneMapping;
  camera.update(renderizador, cena);
  renderizador.toneMapping = toneMapping;

  return alvo;
}

function meiaParaFloat(bits) {
  const sinal = bits & 0x8000 ? -1 : 1;
  const expoente = (bits >> 10) & 0x1f;
  const fracao = bits & 0x3ff;
  if (expoente === 0) return sinal * 2 ** -14 * (fracao / 1024);
  if (expoente === 0x1f) return fracao ? NaN : sinal * Infinity;
  return sinal * 2 ** (expoente - 15) * (1 + fracao / 1024);
}

function srgbParaLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Convolui a fonte equiretangular com o lobo de cosseno e devolve um mapa de
 * irradiância E/π. A soma é determinística: sem ruído de Monte Carlo e sem o
 * corte em banda 2 dos harmônicos, que clareava o hemisfério de baixo.
 */
function mapaDeIrradiancia(larguraSaida, alturaSaida, fonte) {
  const { largura, altura, ler } = fonte;
  const total = largura * altura;
  const dirX = new Float32Array(total);
  const dirY = new Float32Array(total);
  const dirZ = new Float32Array(total);
  const pesos = new Float32Array(total);
  const r = new Float32Array(total);
  const g = new Float32Array(total);
  const b = new Float32Array(total);

  for (let j = 0; j < altura; j++) {
    const v = (j + 0.5) / altura;
    const lat = (v - 0.5) * Math.PI;
    const ct = Math.cos(lat);
    const st = Math.sin(lat);
    // θ é a latitude: o elemento de ângulo sólido é cos(θ)·dθ·dφ.
    const peso = ct;

    for (let i = 0; i < largura; i++) {
      const phi = ((i + 0.5) / largura - 0.5) * 2 * Math.PI;
      const k = j * largura + i;
      dirX[k] = ct * Math.cos(phi);
      dirY[k] = st;
      dirZ[k] = ct * Math.sin(phi);
      pesos[k] = peso;

      const cor = ler(i, j);
      if (cor) {
        r[k] = cor[0];
        g[k] = cor[1];
        b[k] = cor[2];
      }
    }
  }

  const dados = new Uint16Array(larguraSaida * alturaSaida * 4);

  for (let jo = 0; jo < alturaSaida; jo++) {
    const v = (jo + 0.5) / alturaSaida;
    const lat = (v - 0.5) * Math.PI;
    const ct = Math.cos(lat);
    const st = Math.sin(lat);

    for (let io = 0; io < larguraSaida; io++) {
      const phi = ((io + 0.5) / larguraSaida - 0.5) * 2 * Math.PI;
      const nx = ct * Math.cos(phi);
      const ny = st;
      const nz = ct * Math.sin(phi);

      let sr = 0;
      let sg = 0;
      let sb = 0;
      let soma = 0;

      for (let k = 0; k < total; k++) {
        const cosseno = nx * dirX[k] + ny * dirY[k] + nz * dirZ[k];
        if (cosseno <= 0) continue;
        const w = cosseno * pesos[k];
        sr += r[k] * w;
        sg += g[k] * w;
        sb += b[k] * w;
        soma += w;
      }

      const p = (jo * larguraSaida + io) * 4;
      if (soma > 0) {
        dados[p] = THREE.DataUtils.toHalfFloat(sr / soma);
        dados[p + 1] = THREE.DataUtils.toHalfFloat(sg / soma);
        dados[p + 2] = THREE.DataUtils.toHalfFloat(sb / soma);
      }
      dados[p + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }

  const textura = new THREE.DataTexture(dados, larguraSaida, alturaSaida, THREE.RGBAFormat, THREE.HalfFloatType);
  textura.minFilter = THREE.LinearFilter;
  textura.magFilter = THREE.LinearFilter;
  textura.wrapS = THREE.RepeatWrapping;
  textura.wrapT = THREE.ClampToEdgeWrapping;
  textura.colorSpace = THREE.LinearSRGBColorSpace;
  textura.needsUpdate = true;
  return textura;
}

/**
 * Caminho exato para texturas equiretangulares: reduz para 128×64 por média de
 * bloco (preserva a energia das luzes pequenas do HDRI) e convolui no CPU.
 * É isso que faz a esfera cinza bater com um path tracer.
 */
export function criarIrradianciaDeTextura(textura) {
  const imagem = textura?.image;
  const dados = imagem?.data;
  const largura = imagem?.width;
  const altura = imagem?.height;
  if (!dados || !largura || !altura) return null;

  const canais = Math.round(dados.length / (largura * altura));
  if (canais < 3) return null;

  const larguraFonte = 128;
  const alturaFonte = 64;
  const meia = dados instanceof Uint16Array && textura.type === THREE.HalfFloatType;
  const bytes = dados instanceof Uint8Array || dados instanceof Uint8ClampedArray;
  const srgb = bytes || textura.colorSpace === THREE.SRGBColorSpace;
  const flipY = textura.flipY !== false;

  return mapaDeIrradiancia(64, 32, {
    largura: larguraFonte,
    altura: alturaFonte,
    ler: (i, j) => {
      const x0 = Math.floor((i * largura) / larguraFonte);
      const x1 = Math.max(x0 + 1, Math.floor(((i + 1) * largura) / larguraFonte));
      const jFonte = flipY ? alturaFonte - 1 - j : j;
      const y0 = Math.floor((jFonte * altura) / alturaFonte);
      const y1 = Math.max(y0 + 1, Math.floor(((jFonte + 1) * altura) / alturaFonte));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = (y * largura + x) * canais;
          let cr = meia ? meiaParaFloat(dados[p]) : dados[p];
          let cg = meia ? meiaParaFloat(dados[p + 1]) : dados[p + 1];
          let cb = meia ? meiaParaFloat(dados[p + 2]) : dados[p + 2];
          if (bytes) {
            cr /= 255;
            cg /= 255;
            cb /= 255;
          }
          if (srgb) {
            cr = srgbParaLinear(cr);
            cg = srgbParaLinear(cg);
            cb = srgbParaLinear(cb);
          }
          if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) continue;
          r += cr;
          g += cg;
          b += cb;
          n++;
        }
      }

      return n > 0 ? [r / n, g / n, b / n] : null;
    },
  });
}

/**
 * Fallback para ambientes gerados (presets): captura o cubemap, reamostra num
 * equirect de 128×64 e usa a mesma convolução determinística.
 */
export function criarIrradianciaDeCubo(renderizador, cubo) {
  const largura = 128;
  const altura = 64;

  const alvo = new THREE.WebGLRenderTarget(largura, altura, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false,
  });
  alvo.texture.colorSpace = THREE.LinearSRGBColorSpace;

  const material = new THREE.ShaderMaterial({
    uniforms: { uCubo: { value: cubo } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform samplerCube uCubo;
      varying vec2 vUv;

      #define PI 3.141592653589793

      void main() {
        float phi = (vUv.x - 0.5) * 2.0 * PI;
        float theta = (vUv.y - 0.5) * PI;
        float ct = cos(theta);
        vec3 direcao = vec3(ct * cos(phi), sin(theta), ct * sin(phi));
        gl_FragColor = vec4(textureCube(uCubo, direcao).rgb, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const cena = new THREE.Scene();
  cena.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const toneMapping = renderizador.toneMapping;
  const alvoAnterior = renderizador.getRenderTarget();
  renderizador.toneMapping = THREE.NoToneMapping;
  renderizador.setRenderTarget(alvo);
  renderizador.render(cena, camera);
  renderizador.setRenderTarget(alvoAnterior);
  renderizador.toneMapping = toneMapping;

  const dados = new Uint16Array(largura * altura * 4);
  renderizador.readRenderTargetPixels(alvo, 0, 0, largura, altura, dados);

  quad.geometry.dispose();
  material.dispose();
  alvo.dispose();

  return mapaDeIrradiancia(64, 32, {
    largura,
    altura,
    ler: (i, j) => {
      const p = (j * largura + i) * 4;
      return [
        meiaParaFloat(dados[p]),
        meiaParaFloat(dados[p + 1]),
        meiaParaFloat(dados[p + 2]),
      ];
    },
  });
}
