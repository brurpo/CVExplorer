namespace CVExplorer.Host.Features.Materials;

/// <summary>O que um mapa representa dentro do material da pasta.</summary>
public enum PapelMapa
{
    Albedo,
    Diffuse,
    Roughness,
    Gloss,
    Metalico,
    Normal,
    Altura,
    Oclusao,
    Emissao,
    Opacidade,
    Especular,
}

/// <summary>
/// Ocupa um canal (l = RGB/luminancia, r/g/b/a) e disputa o slot com prioridade.
/// InverterY marca o normal map em convenção DirectX (verde para baixo).
/// </summary>
public sealed record CanalMapa(PapelMapa Papel, char Canal, int Prioridade, bool InverterY = false);

/// <summary>Um arquivo de textura que participa de um material (pode servir vários slots).</summary>
public sealed record ArquivoTextura(
    string Caminho,
    long Tamanho,
    DateTime Modificado,
    IReadOnlyList<CanalMapa> Mapas,
    bool TemAlfa);

/// <summary>Slot resolvido: quem ganhou, de qual arquivo e em qual canal.</summary>
public sealed record SlotResolvido(string Papel, string Caminho, char Canal, bool Inverter, bool InverterY = false);

public sealed class GrupoMaterial
{
    public string Chave { get; init; } = string.Empty;

    public string Nome { get; set; } = string.Empty;

    public string Pasta { get; init; } = string.Empty;

    public List<ArquivoTextura> Arquivos { get; } = new();

    public string ArquivoPrincipal { get; set; } = string.Empty;

    public List<SlotResolvido> Slots { get; } = new();
}

/// <summary>Arquivo candidato a formar material (nome, tamanho e data bastam ao agrupamento).</summary>
public sealed record ItemTextura(string Caminho, string Nome, long Tamanho, DateTime Modificado);

