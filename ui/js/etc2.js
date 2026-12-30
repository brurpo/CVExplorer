/**
 * Decodificador ETC1/ETC2/EAC para arquivos .pkm.
 *
 * O WebView2 no desktop não expõe as extensões de textura comprimida (ETC), então os
 * blocos de 4x4 são resolvidos aqui: serve às miniaturas, ao inspetor e à prévia do
 * espaço. Layout dos blocos conforme a especificação do OpenGL ES 3.0 (apêndice C).
 */

// Modificadores por índice de pixel (0..3) e tabela (0..7): +pequeno, +grande, -pequeno, -grande.
const MODIFICADORES = [
  [2, 8, -2, -8],
  [5, 17, -5, -17],
  [9, 29, -9, -29],
  [13, 42, -13, -42],
  [18, 60, -18, -60],
  [24, 80, -24, -80],
  [33, 106, -33, -106],
  [47, 183, -47, -183],
];

const TABELA_DISTANCIA = [3, 6, 11, 16, 23, 32, 41, 64];

// Tabela EAC: 16 linhas base, multiplicadas pelo multiplicador (nibble alto do byte 1).
const BASE_ALFA = [
  [-15, -9, -6, -3], [-13, -10, -7, -3], [-13, -8, -5, -2], [-13, -6, -4, -2],
  [-12, -8, -6, -3], [-11, -9, -7, -3], [-11, -8, -7, -4], [-11, -8, -5, -3],
  [-10, -8, -6, -2], [-10, -8, -5, -2], [-10, -8, -4, -2], [-10, -7, -5, -2],
  [-10, -7, -4, -3], [-10, -3, -2, -1], [-9, -8, -6, -4], [-9, -7, -5, -3],
];

const TABELA_ALFA = (() => {
  const base = BASE_ALFA.map((linha) => {
    const saida = new Array(8);
    for (let k = 0; k < 8; k++) {
      const v = linha[3 - (k % 4)];
      saida[k] = k < 4 ? v : -v - 1;
    }
    return saida;
  });

  const tabela = [];
  for (let i = 0; i < 256; i++) {
    const multiplicador = i >> 4;
    tabela.push(base[i & 15].map((v) => v * multiplicador));
  }
  return tabela;
})();

/**
 * Modificadores do EAC de 11 bits (R11/RG11), já na escala de 11 bits. Com multiplicador
 * zero a referência da Ericsson usa o valor da tabela sem escala (não zero) — é o que
 * os decoders de hardware fazem, então seguimos igual.
 */
const TABELA_ALFA_ONZE = (() => {
  const tabela = [];
  for (let i = 0; i < 256; i++) {
    const linha = BASE_ALFA[i & 15];
    const multiplicador = i >> 4;
    const saida = new Array(8);
    for (let k = 0; k < 8; k++) {
      const sinal = k < 4;
      let valor = -linha[3 - (k % 4)] - 1;
      if (sinal) valor += 1;
      valor *= 8;
      valor = multiplicador !== 0 ? valor * multiplicador : valor / 8;
      saida[k] = sinal ? -valor : valor;
    }
    tabela.push(saida);
  }
  return tabela;
})();

const lim = (v) => (v < 0 ? 0 : (v > 255 ? 255 : v));
const estender4 = (v) => (v << 4) | v;
const estender5 = (v) => (v << 3) | (v >> 2);
const estender6 = (v) => (v << 2) | (v >> 4);
const estender7 = (v) => (v << 1) | (v >> 6);
const sinal3 = (v) => (v >= 4 ? v - 8 : v);

const TIPOS = {
  ETC1_RGB: 0,
  ETC2_RGB: 1,
  ETC2_RGBA: 2,
  ETC2_RGBA1: 3,
  ETC2_R: 4,
  ETC2_RG: 5,
};

/** Índice de 2 bits do pixel (x,y) dentro do bloco: mesmo arranjo em todos os modos. */
function indiceDoPixel(part2, x, y) {
  const p = (x << 2) + y;
  return (((part2 >>> (p + 16)) & 1) << 1) | ((part2 >>> p) & 1);
}

function desempacotar59(part1) {
  const r0a = (part1 >>> 27) & 3;
  let w1 = part1 >>> 1;
  w1 = (w1 & ~1) | (part1 & 1);
  w1 = (w1 & ~(3 << 25)) | (r0a << 25);
  return w1 & 0x07ffffff;
}

function desempacotar58(part1) {
  const p0 = (part1 >>> 24) & 0x7f;
  const p1 = (part1 >>> 19) & 3;
  const p2 = (part1 >>> 2) & 0xffff;
  const p3 = part1 & 1;
  return ((p0 << 19) | (p1 << 17) | (p2 << 1) | p3) >>> 0;
}

