using CVExplorer.Host.Features.Materials;

namespace CVExplorer.Tests;

public sealed class MaterialMapasTests
{
    private static readonly DateTime Quando = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

    private static GrupoMaterial Agrupar(params string[] nomes)
        => AgruparComAlfa(Array.Empty<string>(), nomes);

    private static GrupoMaterial AgruparComAlfa(string[] comAlfa, params string[] nomes)
    {
        var itens = nomes.Select(n => new ItemTextura(
            $@"C:\tex\{n}",
            n,
            1000,
            Quando)).ToList();

        var grupos = MaterialMapas.Agrupar(@"C:\tex", itens, caminho => comAlfa.Any(a => caminho.EndsWith(a, StringComparison.Ordinal)));
        return grupos.Single();
    }

    private static SlotResolvido Slot(GrupoMaterial grupo, string papel)
        => grupo.Slots.Single(s => s.Papel == papel);

    [Fact]
    public void SufixoSimplesViraSlotDoMaterial()
    {
        Assert.True(MaterialMapas.AnalisarNome("brick_wall_albedo", out var chave, out var prefixo, out var mapas));

        Assert.Equal("brick_wall", chave);
        Assert.Equal("brick_wall", prefixo);
        Assert.Equal(PapelMapa.Albedo, mapas.Single().Papel);
        Assert.Equal('l', mapas.Single().Canal);
    }

    [Theory]
    [InlineData("brick_diffuse", PapelMapa.Diffuse)]
    [InlineData("brick_albedo", PapelMapa.Albedo)]
    [InlineData("brick_baseColor", PapelMapa.Albedo)]
    [InlineData("brick_base_color", PapelMapa.Albedo)]
    [InlineData("brick_color", PapelMapa.Albedo)]
    [InlineData("brick_emmit", PapelMapa.Emissao)]
    [InlineData("brick_emission", PapelMapa.Emissao)]
    [InlineData("brick_emissive", PapelMapa.Emissao)]
    [InlineData("brick_gloss", PapelMapa.Gloss)]
    [InlineData("brick_roughness", PapelMapa.Roughness)]
    [InlineData("brick_metallic", PapelMapa.Metalico)]
    [InlineData("brick_normal", PapelMapa.Normal)]
    [InlineData("brick_height", PapelMapa.Altura)]
    [InlineData("brick_displacement", PapelMapa.Altura)]
    [InlineData("brick_ao", PapelMapa.Oclusao)]
    [InlineData("brick_opacity", PapelMapa.Opacidade)]
    public void ApelidosDeCadaCanal(string nome, PapelMapa papel)
    {
        Assert.True(MaterialMapas.AnalisarNome(nome, out var chave, out _, out var mapas));
        Assert.Equal("brick", chave);
        Assert.Equal(papel, mapas.Single().Papel);
    }

    [Fact]
    public void CamelCaseQuebraOToken()
    {
        Assert.True(MaterialMapas.AnalisarNome("BrickWallBaseColor", out var chave, out var prefixo, out var mapas));
        Assert.Equal("brick_wall", chave);
        Assert.Equal("BrickWall", prefixo);
        Assert.Equal(PapelMapa.Albedo, mapas.Single().Papel);
    }

    [Fact]
    public void AlbedoGanhaDeDiffuse()
    {
        var grupo = Agrupar("wood_albedo.png", "wood_diffuse.png");

        Assert.Equal("albedo", Slot(grupo, "albedo").Papel);
        Assert.EndsWith("wood_albedo.png", Slot(grupo, "albedo").Caminho);
    }

    [Fact]
    public void RoughnessGanhaDeGloss()
    {
        var grupo = Agrupar("wood_roughness.png", "wood_gloss.png");

        Assert.EndsWith("wood_roughness.png", Slot(grupo, "roughness").Caminho);
        Assert.False(Slot(grupo, "roughness").Inverter);
    }

    [Fact]
    public void GlossSozinhoEntraInvertido()
    {
        var grupo = Agrupar("wood_gloss.png");

        Assert.Equal("roughness", Slot(grupo, "roughness").Papel);
        Assert.True(Slot(grupo, "roughness").Inverter);
    }

