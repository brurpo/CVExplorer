using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using CVExplorer.Host.Features.Media;
using ImageMagick;

namespace CVExplorer.Host.Features.Materials;

/// <summary>
/// Materiais prontos para a grade combinada: agrupa as texturas da pasta pelos sufixos,
/// resolve os canais e guarda a miniatura do shaderball na propria pasta (arquivos
/// ocultos .cvmat.webp/.cvmat.json). A data de qualquer textura, o HDRI e a exposição
/// entram na chave: mudou um deles, a miniatura é refeita.
/// </summary>
public sealed class MaterialService
{
    /// <summary>Sobe quando o desenho muda, para invalidar as miniaturas antigas.</summary>
    private const int VersaoPipeline = 6;

    /// <summary>Sobe quando a conversão de mapas para o navegador muda.</summary>
    private const int VersaoTextura = 3;

    /// <summary>Lado máximo das texturas servidas ao shaderball (o preview não precisa de mais).</summary>
    private const int LadoTextura = 1024;

    /// <summary>Formatos que o Chromium decodifica direto: vão da pasta como estão.</summary>
    private static readonly HashSet<string> TexturasNativas = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif",
    };

    private readonly AppSettings _settings;
    private readonly PlayerServer _player;
    private readonly HdriSource _hdri;
    private readonly FfmpegLocator _ffmpeg;
    private readonly ConcurrentDictionary<string, Task<bool>> _conversoes = new();
    // Conversões pesadas (decodificar EXR/TIF de 4k+) em paralelo, mas sem tomar a máquina.
    private readonly SemaphoreSlim _conversaoLimite = new(Math.Clamp(Environment.ProcessorCount / 4, 2, 4));

    public MaterialService(AppSettings settings, PlayerServer player, HdriSource hdri, FfmpegLocator ffmpeg)
    {
        _settings = settings;
        _player = player;
        _hdri = hdri;
        _ffmpeg = ffmpeg;
    }

    public async Task<object> PrepararPastaAsync(string pasta, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(pasta) || !Directory.Exists(pasta))
        {
            return new { ok = false, erro = "pasta inexistente" };
        }

        var hdri = await PrepararHdriAsync(ct).ConfigureAwait(false);
        var grupos = new List<object>();
        var materiais = LerGrupos(pasta);

        foreach (var grupo in materiais)
        {
            var chave = CalcularChave(grupo, hdri.Identidade);
            var cache = CaminhoCache(pasta, grupo.Chave);
            var valido = CacheValido(cache.Webp, cache.Json, chave);

            grupos.Add(new
            {
                id = IdCache(grupo.Chave),
                nome = grupo.Nome,
                chave,
                principal = grupo.ArquivoPrincipal,
                arquivos = grupo.Arquivos.Select(a => a.Caminho).ToArray(),
                slots = await SlotsDoNavegadorAsync(grupo, ct, converterAgora: false).ConfigureAwait(false),
                cacheUrl = valido ? _player.RegistrarArquivo(cache.Webp) : null,
            });
        }

        // Sequencias de imagens (render, EXR de composicao): na visao combinada viram uma
        // telha so, como se fossem um arquivo. Os mapas que ja sao material ficam de fora.
        var mapas = materiais.SelectMany(g => g.Arquivos).Select(a => a.Caminho);
        var sequencias = ImageSequence.Listar(pasta, mapas)
            .Select(s => new
            {
                id = ChaveDaSequencia(s),
                prefixo = s.Prefixo,
                nome = s.NomeBase,
                principal = s.Arquivos[0],
                arquivos = s.Arquivos,
                primeiro = s.Primeiro,
                ultimo = s.Ultimo,
                quadros = s.Quadros,
                digitos = s.Digitos,
                extensao = s.Extensao,
                bytes = s.Bytes,
            })
            .ToArray();

        return new
        {
            ok = true,
            grupos,
            sequencias,
            hdri = hdri.Dto,
            exposicao = _settings.MatExposicao,
            versao = VersaoPipeline,
        };
    }

    /// <summary>Identidade da sequencia na pasta: prefixo + numeracao + extensao + primeiro.</summary>
    private static string ChaveDaSequencia(ImageSequence sequencia) =>
        IdCache($"{sequencia.NomeBase}|{sequencia.Digitos}|{sequencia.Extensao}|{sequencia.Primeiro}");

    public async Task<object> DetectarAsync(string caminho, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(caminho) || !File.Exists(caminho))
        {
            return new { ok = false, material = (object?)null };
        }

        // Caminho rapido: o nome sozinho ja diz se e textura de material. Sem isso, abrir
        // qualquer imagem no preview varreria a pasta inteira atras de um grupo.
        if (!MaterialMapas.Extensoes.Contains(Path.GetExtension(caminho))
            || !MaterialMapas.AnalisarNome(Path.GetFileNameWithoutExtension(caminho), out _, out _, out _))
        {
            return new { ok = true, material = (object?)null };
        }

        var pasta = Path.GetDirectoryName(caminho);
        if (string.IsNullOrWhiteSpace(pasta) || !Directory.Exists(pasta))
        {
            return new { ok = true, material = (object?)null };
        }

        var grupo = LerGrupos(pasta)
            .FirstOrDefault(g => g.Arquivos.Any(a => string.Equals(a.Caminho, caminho, StringComparison.OrdinalIgnoreCase)));

        if (grupo is null)
        {
            return new { ok = true, material = (object?)null };
        }

        var hdri = await PrepararHdriAsync(ct).ConfigureAwait(false);
        var chave = CalcularChave(grupo, hdri.Identidade);

        return new
        {
            ok = true,
            hdri = hdri.Dto,
            exposicao = _settings.MatExposicao,
            material = new
            {
                id = IdCache(grupo.Chave),
                nome = grupo.Nome,
                chave,
                principal = grupo.ArquivoPrincipal,
                arquivos = grupo.Arquivos.Select(a => a.Caminho).ToArray(),
                slots = await SlotsDoNavegadorAsync(grupo, ct, converterAgora: false).ConfigureAwait(false),
            },
        };
    }

    /// <summary>
    /// Slots com uma URL que o navegador consegue ler. PNG/JPG/WebP vão direto; EXR, TIFF,
    /// HDR, TX e PSD passam por uma conversão em cache (o Chromium não decodifica nenhum
    /// deles, e o shaderball precisa das texturas em bytes de imagem comuns).
    ///
    /// A listagem da pasta não converte nada: só a miniatura que realmente vai ser
    /// desenhada (ou a prévia aberta) pede o mapa por `mat.textura`, senão trocar para a
    /// visão combinada converteria a pasta inteira de uma vez.
    /// </summary>
    private async Task<object[]> SlotsDoNavegadorAsync(GrupoMaterial grupo, CancellationToken ct, bool converterAgora)
    {
        var urls = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        var saida = new List<object>();

        foreach (var slot in grupo.Slots)
        {
            if (!urls.TryGetValue(slot.Caminho, out var url))
            {
                url = converterAgora
                    ? await UrlDaTexturaAsync(slot.Caminho, ct).ConfigureAwait(false)
                    : UrlRapida(slot.Caminho);
                urls[slot.Caminho] = url;
            }

            saida.Add(new
            {
                papel = slot.Papel,
                canal = slot.Canal,
                inverter = slot.Inverter,
                inverterY = slot.InverterY,
                arquivo = slot.Caminho,
                url,
            });
        }

        return saida.ToArray();
    }

    /// <summary>URL de um mapa quando o navegador já o lê (PNG/JPG/WebP); null se precisa converter.</summary>
    private string? UrlRapida(string caminho) =>
        TexturasNativas.Contains(Path.GetExtension(caminho)) ? _player.RegistrarArquivo(caminho) : null;

    /// <summary>Converte sob demanda um mapa que o navegador não lê e devolve a URL em cache.</summary>
    public async Task<object> TexturaAsync(string caminho, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(caminho) || !File.Exists(caminho))
        {
            return new { ok = false };
        }

        var url = await UrlDaTexturaAsync(caminho, ct).ConfigureAwait(false);
        return url is null ? new { ok = false } : new { ok = true, url };
    }

    private async Task<string?> UrlDaTexturaAsync(string caminho, CancellationToken ct)
    {
        var ext = Path.GetExtension(caminho);
        if (TexturasNativas.Contains(ext))
        {
            return _player.RegistrarArquivo(caminho);
        }

        if (!File.Exists(caminho))
        {
            return null;
        }

        var info = new FileInfo(caminho);
        var bruto = $"{VersaoTextura}|{caminho.ToLowerInvariant()}|{info.Length}|{info.LastWriteTimeUtc.Ticks}";
        var hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(bruto)))[..20].ToLowerInvariant();
        var nome = $"map-{hash}.webp";
        var destino = Path.Combine(AppPaths.ThumbsDir, nome);

        if (File.Exists(destino))
        {
            return $"https://{AppPaths.ThumbsVirtualHost}/{nome}";
        }

        // A mesma textura pode ser pedida por vários grupos (ou pela miniatura e pela
        // prévia ao mesmo tempo): converte uma vez só.
        var emAndamento = _conversoes.GetOrAdd(nome, _ => Task.Run(
            () => ConverterComLimite(caminho, destino, ct),
            ct));

        try
        {
            await emAndamento.ConfigureAwait(false);
        }
        finally
        {
            if (emAndamento.IsCompleted)
            {
                _conversoes.TryRemove(nome, out _);
            }
        }

        return File.Exists(destino) ? $"https://{AppPaths.ThumbsVirtualHost}/{nome}" : null;
    }

    private bool ConverterComLimite(string caminho, string destino, CancellationToken ct)
    {
        _conversaoLimite.Wait(ct);
        try
        {
            // Outra chamada pode ter terminado enquanto esperava a vez.
            if (File.Exists(destino))
            {
                return true;
            }

            return ConverterTextura(caminho, destino, ct);
        }
        finally
        {
            _conversaoLimite.Release();
        }
    }

    private bool ConverterTextura(string caminho, string destino, CancellationToken ct)
    {
        var ext = Path.GetExtension(caminho).ToLowerInvariant();
        var temporario = destino + ".tmp";
        var cabecalho = Cabecalho(caminho);
        byte[]? dados = null;

        if (ext == ".tx")
        {
            if (cabecalho == FormatoTextura.Tiff)
            {
                // .tx em TIFF: os floats sao lidos aqui (o Magick Q8 nao serve para float grande).
                var linear = TiffFloatReader.Ler(caminho, ct);
                if (linear is not null)
                {
                    dados = WebpDeRgbe(linear);
                }
            }
            else if (cabecalho == FormatoTextura.Exr)
            {
                // .tx do maketx/oiio com container EXR: ladrilhado e com a cadeia de mips
                // (13 niveis), que o Magick nao abre. O ffmpeg le o nivel maior e devolve
                // PNG; aqui ele vira WebP de verdade, como os outros mapas.
                dados = WebpDePng(PngPeloFfmpeg(caminho));
            }
        }

        if (dados is null)
        {
            dados = WebpPeloMagick(caminho, ext);
        }

        if (dados is null)
        {
            dados = WebpDePng(PngPeloFfmpeg(caminho));
        }

        if (dados is null)
        {
            Log.Error($"Nao foi possivel converter a textura do material: {caminho}");
            return false;
        }

        try
        {
            File.WriteAllBytes(temporario, dados);
            File.Move(temporario, destino, overwrite: true);
            return true;
        }
        catch (Exception ex)
        {
            Log.Error($"Falha ao gravar a textura convertida {destino}", ex);
            return false;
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
                // temporario preso: some na proxima
            }
        }
    }

    private enum FormatoTextura
    {
        Desconhecido,
        Tiff,
        Exr,
    }

    private static FormatoTextura Cabecalho(string caminho)
    {
        try
        {
            using var stream = File.OpenRead(caminho);
            Span<byte> cabecalho = stackalloc byte[4];
            if (stream.Read(cabecalho) < 2)
            {
                return FormatoTextura.Desconhecido;
            }

            if ((cabecalho[0] == (byte)'I' && cabecalho[1] == (byte)'I')
                || (cabecalho[0] == (byte)'M' && cabecalho[1] == (byte)'M'))
            {
                return FormatoTextura.Tiff;
            }

            return cabecalho[0] == 0x76 && cabecalho[1] == 0x2f
                ? FormatoTextura.Exr
                : FormatoTextura.Desconhecido;
        }
        catch
        {
            return FormatoTextura.Desconhecido;
        }
    }

    private static byte[]? WebpPeloMagick(string caminho, string ext)
    {
        try
        {
            var settings = new MagickReadSettings();
            switch (ext)
            {
                case ".exr":
                    settings.Format = MagickFormat.Exr;
                    break;
                case ".hdr":
                    settings.Format = MagickFormat.Hdr;
                    break;
                case ".tx":
                    settings.Format = Cabecalho(caminho) == FormatoTextura.Exr ? MagickFormat.Exr : MagickFormat.Tiff;
                    break;
                case ".psd":
                    settings.Format = MagickFormat.Psd;
                    break;
            }

            using var imagem = new MagickImage(caminho, settings);
            imagem.AutoOrient();
            Reduzir(imagem);

            imagem.Format = MagickFormat.WebP;
            imagem.Quality = 90;
            return imagem.ToByteArray();
        }
        catch (Exception ex)
        {
            Log.Error($"Magick falhou na textura do material {caminho}", ex);
            return null;
        }
    }

    /// <summary>
    /// Encolhe a textura para o lado servido ao shaderball. `Scale` (caixa, média de área)
    /// faz o mesmo serviço que `Thumbnail` para um mapa e custa uma fração do tempo: num
    /// EXR 4k a redução caiu de ~600 ms para ~180 ms, e o pior caso (normal 4k, 3 canais)
    /// de ~1050 ms para ~360 ms.
    /// </summary>
    private static void Reduzir(MagickImage imagem)
    {
        if (imagem.Width <= LadoTextura && imagem.Height <= LadoTextura)
        {
            return;
        }

        var fator = (double)LadoTextura / Math.Max(imagem.Width, imagem.Height);
        var largura = (uint)Math.Max(1, Math.Round(imagem.Width * fator));
        var altura = (uint)Math.Max(1, Math.Round(imagem.Height * fator));
        imagem.Scale(largura, altura);
    }

    /// <summary>Reempacota o PNG do ffmpeg como WebP (o cache e servido com nome .webp).</summary>
    private static byte[]? WebpDePng(byte[]? png)
    {
        if (png is null || png.Length == 0)
        {
            return null;
        }

        try
        {
            using var imagem = new MagickImage(png);
            imagem.Format = MagickFormat.WebP;
            imagem.Quality = 90;
            return imagem.ToByteArray();
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao reempacotar o PNG do ffmpeg em WebP", ex);
            return null;
        }
    }

    /// <summary>Grava os floats do .tx como WebP (clamp 0..1), sem tone map: sao dados de mapa.</summary>
    private static byte[]? WebpDeRgbe(TiffFloatReader.Resultado linear)
    {
        try
        {
            var bytes = new byte[linear.Largura * linear.Altura * 3];
            for (var i = 0; i < linear.Largura * linear.Altura; i++)
            {
                var expoente = linear.Rgbe[(i * 4) + 3];
                if (expoente == 0)
                {
                    continue;
                }

                var escala = MathF.Pow(2f, expoente - 136);
                for (var canal = 0; canal < 3; canal++)
                {
                    var valor = linear.Rgbe[(i * 4) + canal] * escala;
                    bytes[(i * 3) + canal] = (byte)Math.Clamp((int)MathF.Round(valor * 255f), 0, 255);
                }
            }

            var settings = new MagickReadSettings
            {
                Width = (uint)linear.Largura,
                Height = (uint)linear.Altura,
                Format = MagickFormat.Rgb,
                Depth = 8,
            };

            using var imagem = new MagickImage(bytes, settings);
            Reduzir(imagem);

            imagem.Format = MagickFormat.WebP;
            imagem.Quality = 90;
            return imagem.ToByteArray();
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao montar WebP a partir do .tx", ex);
            return null;
        }
    }

    private byte[]? PngPeloFfmpeg(string caminho)
    {
        var ffmpeg = _ffmpeg.Ffmpeg;
        if (ffmpeg is null)
        {
            return null;
        }

        try
        {
            var psi = new ProcessStartInfo(ffmpeg)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };

            foreach (var arg in new[]
                     {
                         "-hide_banner", "-loglevel", "error", "-nostdin",
                         "-i", caminho,
                         "-frames:v", "1",
                         "-vf", $"scale='min({LadoTextura},iw)':'min({LadoTextura},ih)':force_original_aspect_ratio=decrease",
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

            using var memoria = new MemoryStream();
            processo.StandardOutput.BaseStream.CopyTo(memoria);
            processo.WaitForExit(120_000);

            return processo.ExitCode == 0 && memoria.Length > 0 ? memoria.ToArray() : null;
        }
        catch (Exception ex)
        {
            Log.Error($"ffmpeg falhou na textura do material {caminho}", ex);
            return null;
        }
    }

    /// <summary>
    /// Grava a miniatura renderizada na pasta, junto das texturas. Se a chave já não
    /// vale (textura mudou no meio do render), devolve conflito para a interface refazer.
    /// Pasta sem permissão de escrita cai para o cache de miniaturas do app.
    /// </summary>
    public async Task<object> SalvarAsync(string pasta, string id, string chave, byte[] webp, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(pasta) || webp.Length == 0)
        {
            return new { ok = false, erro = "sem dados" };
        }

        var grupos = LerGrupos(pasta);
        var hdri = await PrepararHdriAsync(ct).ConfigureAwait(false);

        var grupo = grupos.FirstOrDefault(g =>
            string.Equals(IdCache(g.Chave), id, StringComparison.OrdinalIgnoreCase));

        if (grupo is null)
        {
            return new { ok = false, erro = "grupo sumiu" };
        }

        var atual = CalcularChave(grupo, hdri.Identidade);
        if (!string.Equals(atual, chave, StringComparison.OrdinalIgnoreCase))
        {
            // Textura, HDRI ou exposição mudou enquanto o shaderball era desenhado.
            return new { ok = false, desatualizado = true };
        }

        var cache = CaminhoCache(pasta, grupo.Chave);
        try
        {
            Directory.CreateDirectory(pasta);
            var tmp = cache.Webp + ".tmp";
            await File.WriteAllBytesAsync(tmp, webp, ct).ConfigureAwait(false);
            File.Move(tmp, cache.Webp, overwrite: true);

            var json = "{\"chave\":\"" + chave + "\",\"versao\":" + VersaoPipeline + "}";
            await File.WriteAllTextAsync(cache.Json, json, ct).ConfigureAwait(false);

            Esconder(cache.Webp);
            Esconder(cache.Json);

            return new { ok = true, url = _player.RegistrarArquivo(cache.Webp) };
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            Log.Error($"Nao foi possivel gravar a miniatura do material em {pasta}", ex);

            // Pasta sem escrita (rede/CD): guarda no cache do app.
            try
            {
                var destino = Path.Combine(AppPaths.ThumbsDir, "mat-" + chave + ".webp");
                await File.WriteAllBytesAsync(destino, webp, ct).ConfigureAwait(false);
                return new { ok = true, url = FallbackUrl(chave) };
            }
            catch (Exception erro)
            {
                Log.Error("Falha no cache reserva do material", erro);
                return new { ok = false, erro = erro.Message };
            }
        }
    }

    public static string FallbackUrl(string chave) =>
        $"https://{AppPaths.ThumbsVirtualHost}/mat-{chave}.webp";

    private async Task<(string Identidade, object Dto)> PrepararHdriAsync(CancellationToken ct)
    {
        var padrao = Path.Combine(AppPaths.UiDir, "assets", "studio.exr");
        var escolhido = string.IsNullOrWhiteSpace(_settings.MatHdri) || !File.Exists(_settings.MatHdri)
            ? padrao
            : _settings.MatHdri;

        if (!File.Exists(escolhido))
        {
            return ("sem-hdri", new { url = (string?)null, extensao = "exr", nome = (string?)null, padrao = true });
        }

        var info = new FileInfo(escolhido);
        var identidade = $"{escolhido.ToLowerInvariant()}|{info.Length}|{info.LastWriteTimeUtc.Ticks}";

        var preparado = await _hdri.PrepararAsync(escolhido, ct).ConfigureAwait(false);
        var url = _player.RegistrarArquivo(preparado?.Caminho ?? escolhido);
        var extensao = preparado?.Extensao ?? Path.GetExtension(escolhido).TrimStart('.').ToLowerInvariant();

        return (identidade, new
        {
            url,
            extensao,
            nome = Path.GetFileName(escolhido),
            padrao = string.Equals(escolhido, padrao, StringComparison.OrdinalIgnoreCase),
        });
    }

    private string CalcularChave(GrupoMaterial grupo, string identidadeHdri)
    {
        var bruto = new StringBuilder();
        bruto.Append(VersaoPipeline).Append('|').Append(grupo.Chave).Append('|');
        bruto.Append(identidadeHdri).Append('|');
        bruto.Append(_settings.MatExposicao.ToString("R", System.Globalization.CultureInfo.InvariantCulture)).Append('|');

        foreach (var arquivo in grupo.Arquivos.OrderBy(a => a.Caminho, StringComparer.OrdinalIgnoreCase))
        {
            bruto.Append(arquivo.Caminho.ToLowerInvariant()).Append(':')
                .Append(arquivo.Tamanho).Append(':')
                .Append(arquivo.Modificado.Ticks).Append(';');
        }

        foreach (var slot in grupo.Slots)
        {
            bruto.Append(slot.Papel).Append(slot.Canal).Append(slot.Inverter ? '1' : '0')
                .Append(slot.InverterY ? '1' : '0').Append(';');
        }

        var hash = SHA1.HashData(Encoding.UTF8.GetBytes(bruto.ToString()));
        return Convert.ToHexString(hash)[..24].ToLowerInvariant();
    }

    public static string IdCache(string chaveMaterial) => chaveMaterial.ToLowerInvariant();

    /// <summary>
    /// Miniatura e metadados que o proprio app grava na pasta do material. Sao cache, nao
    /// conteudo: ficam de fora das listagens mesmo com "mostrar ocultos" ligado.
    /// </summary>
    public static bool EhCacheDeMaterial(string nome) =>
        nome.EndsWith(".cvmat.webp", StringComparison.OrdinalIgnoreCase)
        || nome.EndsWith(".cvmat.json", StringComparison.OrdinalIgnoreCase);

    private static (string Webp, string Json) CaminhoCache(string pasta, string chaveMaterial)
    {
        var baseArquivo = Path.Combine(pasta, IdCache(chaveMaterial) + ".cvmat");
        return (baseArquivo + ".webp", baseArquivo + ".json");
    }

    private static bool CacheValido(string webp, string json, string chave)
    {
        try
        {
            if (!File.Exists(webp) || !File.Exists(json))
            {
                return false;
            }

            var texto = File.ReadAllText(json);
            return texto.Contains(chave, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private static void Esconder(string caminho)
    {
        try
        {
            File.SetAttributes(caminho, File.GetAttributes(caminho) | FileAttributes.Hidden);
        }
        catch
        {
            // sem atributo escondido, sobra como arquivo comum
        }
    }

    private static List<GrupoMaterial> LerGrupos(string pasta)
    {
        var itens = new List<ItemTextura>();
        try
        {
            var opcoes = new EnumerationOptions
            {
                IgnoreInaccessible = true,
                RecurseSubdirectories = false,
                AttributesToSkip = FileAttributes.Hidden | FileAttributes.System,
            };

            foreach (var info in new DirectoryInfo(pasta).EnumerateFiles("*", opcoes))
            {
                itens.Add(new ItemTextura(info.FullName, info.Name, info.Length, info.LastWriteTime));
            }
        }
        catch (Exception ex)
        {
            Log.Error($"Nao foi possivel listar a pasta {pasta} para materiais", ex);
            return new List<GrupoMaterial>();
        }

        return MaterialMapas.Agrupar(pasta, itens, TemAlfa);
    }

    /// <summary>Só os formatos que abrem com canal alfa de verdade contam para "opacidade pelo alfa".</summary>
    public static bool TemAlfa(string caminho)
    {
        try
        {
            using var arquivo = File.OpenRead(caminho);
            Span<byte> cabecalho = stackalloc byte[64];
            var lidos = arquivo.Read(cabecalho);
            if (lidos < 8)
            {
                return false;
            }

            var ext = Path.GetExtension(caminho).ToLowerInvariant();

            if (cabecalho[0] == 0x89 && cabecalho[1] == (byte)'P' && cabecalho[2] == (byte)'N' && cabecalho[3] == (byte)'G')
            {
                // PNG: tipo de cor do IHDR (4 = cinza+alfa, 6 = RGB+alfa).
                return lidos >= 26 && cabecalho[25] is 4 or 6;
            }

            if (ext == ".tga")
            {
                return lidos >= 17 && cabecalho[16] == 32;
            }

            if (ext == ".bmp")
            {
                return lidos >= 29 && cabecalho[28] == 32;
            }

            if (ext is ".psd" or ".psb")
            {
                var canais = (cabecalho[12] << 8) | cabecalho[13];
                return canais >= 4;
            }

            return false;
        }
        catch
        {
            return false;
        }
    }
}
