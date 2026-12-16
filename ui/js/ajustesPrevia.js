import { call } from './bridge.js';
import * as repeticaoTextura from './repeticaoTextura.js';
import * as deslocamentoTextura from './deslocamentoTextura.js';

/**
 * Ajustes da prévia que valem para todo o app — o inspetor lateral e a prévia do
 * espaço leem os mesmos valores: repetição e relevo do shaderball, exposição/HDRI da
 * prévia 3D (`cvexplorer:previa3d`) e a largura do painel lateral.
 */
export const CHAVE_PREFERENCIAS_3D = 'cvexplorer:previa3d';
export const CHAVE_LARGURA = 'cvexplorer:previewLargura';

/**
 * Volta tudo ao padrão. Devolve true quando o HDRI/exposição do shaderball guardados
 * no host eram diferentes do padrão e precisaram ser zerados (quem chamou pode
 * redesenhar o material com o ambiente novo).
 */
export async function restaurar() {
  repeticaoTextura.restaurar();
  deslocamentoTextura.restaurar();

  try {
    localStorage.removeItem(CHAVE_PREFERENCIAS_3D);
    localStorage.removeItem(CHAVE_LARGURA);
  } catch {
    // sem localStorage: nada a limpar
  }

  // O tile dos materiais usa o HDRI e a exposição guardados no host: zera os dois
  // (só grava se havia algo diferente do padrão, para não reescrever o config à toa).
  try {
    const config = await call('settings.get');
    if (config && (config.MatHdri || config.MatExposicao)) {
      await call('settings.save', { ...config, MatHdri: '', MatExposicao: 0 });
      return true;
    }
  } catch {
    // sem host: os ajustes locais já voltaram ao padrão
  }

  return false;
}
