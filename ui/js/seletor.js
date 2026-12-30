import { call, on } from './bridge.js';
import { t } from './i18n.js';
import * as fmt from './format.js';
import * as ui from './ui.js';
import * as thumbs from './thumbnails.js';
import { icone, iconeEspecial, iconeUnidade } from './icons.js';
import { state } from './state.js';

/**
 * Seletor de arquivo/pasta do próprio app.
 *
 * Antes o HDRI do shaderball, as pastas de projeto e os favoritos abriam a janela do
 * Windows (`OpenFileDialog`/`FolderBrowserDialog`), que não tem nada a ver com o resto
 * da interface: aqui o diálogo usa a mesma lista de diretórios do explorador
 * (`fs.list` em lotes), com os locais na lateral, migalhas no topo, filtro por
 * extensão e a visão em miniaturas (as mesmas imagens do explorador, pelo cache de
 * miniaturas do app).
 */

let ultimaPasta = '';

const CHAVE_MINIATURAS = 'cvexplorer:seletorMiniaturas';

const natural = (a, b) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });

/** Um item do `dir.batch` (o host manda PascalCase; o resto da interface aceita os dois). */
function normalizar(bruto) {
  return {
    nome: String(bruto.Nome ?? bruto.nome ?? ''),
    caminho: String(bruto.Caminho ?? bruto.caminho ?? ''),
    pasta: Boolean(bruto.Pasta ?? bruto.pasta),
    tamanho: Number(bruto.Tamanho ?? bruto.tamanho ?? 0),
    modificado: bruto.Modificado ?? bruto.modificado ?? '',
  };
}

function leMiniaturas() {
  try {
    return localStorage.getItem(CHAVE_MINIATURAS) === '1';
  } catch {
    return false;
  }
}

function salvaMiniaturas(valor) {
  try {
    localStorage.setItem(CHAVE_MINIATURAS, valor ? '1' : '0');
  } catch {
    // sem localStorage: vale só nesta sessão
  }
}

/** O `fs.stat` devolve `pasta: false` e datas zeradas quando o caminho não existe. */
function existe(info) {
  if (!info) return false;
  if (info.pasta) return true;
  const modificado = info.modificado ?? info.Modificado ?? 0;
  const ano = new Date(modificado).getFullYear();
  return Number.isFinite(ano) && ano > 1900;
}

/** "C:\..." → "C:\"; "\\servidor\share\..." → "\\servidor\share". */
function raizDe(caminho) {
  const limpo = String(caminho ?? '').replace(/[\\/]+$/, '');
  if (!limpo) return '';
  if (limpo.startsWith('\\\\')) {
    const partes = limpo.slice(2).split(/[\\/]+/).filter(Boolean);
    return partes.length >= 2 ? `\\\\${partes[0]}\\${partes[1]}` : limpo;
  }
  const letra = /^[A-Za-z]:/.exec(limpo);
  return letra ? `${letra[0]}\\` : limpo;
}

function paiDe(caminho) {
  const limpo = String(caminho ?? '').replace(/[\\/]+$/, '');
  const raiz = raizDe(limpo);
  if (!limpo || limpo.toLowerCase() === raiz.replace(/[\\/]+$/, '').toLowerCase()) return '';

  const pos = Math.max(limpo.lastIndexOf('\\'), limpo.lastIndexOf('/'));
  const pai = pos > 0 ? limpo.slice(0, pos) : raiz;
  if (/^[A-Za-z]:$/.test(pai)) return `${pai}\\`;
  return pai || raiz;
}

function migalhasDe(caminho) {
  const raiz = raizDe(caminho);
  if (!raiz) return [];

  const faixas = [{
    nome: raiz.endsWith('\\') ? raiz.slice(0, -1) : raiz,
    caminho: raiz,
  }];

  const resto = String(caminho ?? '').slice(raiz.length).split(/[\\/]+/).filter(Boolean);
  let acumulado = raiz;
  for (const parte of resto) {
    acumulado = acumulado.endsWith('\\') ? `${acumulado}${parte}` : `${acumulado}\\${parte}`;
    faixas.push({ nome: parte, caminho: acumulado });
  }

  return faixas;
}

