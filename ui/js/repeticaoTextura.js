/**
 * Quantas vezes as texturas do material se repetem no shaderball. É uma preferência
 * do app (não do arquivo): vale para o tile do inspetor e para a prévia do espaço, e
 * fica no localStorage para o usuário achar o mesmo valor na próxima vez.
 */
const CHAVE = 'cvexplorer:repeticaoTextura';

export const MIN = 1;
export const MAX = 16;

function limitar(valor) {
  const numero = Math.round(Number(valor));
  if (!Number.isFinite(numero)) return MIN;
  return Math.min(MAX, Math.max(MIN, numero));
}

export function ler() {
  try {
    return limitar(localStorage.getItem(CHAVE));
  } catch {
    return MIN;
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
  return MIN;
}
