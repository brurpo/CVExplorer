using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using CVExplorer.Host.Features.Media;
using CVExplorer.Host.Features.Thumbnails;

namespace CVExplorer.Tests;

/// <summary>
/// Cobre a conversao do .tx (TIFF float, tiled, deflate, preditor 3) para Radiance .hdr,
/// que é o caminho em que os realces do ambiente deixam de ser achatados.
/// </summary>
public sealed class HdriTests
{
    private const int Largura = 8;
    private const int Altura = 8;
    private const int LadoTile = 4;

    /// <summary>Pixels de um ceu imaginario: inclui valores bem acima de 1 no sol.</summary>
    private static float[,,] Pixels()
    {
        var pixels = new float[Altura, Largura, 3];
        for (var y = 0; y < Altura; y++)
        {
            for (var x = 0; x < Largura; x++)
            {
                pixels[y, x, 0] = 0.25f + (x * 0.05f);
                pixels[y, x, 1] = 0.5f + (y * 0.02f);
                pixels[y, x, 2] = 1f;
            }
        }

        pixels[1, 6, 0] = 42.5f;
        pixels[1, 6, 1] = 21.25f;
        pixels[1, 6, 2] = 8.125f;
        pixels[6, 7, 0] = 300f;
        pixels[6, 7, 1] = 150f;
        return pixels;
    }

    [Fact]
    public void TxComPreditorFloatMantemOsValoresAcimaDeUm()
    {
        var caminho = Path.Combine(Path.GetTempPath(), $"cvx-{Guid.NewGuid():N}.tx");
        File.WriteAllBytes(caminho, MontarTiffFloat(Pixels(), Largura, Altura, LadoTile));

        try
        {
            var resultado = TiffFloatReader.Ler(caminho, CancellationToken.None);
            Assert.NotNull(resultado);
            Assert.Equal(Largura, resultado!.Largura);
            Assert.Equal(Altura, resultado.Altura);

            var hdr = Path.Combine(Path.GetTempPath(), $"cvx-{Guid.NewGuid():N}.hdr");
            try
            {
                using (var arquivo = File.Create(hdr))
                {
                    RadianceHdr.Escrever(arquivo, resultado.Largura, resultado.Altura, resultado.Rgbe);
                }

                var lido = LerHdr(hdr, Largura, Altura);
                for (var y = 0; y < Altura; y++)
                {
                    for (var x = 0; x < Largura; x++)
                    {
                        // O RGBE compartilha o expoente entre os canais e guarda 8 bits de
                        // mantissa: o erro absoluto fica abaixo de 1/256 do canal maior.
                        var maior = MathF.Max(Pixels()[y, x, 0], MathF.Max(Pixels()[y, x, 1], Pixels()[y, x, 2]));
                        for (var canal = 0; canal < 3; canal++)
                        {
                            var esperado = Pixels()[y, x, canal];
                            Assert.InRange(lido[y, x, canal], esperado - (maior / 128f) - 1e-6f, esperado + (maior / 128f) + 1e-6f);
                        }
                    }
                }
            }
            finally
            {
                File.Delete(hdr);
            }
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public void TxQueNaoEhFloatERecusado()
    {
        // TIFF 8 bits por canal: nada de faixa HDR para recuperar aqui.
        var caminho = Path.Combine(Path.GetTempPath(), $"cvx-{Guid.NewGuid():N}.tx");
        File.WriteAllBytes(caminho, MontarTiffFloat(Pixels(), Largura, Altura, LadoTile, bitsPorAmostra: 8));

        try
        {
            Assert.Null(TiffFloatReader.Ler(caminho, CancellationToken.None));
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public async Task MiniaturaMantemACorDoHdr()
    {
        // Ceu quente e uniforme, com um sol bem acima de 1. Normalizar por canal pelo
        // proprio maximo (ou pelo pico da cena) apagava a cor e devolvia tudo escuro.
        var pixels = new float[Altura, Largura, 3];
        for (var y = 0; y < Altura; y++)
        {
            for (var x = 0; x < Largura; x++)
            {
                pixels[y, x, 0] = 24f;
                pixels[y, x, 1] = 6f;
                pixels[y, x, 2] = 1.5f;
            }
        }

        var caminho = Path.Combine(Path.GetTempPath(), $"cvx-{Guid.NewGuid():N}.tx");
        File.WriteAllBytes(caminho, MontarTiffFloat(pixels, Largura, Altura, LadoTile));

        try
        {
            using var imagem = await HdrImage.AbrirAsync(caminho, ffmpeg: null, lado: 32, CancellationToken.None);
            Assert.NotNull(imagem);
            using var quadros = imagem!.GetPixels();
            var amostras = quadros.ToByteArray(ImageMagick.PixelMapping.RGB)!;
            var vermelho = amostras[0];
            var verde = amostras[1];
            var azul = amostras[2];

            Assert.True(vermelho > 150, $"o ceu quente ficou com R={vermelho}");
            Assert.True(vermelho > verde && verde > azul, $"cor fora de ordem: {vermelho},{verde},{azul}");
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    // ---- apoio -------------------------------------------------------------

    /// <summary>Monta o mesmo TIFF que o maketx grava: tiled, deflate e preditor 3.</summary>
    private static byte[] MontarTiffFloat(
        float[,,] pixels,
        int largura,
        int altura,
        int ladoTile,
        int bitsPorAmostra = 32)
    {
        var byteCounts = new List<int>();
        var blocos = new List<byte[]>();
        for (var y0 = 0; y0 < altura; y0 += ladoTile)
        {
            for (var x0 = 0; x0 < largura; x0 += ladoTile)
            {
                var bloco = CodificarBloco(pixels, largura, altura, x0, y0, ladoTile, bitsPorAmostra);
                blocos.Add(bloco);
                byteCounts.Add(bloco.Length);
            }
        }

        const int quantidadeTags = 13;
        var ifdEm = 8;
        var primeiroExtra = ifdEm + 2 + (quantidadeTags * 12) + 4;

        // Tres tags carregam vetores (bits, formato, offsets e tamanhos dos tiles).
        var bitsEm = primeiroExtra;
        var formatoEm = bitsEm + 6;
        var offsetsEm = formatoEm + 6;
        var tamanhosEm = offsetsEm + (blocos.Count * 4);
        var dadosEm = tamanhosEm + (blocos.Count * 4);

        var offsets = new List<int>();
        var cursor = dadosEm;
        foreach (var bloco in blocos)
        {
            offsets.Add(cursor);
            cursor += bloco.Length;
        }

        var saida = new byte[cursor];
        saida[0] = (byte)'I';
        saida[1] = (byte)'I';
        BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(2), 42);
        BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(4), (uint)ifdEm);

        BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(ifdEm), (ushort)quantidadeTags);
        var posicao = ifdEm + 2;
        void Tag(ushort id, ushort tipo, int quantidade, uint valor)
        {
            BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(posicao), id);
            BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(posicao + 2), tipo);
            BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(posicao + 4), (uint)quantidade);
            BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(posicao + 8), valor);
            posicao += 12;
        }