async function pastaInicial(inicial) {
  const candidatos = [];
  const push = (valor) => {
    if (valor && !candidatos.includes(valor)) candidatos.push(valor);
  };

  if (inicial) {
    push(inicial);
    push(paiDe(inicial));
  }
  push(ultimaPasta);
  push(state.caminho);

  for (const candidato of candidatos) {
    try {
      const info = await call('fs.stat', { caminho: candidato });
      if (info?.pasta) return candidato;
      if (existe(info)) {
        // Apontou para um arquivo: começa na pasta dele.
        const pai = paiDe(candidato);
        if (pai) return pai;
      }
    } catch {
      // caminho inválido: tenta o próximo
    }
  }

  try {
    const raizes = await call('fs.roots');
    const primeira = (raizes ?? []).find((r) => r.caminho);
    if (primeira?.caminho) return primeira.caminho;
  } catch {
    // sem raízes: o diálogo fica vazio
  }

  return '';
}

/** Escolher um arquivo (HDRI, por exemplo). Devolve `{ caminho }` ou `{ caminho: null }`. */
export function escolherArquivo({ titulo = '', extensoes = [], inicial = '' } = {}) {
  return abrir({ modo: 'arquivo', titulo, extensoes, inicial });
}

/** Escolher uma pasta. Devolve `{ caminho }` ou `{ caminho: null }`. */
export function escolherPasta({ titulo = '', inicial = '' } = {}) {
  return abrir({ modo: 'pasta', titulo, extensoes: [], inicial });
}

