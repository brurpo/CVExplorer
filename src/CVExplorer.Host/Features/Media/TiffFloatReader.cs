using System.Buffers.Binary;
using System.IO.Compression;

namespace CVExplorer.Host.Features.Media;

/// <summary>
/// Leitor do .tx que o maketx grava como TIFF: tiled, float, deflate e preditor de ponto
/// flutuante. O Magick.NET do app trabalha com 8 bits por canal (Q8), então ler por ele
/// achataria a imagem em [0,1] — justamente os valores HDR que interessam num ambiente.
/// O resultado sai em RGBE (Radiance), que o three.js abre sem perder a faixa dinâmica.
/// </summary>
internal static class TiffFloatReader
{
    public sealed record Resultado(int Largura, int Altura, byte[] Rgbe);

    private const int TagImageWidth = 256;
    private const int TagImageLength = 257;
    private const int TagBitsPerSample = 258;
    private const int TagCompression = 259;
    private const int TagSamplesPerPixel = 277;
    private const int TagRowsPerStrip = 278;
    private const int TagStripOffsets = 273;
    private const int TagStripByteCounts = 279;
    private const int TagPlanarConfig = 284;
    private const int TagPredictor = 317;
    private const int TagTileWidth = 322;
    private const int TagTileLength = 323;
    private const int TagTileOffsets = 324;
    private const int TagTileByteCounts = 325;
    private const int TagSampleFormat = 339;

    public static Resultado? Ler(string caminho, CancellationToken ct)
    {
        byte[] dados;
        try
        {
            dados = File.ReadAllBytes(caminho);
        }
        catch (Exception ex)
        {
            Log.Error($"Nao foi possivel ler o TIFF {caminho}", ex);
            return null;
        }

        if (dados.Length < 8 || (dados[0] != 'I' && dados[0] != 'M'))
        {
            return null;
        }

        var little = dados[0] == 'I';
        return Ler(dados, little, ct);
    }

    private static Resultado? Ler(byte[] dados, bool little, CancellationToken ct)
    {
        if (U16(dados, 2, little) != 42)
        {
            return null;
        }

        var ifd = (int)U32(dados, 4, little);
        var tags = LerIfd(dados, ifd, little);
        if (tags is null)
        {
            return null;
        }

        var largura = (int)Primeiro(tags, TagImageWidth);
        var altura = (int)Primeiro(tags, TagImageLength);
        var amostras = (int)Primeiro(tags, TagSamplesPerPixel, 3);
        var bits = (int)Primeiro(tags, TagBitsPerSample, 8);
        var planos = (int)Primeiro(tags, TagPlanarConfig, 1);
        var compressao = (int)Primeiro(tags, TagCompression, 1);
        var preditor = (int)Primeiro(tags, TagPredictor, 1);
        var formatoAmostra = (int)Primeiro(tags, TagSampleFormat, 1);

        if (largura <= 0 || altura <= 0 || amostras < 3 || planos != 1)
        {
            return null;
        }

        // So float (o caso do maketx) e as compactacoes que o .NET descompacta sozinho.
        if (formatoAmostra != 3 || (bits != 32 && bits != 16))
        {
            return null;
        }

        if (compressao != 1 && compressao != 8 && compressao != 32946)
        {
            return null;
        }

        var bytesPorAmostra = bits / 8;
        var stride = amostras * bytesPorAmostra;
        var rgbe = new byte[largura * altura * 4];

        // Tiles (o padrao do maketx) ou strips, para arquivos pequenos de outros geradores.
        if (tags.TryGetValue(TagTileOffsets, out var tilesOffsets))
        {
            var tilesLargura = (int)Primeiro(tags, TagTileWidth, largura);
            var tilesAltura = (int)Primeiro(tags, TagTileLength, altura);
            if (!tags.TryGetValue(TagTileByteCounts, out var tilesBytes))
            {
                return null;
            }

            var porLinha = (largura + tilesLargura - 1) / tilesLargura;
            for (var indice = 0; indice < tilesOffsets.Length; indice++)
            {
                ct.ThrowIfCancellationRequested();

                var x0 = (indice % porLinha) * tilesLargura;
                var y0 = (indice / porLinha) * tilesAltura;
                var bruto = Descomprimir(dados, tilesOffsets[indice], tilesBytes[indice], compressao);
                if (bruto is null)
                {
                    continue;
                }

                AplicarPreditor(bruto, preditor, amostras, bytesPorAmostra, tilesLargura, tilesAltura, little);
                CopiarBloco(bruto, rgbe, largura, altura, x0, y0, tilesLargura, tilesAltura, stride, bytesPorAmostra, little);
            }
        }
        else if (tags.TryGetValue(TagStripOffsets, out var stripsOffsets))
        {
            if (!tags.TryGetValue(TagStripByteCounts, out var stripsBytes))
            {
                return null;
            }

            var linhasPorStrip = (int)Primeiro(tags, TagRowsPerStrip, altura);
            for (var indice = 0; indice < stripsOffsets.Length; indice++)
            {
                ct.ThrowIfCancellationRequested();

                var bruto = Descomprimir(dados, stripsOffsets[indice], stripsBytes[indice], compressao);
                if (bruto is null)
                {
                    continue;
                }

                AplicarPreditor(bruto, preditor, amostras, bytesPorAmostra, largura, linhasPorStrip, little);
                CopiarBloco(bruto, rgbe, largura, altura, 0, indice * linhasPorStrip, largura, linhasPorStrip, stride, bytesPorAmostra, little);
            }
        }
        else
        {
            return null;
        }

        return new Resultado(largura, altura, rgbe);
    }