function desempacotar57(part1, part2) {
  const ro = (part1 >>> 25) & 0x3f;
  const go1 = (part1 >>> 24) & 1;
  const go2 = (part1 >>> 17) & 0x3f;
  const bo1 = (part1 >>> 16) & 1;
  const bo2 = (part1 >>> 11) & 3;
  const bo3 = (part1 >>> 7) & 7;
  const rh1 = (part1 >>> 2) & 0x1f;
  const rh2 = part1 & 1;

  const w1 = ((ro << 26) | (go1 << 25) | (go2 << 19) | (bo1 << 18) | (bo2 << 16)
    | (bo3 << 13) | (rh1 << 8) | (rh2 << 7)) >>> 0;

  const gh = (part2 >>> 25) & 0x7f;
  const bh = (part2 >>> 19) & 0x3f;
  const rv = (part2 >>> 13) & 0x3f;
  const gv = (part2 >>> 6) & 0x7f;
  const bv = part2 & 0x3f;

  const w2 = ((bh << 26) | (rv << 20) | (gv << 13) | (bv << 7)) >>> 0;
  return { w1: (w1 | gh) >>> 0, w2 };
}

function blocoT(part1, part2, saida, punch) {
  const w1 = desempacotar59(part1);
  const c0 = [estender4((w1 >>> 23) & 0xf), estender4((w1 >>> 19) & 0xf), estender4((w1 >>> 15) & 0xf)];
  const c1 = [estender4((w1 >>> 11) & 0xf), estender4((w1 >>> 7) & 0xf), estender4((w1 >>> 3) & 0xf)];
  const d = TABELA_DISTANCIA[w1 & 7];

  const cores = [
    c0,
    [lim(c1[0] + d), lim(c1[1] + d), lim(c1[2] + d)],
    c1,
    [lim(c1[0] - d), lim(c1[1] - d), lim(c1[2] - d)],
  ];

  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const indice = indiceDoPixel(part2, x, y);
      const cor = cores[indice];
      const o = ((y << 2) + x) * 4;
      saida[o] = cor[0];
      saida[o + 1] = cor[1];
      saida[o + 2] = cor[2];
      saida[o + 3] = punch && indice === 2 ? 0 : 255;
    }
  }
}

function blocoH(part1, part2, saida, punch) {
  const w1 = desempacotar58(part1);
  const c0 = [estender4((w1 >>> 22) & 0xf), estender4((w1 >>> 18) & 0xf), estender4((w1 >>> 14) & 0xf)];
  const c1 = [estender4((w1 >>> 10) & 0xf), estender4((w1 >>> 6) & 0xf), estender4((w1 >>> 2) & 0xf)];

  const col0 = (w1 >>> 14) & 0xfff;
  const col1 = (w1 >>> 2) & 0xfff;
  const d = TABELA_DISTANCIA[((w1 & 3) << 1) | (col0 >= col1 ? 1 : 0)];

  const cores = [
    [lim(c0[0] + d), lim(c0[1] + d), lim(c0[2] + d)],
    [lim(c0[0] - d), lim(c0[1] - d), lim(c0[2] - d)],
    [lim(c1[0] + d), lim(c1[1] + d), lim(c1[2] + d)],
    [lim(c1[0] - d), lim(c1[1] - d), lim(c1[2] - d)],
  ];

  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const indice = indiceDoPixel(part2, x, y);
      const cor = cores[indice];
      const o = ((y << 2) + x) * 4;
      saida[o] = cor[0];
      saida[o + 1] = cor[1];
      saida[o + 2] = cor[2];
      saida[o + 3] = punch && indice === 2 ? 0 : 255;
    }
  }
}

function blocoPlanar(part1, part2, saida) {
  const { w1, w2 } = desempacotar57(part1, part2);

  const o = [
    estender6((w1 >>> 26) & 0x3f),
    estender7((w1 >>> 19) & 0x7f),
    estender6((w1 >>> 13) & 0x3f),
  ];
  const h = [
    estender6((w1 >>> 7) & 0x3f),
    estender7(w1 & 0x7f),
    estender6((w2 >>> 26) & 0x3f),
  ];
  const v = [
    estender6((w2 >>> 20) & 0x3f),
    estender7((w2 >>> 13) & 0x7f),
    estender6((w2 >>> 7) & 0x3f),
  ];

  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const pos = ((y << 2) + x) * 4;
      for (let c = 0; c < 3; c++) {
        saida[pos + c] = lim((x * (h[c] - o[c]) + y * (v[c] - o[c]) + 4 * o[c] + 2) >> 2);
      }
      saida[pos + 3] = 255;
    }
  }
}

