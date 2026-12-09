using System.Text;

namespace CVExplorer.Host.Features.Media;

/// <summary>
/// Escrita do formato Radiance (.hdr), que o three.js e o próprio app já sabem ler.
/// Cada scanline vai em RLE (é o que qualquer leitor espera) com os quatro canais
/// separados — o RGBE guarda 8 bits de mantissa por canal e um expoente comum, o que
/// mantém a faixa dinâmica sem precisar de ponto flutuante no arquivo.
/// </summary>
internal static class RadianceHdr
{
    public static void Escrever(Stream saida, int largura, int altura, byte[] rgbe)
    {
        var cabecalho = Encoding.ASCII.GetBytes(
            "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n" + $"-Y {altura} +X {largura}\n");
        saida.Write(cabecalho);

        var canais = new byte[4][];
        for (var c = 0; c < 4; c++)
        {
            canais[c] = new byte[largura];
        }

        for (var y = 0; y < altura; y++)
        {
            var baseLinha = y * largura * 4;
            for (var x = 0; x < largura; x++)
            {
                var p = baseLinha + (x * 4);
                canais[0][x] = rgbe[p];
                canais[1][x] = rgbe[p + 1];
                canais[2][x] = rgbe[p + 2];
                canais[3][x] = rgbe[p + 3];
            }

            // Marca de scanline RLE: 2, 2, largura em big-endian.
            saida.WriteByte(2);
            saida.WriteByte(2);
            saida.WriteByte((byte)(largura >> 8));
            saida.WriteByte((byte)(largura & 0xff));

            for (var c = 0; c < 4; c++)
            {
                EscreverCanal(saida, canais[c]);
            }
        }
    }

    private static void EscreverCanal(Stream saida, byte[] linha)
    {
        var n = linha.Length;
        var i = 0;

        while (i < n)
        {
            // Sequência de bytes iguais vira um bloco de repetição.
            var repeticao = 1;
            while (i + repeticao < n && linha[i + repeticao] == linha[i] && repeticao < 127)
            {
                repeticao++;
            }

            if (repeticao >= 4)
            {
                saida.WriteByte((byte)(128 + repeticao));
                saida.WriteByte(linha[i]);
                i += repeticao;
                continue;
            }

            // Senão, um bloco literal (até 128 bytes, parando antes da próxima sequência).
            var inicio = i;
            while (i < n && i - inicio < 128)
            {
                if (i + 3 < n && linha[i] == linha[i + 1] && linha[i] == linha[i + 2] && linha[i] == linha[i + 3])
                {
                    break;
                }

                i++;
            }

            var comprimento = i - inicio;
            saida.WriteByte((byte)comprimento);
            saida.Write(linha, inicio, comprimento);
        }
    }
}
