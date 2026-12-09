using System.Text.Json;

namespace CVExplorer.Host.Features.Projects;

/// <summary>
/// No da arvore de pastas padrao. O token <see cref="QuadroToken"/> marca os nos
/// que se repetem por quadro (ex.: EDITORIA/{QUADRO}/ELEMENTOS).
/// </summary>
public sealed class TemplateNode
{
    public string Nome { get; set; } = string.Empty;

    public List<TemplateNode> Filhos { get; set; } = new();
}

public static class TemplateCatalog
{
    public const string QuadroToken = "{QUADRO}";

    /// <summary>
    /// Estrutura de referencia dos projetos (PACOTE_GRAFICO, CHAMADAS, ABERTURA, EDITORIA...).
    /// Fica em %LOCALAPPDATA%\CVExplorer\modelo-projeto.json e pode ser editada pelo usuario.
    /// </summary>
    public static List<TemplateNode> Default() => new()
    {
        new TemplateNode
        {
            Nome = "PACOTE_GRAFICO",
            Filhos = PacotePadrao(comMaya: true, comReferencias: false),
        },
        new TemplateNode
        {
            Nome = "CHAMADAS",
            Filhos = PacotePadrao(comMaya: false, comReferencias: false),
        },
        new TemplateNode
        {
            Nome = "ABERTURA",
            Filhos = PacotePadrao(comMaya: true, comReferencias: false),
        },
        new TemplateNode
        {
            Nome = "EDITORIA",
            Filhos = new List<TemplateNode>
            {
                new()
                {
                    Nome = QuadroToken,
                    Filhos = new List<TemplateNode>
                    {
                        new()
                        {
                            Nome = "ELEMENTOS",
                            Filhos = new List<TemplateNode>
                            {
                                new() { Nome = "AUDIO" },
                                new() { Nome = "MOV" },
                                new() { Nome = "SEQUENCIAS" },
                                new() { Nome = "IMAGENS" },
                                new() { Nome = "FONTS" },
                            },
                        },
                        new()
                        {
                            Nome = "PROJETOS",
                            Filhos = new List<TemplateNode>
                            {
                                new() { Nome = "AE" },
                                new() { Nome = "PSD" },
                                new() { Nome = "AI" },
                            },
                        },
                        new()
                        {
                            Nome = "REFERENCIAS",
                            Filhos = new List<TemplateNode>
                            {
                                new() { Nome = "VIDEOS" },
                                new() { Nome = "IMAGENS" },
                            },
                        },
                    },
                },
            },
        },
        new TemplateNode
        {
            Nome = "SAIDA",
            Filhos = new List<TemplateNode> { new() { Nome = "CHAMADAS" } },
        },
        new TemplateNode { Nome = "REFERENCIAS" },
    };

    private static TemplateNode ElementosPadrao() => new()
    {
        Nome = "ELEMENTOS",
        Filhos = new List<TemplateNode>
        {
            new() { Nome = "AUDIO" },
            new() { Nome = "MOV" },
            new() { Nome = "SEQUENCIAS" },
            new() { Nome = "IMAGENS" },
            new() { Nome = "FONTS" },
        },
    };

    private static List<TemplateNode> ProjetosPadrao(bool comMaya)
    {
        var projetos = new List<TemplateNode>
        {
            new() { Nome = "AE" },
            new() { Nome = "PSD" },
            new() { Nome = "AI" },
            new() { Nome = "BLENDER" },
        };
        if (comMaya)
        {
            projetos.Add(new TemplateNode { Nome = "MAYA" });
        }

        return projetos;
    }

    private static List<TemplateNode> PacotePadrao(bool comMaya, bool comReferencias)
    {
        var filhos = new List<TemplateNode>
        {
            ElementosPadrao(),
            new() { Nome = "PROJETOS", Filhos = ProjetosPadrao(comMaya) },
        };

        if (comReferencias)
        {
            filhos.Add(new TemplateNode
            {
                Nome = "REFERENCIAS",
                Filhos = new List<TemplateNode> { new() { Nome = "VIDEOS" }, new() { Nome = "IMAGENS" } },
            });
        }

        filhos.Add(new TemplateNode { Nome = "PREVIEW" });
        return filhos;
    }

    /// <summary>Todas as pastas da arvore como caminhos relativos com "/" (usado pela UI).</summary>
    public static List<string> Flatten(List<TemplateNode> nodes)
    {
        var result = new List<string>();
        void Walk(IEnumerable<TemplateNode> level, string prefix)
        {
            foreach (var node in level)
            {
                if (string.IsNullOrWhiteSpace(node.Nome))
                {
                    continue;
                }

                var path = prefix.Length == 0 ? node.Nome : prefix + "/" + node.Nome;
                result.Add(path);
                Walk(node.Filhos, path);
            }
        }

        Walk(nodes, string.Empty);
        return result;
    }

    /// <summary>Todos os nós da árvore, em profundidade (usado para casar pasta com modelo).</summary>
    public static List<TemplateNode> AllNodes(List<TemplateNode> nodes)
    {
        var result = new List<TemplateNode>();

        void Walk(IEnumerable<TemplateNode> level)
        {
            foreach (var node in level)
            {
                if (string.IsNullOrWhiteSpace(node.Nome))
                {
                    continue;
                }

                result.Add(node);
                Walk(node.Filhos);
            }
        }

        Walk(nodes);
        return result;
    }