    private static Dictionary<int, long[]>? LerIfd(byte[] dados, int ifd, bool little)
    {
        if (ifd < 8 || ifd + 2 > dados.Length)
        {
            return null;
        }

        var quantidade = U16(dados, ifd, little);
        var tags = new Dictionary<int, long[]>(quantidade);
        var tamanhoTipo = new Dictionary<int, int>
        {
            [1] = 1, [2] = 1, [3] = 2, [4] = 4, [5] = 8, [6] = 1, [7] = 1, [8] = 2, [9] = 4, [10] = 8,
            [11] = 4, [12] = 8,
        };

        for (var i = 0; i < quantidade; i++)
        {
            var baseEntrada = ifd + 2 + (i * 12);
            if (baseEntrada + 12 > dados.Length)
            {
                return null;
            }

            var tag = U16(dados, baseEntrada, little);
            var tipo = U16(dados, baseEntrada + 2, little);
            var contagem = (int)U32(dados, baseEntrada + 4, little);
            if (!tamanhoTipo.TryGetValue(tipo, out var tamanho) || contagem <= 0)
            {
                continue;
            }

            var bytes = tamanho * contagem;
            var inicioValor = bytes <= 4 ? baseEntrada + 8 : (int)U32(dados, baseEntrada + 8, little);
            if (inicioValor < 0 || inicioValor + bytes > dados.Length || tipo is 2 or 5 or 10 or 12)
            {
                continue; // texto, racional e etc. nao interessam aqui
            }

            var valores = new long[contagem];
            for (var v = 0; v < contagem; v++)
            {
                valores[v] = tipo switch
                {
                    3 => U16(dados, inicioValor + (v * 2), little),
                    4 => (long)U32(dados, inicioValor + (v * 4), little),
                    1 or 6 or 7 => dados[inicioValor + v],
                    8 => (short)U16(dados, inicioValor + (v * 2), little),
                    9 => (int)U32(dados, inicioValor + (v * 4), little),
                    _ => 0,
                };
            }

            tags[tag] = valores;
        }

        return tags;
    }

    private static long Primeiro(Dictionary<int, long[]> tags, int tag, long padrao = 0) =>
        tags.TryGetValue(tag, out var valores) && valores.Length > 0 ? valores[0] : padrao;

    private static byte[]? Descomprimir(byte[] dados, long inicio, long tamanho, int compressao)
    {
        if (inicio < 0 || tamanho <= 0 || inicio + tamanho > dados.Length)
        {
            return null;
        }

        var trecho = new ReadOnlySpan<byte>(dados, (int)inicio, (int)tamanho);
        if (compressao == 1)
        {
            return trecho.ToArray();
        }

        try
        {
            using var entrada = new ZLibStream(new MemoryStream(trecho.ToArray()), CompressionMode.Decompress);
            using var saida = new MemoryStream((int)tamanho * 4);
            entrada.CopyTo(saida);
            return saida.ToArray();
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao descompactar tile do TIFF", ex);
            return null;
        }
    }

    /// <summary>
    /// Desfaz o preditor. O 3 (ponto flutuante) grava a linha com os bytes separados em
    /// planos e cada amostra como diferenca da anterior, com passo igual ao numero de
    /// amostras por pixel — é o que o libtiff faz com deflate em float.
    /// </summary>
    private static void AplicarPreditor(
        byte[] bruto,
        int preditor,
        int amostrasPorPixel,
        int bytesPorAmostra,
        int larguraBloco,
        int alturaBloco,
        bool little)
    {
        if (preditor != 2 && preditor != 3)
        {
            return;
        }

        var linhaBytes = larguraBloco * amostrasPorPixel * bytesPorAmostra;
        if (linhaBytes <= 0 || amostrasPorPixel <= 0)
        {
            return;
        }

        var linha = preditor == 3 ? new byte[linhaBytes] : null;
        for (var y = 0; y < alturaBloco; y++)
        {
            var inicio = y * linhaBytes;
            var fim = Math.Min(inicio + linhaBytes, bruto.Length);
            if (fim - inicio <= amostrasPorPixel)
            {
                continue;
            }

            for (var i = inicio + amostrasPorPixel; i < fim; i++)
            {
                bruto[i] += bruto[i - amostrasPorPixel];
            }

            if (linha is null)
            {
                continue;
            }

            // Planos de bytes (todos os mais significativos, depois os menos) viram amostras.
            // O embaralhamento é por linha e enxerga a linha já sem o diferencial.
            var tamanho = fim - inicio;
            Buffer.BlockCopy(bruto, inicio, linha, 0, tamanho);
            var amostras = tamanho / bytesPorAmostra;
            for (var amostra = 0; amostra < amostras; amostra++)
            {
                for (var b = 0; b < bytesPorAmostra; b++)
                {
                    var origem = little
                        ? ((bytesPorAmostra - b - 1) * amostras) + amostra
                        : (b * amostras) + amostra;
                    bruto[inicio + (bytesPorAmostra * amostra) + b] = linha[origem];
                }
            }
        }
    }

