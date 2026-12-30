using System.Text.Json;
using CVExplorer.Host;
using CVExplorer.Host.Features.FileSystem;
using CVExplorer.Host.Features.Materials;
using CVExplorer.Host.Features.Media;
using ImageMagick;

namespace CVExplorer.Tests;

/// <summary>
/// O serviço de materiais: agrupa a pasta, guarda a miniatura do shaderball ao lado das
/// texturas (oculta) e invalida esse cache quando qualquer textura, o HDRI ou a
/// exposição mudam.
/// </summary>
public sealed class MaterialServiceTests
{
    private static MaterialService CriarServico(AppSettings settings)
    {
        AppPaths.EnsureCreated();
        var ffmpeg = new FfmpegLocator(settings);
        return new MaterialService(
            settings,
            new PlayerServer(new PreviewStreamService(ffmpeg)),
            new HdriSource(ffmpeg),
            ffmpeg);
    }

    private static string PastaTemp()
    {
        var pasta = Path.Combine(Path.GetTempPath(), "cvx-mat-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(pasta);
        return pasta;
    }

    private static void Textura(string pasta, string nome)
    {
        using var imagem = new MagickImage(new MagickColor(120, 40, 20), 16, 16);
        File.WriteAllBytes(Path.Combine(pasta, nome), imagem.ToByteArray(MagickFormat.Png));
    }

    private static void Dds(string pasta, string nome)
    {
        using var imagem = new MagickImage(new MagickColor(120, 40, 20), 16, 16);
        File.WriteAllBytes(Path.Combine(pasta, nome), imagem.ToByteArray(MagickFormat.Dds));
    }

    private static JsonElement Json(object valor) =>
        JsonDocument.Parse(JsonSerializer.Serialize(valor)).RootElement;

    private static readonly byte[] WebpMinimo = [0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];

    [Fact]
    public async Task PastaViraMaterialComUrlsDoNavegador()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");
        Textura(pasta, "parede_roughness.png");

        var servico = CriarServico(new AppSettings());
        var resposta = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));

        var grupos = resposta.GetProperty("grupos");
        Assert.Equal(1, grupos.GetArrayLength());

        var grupo = grupos[0];
        Assert.Equal("parede", grupo.GetProperty("nome").GetString());
        Assert.Null(grupo.GetProperty("cacheUrl").GetString());

        var slots = grupo.GetProperty("slots");
        Assert.Equal(2, slots.GetArrayLength());
        foreach (var slot in slots.EnumerateArray())
        {
            Assert.StartsWith("http://127.0.0.1:", slot.GetProperty("url").GetString());
        }

        // HDRI padrão é o studio.exr embutido, exposição 0 EV.
        Assert.Equal("studio.exr", resposta.GetProperty("hdri").GetProperty("nome").GetString());
        Assert.Equal(0d, resposta.GetProperty("exposicao").GetDouble());
    }

    [Fact]
    public async Task MapaQueONavegadorNaoLeSoConverteSobDemanda()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");

        using var tif = new MagickImage(new MagickColor(90, 90, 90), 16, 16);
        File.WriteAllBytes(Path.Combine(pasta, "parede_roughness.tif"), tif.ToByteArray(MagickFormat.Tiff));

        var servico = CriarServico(new AppSettings());
        var resposta = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));

        var slots = resposta.GetProperty("grupos")[0].GetProperty("slots");
        var tifSlot = slots.EnumerateArray().Single((s) => s.GetProperty("papel").GetString() == "roughness");

        // A listagem não paga a conversão: o TIF chega sem URL.
        Assert.Equal(JsonValueKind.Null, tifSlot.GetProperty("url").ValueKind);

        var convertido = Json(await servico.TexturaAsync(tifSlot.GetProperty("arquivo").GetString()!, CancellationToken.None));
        Assert.True(convertido.GetProperty("ok").GetBoolean());
        Assert.StartsWith("https://", convertido.GetProperty("url").GetString());
    }

    [Fact]
    public async Task DetectarNaoConverteMapaPesado()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");

        using var tif = new MagickImage(new MagickColor(90, 90, 90), 16, 16);
        var caminhoTif = Path.Combine(pasta, "parede_normal.tif");
        File.WriteAllBytes(caminhoTif, tif.ToByteArray(MagickFormat.Tiff));

        var servico = CriarServico(new AppSettings());
        var resposta = Json(await servico.DetectarAsync(caminhoTif, CancellationToken.None));

        var material = resposta.GetProperty("material");
        Assert.Equal("parede", material.GetProperty("nome").GetString());

        var normal = material.GetProperty("slots").EnumerateArray()
            .Single((s) => s.GetProperty("papel").GetString() == "normal");
        Assert.Equal(JsonValueKind.Null, normal.GetProperty("url").ValueKind);

        // Imagem que não é textura de material: nem chega a listar a pasta.
        Textura(pasta, "IMG_0001.png");
        var foto = Path.Combine(pasta, "IMG_0001.png");
        var nenhum = Json(await servico.DetectarAsync(foto, CancellationToken.None));
        Assert.Equal(JsonValueKind.Null, nenhum.GetProperty("material").ValueKind);
    }

    [Fact]
    public async Task MiniaturaFicaNaPastaEscondidaEReinvalidaQuandoMuda()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");

        var servico = CriarServico(new AppSettings());
        var primeiro = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));
        var chave = primeiro.GetProperty("grupos")[0].GetProperty("chave").GetString()!;
        var id = primeiro.GetProperty("grupos")[0].GetProperty("id").GetString()!;
        Assert.Null(primeiro.GetProperty("grupos")[0].GetProperty("cacheUrl").GetString());

        var salvo = Json(await servico.SalvarAsync(pasta, id, chave, WebpMinimo, CancellationToken.None));
        Assert.True(salvo.GetProperty("ok").GetBoolean());

        var webp = Path.Combine(pasta, "parede.cvmat.webp");
        var json = Path.Combine(pasta, "parede.cvmat.json");
        Assert.True(File.Exists(webp));
        Assert.True(File.Exists(json));
        Assert.True(File.GetAttributes(webp).HasFlag(FileAttributes.Hidden));

        // Cache válido na próxima leitura.
        var segundo = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));
        Assert.Equal(chave, segundo.GetProperty("grupos")[0].GetProperty("chave").GetString());
        Assert.NotNull(segundo.GetProperty("grupos")[0].GetProperty("cacheUrl").GetString());

        // Uma textura mudou: chave nova e cache velho ignorado.
        File.SetLastWriteTimeUtc(Path.Combine(pasta, "parede_albedo.png"), DateTime.UtcNow.AddSeconds(5));
        var terceiro = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));
        var novaChave = terceiro.GetProperty("grupos")[0].GetProperty("chave").GetString();
        Assert.NotEqual(chave, novaChave);
        Assert.Null(terceiro.GetProperty("grupos")[0].GetProperty("cacheUrl").GetString());

        // Gravar com a chave antiga não pode sobrescrever o cache.
        var atrasado = Json(await servico.SalvarAsync(pasta, id, chave, WebpMinimo, CancellationToken.None));
        Assert.False(atrasado.GetProperty("ok").GetBoolean());
        Assert.True(atrasado.GetProperty("desatualizado").GetBoolean());
    }

    [Fact]
    public async Task ListagemIgnoraOCacheDoMaterialMesmoComOcultos()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");
        File.WriteAllText(Path.Combine(pasta, "parede.cvmat.json"), "{}");
        File.WriteAllBytes(Path.Combine(pasta, "parede.cvmat.webp"), WebpMinimo);

        var itens = await DirectoryLister.ListAsync(
            pasta, showHidden: true, _ => Task.CompletedTask, CancellationToken.None);

        Assert.Equal(["parede_albedo.png"], itens.Select((i) => i.Nome).ToArray());
    }

    [Fact]
    public async Task ExposicaoMudaAChave()
    {
        var pasta = PastaTemp();
        Textura(pasta, "parede_albedo.png");

        var settings = new AppSettings();
        var servico = CriarServico(settings);

        var antes = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None))
            .GetProperty("grupos")[0].GetProperty("chave").GetString();

        settings.MatExposicao = 1.5;
        var depois = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None))
            .GetProperty("grupos")[0].GetProperty("chave").GetString();

        Assert.NotEqual(antes, depois);
    }

    [Fact]
    public async Task MapaDdsEntraNoMaterialEConverteParaWebp()
    {
        var pasta = PastaTemp();
        Dds(pasta, "parede_albedo.dds");

        var servico = CriarServico(new AppSettings());
        var resposta = Json(await servico.PrepararPastaAsync(pasta, CancellationToken.None));

        var grupo = resposta.GetProperty("grupos")[0];
        Assert.Equal("parede", grupo.GetProperty("nome").GetString());

        // O navegador não abre DDS: o slot chega sem URL e o host converte sob demanda.
        var slot = grupo.GetProperty("slots")[0];
        Assert.Equal("albedo", slot.GetProperty("papel").GetString());
        Assert.Equal(JsonValueKind.Null, slot.GetProperty("url").ValueKind);

        var convertido = Json(await servico.TexturaAsync(slot.GetProperty("arquivo").GetString()!, CancellationToken.None));
        Assert.True(convertido.GetProperty("ok").GetBoolean());
        Assert.StartsWith("https://", convertido.GetProperty("url").GetString());
    }
}