    /// <summary>Nó que se repete por quadro (pasta chamada {QUADRO}), se o modelo tiver um.</summary>
    public static TemplateNode? QuadroNode(List<TemplateNode> nodes) =>
        AllNodes(nodes).FirstOrDefault(n => n.Nome.Equals(QuadroToken, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// Pastas do modelo que fazem sentido criar dentro de uma pasta.
    /// Na raiz de um projeto são as pastas de primeiro nível (PACOTE_GRAFICO, CHAMADAS,
    /// ABERTURA, EDITORIA...); nas demais, casa pelo nome da pasta ou, quando ela é um
    /// quadro, pelos filhos do token <see cref="QuadroToken"/>.
    /// </summary>
    public static List<TemplateNode> FilhosPara(
        List<TemplateNode> modelo, string nomePasta, string? nomePai, bool raizDeProjeto)
    {
        if (raizDeProjeto)
        {
            return modelo.Where(n => !string.IsNullOrWhiteSpace(n.Nome)).ToList();
        }

        var todos = AllNodes(modelo);
        var no = todos.FirstOrDefault(n => n.Nome.Equals(nomePasta, StringComparison.OrdinalIgnoreCase));

        if (no is null && nomePai is not null)
        {
            var noPai = todos.FirstOrDefault(n => n.Nome.Equals(nomePai, StringComparison.OrdinalIgnoreCase));
            no = noPai?.Filhos.FirstOrDefault(f =>
                f.Nome.Equals(QuadroToken, StringComparison.OrdinalIgnoreCase));
        }

        return no?.Filhos ?? new List<TemplateNode>();
    }

    /// <summary>Copia a arvore normalizando nomes e listas de filhos (nada de null vindo do JSON).</summary>
    public static List<TemplateNode> Normalize(IEnumerable<TemplateNode>? nodes)
    {
        var resultado = new List<TemplateNode>();
        if (nodes is null)
        {
            return resultado;
        }

        foreach (var node in nodes)
        {
            if (node is null)
            {
                continue;
            }

            resultado.Add(new TemplateNode
            {
                Nome = (node.Nome ?? string.Empty).Trim(),
                Filhos = Normalize(node.Filhos),
            });
        }

        return resultado;
    }

    /// <summary>Problemas que impedem a estrutura de virar pastas de verdade.</summary>
    public static List<string> Validate(IEnumerable<TemplateNode>? nodes)
    {
        var erros = new List<string>();
        var total = 0;
        var invalidos = new[] { '\\', '/', ':', '*', '?', '"', '<', '>', '|' };

        void Walk(IEnumerable<TemplateNode> level, string prefixo, int profundidade)
        {
            var irmaos = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var node in level)
            {
                total++;
                var nome = node.Nome ?? string.Empty;
                var rotulo = prefixo.Length == 0 ? nome : $"{prefixo}/{nome}";
                var onde = prefixo.Length == 0 ? "na raiz" : $"em {prefixo}";

                if (nome.Length == 0)
                {
                    erros.Add($"Há uma pasta sem nome {onde}.");
                    Walk(node.Filhos, string.IsNullOrEmpty(rotulo) ? "(sem nome)" : rotulo, profundidade + 1);
                    continue;
                }

                if (nome is "." or ".." || nome.TrimEnd('.', ' ').Length == 0 || nome.IndexOfAny(invalidos) >= 0)
                {
                    erros.Add($"Nome de pasta inválido: “{nome}”.");
                }

                if (!irmaos.Add(nome))
                {
                    erros.Add($"Pasta repetida {onde}: “{nome}”.");
                }

                if (profundidade >= 16)
                {
                    erros.Add($"A estrutura é profunda demais {onde} (limite de 16 níveis).");
                    return;
                }

                Walk(node.Filhos, rotulo, profundidade + 1);
            }
        }

        Walk(nodes ?? Enumerable.Empty<TemplateNode>(), string.Empty, 0);

        if (total == 0)
        {
            erros.Add("Adicione pelo menos uma pasta à estrutura.");
        }
        else if (total > 2000)
        {
            erros.Add("A estrutura passou do limite de 2000 pastas.");
        }

        return erros;
    }

    /// <summary>Grava a estrutura editada. Valida antes: nada de gravar um modelo que não cria pastas.</summary>
    public static List<TemplateNode> Save(string filePath, IEnumerable<TemplateNode>? nodes)
    {
        var limpos = Normalize(nodes);
        var erros = Validate(limpos);
        if (erros.Count > 0)
        {
            throw new InvalidOperationException(string.Join("\n", erros));
        }

        var dir = Path.GetDirectoryName(filePath);
        if (!string.IsNullOrEmpty(dir))
        {
            Directory.CreateDirectory(dir);
        }

        var tmp = filePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(limpos, Json.Options));
        File.Move(tmp, filePath, overwrite: true);
        return limpos;
    }

    public static List<TemplateNode> LoadOrSeed(string filePath)
    {
        try
        {
            if (File.Exists(filePath))
            {
                var nodes = JsonSerializer.Deserialize<List<TemplateNode>>(File.ReadAllText(filePath), Json.Options);
                if (nodes is { Count: > 0 })
                {
                    return nodes;
                }
            }
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao ler modelo-projeto.json, usando padrao", ex);
        }

        var defaults = Default();
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
            File.WriteAllText(filePath, JsonSerializer.Serialize(defaults, Json.Options));
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao gravar modelo-projeto.json padrao", ex);
        }

        return defaults;
    }
}