/**
 * Bloco de cor: individual (ETC1), diferencial (ETC1/ETC2) e, no ETC2, os modos
 * T/H/planar quando a cor diferencial estoura os 5 bits.
 */
function blocoCor(part1, part2, saida, etc2, punch) {
  const diffbit = (part1 >>> 1) & 1;
  const flipbit = part1 & 1;

  // O modo individual (cores de 4 bits) só existe no ETC1/ETC2 RGB, quando diffbit=0.
  // No RGBA1 (punchthrough) o diffbit indica transparência e a cor é sempre diferencial.
  const individual = !punch && diffbit === 0;
  const alphaPunch = punch && diffbit === 0;

  // Estouro da cor diferencial: T/H/planar. No ETC2 vale com diffbit=1; no RGBA1, com
  // os dois valores (lá o diffbit é a marca de "sem transparência").
  const checarEstouro = punch || (etc2 && diffbit === 1);

  if (checarEstouro) {
    const base = [(part1 >>> 27) & 0x1f, (part1 >>> 19) & 0x1f, (part1 >>> 11) & 0x1f];
    const r = base[0] + sinal3((part1 >>> 24) & 7);
    const g = base[1] + sinal3((part1 >>> 16) & 7);
    const b = base[2] + sinal3((part1 >>> 8) & 7);

    if (r < 0 || r > 31) {
      blocoT(part1, part2, saida, alphaPunch);
      return;
    }
    if (g < 0 || g > 31) {
      blocoH(part1, part2, saida, alphaPunch);
      return;
    }
    if (b < 0 || b > 31) {
      blocoPlanar(part1, part2, saida);
      return;
    }
  }

  const tabela1 = (part1 >>> 5) & 7;
  const tabela2 = (part1 >>> 2) & 7;

  let cor1;
  let cor2;

  if (individual) {
    cor1 = [
      estender4((part1 >>> 28) & 0xf),
      estender4((part1 >>> 20) & 0xf),
      estender4((part1 >>> 12) & 0xf),
    ];
    cor2 = [
      estender4((part1 >>> 24) & 0xf),
      estender4((part1 >>> 16) & 0xf),
      estender4((part1 >>> 8) & 0xf),
    ];
  } else {
    const base = [(part1 >>> 27) & 0x1f, (part1 >>> 19) & 0x1f, (part1 >>> 11) & 0x1f];
    cor1 = [estender5(base[0]), estender5(base[1]), estender5(base[2])];
    cor2 = [
      estender5((base[0] + sinal3((part1 >>> 24) & 7)) & 0x1f),
      estender5((base[1] + sinal3((part1 >>> 16) & 7)) & 0x1f),
      estender5((base[2] + sinal3((part1 >>> 8) & 7)) & 0x1f),
    ];
  }

  const msb = part2 >>> 16;
  const lsb = part2 & 0xffff;

  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const p = (x << 2) + y;
      const indice = (((msb >>> p) & 1) << 1) | ((lsb >>> p) & 1);

      const primeiro = flipbit === 0 ? x < 2 : y < 2;
      const cor = primeiro ? cor1 : cor2;
      const tabela = primeiro ? tabela1 : tabela2;

      let mod = MODIFICADORES[tabela][indice];

      // No punchthrough os índices 0 e 2 não alteram a cor; o índice 2 é transparente
      // (a cor fica guardada para não escurecer as bordas no filtro).
      if (alphaPunch && (indice === 0 || indice === 2)) {
        mod = 0;
      }

      const o = ((y << 2) + x) * 4;
      saida[o] = lim(cor[0] + mod);
      saida[o + 1] = lim(cor[1] + mod);
      saida[o + 2] = lim(cor[2] + mod);
      saida[o + 3] = alphaPunch && indice === 2 ? 0 : 255;
    }
  }
}

/** Canal único do EAC (R11): devolve os 16 valores já normalizados em 8 bits. */
function blocoEac(bytes, inicio, saida, canais) {
  const base = bytes[inicio];
  const tabela = TABELA_ALFA[bytes[inicio + 1]];
  const dados = bytes.subarray(inicio + 2, inicio + 8);

  let bit = 0;
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      let indice = 0;
      for (let k = 0; k < 3; k++) {
        const byte = dados[bit >> 3] ?? 0;
        indice = (indice << 1) | ((byte >> (7 - (bit & 7))) & 1);
        bit++;
      }
      const valor = lim(base + tabela[indice]);
      const o = ((y << 2) + x) * canais;
      saida[o] = valor;
    }
  }
}