    [Fact]
    public void ArquivoOrmTemTresCanais()
    {
        Assert.True(MaterialMapas.AnalisarNome("metal_orm", out var chave, out _, out var mapas));

        Assert.Equal("metal", chave);
        Assert.Equal(
            new[] { (PapelMapa.Oclusao, 'r'), (PapelMapa.Roughness, 'g'), (PapelMapa.Metalico, 'b') },
            mapas.Select(m => (m.Papel, m.Canal)).ToArray());
    }

    [Fact]
    public void ArquivoRmaTemOrdemPropria()
    {
        Assert.True(MaterialMapas.AnalisarNome("metal_rma", out _, out _, out var mapas));

        Assert.Equal(
            new[] { (PapelMapa.Roughness, 'r'), (PapelMapa.Metalico, 'g'), (PapelMapa.Oclusao, 'b') },
            mapas.Select(m => (m.Papel, m.Canal)).ToArray());
    }

    [Fact]
    public void VariosSufixosNoMesmoArquivoOcupamCanaisEmOrdem()
    {
        Assert.True(MaterialMapas.AnalisarNome("rock_ao_rough_metal", out var chave, out _, out var mapas));

        Assert.Equal("rock", chave);
        Assert.Equal(
            new[] { (PapelMapa.Oclusao, 'r'), (PapelMapa.Roughness, 'g'), (PapelMapa.Metalico, 'b') },
            mapas.Select(m => (m.Papel, m.Canal)).ToArray());
    }

    [Fact]
    public void AlbedoComAlphaNoProprioArquivo()
    {
        Assert.True(MaterialMapas.AnalisarNome("glass_albedo_alpha", out _, out _, out var mapas));

        Assert.Equal(
            new[] { (PapelMapa.Albedo, 'l'), (PapelMapa.Opacidade, 'a') },
            mapas.Select(m => (m.Papel, m.Canal)).ToArray());
    }

    [Fact]
    public void AlfaDoAlbedoViraOpacidade()
    {
        var grupo = AgruparComAlfa(new[] { "leaf_albedo.png" }, "leaf_albedo.png", "leaf_normal.png");

        var opacidade = Slot(grupo, "opacity");
        Assert.EndsWith("leaf_albedo.png", opacidade.Caminho);
        Assert.Equal('a', opacidade.Canal);
    }

    [Fact]
    public void MascaraDedicadaGanhaDoAlfaDoAlbedo()
    {
        var grupo = AgruparComAlfa(
            new[] { "leaf_albedo.png" },
            "leaf_albedo.png",
            "leaf_opacity.png");

        Assert.EndsWith("leaf_opacity.png", Slot(grupo, "opacity").Caminho);
        Assert.Equal('l', Slot(grupo, "opacity").Canal);
    }

    [Fact]
    public void TexturasDoMesmoPrefixoFormamUmMaterial()
    {
        var grupo = Agrupar("wall_albedo.png", "wall_roughness.png", "wall_normal.png", "wall_ao.png");

        Assert.Equal("wall", grupo.Nome);
        Assert.Equal(4, grupo.Arquivos.Count);
        Assert.Equal(4, grupo.Slots.Count);
        Assert.Equal("albedo", Slot(grupo, "albedo").Papel);
        Assert.Equal("normal", Slot(grupo, "normal").Papel);
        Assert.EndsWith("wall_albedo.png", grupo.ArquivoPrincipal);
    }

    [Fact]
    public void NomeSemSufixoConhecidoFicaDeFora()
    {
        var itens = new[]
        {
            new ItemTextura(@"C:\tex\IMG_2041.png", "IMG_2041.png", 1, Quando),
            new ItemTextura(@"C:\tex\wall_albedo.png", "wall_albedo.png", 1, Quando),
        };

        var grupos = MaterialMapas.Agrupar(@"C:\tex", itens, _ => false);

        Assert.Single(grupos);
        Assert.Equal(new[] { @"C:\tex\wall_albedo.png" }, grupos[0].Arquivos.Select(a => a.Caminho).ToArray());
    }

