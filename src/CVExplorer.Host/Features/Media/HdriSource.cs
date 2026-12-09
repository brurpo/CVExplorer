using System.Security.Cryptography;
using System.Text;
using System.Diagnostics;

namespace CVExplorer.Host.Features.Media;

/// <summary>Arquivo pronto para o visualizador 3D ler como HDR (caminho + formato).</summary>
public sealed record HdriPreparado(string Caminho, string Extensao);

/// <summary>
/// Entrega ao visualizador um arquivo que ainda tem os valores HDR. O three.js lê
/// .hdr e .exr direto; o .tx do maketx não é nenhum dos dois (é um TIFF ou EXR tiled),
/// então passa por uma conversão guardada em cache:
///
/// - TIFF tiled/float -> lido aqui mesmo (o Magick do app é Q8 e achataria a faixa
///   dinâmica) e gravado como Radiance .hdr;
/// - EXR tiled com mips -> o ffmpeg decodifica e grava um .exr de scanline.
/// </summary>
public sealed class HdriSource
{
    private readonly FfmpegLocator _ffmpeg;

    /// <summary>Versao do pipeline: subir invalida as conversoes antigas.</summary>
    private const int Versao = 2;

    public HdriSource(FfmpegLocator ffmpeg) => _ffmpeg = ffmpeg;

    public static string Pasta => Path.Combine(AppPaths.Root, "hdri");

    public async Task<HdriPreparado?> PrepararAsync(string caminho, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(caminho) || !File.Exists(caminho))
        {
            return null;
        }

        var ext = Path.GetExtension(caminho).ToLowerInvariant();
        if (ext is ".hdr" or ".exr")
        {
            return new HdriPreparado(caminho, ext[1..]);
        }

        if (ext != ".tx")
        {
            return null;
        }

        var ehExr = Cabecalho(dados: null, caminho) == FormatoHdr.Exr;
        var destino = Path.Combine(Pasta, Chave(caminho) + (ehExr ? ".exr" : ".hdr"));
        if (File.Exists(destino))
        {
            return new HdriPreparado(destino, ehExr ? "exr" : "hdr");
        }

        Directory.CreateDirectory(Pasta);

        if (ehExr)
        {
            var convertido = await ConverterExrAsync(caminho, destino, ct).ConfigureAwait(false);
            if (convertido is not null)
            {
                return convertido;
            }

            // Sem ffmpeg o proprio three ainda tenta ler o .tx como EXR tiled.
            return new HdriPreparado(caminho, "exr");
        }

        return await ConverterTiffAsync(caminho, destino, ct).ConfigureAwait(false);
    }

    private enum FormatoHdr
    {
        Desconhecido,
        Tiff,
        Exr,
    }

    private static FormatoHdr Cabecalho(byte[]? dados, string caminho)
    {
        try
        {
            using var stream = File.OpenRead(caminho);
            Span<byte> cabecalho = stackalloc byte[4];
            if (stream.Read(cabecalho) < 2)
            {
                return FormatoHdr.Desconhecido;
            }

            if ((cabecalho[0] == (byte)'I' && cabecalho[1] == (byte)'I')
                || (cabecalho[0] == (byte)'M' && cabecalho[1] == (byte)'M'))
            {
                return FormatoHdr.Tiff;
            }

            return cabecalho[0] == 0x76 && cabecalho[1] == 0x2f ? FormatoHdr.Exr : FormatoHdr.Desconhecido;
        }
        catch
        {
            return FormatoHdr.Desconhecido;
        }
    }

    private static async Task<HdriPreparado?> ConverterTiffAsync(string caminho, string destino, CancellationToken ct)
    {
        var resultado = await Task.Run(() => TiffFloatReader.Ler(caminho, ct), ct).ConfigureAwait(false);
        if (resultado is null)
        {
            return null;
        }

        try
        {
            var temporario = destino + ".tmp";
            await using (var saida = File.Create(temporario))
            {
                RadianceHdr.Escrever(saida, resultado.Largura, resultado.Altura, resultado.Rgbe);
            }

            File.Move(temporario, destino, overwrite: true);
            return new HdriPreparado(destino, "hdr");
        }
        catch (Exception ex)
        {
            Log.Error($"Falha ao converter o .tx em HDR: {caminho}", ex);
            return null;
        }
    }

    private async Task<HdriPreparado?> ConverterExrAsync(string caminho, string destino, CancellationToken ct)
    {
        var ffmpeg = _ffmpeg.Ffmpeg;
        if (ffmpeg is null)
        {
            return null;
        }

        var temporario = destino + ".tmp.exr";
        try
        {
            var psi = new ProcessStartInfo(ffmpeg)
            {
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };

            foreach (var arg in new[]
                     {
                         "-hide_banner", "-loglevel", "error", "-nostdin",
                         "-i", caminho,
                         "-frames:v", "1",
                         "-pix_fmt", "gbrpf32le",
                         "-c:v", "exr",
                         "-y", temporario,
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
            limite.CancelAfter(TimeSpan.FromMinutes(5));
            await processo.WaitForExitAsync(limite.Token).ConfigureAwait(false);

            if (processo.ExitCode != 0 || !File.Exists(temporario))
            {
                return null;
            }

            File.Move(temporario, destino, overwrite: true);
            return new HdriPreparado(destino, "exr");
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            Log.Error($"Falha ao converter o .tx EXR: {caminho}", ex);
            return null;
        }
        finally
        {
            try
            {
                if (File.Exists(temporario))
                {
                    File.Delete(temporario);
                }
            }
            catch
            {
                // temporario preso: some na proxima limpeza
            }
        }
    }

    /// <summary>Chave do cache: caminho + tamanho + data + versao do pipeline.</summary>
    private static string Chave(string caminho)
    {
        var info = new FileInfo(caminho);
        var bruto = $"{Versao}|{caminho.ToLowerInvariant()}|{info.Length}|{info.LastWriteTimeUtc.Ticks}";
        return Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(bruto)))[..20].ToLowerInvariant();
    }
}
