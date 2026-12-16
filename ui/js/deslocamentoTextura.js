/**
 * Força do deslocamento (relevo) do shaderball, em porcentagem do raio do modelo.
 * É preferência do app, como a repetição: vale para o tile do inspetor e para a prévia
 * do espaço, e fica no localStorage. Zero desliga o relevo.
 */
const CHAVE = 'cvexplorer:deslocamentoTextura';

export const MIN = 0;
export const MAX = 20;
export const PADRAO = 8;

function limitar(valor) {
  const numero = Math.round(Number(valor));
  if (!Number.isFinite(numero)) return PADRAO;
  return Math.min(MAX, Math.max(MIN, numero));
}

export function ler() {
  try {
    const salvo = localStorage.getItem(CHAVE);
    return salvo === null ? PADRAO : limitar(salvo);
  } catch {
    return PADRAO;
  }
}

export function salvar(valor) {
  const numero = limitar(valor);
  try {
    localStorage.setItem(CHAVE, String(numero));
  } catch {
    // sem localStorage: vale só nesta sessão
  }
  return numero;
}

/** Volta ao valor padrao apagando a preferencia guardada. */
export function restaurar() {
  try {
    localStorage.removeItem(CHAVE);
  } catch {
    // sem localStorage: o padrao ja vale
  }
  return PADRAO;
}
