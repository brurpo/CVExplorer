using System.Diagnostics;
using CVExplorer.Host.Features.Media;
using ImageMagick;

namespace CVExplorer.Host.Features.Thumbnails;

/// <summary>
/// HDR: Radiance (.hdr), OpenEXR (.exr) e as texturas .tx do maketx.
///
/// Os tres guardam luz linear, entao precisam de conversao para sRGB e de um
/// realce de exposicao — o AutoLevel sozinho normaliza pelo pico (um poste na
/// cena noturna) e devolve uma imagem praticamente preta.
///
/// O .tx nao tem coder proprio no Magick: o formato real vem do cabecalho (o
/// maketx grava TIFF ou EXR tiled). EXR tiled com niveis de mip, que e o padrao
/// do maketx, o decoder do Magick recusa — nesse caso o ffmpeg abre o arquivo e
/// reduz durante a leitura, sem materializar o panorama inteiro na memoria.
/// </summary>
internal static class HdrImage
{
    private static readonly HashSet<string> Extensoes = new(StringComparer.OrdinalIgnoreCase)
    {
        ".hdr", ".exr", ".tx",
    };

    private enum Formato
    {
        Desconhecido,
        Tiff,
        Exr,
        Radiance,
    }

    public static bool Eh(string caminho) => Extensoes.Contains(Path.GetExtension(caminho));