    [Fact]
    public void CacheDoProprioAppNaoViraTextura()
    {
        var itens = new[]
        {
            new ItemTextura(@"C:\tex\wall.cvmat.webp", "wall.cvmat.webp", 1, Quando),
            new ItemTextura(@"C:\tex\wall_albedo.png", "wall_albedo.png", 1, Quando),
        };

        var grupos = MaterialMapas.Agrupar(@"C:\tex", itens, _ => false);

        Assert.Single(grupos);
        Assert.Single(grupos[0].Arquivos);
    }

    [Theory]
    [InlineData("brick_wall_02_diff_4k", "brick_wall_02", PapelMapa.Diffuse)]
    [InlineData("brick_wall_02_nor_gl_4k", "brick_wall_02", PapelMapa.Normal)]
    [InlineData("brick_wall_02_disp_4k", "brick_wall_02", PapelMapa.Altura)]
    [InlineData("brick_wall_02_arm_4k", "brick_wall_02", PapelMapa.Oclusao)]
    public void ResolucaoEDepoisDoSufixo(string nome, string esperadoChave, PapelMapa primeiroPapel)
    {
        // Nomes de bibliotecas (PolyHaven e afins): "..._diff_4k", "..._nor_gl_4k".
        Assert.True(MaterialMapas.AnalisarNome(nome, out var chave, out _, out var mapas));
        Assert.Equal(esperadoChave, chave);
        Assert.Equal(primeiroPapel, mapas[0].Papel);
    }

    [Fact]
    public void ConjuntoCompletoDaBibliotecaViraUmMaterial()
    {
        var grupo = Agrupar(
            "brick_wall_02_diff_4k.jpg",
            "brick_wall_02_arm_4k.jpg",
            "brick_wall_02_nor_gl_4k.png",
            "brick_wall_02_disp_4k.exr");

        Assert.Equal("brick_wall_02", grupo.Nome);
        Assert.Equal(6, grupo.Slots.Count);
        Assert.Equal('l', Slot(grupo, "albedo").Canal);
        Assert.Equal('r', Slot(grupo, "ao").Canal);
        Assert.Equal('g', Slot(grupo, "roughness").Canal);
        Assert.Equal('b', Slot(grupo, "metallic").Canal);
        Assert.EndsWith("brick_wall_02_disp_4k.exr", Slot(grupo, "displacement").Caminho);
    }

    [Fact]
    public void NormalGlGanhaDoDxEODxSozinhoInverteOVerde()
    {
        var ambos = Agrupar("piso_nor_dx_4k.exr", "piso_nor_gl_4k.exr");
        Assert.EndsWith("piso_nor_gl_4k.exr", Slot(ambos, "normal").Caminho);
        Assert.False(Slot(ambos, "normal").InverterY);

        var soDx = Agrupar("piso_nor_dx_4k.exr");
        Assert.EndsWith("piso_nor_dx_4k.exr", Slot(soDx, "normal").Caminho);
        Assert.True(Slot(soDx, "normal").InverterY);
    }

    [Fact]
    public void RoughnessDedicadoGanhaDoEmpacotadoEMantemCanalUnico()
    {
        // Pasta com ARM + roughness separado: o dedicado vale e vem como canal unico ('l',
        // ou seja, o R) — nao o G do ARM.
        var grupo = Agrupar("piso_arm_4k.jpg", "piso_rough_4k.exr");

        var rough = Slot(grupo, "roughness");
        Assert.EndsWith("piso_rough_4k.exr", rough.Caminho);
        Assert.Equal('l', rough.Canal);

        // Sem o dedicado, o mesmo papel sai do G do ARM.
        var soArm = Agrupar("piso_arm_4k.jpg");
        Assert.Equal('g', Slot(soArm, "roughness").Canal);
    }

    [Fact]
    public void DiffComAoNoNomeIgnoraOAo()
    {
        // "..._diff_4k_AO.png": o AO depois da resolucao nao pode virar canal da difusa.
        Assert.True(MaterialMapas.AnalisarNome("castle_brick_diff_4k_AO", out var chave, out _, out var mapas));

        Assert.Equal("castle_brick", chave);
        Assert.Equal(new[] { (PapelMapa.Diffuse, 'l') }, mapas.Select(m => (m.Papel, m.Canal)).ToArray());
    }
}