    private static void CopiarBloco(
        byte[] bruto,
        byte[] rgbe,
        int largura,
        int altura,
        int x0,
        int y0,
        int larguraBloco,
        int alturaBloco,
        int stride,
        int bytesPorAmostra,
        bool little)
    {
        for (var y = 0; y < alturaBloco; y++)
        {
            var destinoY = y0 + y;
            if (destinoY >= altura)
            {
                break;
            }

            for (var x = 0; x < larguraBloco; x++)
            {
                var destinoX = x0 + x;
                if (destinoX >= largura)
                {
                    break;
                }

                var origem = ((y * larguraBloco) + x) * stride;
                if (origem + (3 * bytesPorAmostra) > bruto.Length)
                {
                    return;
                }

                var r = Amostra(bruto, origem, bytesPorAmostra, little);
                var g = Amostra(bruto, origem + bytesPorAmostra, bytesPorAmostra, little);
                var b = Amostra(bruto, origem + (2 * bytesPorAmostra), bytesPorAmostra, little);
                EscreverRgbe(rgbe, ((destinoY * largura) + destinoX) * 4, r, g, b);
            }
        }
    }

    private static float Amostra(byte[] bruto, int posicao, int bytesPorAmostra, bool little)
    {
        if (bytesPorAmostra == 4)
        {
            var bits = (int)U32(bruto, posicao, little);
            return BitConverter.Int32BitsToSingle(bits);
        }

        // Meia precisao (16 bits) — o maketx tambem pode gravar assim.
        return MeiaParaFloat(U16(bruto, posicao, little));
    }

    private static float MeiaParaFloat(long bits)
    {
        var sinal = (bits & 0x8000) != 0 ? -1f : 1f;
        var expoente = (int)(bits >> 10) & 0x1f;
        var fracao = (int)(bits & 0x3ff);
        if (expoente == 0)
        {
            return sinal * MathF.Pow(2f, -14) * (fracao / 1024f);
        }

        if (expoente == 0x1f)
        {
            return fracao == 0 ? sinal * float.PositiveInfinity : float.NaN;
        }

        return sinal * MathF.Pow(2f, expoente - 15) * (1 + (fracao / 1024f));
    }

    private static void EscreverRgbe(byte[] rgbe, int posicao, float r, float g, float b)
    {
        var maior = MathF.Max(r, MathF.Max(g, b));
        if (!float.IsFinite(maior) || maior < 1e-32f)
        {
            rgbe[posicao] = 0;
            rgbe[posicao + 1] = 0;
            rgbe[posicao + 2] = 0;
            rgbe[posicao + 3] = 0;
            return;
        }

        var mantissa = Frexp(maior, out var expoente);
        var escala = mantissa * 256f / maior;
        rgbe[posicao] = (byte)Math.Clamp((int)(r * escala), 0, 255);
        rgbe[posicao + 1] = (byte)Math.Clamp((int)(g * escala), 0, 255);
        rgbe[posicao + 2] = (byte)Math.Clamp((int)(b * escala), 0, 255);
        rgbe[posicao + 3] = (byte)Math.Clamp(expoente + 128, 0, 255);
    }

    /// <summary>Mantissa em [0.5, 1) e expoente na base 2 (o frexp do C, que o .NET não tem).</summary>
    private static float Frexp(float valor, out int expoente)
    {
        if (valor == 0)
        {
            expoente = 0;
            return 0;
        }

        var bits = BitConverter.SingleToInt32Bits(valor);
        var exp = (bits >> 23) & 0xff;
        if (exp == 0)
        {
            // subnormal: sobe a escala antes de reaproveitar o expoente
            valor *= MathF.Pow(2f, 23);
            bits = BitConverter.SingleToInt32Bits(valor);
            exp = ((bits >> 23) & 0xff) - 23;
        }

        expoente = exp - 126;
        return BitConverter.Int32BitsToSingle((bits & ~(0xff << 23)) | (126 << 23));
    }

    private static ushort U16(byte[] dados, int posicao, bool little) =>
        little ? BinaryPrimitives.ReadUInt16LittleEndian(dados.AsSpan(posicao, 2))
               : BinaryPrimitives.ReadUInt16BigEndian(dados.AsSpan(posicao, 2));

    private static uint U32(byte[] dados, int posicao, bool little) =>
        little ? BinaryPrimitives.ReadUInt32LittleEndian(dados.AsSpan(posicao, 4))
               : BinaryPrimitives.ReadUInt32BigEndian(dados.AsSpan(posicao, 4));
}