/// <summary>
/// Traduz nomes de textura em slots de material. O sufixo manda: "brick_albedo.png" e o
/// albedo do material "brick", "brick_roughness.png" e a rugosidade do mesmo material.
/// Convive com os apelidos de cada estúdio (albedo/diffuse/basecolor, roughness/gloss,
/// emission/emmit...) e com arquivos que guardam vários mapas em canais diferentes
/// (ORM/RMA, ou "_ao_rough_metal").
/// </summary>
public static class MaterialMapas
{
    public static readonly HashSet<string> Extensoes = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".tga", ".exr", ".hdr", ".webp", ".bmp", ".tx", ".dds",
    };

    private readonly record struct Frase(string[] Tokens, PapelMapa Papel, int Prioridade);

    // A prioridade decide quem fica com o slot quando dois nomes resolvem para o mesmo
    // papel. Albedo/roughness ficam bem acima de diffuse/gloss para que "albedo vence
    // diffuse" e "roughness vence glossy" valham sempre, mesmo com sufixo abreviado.
    private static readonly Frase[] Frases =
    {
        // albedo / diffuse
        new(new[] { "albedo" }, PapelMapa.Albedo, 100),
        new(new[] { "alb" }, PapelMapa.Albedo, 95),
        new(new[] { "basecolor" }, PapelMapa.Albedo, 100),
        new(new[] { "base", "color" }, PapelMapa.Albedo, 100),
        new(new[] { "basecolour" }, PapelMapa.Albedo, 100),
        new(new[] { "base", "colour" }, PapelMapa.Albedo, 100),
        new(new[] { "basecol" }, PapelMapa.Albedo, 90),
        new(new[] { "bc" }, PapelMapa.Albedo, 80),
        new(new[] { "color" }, PapelMapa.Albedo, 55),
        new(new[] { "colour" }, PapelMapa.Albedo, 55),
        new(new[] { "col" }, PapelMapa.Albedo, 50),
        new(new[] { "diffuse" }, PapelMapa.Diffuse, 100),
        new(new[] { "diff" }, PapelMapa.Diffuse, 95),
        new(new[] { "d" }, PapelMapa.Diffuse, 40),

        // roughness / gloss
        new(new[] { "roughness" }, PapelMapa.Roughness, 100),
        new(new[] { "rough" }, PapelMapa.Roughness, 95),
        new(new[] { "rgh" }, PapelMapa.Roughness, 90),
        new(new[] { "r" }, PapelMapa.Roughness, 40),
        new(new[] { "glossiness" }, PapelMapa.Gloss, 100),
        new(new[] { "glossy" }, PapelMapa.Gloss, 95),
        new(new[] { "gloss" }, PapelMapa.Gloss, 95),
        new(new[] { "gls" }, PapelMapa.Gloss, 85),

        // metallic
        new(new[] { "metallic" }, PapelMapa.Metalico, 100),
        new(new[] { "metalness" }, PapelMapa.Metalico, 100),
        new(new[] { "metalico" }, PapelMapa.Metalico, 100),
        new(new[] { "metal" }, PapelMapa.Metalico, 90),
        new(new[] { "mtl" }, PapelMapa.Metalico, 85),
        new(new[] { "m" }, PapelMapa.Metalico, 40),

        // normal
        new(new[] { "normal" }, PapelMapa.Normal, 100),
        new(new[] { "norm" }, PapelMapa.Normal, 95),
        new(new[] { "nrm" }, PapelMapa.Normal, 95),
        new(new[] { "nor" }, PapelMapa.Normal, 85),
        new(new[] { "n" }, PapelMapa.Normal, 40),

        // altura / deslocamento
        new(new[] { "displacement" }, PapelMapa.Altura, 100),
        new(new[] { "disp" }, PapelMapa.Altura, 95),
        new(new[] { "height" }, PapelMapa.Altura, 90),
        new(new[] { "hgt" }, PapelMapa.Altura, 85),
        new(new[] { "bump" }, PapelMapa.Altura, 60),
        new(new[] { "depth" }, PapelMapa.Altura, 55),
        new(new[] { "h" }, PapelMapa.Altura, 40),

        // oclusao
        new(new[] { "ambientocclusion" }, PapelMapa.Oclusao, 100),
        new(new[] { "ambient", "occlusion" }, PapelMapa.Oclusao, 100),
        new(new[] { "occlusion" }, PapelMapa.Oclusao, 90),
        new(new[] { "ao" }, PapelMapa.Oclusao, 100),
        new(new[] { "occ" }, PapelMapa.Oclusao, 85),

        // emissao (inclui os erros de digitacao que aparecem por ai)
        new(new[] { "emission" }, PapelMapa.Emissao, 100),
        new(new[] { "emissions" }, PapelMapa.Emissao, 100),
        new(new[] { "emissive" }, PapelMapa.Emissao, 95),
        new(new[] { "emissive", "color" }, PapelMapa.Emissao, 100),
        new(new[] { "emissive", "map" }, PapelMapa.Emissao, 90),
        new(new[] { "emissao" }, PapelMapa.Emissao, 100),
        new(new[] { "emmit" }, PapelMapa.Emissao, 85),
        new(new[] { "emit" }, PapelMapa.Emissao, 85),
        new(new[] { "e" }, PapelMapa.Emissao, 35),

        // opacidade
        new(new[] { "opacity" }, PapelMapa.Opacidade, 100),
        new(new[] { "opacidade" }, PapelMapa.Opacidade, 100),
        new(new[] { "transparency" }, PapelMapa.Opacidade, 95),
        new(new[] { "translucency" }, PapelMapa.Opacidade, 90),
        new(new[] { "alpha" }, PapelMapa.Opacidade, 85),
        new(new[] { "mask" }, PapelMapa.Opacidade, 60),
        new(new[] { "trans" }, PapelMapa.Opacidade, 55),

        // especular (fica no grupo do material, mesmo sem slot direto no PBR)
        new(new[] { "specular" }, PapelMapa.Especular, 100),
        new(new[] { "spec" }, PapelMapa.Especular, 90),
        new(new[] { "s" }, PapelMapa.Especular, 30),
    };

    private static readonly (string Token, PapelMapa[] Papeis)[] Empacotados =
    {
        ("orm", new[] { PapelMapa.Oclusao, PapelMapa.Roughness, PapelMapa.Metalico }),
        ("arm", new[] { PapelMapa.Oclusao, PapelMapa.Roughness, PapelMapa.Metalico }),
        ("ormp", new[] { PapelMapa.Oclusao, PapelMapa.Roughness, PapelMapa.Metalico }),
        ("rma", new[] { PapelMapa.Roughness, PapelMapa.Metalico, PapelMapa.Oclusao }),
        ("mra", new[] { PapelMapa.Metalico, PapelMapa.Roughness, PapelMapa.Oclusao }),
    };

    /// <summary>
    /// Lê o nome do arquivo (sem extensão) e devolve a chave do material, o prefixo
    /// original (para exibição) e os canais que aquele arquivo carrega. False quando o
    /// nome não termina em nenhum papel conhecido.
    /// </summary>
    public static bool AnalisarNome(string semExtensao, out string chave, out string prefixo, out List<CanalMapa> mapas)
    {
        chave = string.Empty;
        prefixo = string.Empty;
        mapas = new List<CanalMapa>();

        var tokens = Tokenizar(semExtensao);
        if (tokens.Count == 0)
        {
            return false;
        }

        var fim = tokens.Count;

        // Resolucao ("4k") e convencao de normal ("gl"/"dx") vao depois do sufixo e nao
        // fazem parte do nome do material nem do papel do arquivo.
        while (fim > 0 && (EhResolucao(tokens[fim - 1].Texto) || EhModificador(tokens[fim - 1].Texto)))
        {
            fim--;
        }

        // Convencao do normal map ("nor_gl" x "nor_dx"): o three desenha em OpenGL (Y+),
        // entao o DX precisa do verde invertido — e, quando a pasta traz as duas, a GL ganha.
        var normalDx = false;
        var normalGl = false;
        for (var i = fim; i < tokens.Count; i++)
        {
            var modificador = tokens[i].Texto.ToLowerInvariant();
            if (modificador is "dx" or "directx")
            {
                normalDx = true;
            }
            else if (modificador is "gl" or "opengl")
            {
                normalGl = true;
            }
        }

        var empacotado = -1;
        if (fim > 0)
        {
            for (var i = 0; i < Empacotados.Length; i++)
            {
                if (tokens[fim - 1].Texto.Equals(Empacotados[i].Token, StringComparison.OrdinalIgnoreCase))
                {
                    empacotado = i;
                    break;
                }
            }
        }

        if (empacotado >= 0)
        {
            var papeis = Empacotados[empacotado].Papeis;
            for (var i = 0; i < papeis.Length; i++)
            {
                mapas.Add(new CanalMapa(papeis[i], "rgb"[i], 90));
            }

            fim--;
        }
        else
        {
            var achados = new List<CanalMapa>();
            while (fim > 0)
            {
                var texto = tokens[fim - 1].Texto;
                if (EhResolucao(texto) || EhModificador(texto))
                {
                    // Resolucao no fim ("..._4k"), convencao de normal ("nor_gl") ou lixo
                    // entre dois papeis ("_diff_4k_AO"): descarta so quando ainda ha um
                    // papel a esquerda — "brick_wall_02_diff_4k" mantém o "02" no nome.
                    var temPapelAntes = fim >= 2 && MelhorFrase(tokens, fim - 1) is not null;
                    if (achados.Count == 0 || temPapelAntes)
                    {
                        fim--;
                        continue;
                    }
                }

                var melhor = MelhorFrase(tokens, fim);
                if (melhor is null)
                {
                    break;
                }

                achados.Insert(0, melhor.Value.Mapa);
                fim -= melhor.Value.Tokens;
            }

            if (achados.Count == 0)
            {
                return false;
            }

            AtribuirCanais(achados, mapas);
        }

        if (normalDx || normalGl)
        {
            for (var i = 0; i < mapas.Count; i++)
            {
                if (mapas[i].Papel != PapelMapa.Normal)
                {
                    continue;
                }

                if (normalGl)
                {
                    mapas[i] = mapas[i] with { Prioridade = mapas[i].Prioridade + 1 };
                }
                else
                {
                    mapas[i] = mapas[i] with { InverterY = true };
                }
            }
        }

        chave = fim > 0
            ? string.Join("_", tokens.Take(fim).Select(t => t.Texto.ToLowerInvariant()))
            : string.Empty;

        if (fim > 0)
        {
            var inicioSufixo = tokens[fim].Inicio;
            prefixo = semExtensao[..inicioSufixo].TrimEnd('_', '-', '.', ' ', '\\', '/');
        }

        return true;
    }

    private readonly record struct Token(string Texto, int Inicio);

    private readonly record struct Achado(CanalMapa Mapa, int Tokens);

    private static Achado? MelhorFrase(List<Token> tokens, int fim)
    {
        Achado? melhor = null;
        foreach (var frase in Frases)
        {
            var n = frase.Tokens.Length;
            if (n > fim)
            {
                continue;
            }

            var casa = true;
            for (var i = 0; i < n; i++)
            {
                if (!tokens[fim - n + i].Texto.Equals(frase.Tokens[i], StringComparison.OrdinalIgnoreCase))
                {
                    casa = false;
                    break;
                }
            }

            if (!casa)
            {
                continue;
            }

            // Frase mais longa ganha ("base color" antes de "color"), depois prioridade.
            if (melhor is null
                || n > melhor.Value.Tokens
                || (n == melhor.Value.Tokens && frase.Prioridade > melhor.Value.Mapa.Prioridade))
            {
                melhor = new Achado(new CanalMapa(frase.Papel, 'l', frase.Prioridade), n);
            }
        }

        return melhor;
    }

    private static void AtribuirCanais(List<CanalMapa> achados, List<CanalMapa> mapas)
    {
        if (achados.Count == 1)
        {
            mapas.Add(achados[0] with { Canal = 'l' });
            return;
        }

        // Albedo/diffuse com alpha: RGB continua sendo a cor e o canal A vira opacidade.
        // Outros papeis que apareçam no mesmo nome (ex.: "diff_4k_AO") sao ignorados:
        // misturar AO no canal R da difusa estragaria a cor sem ganho nenhum.
        if (achados[0].Papel is PapelMapa.Albedo or PapelMapa.Diffuse)
        {
            mapas.Add(achados[0] with { Canal = 'l' });
            for (var i = 1; i < achados.Count; i++)
            {
                if (achados[i].Papel == PapelMapa.Opacidade)
                {
                    mapas.Add(achados[i] with { Canal = 'a' });
                }
            }

            return;
        }

        for (var i = 0; i < achados.Count; i++)
        {
            mapas.Add(achados[i] with { Canal = "rgba"[Math.Min(i, 3)] });
        }
    }

    private static bool EhResolucao(string token)
    {
        // 4k, 2K, 4096, 2048x2048, 4kx2k...
        var minusculo = token.ToLowerInvariant();
        var partes = minusculo.Split('x');
        if (partes.Length > 2)
        {
            return false;
        }

        foreach (var parte in partes)
        {
            if (parte.Length == 0)
            {
                return false;
            }

            var digitos = parte[^1] == 'k' ? parte[..^1] : parte;
            if (digitos.Length == 0 || !digitos.All(char.IsDigit))
            {
                return false;
            }
        }

        return true;
    }

    private static bool EhModificador(string token)
    {
        var minusculo = token.ToLowerInvariant();
        return minusculo is "gl" or "dx" or "opengl" or "directx";
    }

    /// <summary>Tokens em ordem, já sem separadores, guardando onde cada um começa no nome.</summary>
    private static List<Token> Tokenizar(string nome)
    {
        var tokens = new List<Token>();
        var atual = new System.Text.StringBuilder();
        var inicio = 0;

        void Soltar()
        {
            if (atual.Length > 0)
            {
                tokens.Add(new Token(atual.ToString(), inicio));
                atual.Clear();
            }
        }

        for (var i = 0; i < nome.Length; i++)
        {
            var c = nome[i];
            if (!char.IsLetterOrDigit(c))
            {
                Soltar();
                continue;
            }

            // BrickWall: quebra antes da maiúscula que começa palavra.
            if (char.IsUpper(c) && atual.Length > 0 && char.IsLower(atual[^1]))
            {
                Soltar();
            }

            if (atual.Length == 0)
            {
                inicio = i;
            }

            atual.Append(c);
        }

        Soltar();
        return tokens;
    }

    /// <summary>
    /// Agrupa as texturas da pasta por chave de material e resolve os slots com as
    /// prioridades (albedo>diffuse, roughness>gloss, alpha de albedo como opacidade).
    /// </summary>
    public static List<GrupoMaterial> Agrupar(
        string pasta,
        IEnumerable<ItemTextura> itens,
        Func<string, bool> temAlfa)
    {
        var grupos = new Dictionary<string, GrupoMaterial>(StringComparer.OrdinalIgnoreCase);

        foreach (var item in itens)
        {
            var ext = Path.GetExtension(item.Nome);
            if (!Extensoes.Contains(ext))
            {
                continue;
            }

            if (item.Nome.Contains(".cvmaterial.", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var semExt = Path.GetFileNameWithoutExtension(item.Nome);
            if (!AnalisarNome(semExt, out var chave, out var prefixo, out var mapas))
            {
                continue;
            }

            if (chave.Length == 0)
            {
                // "albedo.png" sozinho: o material e a propria pasta.
                chave = "_pasta";
            }

            if (!grupos.TryGetValue(chave, out var grupo))
            {
                grupo = new GrupoMaterial
                {
                    Chave = chave,
                    Pasta = pasta,
                    Nome = prefixo.Length > 0 ? prefixo : new DirectoryInfo(pasta).Name,
                };
                grupos[chave] = grupo;
            }

            var temAlfaArquivo = mapas.Any(m => m.Papel is PapelMapa.Albedo or PapelMapa.Diffuse)
                && temAlfa(item.Caminho);
            grupo.Arquivos.Add(new ArquivoTextura(item.Caminho, item.Tamanho, item.Modificado, mapas, temAlfaArquivo));
        }

        foreach (var grupo in grupos.Values)
        {
            Resolver(grupo);
        }

        return grupos.Values
            .OrderBy(g => g.Nome, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    private static void Resolver(GrupoMaterial grupo)
    {
        var candidatos = new Dictionary<string, (SlotResolvido Slot, int Prioridade)>(StringComparer.Ordinal);

        void Candidatar(string slot, string caminho, char canal, bool inverter, int prioridade, bool inverterY = false)
        {
            if (!candidatos.TryGetValue(slot, out var atual)
                || prioridade > atual.Prioridade
                || (prioridade == atual.Prioridade && string.CompareOrdinal(caminho, atual.Slot.Caminho) < 0))
            {
                candidatos[slot] = (new SlotResolvido(slot, caminho, canal, inverter, inverterY), prioridade);
            }
        }

        foreach (var arquivo in grupo.Arquivos)
        {
            foreach (var mapa in arquivo.Mapas)
            {
                var (slot, inverter, prioridade) = mapa.Papel switch
                {
                    PapelMapa.Albedo => ("albedo", false, mapa.Prioridade),
                    PapelMapa.Diffuse => ("albedo", false, 20 + (mapa.Prioridade / 10)),
                    PapelMapa.Roughness => ("roughness", false, mapa.Prioridade),
                    PapelMapa.Gloss => ("roughness", true, 20 + (mapa.Prioridade / 10)),
                    PapelMapa.Metalico => ("metallic", false, mapa.Prioridade),
                    PapelMapa.Normal => ("normal", false, mapa.Prioridade),
                    PapelMapa.Altura => ("displacement", false, mapa.Prioridade),
                    PapelMapa.Oclusao => ("ao", false, mapa.Prioridade),
                    PapelMapa.Emissao => ("emissive", false, mapa.Prioridade),
                    PapelMapa.Opacidade => ("opacity", false, mapa.Prioridade),
                    PapelMapa.Especular => ("specular", false, mapa.Prioridade),
                    _ => (string.Empty, false, 0),
                };

                if (slot.Length > 0)
                {
                    Candidatar(slot, arquivo.Caminho, mapa.Canal, inverter, prioridade, mapa.InverterY);
                }
            }

            // Alfa do albedo/diffuse vale como opacidade, abaixo de uma mascara dedicada.
            if (arquivo.TemAlfa)
            {
                var cor = arquivo.Mapas.FirstOrDefault(m => m.Papel is PapelMapa.Albedo or PapelMapa.Diffuse);
                if (cor is not null)
                {
                    Candidatar("opacity", arquivo.Caminho, 'a', false, cor.Papel == PapelMapa.Albedo ? 15 : 10);
                }
            }
        }

        foreach (var par in candidatos.OrderBy(c => c.Key, StringComparer.Ordinal))
        {
            grupo.Slots.Add(par.Value.Slot);
        }

        grupo.ArquivoPrincipal = candidatos.TryGetValue("albedo", out var albedo)
            ? albedo.Slot.Caminho
            : grupo.Arquivos.OrderByDescending(a => a.Mapas.Max(m => m.Prioridade)).First().Caminho;
    }
}
