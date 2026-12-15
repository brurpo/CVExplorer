import { renderizarMiniatura } from './material3d.js';

/** Render das miniaturas de material (shaderball) fora da thread da interface. */

self.postMessage({ tipo: 'pronto' });

self.onmessage = async (evento) => {
  const { id, pedido } = evento.data ?? {};

  try {
    const blob = await renderizarMiniatura(pedido, (lado) => new OffscreenCanvas(lado, lado));
    const buffer = await blob.arrayBuffer();
    self.postMessage({ id, buffer }, [buffer]);
  } catch (erro) {
    self.postMessage({ id, erro: erro?.message ?? String(erro) });
  }
};
