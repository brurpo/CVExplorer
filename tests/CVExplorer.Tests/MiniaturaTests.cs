using CVExplorer.Host;
using CVExplorer.Host.Features.Media;
using CVExplorer.Host.Features.Thumbnails;
using ImageMagick;
using ImageMagick.Drawing;

namespace CVExplorer.Tests;

public sealed class MiniaturaTests
{
    private static string ArquivoTemp(string extensao, byte[] conteudo)
    {
        var caminho = Path.Combine(Path.GetTempPath(), $"cvx-{Guid.NewGuid():N}{extensao}");
        File.WriteAllBytes(caminho, conteudo);
        return caminho;
    }

    [Theory]
    [InlineData("a.obj")]
    [InlineData("a.fbx")]
    [InlineData("a.glb")]
    [InlineData("a.GLTF")]
    [InlineData("a.stl")]
    [InlineData("a.usdz")]
    public void ModelosSaoRenderizadosPeloApp(string nome)
    {
        Assert.True(ThumbnailService.EhModelo3D(nome));
    }

    [Theory]
    [InlineData("a.psd")]
    [InlineData("a.exr")]
    [InlineData("a.blend")]
    [InlineData("a.mxf")]
    public void OutrosFormatosNaoPassamPeloRenderizador3d(string nome)
    {
        Assert.False(ThumbnailService.EhModelo3D(nome));
    }

    [Theory]
    [InlineData("a.ktx2")]
    [InlineData("a.PKM")]
    public void TexturasComprimidasSaoDesenhadasPeloApp(string nome)
    {
        // KTX2 (Basis/BC) e .pkm (ETC) não têm decoder no host: a interface desenha.
        Assert.True(ThumbnailService.EhTexturaComprimida(nome));
        Assert.False(ThumbnailService.EhModelo3D(nome));
    }

    [Theory]
    [InlineData("a.png")]
    [InlineData("a.dds")]
    [InlineData("a.tx")]
    public void OutrasTexturasNaoPassamPeloDecoderDoApp(string nome)
    {
        Assert.False(ThumbnailService.EhTexturaComprimida(nome));
    }

    [Theory]
    [InlineData("a.ktx2")]
    [InlineData("a.pkm")]
    public async Task PedidoDeTexturaComprimidaVoltaParaADesenharNaInterface(string nome)
    {
        AppPaths.EnsureCreated();
        var settings = new AppSettings();
        var servico = new ThumbnailService(settings, new FfmpegLocator(settings));
        var caminho = ArquivoTemp(nome, [0x50, 0x4B, 0x4D, 0x20]);

        try
        {
            var resultado = await servico.RequestAsync(
                caminho, 4, File.GetLastWriteTime(caminho), 256, CancellationToken.None);

            Assert.False(resultado.Pronta);
            Assert.Equal("textura", resultado.Renderizar);
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public void AiComCabecalhoPdfVaiParaOPdfJs()
    {
        var caminho = ArquivoTemp(".ai", "%PDF-1.6\n..."u8.ToArray());
        try
        {
            Assert.True(ThumbnailService.EhDocumentoPdf(caminho));
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public void AiSemCabecalhoPdfNaoEhTratadoComoPdf()
    {
        // .ai salvo sem "Create PDF Compatible File": PostScript puro.
        var caminho = ArquivoTemp(".ai", "%!PS-Adobe-3.0\n..."u8.ToArray());
        try
        {
            Assert.False(ThumbnailService.EhDocumentoPdf(caminho));
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public void PdfTambemUsaOPdfJs()
    {
        var caminho = ArquivoTemp(".pdf", "%PDF-1.7\n..."u8.ToArray());
        try
        {
            Assert.True(ThumbnailService.EhDocumentoPdf(caminho));
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public async Task TexturaTxEhAbertaPeloCabecalho()
    {
        // O maketx grava .tx como TIFF (ou EXR) tiled: a extensao nao tem coder
        // proprio no Magick, entao o formato tem que sair do cabecalho do arquivo.
        var caminho = ArquivoTemp(".tx", Array.Empty<byte>());
        try
        {
            using (var original = new MagickImage(MagickColors.Orange, 32u, 16u))
            {
                original.Write(caminho, MagickFormat.Tiff);
            }

            using var lida = await HdrImage.AbrirAsync(caminho, ffmpeg: null, 32, CancellationToken.None);

            Assert.NotNull(lida);
            Assert.Equal(32u, lida!.Width);
            Assert.Equal(16u, lida.Height);
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public async Task HdrEhReveladoAntesDeVirarImagem()
    {
        // HDR e luz linear: sem tone map a miniatura sai praticamente preta.
        var caminho = ArquivoTemp(".hdr", Array.Empty<byte>());
        try
        {
            using (var original = new MagickImage(MagickColors.Black, 64u, 32u))
            {
                new Drawables().FillColor(new MagickColor("#c8c8c8")).Rectangle(0, 0, 31, 31).Draw(original);
                original.Write(caminho, MagickFormat.Hdr);
            }

            double Media(byte[] bytes)
            {
                using var imagem = new MagickImage(bytes);
                return imagem.Statistics().Composite().Mean;
            }

            var cru = Media(File.ReadAllBytes(caminho));

            using var lida = await HdrImage.AbrirAsync(caminho, ffmpeg: null, 64, CancellationToken.None);
            Assert.NotNull(lida);

            using var png = new MemoryStream();
            lida!.Format = MagickFormat.Png;
            lida.Write(png);

            Assert.True(Media(png.ToArray()) > cru * 1.2, "o tone map precisa clarear a cena linear");
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public async Task DdsGeraPreviaNoInspetor()
    {
        // O Chromium não abre DDS; a prévia grande passa pelo Magick como as outras texturas.
        var caminho = ArquivoTemp(".dds", Array.Empty<byte>());
        try
        {
            using (var original = new MagickImage(new MagickColor(200, 60, 30), 64u, 32u))
            {
                original.Write(caminho, MagickFormat.Dds);
            }

            var (mime, dados) = await PreviewRenderer.RenderAsync(caminho, 512, ffmpeg: null);

            Assert.Equal("image/jpeg", mime);
            Assert.False(string.IsNullOrEmpty(dados));
        }
        finally
        {
            File.Delete(caminho);
        }
    }

    [Fact]
    public void ChaveDoCacheMudaComTamanhoDataETamanhoPedido()
    {
        var data = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

        var base1 = ThumbnailService.Chave(@"C:\a\b.obj", 10, data, 256);
        var outroTamanhoArquivo = ThumbnailService.Chave(@"C:\a\b.obj", 11, data, 256);
        var outraData = ThumbnailService.Chave(@"C:\a\b.obj", 10, data.AddDays(1), 256);
        var outroPedido = ThumbnailService.Chave(@"C:\a\b.obj", 10, data, 512);

        Assert.Equal(20, base1.Length);
        Assert.NotEqual(base1, outroTamanhoArquivo);
        Assert.NotEqual(base1, outraData);
        Assert.NotEqual(base1, outroPedido);
        Assert.Equal(base1, ThumbnailService.Chave(@"c:\A\B.obj", 10, data, 256));
    }
}
