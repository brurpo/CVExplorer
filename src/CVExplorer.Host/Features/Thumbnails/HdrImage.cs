using System.Diagnostics;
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