        Tag(256, 4, 1, (uint)largura);
        Tag(257, 4, 1, (uint)altura);
        Tag(258, 3, 3, (uint)bitsEm);
        Tag(259, 3, 1, 8u);
        Tag(262, 3, 1, 2u);
        Tag(277, 3, 1, 3u);
        Tag(284, 3, 1, 1u);
        Tag(317, 3, 1, 3u);
        Tag(322, 4, 1, (uint)ladoTile);
        Tag(323, 4, 1, (uint)ladoTile);
        Tag(324, 4, blocos.Count, (uint)offsetsEm);
        Tag(325, 4, blocos.Count, (uint)tamanhosEm);
        Tag(339, 3, 3, (uint)formatoEm);
        BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(posicao), 0);

        for (var i = 0; i < 3; i++)
        {
            BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(bitsEm + (i * 2)), (ushort)bitsPorAmostra);
            BinaryPrimitives.WriteUInt16LittleEndian(saida.AsSpan(formatoEm + (i * 2)), 3);
        }

        for (var i = 0; i < blocos.Count; i++)
        {
            BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(offsetsEm + (i * 4)), (uint)offsets[i]);
            BinaryPrimitives.WriteUInt32LittleEndian(saida.AsSpan(tamanhosEm + (i * 4)), (uint)byteCounts[i]);
            blocos[i].CopyTo(saida, offsets[i]);
        }

        return saida;
    }

    private static byte[] CodificarBloco(
        float[,,] pixels,
        int largura,
        int altura,
        int x0,
        int y0,
        int ladoTile,
        int bitsPorAmostra)
    {
        var bytesPorAmostra = bitsPorAmostra / 8;
        var linhaBytes = ladoTile * 3 * bytesPorAmostra;
        var bloco = new byte[linhaBytes * ladoTile];

        for (var y = 0; y < ladoTile; y++)
        {
            var linha = new byte[linhaBytes];
            for (var x = 0; x < ladoTile; x++)
            {
                for (var canal = 0; canal < 3; canal++)
                {
                    var valor = pixels[Math.Min(y0 + y, altura - 1), Math.Min(x0 + x, largura - 1), canal];
                    var destino = (x * 3 * bytesPorAmostra) + (canal * bytesPorAmostra);
                    if (bytesPorAmostra == 4)
                    {
                        BinaryPrimitives.WriteSingleLittleEndian(linha.AsSpan(destino), valor);
                    }
                    else
                    {
                        linha[destino] = (byte)Math.Clamp(valor * 255f, 0, 255);
                    }
                }
            }

            // Embaralha os bytes em planos e depois diferencia com passo de 3 bytes,
            // do fim para o começo — o inverso do que o leitor faz.
            var amostras = linhaBytes / bytesPorAmostra;
            var embaralhada = new byte[linhaBytes];
            for (var amostra = 0; amostra < amostras; amostra++)
            {
                for (var b = 0; b < bytesPorAmostra; b++)
                {
                    embaralhada[((bytesPorAmostra - b - 1) * amostras) + amostra] =
                        linha[(bytesPorAmostra * amostra) + b];
                }
            }

            for (var i = linhaBytes - 1; i >= 3; i--)
            {
                embaralhada[i] -= embaralhada[i - 3];
            }

            embaralhada.CopyTo(bloco, y * linhaBytes);
        }

        using var comprimido = new MemoryStream();
        using (var zlib = new ZLibStream(comprimido, CompressionLevel.Optimal, leaveOpen: true))
        {
            zlib.Write(bloco);
        }

        return comprimido.ToArray();
    }

    /// <summary>Le um Radiance .hdr (RLE novo) de volta para floats, para checar o escrito.</summary>
    private static float[,,] LerHdr(string caminho, int largura, int altura)
    {
        var dados = File.ReadAllBytes(caminho);
        var texto = Encoding.ASCII.GetString(dados, 0, Math.Min(dados.Length, 200));
        Assert.StartsWith("#?RADIANCE", texto);

        var inicio = Array.IndexOf(dados, (byte)'\n');
        while (true)
        {
            var quebra = Array.IndexOf(dados, (byte)'\n', inicio + 1);
            var linha = Encoding.ASCII.GetString(dados, inicio + 1, quebra - inicio - 1);
            inicio = quebra;
            if (linha.StartsWith("-Y ", StringComparison.Ordinal))
            {
                break;
            }
        }

        var pixels = new float[altura, largura, 3];
        var posicao = inicio + 1;
        var linhaRgbe = new byte[largura * 4];
        for (var y = 0; y < altura; y++)
        {
            Assert.Equal(2, dados[posicao]);
            Assert.Equal(2, dados[posicao + 1]);
            posicao += 4;
            for (var canal = 0; canal < 4; canal++)
            {
                var x = 0;
                while (x < largura)
                {
                    var contagem = dados[posicao++];
                    if (contagem > 128)
                    {
                        var valor = dados[posicao++];
                        for (var i = 0; i < contagem - 128; i++)
                        {
                            linhaRgbe[((x++) * 4) + canal] = valor;
                        }
                    }
                    else
                    {
                        for (var i = 0; i < contagem; i++)
                        {
                            linhaRgbe[((x++) * 4) + canal] = dados[posicao++];
                        }
                    }
                }
            }

            for (var x = 0; x < largura; x++)
            {
                var expoente = linhaRgbe[(x * 4) + 3];
                var escala = expoente == 0 ? 0f : MathF.Pow(2f, expoente - 136);
                for (var canal = 0; canal < 3; canal++)
                {
                    pixels[y, x, canal] = linhaRgbe[(x * 4) + canal] * escala;
                }
            }
        }

        return pixels;
    }
}