function blocoEacOnze(bytes, inicio, saida, canal) {
  // EAC de 11 bits (0..2047), usado no R11/RG11: cabe em 8 bits dividindo por 8.
  const base = bytes[inicio];
  const tabela = TABELA_ALFA_ONZE[bytes[inicio + 1]];
  const dados = bytes.subarray(inicio + 2, inicio + 8);

  let bit = 0;
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      let indice = 0;
      for (let k = 0; k < 3; k++) {
        const byte = dados[bit >> 3] ?? 0;
        indice = (indice << 1) | ((byte >> (7 - (bit & 7))) & 1);
        bit++;
      }
      const onze = Math.min(2047, Math.max(0, base * 8 + 4 + tabela[indice]));
      saida[((y << 2) + x) * 4 + canal] = onze >> 3;
    }
  }
}

function ehPkm(bytes) {
  return bytes.length >= 12
    && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x4d && bytes[3] === 0x20;
}

/**
 * Decodifica um .pkm (ETC1/ETC2/EAC, sem mipmaps) e devolve RGBA8888 pronto para
 * um ImageData. Só o primeiro nível existe nesse formato.
 * @param {Uint8Array} bytes conteúdo do arquivo.
 * @returns {{ largura: number, altura: number, dados: Uint8ClampedArray, tipo: string }}
 */
export function decodificarPkm(bytes) {
  if (!ehPkm(bytes)) {
    throw new Error('arquivo PKM inválido');
  }

  const visao = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const versao = String.fromCharCode(bytes[4], bytes[5]);
  const tipo = visao.getUint16(6, false);
  const largura = visao.getUint16(8, false);
  const altura = visao.getUint16(10, false);

  if (!largura || !altura) {
    throw new Error('PKM sem dimensões');
  }

  const colunas = Math.ceil(largura / 4);
  const linhas = Math.ceil(altura / 4);
  const blocos = colunas * linhas;
  const porBloco = tipo === TIPOS.ETC2_RGBA || tipo === TIPOS.ETC2_RG ? 16 : 8;

  // O cabeçalho do PKM 1.0 tem 16 bytes (guarda largura/altura originais); o 2.0 tem 12.
  let inicio = versao === '10' ? 16 : 12;
  if (bytes.length - inicio < blocos * porBloco) {
    const alternativa = inicio === 12 ? 16 : 12;
    if (bytes.length - alternativa >= blocos * porBloco) {
      inicio = alternativa;
    }
  }

  const dados = new Uint8ClampedArray(largura * altura * 4);
  const bloco = new Uint8Array(64);

  for (let by = 0; by < linhas; by++) {
    for (let bx = 0; bx < colunas; bx++) {
      const deslocamento = inicio + (by * colunas + bx) * porBloco;
      if (deslocamento + porBloco > bytes.length) {
        break;
      }

      const parte1 = visao.getUint32(deslocamento + (porBloco === 16 ? 8 : 0), false);
      const parte2 = visao.getUint32(deslocamento + (porBloco === 16 ? 12 : 4), false);

      if (tipo === TIPOS.ETC1_RGB) {
        blocoCor(parte1, parte2, bloco, false, false);
      } else if (tipo === TIPOS.ETC2_RGB) {
        blocoCor(parte1, parte2, bloco, true, false);
      } else if (tipo === TIPOS.ETC2_RGBA) {
        blocoCor(parte1, parte2, bloco, true, false);
        blocoEac(bytes, deslocamento, bloco.subarray(3), 4);
      } else if (tipo === TIPOS.ETC2_RGBA1) {
        blocoCor(parte1, parte2, bloco, false, true);
      } else if (tipo === TIPOS.ETC2_R) {
        blocoEacOnze(bytes, deslocamento, bloco, 0);
        for (let i = 0; i < 16; i++) {
          const v = bloco[i * 4];
          bloco[i * 4 + 1] = v;
          bloco[i * 4 + 2] = v;
          bloco[i * 4 + 3] = 255;
        }
      } else if (tipo === TIPOS.ETC2_RG) {
        blocoEacOnze(bytes, deslocamento, bloco, 0);
        blocoEacOnze(bytes, deslocamento + 8, bloco, 1);
        for (let i = 0; i < 16; i++) {
          bloco[i * 4 + 2] = 0;
          bloco[i * 4 + 3] = 255;
        }
      } else {
        throw new Error(`PKM tipo ${tipo} não suportado`);
      }

      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= altura) break;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= largura) continue;
          const origem = ((y << 2) + x) * 4;
          const destino = (py * largura + px) * 4;
          dados[destino] = bloco[origem];
          dados[destino + 1] = bloco[origem + 1];
          dados[destino + 2] = bloco[origem + 2];
          dados[destino + 3] = bloco[origem + 3];
        }
      }
    }
  }

  return { largura, altura, dados, tipo: `pkm${tipo}` };
}
