import { aquecerMiniatura, carregarTexturas, renderizarMiniatura } from './material3d.js';

/** Render das miniaturas de material (shaderball) fora da thread da interface. */

self.postMessage({ tipo: 'pronto' });

self.onmessage = async (evento) => {
  const { id, pedido, tipo } = evento.data ?? {};

  try {
    if (tipo === 'aquecer') {
      // Aquece enquanto o host converte os mapas: GLB, renderizador e PMREM prontos.
      await aquecerMiniatura(pedido, (lado) => new OffscreenCanvas(lado, lado));
      self.postMessage({ tipo: 'aquecido' });
      return;
    }

    if (tipo === 'texturas') {
      // Decodifica já os mapas que o navegador lê direto, enquanto o host converte os
      // pesados (EXR/TIF/TX). O render depois só decodifica o que faltou.
      try {
        await carregarTexturas(pedido.slots, pedido.ladoTextura ?? 512);
      } catch {
        // uma textura que falhou é pedida de novo no render
      }
      self.postMessage({ tipo: 'texturas-prontas' });
      return;
    }

    const blob = await renderizarMiniatura(pedido, (lado) => new OffscreenCanvas(lado, lado));
    const buffer = await blob.arrayBuffer();
    self.postMessage({ id, buffer }, [buffer]);
  } catch (erro) {
    self.postMessage({ id, erro: erro?.message ?? String(erro) });
  }
};