    /// <summary>
    /// Abre o HDR em luz linear, com a exposicao realcada e no maximo `lado` pixels.
    /// Devolve null quando nenhum decodificador alcanca o arquivo.
    /// </summary>
    public static async Task<MagickImage?> AbrirAsync(
        string caminho,
        string? ffmpeg,
        int lado,
        CancellationToken ct)
    {
        var formato = Detectar(caminho);

        // O .tx em TIFF tem preditor de ponto flutuante: o Magick do app e Q8 e
        // achataria a faixa em [0,1] antes de qualquer realce. Lendo os floats aqui
        // a miniatura mostra o mesmo ceu que o visualizador de ambiente.
        if (formato is Formato.Tiff)
        {
            var linear = await Task.Run(
                () => TiffFloatReader.Ler(caminho, ct),
                ct).ConfigureAwait(false);
            if (linear is not null)
            {
                return await Task.Run(() => Montar(linear, lado), ct).ConfigureAwait(false);
            }
        }

        // O ffmpeg reduz durante a leitura (um panorama 16k nao cabe inteiro na
        // memoria) e le os EXR tiled/mip que o Magick recusa. O .tx em TIFF fica
        // com o Magick: o ffmpeg nao tem decoder de TIFF.
        byte[]? extraido = null;
        if (formato is Formato.Exr or Formato.Radiance && ffmpeg is not null)
        {
            extraido = await ExtrairComFfmpegAsync(caminho, ffmpeg, lado, ct).ConfigureAwait(false);
        }

        // Decodificar e CPU puro: fora da thread do bridge para a interface nao travar.
        return await Task.Run(() => Decodificar(caminho, formato, extraido, lado), ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Reduz e revela um HDR ja em floats. A media acontece em luz linear (reduzir
    /// depois do gamma escureceria a imagem) e a exposicao vem da mediana da
    /// luminancia, como uma camera fotometrando a cena.
    /// </summary>
    private static MagickImage? Montar(TiffFloatReader.Resultado linear, int lado)
    {
        var largura = linear.Largura;
        var altura = linear.Altura;
        var passo = lado > 0 && Math.Max(largura, altura) > lado
            ? (int)Math.Ceiling(Math.Max(largura, altura) / (double)lado)
            : 1;

        var saidaLargura = Math.Max(1, largura / passo);
        var saidaAltura = Math.Max(1, altura / passo);
        var acumulado = new float[saidaLargura * saidaAltura * 3];
        var contagem = new int[saidaLargura * saidaAltura];

        for (var y = 0; y < altura; y++)
        {
            var destinoY = Math.Min(y / passo, saidaAltura - 1);
            for (var x = 0; x < largura; x++)
            {
                var destinoX = Math.Min(x / passo, saidaLargura - 1);
                var alvo = (destinoY * saidaLargura) + destinoX;
                var origem = ((y * largura) + x) * 4;
                var expoente = linear.Rgbe[origem + 3];
                if (expoente == 0)
                {
                    continue;
                }

                var escala = MathF.Pow(2f, expoente - 136);
                acumulado[(alvo * 3) + 0] += linear.Rgbe[origem] * escala;
                acumulado[(alvo * 3) + 1] += linear.Rgbe[origem + 1] * escala;
                acumulado[(alvo * 3) + 2] += linear.Rgbe[origem + 2] * escala;
                contagem[alvo]++;
            }
        }

        // Exposicao pela mediana da luminancia: normalizar pelo pico (ou esticar cada
        // canal pelo seu maximo) escurece a cena e desloca a cor — num por do sol o
        // vermelho do sol tem pico bem acima do azul do ceu, e o ceu vira azul chapado.
        var luminancias = new float[saidaLargura * saidaAltura];
        var comDados = 0;
        for (var i = 0; i < luminancias.Length; i++)
        {
            if (contagem[i] == 0)
            {
                continue;
            }

            luminancias[comDados++] = ((0.2126f * acumulado[(i * 3) + 0])
                + (0.7152f * acumulado[(i * 3) + 1])
                + (0.0722f * acumulado[(i * 3) + 2])) / contagem[i];
        }

        Array.Sort(luminancias, 0, comDados);
        var mediana = comDados > 0 ? luminancias[comDados / 2] : 0f;
        var exposicao = mediana > 1e-5f ? Math.Clamp(0.18f / mediana, 1f / 64f, 64f) : 1f;

        var bytes = new byte[saidaLargura * saidaAltura * 3];
        for (var i = 0; i < acumulado.Length; i += 3)
        {
            var divisor = Math.Max(1, contagem[i / 3]);
            for (var canal = 0; canal < 3; canal++)
            {
                var luz = Math.Clamp((acumulado[i + canal] / divisor) * exposicao, 0f, 1f);
                var srgb = MathF.Pow(luz, 1f / 2.2f);
                bytes[i + canal] = (byte)Math.Clamp((int)MathF.Round(srgb * 255f), 0, 255);
            }
        }

        try
        {
            var settings = new MagickReadSettings
            {
                Width = (uint)saidaLargura,
                Height = (uint)saidaAltura,
                Format = MagickFormat.Rgb,
                Depth = 8,
            };

            return new MagickImage(bytes, settings);
        }
        catch (Exception ex)
        {
            Log.Error($"Falha ao montar a imagem do .tx {linear.Largura}x{linear.Altura}", ex);
            return null;
        }
    }

    private static MagickImage? Decodificar(string caminho, Formato formato, byte[]? extraido, int lado)
    {
        MagickImage? imagem = null;

        if (extraido is not null)
        {
            try
            {
                imagem = new MagickImage(extraido);
            }
            catch (Exception ex)
            {
                Log.Error($"Magick falhou no HDR extraido de {caminho}", ex);
            }
        }

        if (imagem is null)
        {
            try
            {
                var settings = new MagickReadSettings { Density = new Density(144) };
                switch (formato)
                {
                    // O .tx nao e reconhecido pela extensao: o coder vem do cabecalho.
                    case Formato.Tiff:
                        settings.Format = MagickFormat.Tiff;
                        break;
                    case Formato.Exr:
                        settings.Format = MagickFormat.Exr;
                        break;
                    case Formato.Radiance:
                        settings.Format = MagickFormat.Hdr;
                        break;
                }

                imagem = new MagickImage(caminho, settings);
            }
            catch (Exception ex)
            {
                Log.Error($"Nao foi possivel abrir o HDR {caminho}", ex);
                return null;
            }
        }

        imagem.AutoOrient();

        // O linear vem do formato de origem: o PNG extraido pelo ffmpeg ja perdeu
        // essa informacao (e um PNG de 16 bits, nao um EXR).
        var linear = formato is Formato.Exr or Formato.Radiance || Float(imagem);
        AplicarExposicao(imagem, linear);

        if (imagem.Width > lado || imagem.Height > lado)
        {
            imagem.Thumbnail(new MagickGeometry((uint)lado, (uint)lado) { Greater = true });
        }

        return imagem;
    }

    /// <summary>
    /// Realca a exposicao e converte para sRGB. Vale so para o que for linear:
    /// um .tx salvo em 8 bits pelo maketx ja esta em sRGB e nao pode ser mexido.
    /// </summary>
    private static void AplicarExposicao(MagickImage imagem, bool linear)
    {
        if (!linear)
        {
            return;
        }

        imagem.AutoLevel();
        imagem.Evaluate(Channels.RGB, EvaluateOperator.Pow, 1 / 2.2);
    }

    private static bool Float(MagickImage imagem)
    {
        var formatoQuanticos = imagem.GetAttribute("quantum:format");
        return string.Equals(formatoQuanticos, "floating-point", StringComparison.OrdinalIgnoreCase);
    }

    private static Formato Detectar(string caminho)
    {
        try
        {
            using var stream = File.OpenRead(caminho);
            Span<byte> cabecalho = stackalloc byte[4];
            if (stream.Read(cabecalho) < 2)
            {
                return Formato.Desconhecido;
            }

            // "II"/"MM": TIFF (o .tx do maketx e um TIFF tiled).
            if ((cabecalho[0] == (byte)'I' && cabecalho[1] == (byte)'I')
                || (cabecalho[0] == (byte)'M' && cabecalho[1] == (byte)'M'))
            {
                return Formato.Tiff;
            }

            // 0x76 0x2f: assinatura do OpenEXR.
            if (cabecalho[0] == 0x76 && cabecalho[1] == 0x2f)
            {
                return Formato.Exr;
            }

            // "#?RADIANCE": Radiance HDR.
            return cabecalho[0] == (byte)'#' && cabecalho[1] == (byte)'?'
                ? Formato.Radiance
                : Formato.Desconhecido;
        }
        catch
        {
            return Formato.Desconhecido;
        }
    }

    private static async Task<byte[]?> ExtrairComFfmpegAsync(
        string caminho,
        string ffmpeg,
        int lado,
        CancellationToken ct)
    {
        try
        {
            var psi = new ProcessStartInfo(ffmpeg)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };

            // rgb48be: PNG de 16 bits por canal. O ffmpeg nao faz tone mapping sem
            // zscale, entao ele so reduz e entrega o linear; quem converte e o Magick.
            foreach (var arg in new[]
                     {
                         "-hide_banner", "-loglevel", "error", "-nostdin",
                         "-i", caminho,
                         "-frames:v", "1",
                         "-vf", $"format=gbrpf32le,scale={Math.Clamp(lado, 128, 4096)}:-2:flags=area",
                         "-pix_fmt", "rgb48be",
                         "-f", "image2pipe", "-vcodec", "png", "pipe:1",
                     })
            {
                psi.ArgumentList.Add(arg);
            }

            using var processo = Process.Start(psi);
            if (processo is null)
            {
                return null;
            }

            using var limite = CancellationTokenSource.CreateLinkedTokenSource(ct);
            limite.CancelAfter(TimeSpan.FromMinutes(2));

            using var memoria = new MemoryStream();
            await processo.StandardOutput.BaseStream.CopyToAsync(memoria, limite.Token).ConfigureAwait(false);
            await processo.WaitForExitAsync(limite.Token).ConfigureAwait(false);

            return processo.ExitCode == 0 && memoria.Length > 0 ? memoria.ToArray() : null;
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            Log.Error($"Falha ao extrair HDR com ffmpeg: {caminho}", ex);
            return null;
        }
    }
}
