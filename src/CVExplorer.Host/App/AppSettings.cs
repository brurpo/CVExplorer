using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace CVExplorer.Host;

public sealed class WindowBounds
{
    public int X { get; set; } = 120;
    public int Y { get; set; } = 90;
    public int Width { get; set; } = 1280;
    public int Height { get; set; } = 820;
    public bool Maximized { get; set; }
}

public sealed class AppSettings
{
    public string Idioma { get; set; } = "pt-BR";

    /// <summary>escuro | claro</summary>
    public string Tema { get; set; } = "escuro";

    /// <summary>Raizes varridas na auto-deteccao de projetos.</summary>
    public List<string> Raizes { get; set; } = new();

    /// <summary>Pastas fixadas na barra lateral (como os "Acesso rápido" do Explorer).</summary>
    public List<string> Favoritos { get; set; } = new();

    /// <summary>
    /// Projetos ja visitados, do mais recente para o mais antigo.
    /// Projetos ficam em qualquer lugar, entao esta lista e o atalho confiavel.
    /// </summary>
    public List<string> ProjetosRecentes { get; set; } = new();

    public string? UltimaPasta { get; set; }

    public int TamanhoMiniatura { get; set; } = 256;

    public bool MostrarOcultos { get; set; }

    /// <summary>Caminho explicito do ffmpeg. Vazio = procurar embutido e depois no PATH.</summary>
    public string? CaminhoFfmpeg { get; set; }

    /// <summary>
    /// Colar video no projeto transcodifica em vez de copiar: o original nunca entra
    /// no projeto, so o arquivo convertido.
    /// </summary>
    public bool ConverterVideoAoColar { get; set; } = true;

    /// <summary>Perguntar "converter ou colar o original?" ao colar um video.</summary>
    public bool PerguntarAntesDeConverter { get; set; } = true;

    /// <summary>auto | prores422hq | prores422 | prores4444 | dnxhr_hqx | proxy</summary>
    public string PerfilVideoPadrao { get; set; } = "auto";

    /// <summary>Threads simultaneas na busca. Latencia de rede pede paralelismo moderado.</summary>
    public int ParalelismoBusca { get; set; } = 8;

    /// <summary>HDRI do shaderball (miniatura combinada e previa). Vazio = studio.exr embutido.</summary>
    public string? MatHdri { get; set; }

    /// <summary>Exposicao em EV do shaderball dos materiais.</summary>
    public double MatExposicao { get; set; }

    public bool VerificarAtualizacoes { get; set; } = true;

    public string CanalAtualizacao { get; set; } = "win";

    public WindowBounds Janela { get; set; } = new();

    public int TamanhoGrade { get; set; } = 168;

    /// <summary>
    /// Clicar num item já selecionado e esperar entra em renomeação, como no Finder.
    /// No Explorer do Windows isso não existe; fica ligado porque o fluxo é mais rápido.
    /// </summary>
    public bool RenomearCliqueAtrasado { get; set; } = true;

    /// <summary>Atraso (ms) do clique para abrir a renomeação no próprio item.</summary>
    public int RenomearAtrasoMs { get; set; } = 900;

    /// <summary>Janela (ms) para reconhecer o duplo clique. Caneta/toque ganham tolerância extra.</summary>
    public int DuploCliqueMs { get; set; } = 500;

    /// <summary>Distância máxima (px) entre os dois cliques do duplo clique.</summary>
    public int DuploCliqueDistancia { get; set; } = 8;

    [JsonIgnore]
    public string IdiomaEfetivo =>
        string.IsNullOrWhiteSpace(Idioma) ? "pt-BR" : Idioma;
}

internal static class Json
{
    public static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        PropertyNameCaseInsensitive = true,
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static readonly JsonSerializerOptions Compact = new(Options)
    {
        WriteIndented = false,
    };
}
