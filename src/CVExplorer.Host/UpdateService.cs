using Velopack;
using Velopack.Exceptions;
using Velopack.Sources;

namespace CVExplorer.Host;

/// <summary>
/// Atualizacao automatica pelas releases do GitHub (Velopack).
/// A distribuicao e portatil: o zip extraido se atualiza sozinho, sem instalador.
/// Fora de um pacote Velopack (build de desenvolvimento) apenas informa que nao ha canal.
/// </summary>
public sealed class UpdateService
{
    private readonly SemaphoreSlim _trava = new(1, 1);
    private UpdateManager? _manager;
    private UpdateInfo? _pendente;

    /// <summary>Versao atual e se ela consegue se atualizar (pacote portatil ou instalado).</summary>
    public object Estado()
    {
        try
        {
            var gerenciador = Gerenciador();

            // Pacote de outra sessao so conta como pendente se for mais novo que a
            // versao em execucao: um pacote igual ao atual ficou para tras (aplicado
            // a mao, por exemplo) e nao ha o que aplicar.
            var pendente = gerenciador.UpdatePendingRestart;
            var atrasado = pendente is not null && pendente.Version <= SemanticVersion.Parse(AppInfo.Versao);
            if (atrasado)
            {
                pendente = null;
            }

            return new
            {
                versao = AppInfo.Versao,
                atualizavel = gerenciador.IsInstalled,
                portatil = gerenciador.IsPortable,
                pendente = pendente is not null,
                versaoPendente = pendente?.Version.ToString(),
                // A pasta que o Update.exe precisa trocar: se outro programa estiver
                // usando (Explorador aberto nela, antivirus), a aplicacao falha.
                pastaInstalacao = PastaDeInstalacao(),
            };
        }
        catch (NotInstalledException)
        {
            return new { versao = AppInfo.Versao, atualizavel = false, portatil = false, pendente = false };
        }
        catch (Exception ex)
        {
            // Estado da atualizacao nunca pode derrubar o app.info (a janela nao abre).
            Log.Error("Falha ao ler o estado da atualizacao", ex);
            return new { versao = AppInfo.Versao, atualizavel = false, portatil = false, pendente = false };
        }
    }

    public async Task<object> CheckAsync(bool baixar)
    {
        if (!AppInfo.RepositorioConfigurado)
        {
            return new { disponivel = false, motivo = "repositorio-nao-configurado" };
        }

        // Duas janelas podem pedir a verificacao ao mesmo tempo: a trava evita
        // baixar o mesmo pacote em paralelo.
        await _trava.WaitAsync().ConfigureAwait(false);
        try
        {
            var gerenciador = Gerenciador();
            if (!gerenciador.IsInstalled)
            {
                return new { disponivel = false, motivo = "nao-instalado", versao = AppInfo.Versao };
            }

            var update = await gerenciador.CheckForUpdatesAsync().ConfigureAwait(false);
            if (update is null)
            {
                return new { disponivel = false, motivo = "atualizado", versao = AppInfo.Versao };
            }

            _pendente = update;

            var versao = update.TargetFullRelease.Version.ToString();
            if (!baixar)
            {
                return new { disponivel = true, versao, atual = AppInfo.Versao, baixado = false };
            }

            await gerenciador.DownloadUpdatesAsync(update).ConfigureAwait(false);
            return new { disponivel = true, versao, atual = AppInfo.Versao, baixado = true };
        }
        catch (NotInstalledException)
        {
            return new { disponivel = false, motivo = "nao-instalado", versao = AppInfo.Versao };
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao verificar atualizacoes", ex);
            return new { disponivel = false, motivo = "erro", mensagem = ex.Message };
        }
        finally
        {
            _trava.Release();
        }
    }

    public async Task<object> ApplyAsync()
    {
        await _trava.WaitAsync().ConfigureAwait(false);
        try
        {
            var gerenciador = Gerenciador();

            // O pacote baixado numa sessao anterior continua no disco. Sem olhar o
            // UpdatePendingRestart, reiniciar o app deixava a atualizacao baixada
            // parada para sempre e o botao respondia "nada para aplicar".
            VelopackAsset? alvo;
            if (_pendente is not null)
            {
                await gerenciador.DownloadUpdatesAsync(_pendente).ConfigureAwait(false);
                alvo = _pendente.TargetFullRelease;
            }
            else
            {
                alvo = gerenciador.UpdatePendingRestart;

                // Pacote igual ou anterior a versao em execucao nao pode ser aplicado.
                if (alvo is not null && alvo.Version <= SemanticVersion.Parse(AppInfo.Versao))
                {
                    alvo = null;
                }
            }

            if (alvo is null)
            {
                return new { ok = false, erro = "Nenhuma atualizacao pronta para aplicar." };
            }

            // Portatil: o Velopack extrai a versao nova ao lado e reinicia o app.
            gerenciador.ApplyUpdatesAndRestart(alvo);
            return new { ok = true };
        }
        catch (Exception ex)
        {
            Log.Error("Falha ao aplicar atualizacao", ex);
            return new { ok = false, erro = ex.Message };
        }
        finally
        {
            _trava.Release();
        }
    }

    /// <summary>
    /// Pasta que o atualizador precisa substituir. O app roda em "...\current", entao a
    /// que interessa e a de cima — e a que o usuario precisa liberar quando a aplicacao falha.
    /// </summary>
    private static string PastaDeInstalacao()
    {
        var atual = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var pai = Path.GetDirectoryName(atual);
        return string.IsNullOrEmpty(pai) ? atual : pai;
    }

    private UpdateManager Gerenciador() =>
        _manager ??= new UpdateManager(
            new GithubSource(AppInfo.RepoUrl, accessToken: null, prerelease: false));
}
