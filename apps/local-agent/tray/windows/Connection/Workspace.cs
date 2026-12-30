using System.Diagnostics;
using System.Text.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Gaia.Agent.Tray;

// The tray reads grant metadata, never the signing keys referenced by the configuration.
internal sealed partial record Workspace(string Config, string Fingerprint, Workspace.Grant[] Grants)
{
    internal sealed record Grant(string Repository, string Worktrees, string Branch, bool Checks,
        string? Destination, string? Folder, string? Label, bool Debug);

    internal bool Checks => Grants.Any(item => item.Checks);
    internal bool FolderAccess => Grants[0].Folder != null;
    internal string? GitHubRepository => Grants[0].Destination;
    internal bool RegistrationEligible => FolderAccess ||
        Grants is [{ Checks: true, Destination: not null, Debug: false }];
    internal bool RegisterFolders { get; private init; }
    internal bool SystemAccess { get; private init; }
    internal bool Branches { get; private init; }
    internal bool RequiresFreshConsent => SystemAccess || Branches;

    internal Workspace WithSystemAccess() => this with { SystemAccess = true };
    internal Workspace WithBranches() => this with { Branches = true };

    internal Workspace WithRegistration() => RegistrationEligible
        ? this with { RegisterFolders = true }
        : throw new InvalidOperationException("Choose a folder grant or a checked GitHub repository without debugging.");

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking)]
    private static partial Regex GitHubName();

    internal string DescribeAccess()
    {
        if (FolderAccess)
            return string.Join("\r\n\r\n", Grants.Select(item =>
                $"{item.Label}  ·  {item.Branch}  ·  {(item.Checks ? "Docker check" : "No checks")}\r\n" +
                $"Repository   {item.Repository}\r\nWorktrees   {item.Worktrees}"));
        var grant = Grants.Single();
        var export = GitHubRepository == null ? "GitHub export is off." :
            $"Allow GitHub export to github.com/{GitHubRepository}\n" +
            "For an approved push, this PC sends reviewed Git history, including intermediate commits, " +
            "to the selected server. The server uses its own GitHub credentials.";
        var execution = Checks ? "The configured Docker check can run." : "Command execution is disabled.";
        return $"{export}\n\nRepository\n{grant.Repository}\nBase branch  {grant.Branch}\nWorktrees\n{grant.Worktrees}\n\n" +
               "Authorized Code sessions may read source and change worktrees. Source may reach your model. " + execution;
    }

    internal static Workspace Load(string path)
    {
        if (!ValidPath(path) || new FileInfo(path).Length > 1_048_576) throw new InvalidDataException();
        var bytes = File.ReadAllBytes(path);
        using var json = JsonDocument.Parse(bytes, new JsonDocumentOptions { AllowDuplicateProperties = false });
        if (!json.RootElement.TryGetProperty("grants", out var grants) || grants.EnumerateObject().Count() is < 1 or > 128)
            throw new InvalidDataException("Choose one individual grant or up to 128 folder repositories.");
        var approved = grants.EnumerateObject().Select(item => ReadGrant(path, item.Value)).ToArray();
        if (approved.Length > 1 && approved.Any(item => item.Folder == null))
            throw new InvalidDataException("Keep individual grants in separate configuration files.");
        if (approved.Select(item => item.Repository).Distinct(StringComparer.OrdinalIgnoreCase).Count() != approved.Length ||
            approved.Any(entry => approved.Any(other => Contains(entry.Repository, other.Worktrees) ||
                Contains(other.Worktrees, entry.Repository) ||
                other.Folder != null && Contains(entry.Worktrees, other.Folder))))
            throw new InvalidDataException("Check the approved repository and worktree folders.");
        return new(path, Convert.ToHexString(SHA256.HashData(bytes)), approved);
    }

    private static Grant ReadGrant(string path, JsonElement entry)
    {
        string Get(string field) => entry.TryGetProperty(field, out var property) && property.GetString() is { Length: > 0 } value
            ? value : throw new InvalidDataException();
        var repository = Get("repository");
        var worktrees = Get("worktrees");
        var branch = Get("branch");
        var checks = entry.TryGetProperty("check", out var check);
        var debugging = entry.TryGetProperty("debug", out var debug) && debug.ValueKind != JsonValueKind.False;
        var destination = entry.TryGetProperty("githubRepository", out _) ? Get("githubRepository") : null;
        if (destination != null && (!checks || string.IsNullOrWhiteSpace(check.GetString()) ||
            !GitHubName().IsMatch(destination) || destination.EndsWith(".git", StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("GitHub export requires an exact owner/repository and a configured check.");
        if (!ValidPath(repository) || !ValidPath(worktrees) || !Directory.Exists(repository) || !Directory.Exists(worktrees)
            || branch.Length > 250 || branch.Any(char.IsControl)
            || Contains(repository, path) || Contains(worktrees, path))
            throw new InvalidDataException();
        if (!entry.TryGetProperty("folder", out _))
            return new(repository, worktrees, branch, checks, destination, null, null, debugging);
        var folder = Get("folder");
        var label = Get("label");
        if (!ValidPath(folder) || !Directory.Exists(folder) || !Contains(folder, repository) ||
            destination != null || debugging ||
            string.IsNullOrWhiteSpace(label) || label.Length > 160 || label.Any(char.IsControl))
            throw new InvalidDataException("Folder grants must be limited to reviewed repositories without export or debugging.");
        return new(repository, worktrees, branch, checks, null, folder, label, false);
    }

    private static bool ValidPath(string path)
        => Path.IsPathFullyQualified(path) && !Path.IsPathRooted(path[2..].TrimStart('\\', '/')) &&
           char.IsAsciiLetter(path[0]) && path[1] == ':' &&
           Path.GetFullPath(path).Equals(path, StringComparison.OrdinalIgnoreCase) &&
           Path.GetPathRoot(path) != path && !path.Contains(';') && !path.Any(char.IsControl) &&
           !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);

    private static bool Contains(string directory, string child)
        => Path.GetRelativePath(directory, child) is var relative && !Path.IsPathRooted(relative)
           && relative != ".." && !relative.StartsWith(@"..\", StringComparison.Ordinal);

    internal static bool Supported(Workspace? workspace = null) => Probe().Supports(workspace);

    internal static CodeFeatures Probe()
    {
        // Run a zero-credential, no-network probe before allowing Code-only mode.
        var probe = Supervisor.Launch(new Uri("http://127.0.0.1:1/api/v1"), null);
        probe.ArgumentList.Clear();
        probe.ArgumentList.Add("--capabilities-json");
        probe.RedirectStandardInput = true;
        using var process = Process.Start(probe) ?? throw new InvalidOperationException();
        process.StandardInput.Close();
        if (!process.WaitForExit(5000))
        {
            process.Kill();
            return default;
        }
        if (process.ExitCode != 0) return default;
        var result = process.StandardOutput.ReadToEnd();
        return result.Length is 0 or > 2048 ? default : CodeFeatures.Parse(result);
    }

    internal void Apply(ProcessStartInfo info)
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var git = Path.Combine(programs, @"Git\cmd");
        var docker = Path.Combine(programs, @"Docker\Docker\resources\bin");
        if (!File.Exists(Path.Combine(git, "git.exe")) || (Checks && !File.Exists(Path.Combine(docker, "docker.exe"))))
            throw new InvalidOperationException("Expected Git for Windows and, for checks, Docker Desktop.");
        info.Environment["PATH"] = Checks ? git + ";" + docker : git;
        AddArguments(info);
    }

    internal void AddArguments(ProcessStartInfo info)
    {
        info.ArgumentList.Add("--require-code-only");
        info.ArgumentList.Add("--code-config");
        info.ArgumentList.Add(Config);
        if (RegisterFolders) info.ArgumentList.Add("--register-code-folders");
        if (SystemAccess) info.ArgumentList.Add("--allow-code-system-access");
        if (Branches) info.ArgumentList.Add("--allow-code-branches");
        var roots = Grants.SelectMany(item => new[] { item.Repository, item.Worktrees });
        foreach (var root in roots.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            info.ArgumentList.Add("--allow-root");
            info.ArgumentList.Add(root);
        }
        if (!Checks && !SystemAccess) info.ArgumentList.Add("--deny-shell");
    }
}
