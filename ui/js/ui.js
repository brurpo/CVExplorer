import { t } from './i18n.js';

let contadorModal = 0;

export function toast(mensagem, tipo = 'info', duracao = 4600) {
  const area = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${tipo}`;
  el.textContent = mensagem;
  area.appendChild(el);

  setTimeout(() => {
    el.style.transition = 'opacity 160ms, transform 160ms';
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    setTimeout(() => el.remove(), 180);
  }, duracao);
}

/**
 * Modal genérica.
 * botoes: [{ texto, tipo: 'primario' | 'perigo' | '', acao: (fechar) => void, desabilitado }]
 */
export function modal({ titulo, descricao, corpo, botoes = [], largo = false, aoFechar }) {
  const id = `modal-${++contadorModal}`;
  const raiz = document.getElementById('modal-raiz');

  // Cada diálogo é uma camada própria: um modal pode abrir outro por cima (o seletor
  // de arquivos dentro das Configurações, por exemplo) sem derrubar o de baixo.
  const camada = document.createElement('div');
  camada.className = 'modal-camada';

  const dialogo = document.createElement('div');
  dialogo.className = `dialogo${largo ? ' largo' : ''}`;
  dialogo.setAttribute('role', 'dialog');
  dialogo.setAttribute('aria-modal', 'true');
  dialogo.dataset.modalId = id;

  const cabecalho = document.createElement('div');
  cabecalho.className = 'dialogo-header';
  const h = document.createElement('h2');
  h.className = 'dialogo-titulo';
  h.textContent = titulo;
  cabecalho.appendChild(h);
  if (descricao) {
    const p = document.createElement('p');
    p.className = 'dialogo-descricao';
    p.textContent = descricao;
    cabecalho.appendChild(p);
  }

  const conteudo = document.createElement('div');
  conteudo.className = 'dialogo-corpo';
  if (corpo) conteudo.appendChild(corpo);

  const rodape = document.createElement('div');
  rodape.className = 'dialogo-rodape';
  const espaco = document.createElement('div');
  espaco.className = 'espaco';
  rodape.appendChild(espaco);

  let fechado = false;
  const fechar = (resultado) => {
    if (fechado) return;
    fechado = true;
    camada.remove();
    if (!raiz.firstElementChild) {
      raiz.hidden = true;
    }
    document.removeEventListener('keydown', aoTeclar, true);
    aoFechar?.(resultado);
  };

  for (const botao of botoes) {
    const el = document.createElement('button');
    el.className = `btn ${botao.tipo ?? ''}`.trim();
    el.textContent = botao.texto;
    el.disabled = Boolean(botao.desabilitado);
    el.addEventListener('click', () => {
      if (botao.acao) botao.acao(fechar);
      else fechar();
    });
    rodape.appendChild(el);
  }

  /** Só o diálogo do topo responde às teclas (o de baixo espera a vez). */
  const noTopo = () => camada === raiz.lastElementChild;

  function aoTeclar(e) {
    if (!noTopo()) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      fechar();
    } else if (e.key === 'Enter' && !e.shiftKey
      && document.activeElement?.tagName !== 'TEXTAREA'
      && !e.target?.closest?.('[data-enter-proprio]')) {
      // "perigo" tambem conta: confirmar exclusão com Enter é o esperado.
      const primario = rodape.querySelector('.btn.primario, .btn.perigo');
      if (primario && !primario.disabled) {
        e.stopPropagation();
        e.preventDefault();
        primario.click();
      }
    }
  }

  dialogo.append(cabecalho, conteudo, rodape);
  camada.appendChild(dialogo);
  raiz.appendChild(camada);
  raiz.hidden = false;
  document.addEventListener('keydown', aoTeclar, true);

  camada.onclick = (e) => {
    if (e.target === camada) fechar();
  };

  const focavel = conteudo.querySelector('input, select, textarea, button');
  setTimeout(() => {
    if (noTopo()) focavel?.focus();
  }, 30);

  return { fechar, elemento: dialogo, corpo: conteudo };
}

export function campo(rotulo, controle, dica) {
  const div = document.createElement('div');
  div.className = 'campo';
  if (rotulo) {
    const label = document.createElement('label');
    label.textContent = rotulo;
    div.appendChild(label);
  }
  div.appendChild(controle);
  if (dica) {
    const d = document.createElement('span');
    d.className = 'dica';
    d.textContent = dica;
    div.appendChild(d);
  }
  return div;
}

export function input({ valor = '', placeholder = '', tipo = 'text' } = {}) {
  const el = document.createElement('input');
  el.type = tipo;
  el.value = valor;
  el.placeholder = placeholder;
  return el;
}

/**
 * Duplo clique por `click`, não por `dblclick`: o Chromium não entrega `dblclick`
 * de forma confiável para caneta. Chame no lugar do listener de `dblclick` —
 * `quando` filtra o alvo e `ms`/`px` são a tolerância entre os dois cliques.
 */
export function duploClique(elemento, acao, { ms = 600, px = 10, quando } = {}) {
  let ultimo = null;

  elemento.addEventListener('click', (evento) => {
    if (evento.button !== 0 || (quando && !quando(evento))) {
      ultimo = null;
      return;
    }

    const agora = performance.now();
    const anterior = ultimo;
    ultimo = { t: agora, x: evento.clientX, y: evento.clientY };

    if (anterior
      && agora - anterior.t <= ms
      && Math.hypot(evento.clientX - anterior.x, evento.clientY - anterior.y) <= px) {
      ultimo = null;
      acao(evento);
    }
  });
}

export function caixaAviso(texto, tipo = 'aviso') {
  const el = document.createElement('div');
  el.className = `aviso-caixa ${tipo}`;
  el.textContent = texto;
  return el;
}

// ---------- menu de contexto ----------

let fecharMenuAtual = null;

export function menuContexto(x, y, itens) {
  fecharMenuAtual?.();

  const el = document.getElementById('menu-contexto');
  el.replaceChildren();

  let submenu = null;
  let botaoDono = null;
  let fecharSubmenuAgendado = null;

  function limparAgendamento() {
    if (fecharSubmenuAgendado) {
      clearTimeout(fecharSubmenuAgendado);
      fecharSubmenuAgendado = null;
    }
  }

  function fecharSubmenu() {
    limparAgendamento();
    document.removeEventListener('mousemove', aoMoverPonteiro, true);
    botaoDono = null;

    if (submenu) {
      submenu.remove();
      submenu = null;
    }
  }

  /**
   * Fechar só quando o ponteiro realmente saiu: a área segura é o menu + o submenu +
   * o corredor entre eles. Sair da linha do item e atravessar o vão não conta como sair
   * (era o que fechava o submenu mesmo com atraso, no meio do caminho).
   */
  function dentroDaAreaSegura(x, y) {
    const menus = [el, submenu].filter(Boolean);

    for (const menu of menus) {
      const r = menu.getBoundingClientRect();
      if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) {
        return true;
      }
    }

    if (botaoDono && submenu) {
      const a = botaoDono.getBoundingClientRect();
      const b = submenu.getBoundingClientRect();
      const x1 = Math.min(a.right, b.left);
      const x2 = Math.max(a.right, b.left);
      const paraDireita = b.left >= a.right;

      if (x >= (paraDireita ? x1 : b.right) && x <= (paraDireita ? x2 : x1)) {
        const p = (x - x1) / Math.max(1, x2 - x1);
        const topo = paraDireita
          ? a.top + (b.top - a.top) * p
          : b.top + (a.top - b.top) * p;
        const fundo = paraDireita
          ? a.bottom + (b.bottom - a.bottom) * p
          : b.bottom + (a.bottom - b.bottom) * p;
        return y >= topo - 8 && y <= fundo + 8;
      }
    }

    return false;
  }

  function aoMoverPonteiro(evento) {
    if (!submenu) return;

    if (dentroDaAreaSegura(evento.clientX, evento.clientY)) {
      limparAgendamento();
      return;
    }

    if (!fecharSubmenuAgendado) {
      fecharSubmenuAgendado = setTimeout(fecharSubmenu, 220);
    }
  }

  function abrirSubmenu(botao, lista) {
    fecharSubmenu();

    const sub = document.createElement('div');
    sub.className = 'menu-contexto';
    sub.dataset.submenu = '1';
    preencher(sub, lista);
    document.body.appendChild(sub);

    const area = botao.getBoundingClientRect();
    const medidas = sub.getBoundingClientRect();
    const esquerda = area.right + 4 + medidas.width > window.innerWidth - 8
      ? area.left - medidas.width - 4
      : area.right + 4;
    const topo = Math.min(area.top - 5, window.innerHeight - medidas.height - 8);

    sub.style.left = `${Math.max(6, esquerda)}px`;
    sub.style.top = `${Math.max(6, topo)}px`;

    submenu = sub;
    botaoDono = botao;
    document.addEventListener('mousemove', aoMoverPonteiro, true);
  }

  function preencher(container, lista) {
    for (const item of lista) {
      if (item.cabecalho) {
        const ch = document.createElement('div');
        ch.className = 'menu-cabecalho';
        ch.textContent = item.cabecalho;
        container.appendChild(ch);
        continue;
      }

      if (item.separador) {
        const sep = document.createElement('div');
        sep.className = 'menu-sep';
        container.appendChild(sep);
        continue;
      }

      const botao = document.createElement('button');
      botao.className = `menu-item${item.perigo ? ' perigo' : ''}`;
      botao.disabled = Boolean(item.desabilitado);
      if (item.dica) botao.title = item.dica;

      const texto = document.createElement('span');
      texto.textContent = item.rotulo;
      botao.appendChild(texto);

      const sufixo = item.submenu ? '▸' : item.atalho;
      if (sufixo) {
        const atalho = document.createElement('span');
        atalho.className = 'atalho';
        atalho.textContent = sufixo;
        botao.appendChild(atalho);
      }

      if (item.submenu) {
        botao.addEventListener('mouseenter', () => {
          limparAgendamento();
          if (botaoDono !== botao) abrirSubmenu(botao, item.submenu);
        });
        botao.addEventListener('click', () => abrirSubmenu(botao, item.submenu));
      } else {
        botao.addEventListener('click', () => {
          fechar();
          item.acao?.();
        });
      }

      container.appendChild(botao);
    }
  }

  preencher(el, itens);

  el.hidden = false;
  el.style.left = '0px';
  el.style.top = '0px';

  const rect = el.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  el.style.left = `${Math.max(6, left)}px`;
  el.style.top = `${Math.max(6, top)}px`;

  function fechar() {
    fecharSubmenu();
    el.hidden = true;
    el.replaceChildren();
    document.removeEventListener('mousedown', aoClicarFora, true);
    document.removeEventListener('keydown', aoTeclar, true);
    window.removeEventListener('blur', fechar);
    fecharMenuAtual = null;
  }

  function aoClicarFora(e) {
    if (el.contains(e.target) || submenu?.contains(e.target)) return;
    fechar();
  }

  function aoTeclar(e) {
    if (e.key === 'Escape') fechar();
  }

  fecharMenuAtual = fechar;
  setTimeout(() => {
    document.addEventListener('mousedown', aoClicarFora, true);
    document.addEventListener('keydown', aoTeclar, true);
    window.addEventListener('blur', fechar);
  }, 0);
}

// ---------- cards de progresso ----------

const cards = new Map();

// Operação já encerrada: eventos atrasados do host não podem recriar o card
// (era o que deixava "Movendo 1 item" parado em 100% na tela).
const concluidas = new Set();

export function progresso({ id, titulo, subtitulo = '' }) {
  const area = document.getElementById('progressos');
  let card = cards.get(id);
  if (card) return card;

  if (concluidas.has(id)) {
    return {
      el: document.createElement('div'),
      aoCancelar: null,
      atualizar() {},
      definirTitulo() {},
      fechar() {},
    };
  }

  const el = document.createElement('div');
  el.className = 'progresso-card';

  const topo = document.createElement('div');
  topo.className = 'progresso-topo';

  const tituloEl = document.createElement('span');
  tituloEl.className = 'titulo';
  tituloEl.textContent = titulo;

  const pctEl = document.createElement('span');
  pctEl.className = 'pct';
  pctEl.textContent = '0%';

  topo.append(tituloEl, pctEl);

  const barra = document.createElement('div');
  barra.className = 'barra';
  const preenchimento = document.createElement('i');
  barra.appendChild(preenchimento);

  const sub = document.createElement('div');
  sub.className = 'progresso-sub';
  const subTexto = document.createElement('span');
  subTexto.textContent = subtitulo;
  const cancelar = document.createElement('button');
  cancelar.className = 'progresso-cancelar';
  cancelar.textContent = t('progresso.cancelar');
  sub.append(subTexto, cancelar);

  el.append(topo, barra, sub);
  area.appendChild(el);

  card = {
    el,
    aoCancelar: null,
    atualizar(percentual, texto) {
      const p = Math.max(0, Math.min(100, Math.round(percentual)));
      pctEl.textContent = `${p}%`;
      preenchimento.style.width = `${p}%`;
      if (texto !== undefined) subTexto.textContent = texto;
    },
    definirTitulo(texto) { tituloEl.textContent = texto; },
    fechar(atraso = 260) {
      concluidas.add(id);
      setTimeout(() => el.remove(), atraso);
      cards.delete(id);
    },
  };

  cancelar.addEventListener('click', () => card.aoCancelar?.());
  cards.set(id, card);
  return card;
}

export function fecharTodosProgressos() {
  for (const [id, card] of cards) {
    card.fechar(0);
    cards.delete(id);
  }
}

/**
 * Atualiza um card existente e ignora se ele nao existe.
 * Evita recriar cards "fantasma" quando chega um evento atrasado de uma operacao ja concluida.
 */
export function atualizarProgresso(id, percentual, texto) {
  const card = cards.get(id);
  if (card) card.atualizar(percentual, texto);
}