function abrir({ modo, titulo, extensoes, inicial }) {
  return new Promise((resolve) => {
    const filtroExt = (extensoes ?? []).map((e) => String(e).replace(/^\./, '').toLowerCase());

    let pastaAtual = '';
    let itens = [];
    let selecionado = null;
    let todosArquivos = filtroExt.length === 0;
    let opId = null;
    let carregando = false;
    let erro = '';
    let miniaturas = leMiniaturas();
    const desligar = [];

    const corpo = document.createElement('div');
    corpo.className = 'seletor';

    // ---- locais (laterais) ----

    const locais = document.createElement('div');
    locais.className = 'seletor-locais';

    const principal = document.createElement('div');
    principal.className = 'seletor-principal';

    const topo = document.createElement('div');
    topo.className = 'seletor-topo';

    const subir = document.createElement('button');
    subir.type = 'button';
    subir.className = 'icon-btn seletor-subir';
    subir.title = t('seletor.subir');
    subir.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 19V6M6 12l6-6 6 6" /></svg>';
    subir.addEventListener('click', () => subirNivel());

    const migalhasEl = document.createElement('nav');
    migalhasEl.className = 'seletor-migalhas';
    // Caminho comprido rola na horizontal; a roda do mouse faz o mesmo que o arraste.
    migalhasEl.addEventListener('wheel', (evento) => {
      if (Math.abs(evento.deltaY) <= Math.abs(evento.deltaX)) return;
      evento.preventDefault();
      migalhasEl.scrollLeft += evento.deltaY;
    }, { passive: false });

    const filtro = document.createElement('label');
    filtro.className = 'seletor-filtro';
    filtro.setAttribute('data-enter-proprio', '');
    const filtroCheck = document.createElement('input');
    filtroCheck.type = 'checkbox';
    filtroCheck.checked = todosArquivos;
    filtroCheck.addEventListener('change', () => {
      todosArquivos = filtroCheck.checked;
      desenharItens();
    });
    filtro.append(filtroCheck, document.createTextNode(t('seletor.todosArquivos')));
    filtro.hidden = modo === 'pasta' || filtroExt.length === 0;

    const ICONE_GRADE = '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>';
    const ICONE_LISTA = '<svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none" /><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none" /></svg>';

    // Alterna lista ↔ miniaturas (as mesmas imagens do explorador, com cache).
    const visao = document.createElement('button');
    visao.type = 'button';
    visao.className = 'icon-btn seletor-visao';
    visao.addEventListener('click', () => {
      miniaturas = !miniaturas;
      salvaMiniaturas(miniaturas);
      aplicarVisao();
      desenharItens();
    });

    const aplicarVisao = () => {
      itensEl.classList.toggle('miniaturas', miniaturas);
      visao.innerHTML = miniaturas ? ICONE_LISTA : ICONE_GRADE;
      visao.title = miniaturas ? t('seletor.verLista') : t('seletor.verMiniaturas');
      visao.setAttribute('aria-label', visao.title);
    };

    topo.append(subir, migalhasEl, visao, filtro);

    const itensEl = document.createElement('div');
    itensEl.className = 'seletor-lista';
    itensEl.tabIndex = 0;
    itensEl.addEventListener('keydown', aoTeclarLista);

    const statusEl = document.createElement('div');
    statusEl.className = 'seletor-status';

    principal.append(topo, itensEl, statusEl);
    corpo.append(locais, principal);

    // ---- estado do diálogo ----

    const alvoAtual = () => {
      if (modo === 'pasta') {
        if (selecionado?.pasta) return selecionado.caminho;
        return pastaAtual || null;
      }
      return selecionado && !selecionado.pasta ? selecionado.caminho : null;
    };

    let dialogo = null;
    let botaoOk = null;

    const atualizarStatus = () => {
      const alvo = alvoAtual();
      statusEl.textContent = alvo ?? pastaAtual;
      if (botaoOk) botaoOk.disabled = !alvo;
      atualizarLocaisAtivos();
    };

    const atualizarLocaisAtivos = () => {
      const atual = String(pastaAtual ?? '').toLowerCase();
      for (const botao of locais.querySelectorAll('.seletor-local')) {
        const alvo = String(botao.dataset.caminho ?? '').toLowerCase();
        botao.classList.toggle('ativo', Boolean(atual) && alvo.length > 0 && atual.startsWith(alvo));
      }
    };

    const atualizarSelecao = () => {
      for (const el of itensEl.querySelectorAll('.seletor-item')) {
        el.classList.toggle('selecionado', Boolean(selecionado) && el.dataset.caminho === selecionado.caminho);
      }
      atualizarStatus();
    };

    const visiveis = () => {
      const filtrados = itens.filter((item) => {
        if (item.pasta) return true;
        if (modo === 'pasta') return false;
        if (todosArquivos || filtroExt.length === 0) return true;
        return filtroExt.includes(fmt.extensao(item.nome));
      });

      return filtrados.sort((a, b) => {
        if (a.pasta !== b.pasta) return a.pasta ? -1 : 1;
        return natural(a.nome, b.nome);
      });
    };

    const vazio = (texto) => {
      const el = document.createElement('div');
      el.className = 'seletor-vazio';
      el.textContent = texto;
      return el;
    };

    const linha = (item) => {
      const ext = item.pasta ? '' : fmt.extensao(item.nome);
      const el = document.createElement('div');
      el.className = `seletor-item${item.pasta ? ' pasta' : ''}${selecionado?.caminho === item.caminho ? ' selecionado' : ''}`;
      el.dataset.caminho = item.caminho;

      const ico = document.createElement('span');
      ico.className = 'seletor-icone';
      ico.dataset.cat = item.pasta ? 'pasta' : fmt.categoria(ext);
      ico.innerHTML = item.pasta ? icone('pasta', '') : icone(fmt.categoria(ext), ext);

      // Na visão em miniaturas o arquivo mostra a imagem de verdade: mesma fila e
      // mesmo cache do explorador (Shell, Magick, HDR, 3D e PDF). A pasta fica com o
      // desenho do acervo, que já é o PNG grande. Trocar o conteúdo de um item ainda
      // fora do documento é válido (a grade é montada num fragmento antes de entrar).
      if (miniaturas && !item.pasta) {
        const aplicar = (url) => {
          const img = document.createElement('img');
          img.src = url;
          img.alt = '';
          img.draggable = false;
          ico.replaceChildren(img);
        };

        const pronta = thumbs.emCache(item);
        if (pronta) aplicar(pronta);
        else thumbs.solicitar(item, 192, aplicar);
      }

      const nome = document.createElement('span');
      nome.className = 'seletor-nome';
      nome.textContent = item.nome;
      nome.title = item.nome;

      const meta = document.createElement('span');
      meta.className = 'seletor-meta';
      meta.textContent = item.pasta ? '' : fmt.bytes(item.tamanho);

      el.append(ico, nome, meta);

      el.addEventListener('click', () => {
        selecionado = item;
        atualizarSelecao();
      });

      el.addEventListener('dblclick', () => {
        selecionado = item;
        if (item.pasta) {
          navegar(item.caminho);
          return;
        }
        atualizarSelecao();
        if (modo === 'arquivo' && alvoAtual()) dialogo?.fechar({ caminho: item.caminho });
      });

      return el;
    };

    const desenharItens = () => {
      const lista = visiveis();
      itensEl.replaceChildren();

      if (erro) {
        itensEl.appendChild(vazio(t('seletor.erroLer', { erro })));
        atualizarStatus();
        return;
      }

      if (lista.length === 0) {
        itensEl.appendChild(vazio(carregando ? t('seletor.carregando') : t('seletor.vazio')));
        atualizarStatus();
        return;
      }

      const fragmento = document.createDocumentFragment();
      for (const item of lista) fragmento.appendChild(linha(item));
      itensEl.appendChild(fragmento);
      atualizarStatus();
    };

    const desenharTopo = () => {
      migalhasEl.replaceChildren();
      const faixas = migalhasDe(pastaAtual);

      faixas.forEach((faixa, indice) => {
        if (indice > 0) {
          const seta = document.createElement('span');
          seta.className = 'seletor-migalha-sep';
          seta.textContent = '›';
          migalhasEl.appendChild(seta);
        }

        const botao = document.createElement('button');
        botao.type = 'button';
        botao.className = 'seletor-migalha';
        botao.textContent = faixa.nome;
        botao.title = faixa.caminho;
        botao.addEventListener('click', () => navegar(faixa.caminho));
        migalhasEl.appendChild(botao);
      });

      // Caminho comprido: rola até o fim para o nome da pasta atual aparecer.
      requestAnimationFrame(() => {
        migalhasEl.scrollLeft = migalhasEl.scrollWidth;
      });

      subir.disabled = !paiDe(pastaAtual);
    };

    const subirNivel = () => {
      const pai = paiDe(pastaAtual);
      if (pai) navegar(pai);
    };

    function aoTeclarLista(evento) {
      const linhas = [...itensEl.querySelectorAll('.seletor-item')];

      if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
        if (linhas.length === 0) return;
        evento.preventDefault();
        evento.stopPropagation();

        const atual = linhas.findIndex((el) => el.classList.contains('selecionado'));
        const passo = evento.key === 'ArrowDown' ? 1 : -1;
        let proximo = atual === -1 ? (passo > 0 ? 0 : linhas.length - 1) : atual + passo;
        proximo = Math.min(linhas.length - 1, Math.max(0, proximo));

        const el = linhas[proximo];
        const item = itens.find((i) => i.caminho === el.dataset.caminho);
        if (item) {
          selecionado = item;
          atualizarSelecao();
          el.scrollIntoView({ block: 'nearest' });
        }
        return;
      }

      if (evento.key === 'Backspace') {
        evento.preventDefault();
        evento.stopPropagation();
        subirNivel();
      }
    }

    async function navegar(caminho) {
      if (!corpo.isConnected) return;

      const anterior = opId;
      const meuOp = `seletor-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      opId = meuOp;
      if (anterior) call('fs.cancelar', { opId: anterior }).catch(() => {});

      pastaAtual = caminho;
      itens = [];
      selecionado = null;
      erro = '';
      carregando = true;

      desenharTopo();
      desenharItens();

      try {
        await call('fs.list', { caminho, opId: meuOp });
      } catch (falha) {
        if (opId === meuOp) {
          carregando = false;
          erro = falha?.message ?? '—';
          desenharItens();
        }
      }
    }

    const desenharLocais = async () => {
      locais.replaceChildren();

      const secao = (texto) => {
        const el = document.createElement('div');
        el.className = 'seletor-secao';
        el.textContent = texto;
        return el;
      };

      const atalho = ({ nome, caminho, iconeHtml }) => {
        const botao = document.createElement('button');
        botao.type = 'button';
        botao.className = 'seletor-local';
        botao.dataset.caminho = caminho;
        botao.title = caminho;

        const ico = document.createElement('span');
        ico.className = 'seletor-local-icone';
        ico.innerHTML = iconeHtml ?? '';

        const rotulo = document.createElement('span');
        rotulo.className = 'seletor-local-nome';
        rotulo.textContent = nome;

        botao.append(ico, rotulo);
        botao.addEventListener('click', () => navegar(caminho));
        return botao;
      };

      const favoritos = Array.isArray(state.config?.Favoritos) ? state.config.Favoritos : [];
      if (favoritos.length > 0) {
        locais.appendChild(secao(t('lateral.favoritos')));
        for (const caminho of favoritos) {
          const nome = String(caminho).split(/[\\/]/).filter(Boolean).pop() ?? caminho;
          locais.appendChild(atalho({ nome, caminho, iconeHtml: icone('pasta', '') }));
        }
      }

      let raizes = [];
      try {
        raizes = (await call('fs.roots')) ?? [];
      } catch {
        raizes = [];
      }

      locais.appendChild(secao(t('lateral.computador')));
      for (const raiz of raizes) {
        if (!raiz?.caminho) continue;
        const ehUnidade = ['local', 'rede', 'removivel', 'cd'].includes(raiz.tipo);

        let nome = raiz.nome || raiz.caminho;
        let iconeHtml = icone('pasta', '');

        if (ehUnidade) {
          const letra = raiz.letra ? `${raiz.letra}:` : '';
          const etiqueta = raiz.nome && raiz.nome !== raiz.letra ? raiz.nome : '';
          nome = etiqueta ? `${letra} ${etiqueta}` : (letra || raiz.nome);
          iconeHtml = iconeUnidade(raiz.tipo === 'rede' ? 'rede' : 'local');
        } else if (raiz.tipo === 'especial') {
          iconeHtml = iconeEspecial(raiz.icone) || icone('pasta', '');
        }

        locais.appendChild(atalho({ nome, caminho: raiz.caminho, iconeHtml }));
      }

      atualizarLocaisAtivos();
    };

    // Vários lotes chegam em sequência: um só desenho por quadro, não um por lote.
    let desenhoAgendado = null;
    const agendarDesenho = () => {
      if (desenhoAgendado) return;
      desenhoAgendado = setTimeout(() => {
        desenhoAgendado = null;
        desenharItens();
      }, 60);
    };

    desligar.push(on('dir.batch', (dados) => {
      if (!opId || dados.opId !== opId) return;
      for (const bruto of dados.itens ?? []) itens.push(normalizar(bruto));
      agendarDesenho();
    }));

    desligar.push(on('dir.done', (dados) => {
      if (!opId || dados.opId !== opId) return;
      carregando = false;
      if (desenhoAgendado) {
        clearTimeout(desenhoAgendado);
        desenhoAgendado = null;
      }
      desenharItens();
    }));

    const limpar = () => {
      if (desenhoAgendado) {
        clearTimeout(desenhoAgendado);
        desenhoAgendado = null;
      }
      for (const desligarUm of desligar.splice(0)) {
        try {
          desligarUm?.();
        } catch {
          // ouvinte já fora
        }
      }
      if (opId) {
        call('fs.cancelar', { opId }).catch(() => {});
        opId = null;
      }
    };

    dialogo = ui.modal({
      titulo: titulo || (modo === 'pasta' ? t('seletor.tituloPasta') : t('seletor.tituloArquivo')),
      largo: true,
      corpo,
      botoes: [
        { texto: t('dialogo.cancelar'), acao: (fechar) => fechar() },
        {
          texto: modo === 'pasta' ? t('seletor.escolherPasta') : t('seletor.escolher'),
          tipo: 'primario',
          acao: (fechar) => {
            const alvo = alvoAtual();
            if (!alvo) return;
            ultimaPasta = pastaAtual;
            fechar({ caminho: alvo });
          },
        },
      ],
      aoFechar: (resultado) => {
        limpar();
        resolve(resultado ?? { caminho: null });
      },
    });

    dialogo.elemento.classList.add('seletor-dialogo');
    botaoOk = dialogo.elemento.querySelector('.dialogo-rodape .btn.primario');
    if (botaoOk) botaoOk.disabled = true;

    aplicarVisao();
    desenharTopo();
    desenharItens();
    setTimeout(() => itensEl.focus(), 40);
    desenharLocais();

    pastaInicial(inicial).then((inicio) => {
      if (inicio) navegar(inicio);
    });
  });
}
