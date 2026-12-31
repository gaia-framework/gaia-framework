using System.Diagnostics;
using System.Text.Json;

namespace Gaia.Agent.Tray;

internal static class WorkspaceSmoke
{
    private static readonly Uri Endpoint = new("https://example.invalid/api/v1");
    private static readonly CodeFeatures FolderOnly = CodeFeatures.Parse("""
        {"version":1,"signedCodeWorkspace":true,"requireCodeOnly":true,"registerCodeFolders":true}
        """);
    private static readonly CodeFeatures Current = CodeFeatures.Parse("""
        {"version":1,"signedCodeWorkspace":true,"requireCodeOnly":true,"registerCodeFolders":true,
         "registerCodeRepository":true,"allowCodeSystemAccess":true,"allowCodeBranches":true}
        """);

    internal static bool VerifyConsent()
    {
        var root = Directory.CreateTempSubdirectory("GaiaTrayConsent-");
        var repository = root.CreateSubdirectory("repository");
        var worktrees = root.CreateSubdirectory("worktrees");
        var config = Path.Combine(root.FullName, "grant.json");
        try
        {
            var grant = new Dictionary<string, string>
            {
                ["repository"] = repository.FullName,
                ["worktrees"] = worktrees.FullName,
                ["branch"] = "develop",
                ["check"] = "node --test"
            };
            void Save() => File.WriteAllText(config, JsonSerializer.Serialize(new { grants = new { example = grant } }));
            Save();
            var local = Workspace.Load(config);
            if (local.GitHubRepository != null || !local.DescribeAccess().Contains("GitHub export is off.") ||
                !RegistrationBlocked(local)) return false;

            const string field = "githubRepository";
            grant[field] = "Example-App/calendar.test";
            Save();
            var hosted = Workspace.Load(config);
            var consent = hosted.DescribeAccess();
            if (hosted.GitHubRepository != grant[field] || hosted.Fingerprint == local.Fingerprint ||
                !consent.Contains("github.com/" + grant[field]) || !consent.Contains("intermediate commits") ||
                !consent.Contains(repository.FullName) || !consent.Contains("develop") ||
                !VerifyRegistration(hosted) || !VerifyRegistrationDialog(hosted)) return false;

            var debug = grant.ToDictionary(item => item.Key, item => (object)item.Value);
            debug["debug"] = true;
            File.WriteAllText(config, JsonSerializer.Serialize(new { grants = new { example = debug } }));
            if (!RegistrationBlocked(Workspace.Load(config))) return false;

            foreach (var invalid in new[] { "", "sample", "sample/project.git", "example/repo\nmisleading", "https://github.com/sample/project" })
            {
                grant[field] = invalid;
                Save();
                if (!Rejected(config)) return false;
            }

            grant[field] = "sample/calendar";
            grant["check"] = " ";
            Save();
            if (!Rejected(config)) return false;
            grant.Remove("check");
            Save();
            return Rejected(config) && VerifyFolder(root, config, grant);
        }
        finally
        {
            File.Delete(config);
            repository.Delete();
            worktrees.Delete();
            root.Delete();
        }
    }

    private static bool RegistrationBlocked(Workspace workspace)
    {
        if (Current.CanRegister(workspace)) return false;
        try { workspace.WithRegistration(); }
        catch (InvalidOperationException) { return true; }
        return false;
    }

    private static bool VerifyRegistration(Workspace workspace)
    {
        var registered = workspace.WithRegistration();
        var full = registered.WithSystemAccess();
        if (!FolderOnly.Supports(workspace) || FolderOnly.Supports(registered) ||
            (Current with { Folders = false }).Supports(registered) ||
            (Current with { SystemAccess = false }).Supports(full) || !Current.Supports(full)) return false;

        // Exercise the exact argument builder without requiring Docker Desktop on a CI runner.
        static IList<string> Args(Workspace grant)
        {
            var info = new ProcessStartInfo();
            grant.AddArguments(info);
            return info.ArgumentList;
        }
        const string register = "--register-code-folders";
        const string system = "--allow-code-system-access";
        var args = Args(registered);
        var fullArgs = Args(full);
        return !Args(workspace).Contains(register) && !Args(workspace.WithSystemAccess()).Contains(register) &&
            args.Count(arg => arg == register) == 1 && !args.Contains(system) && !args.Contains("--deny-shell") &&
            args.Contains("--require-code-only") && args.Count(arg => arg == "--allow-root") == 2 &&
            !args.Contains(workspace.GitHubRepository!) && fullArgs.Contains(system) && fullArgs.Contains(register);
    }

    private static bool VerifyRegistrationDialog(Workspace workspace)
    {
        static IEnumerable<Control> Items(Control root) =>
            root.Controls.Cast<Control>().SelectMany(control => Items(control).Prepend(control));

        using var legacy = new FolderConsentDialog(Endpoint, workspace, "Test device", FolderOnly);
        if (Items(legacy).OfType<AccessSwitch>().Any() || legacy.Register) return false;
        using var consent = new FolderConsentDialog(Endpoint, workspace, "Test device", Current);
        var items = Items(consent).ToArray();
        var toggle = items.OfType<AccessSwitch>().Single(item => item.Text.StartsWith("Register", StringComparison.Ordinal));
        var submit = items.OfType<DialogButton>().Single(item => item.DialogResult == DialogResult.OK);
        if (consent.AcceptButton != consent.CancelButton || consent.CancelButton?.DialogResult != DialogResult.Cancel ||
            items.OfType<RepositoryButton>().Single().Expanded) return false;
        if (!SystemInformation.HighContrast &&
            (consent.BackColor.GetBrightness() < 0.5f) != Application.IsDarkModeEnabled) return false;
        var destination = "github.com/" + workspace.GitHubRepository;
        if (consent.Register || consent.SystemAccess || consent.Branches || submit.Text != "Connect" ||
            toggle.AccessibleDescription?.Contains(destination) != true ||
            !items.Any(item => item.Text.Contains(destination))) return false;
        toggle.Checked = true;
        if (!consent.Register || consent.SystemAccess || submit.Text != "Connect and register") return false;
        var branches = items.OfType<AccessSwitch>().Single(item => item.Text == "Use other local branches");
        branches.Checked = true;
        if (!consent.Register || consent.SystemAccess || !consent.Branches || submit.Text != "Connect and register") return false;
        branches.Checked = false;
        var system = items.OfType<AccessSwitch>().Single(item => item != toggle && item != branches);
        system.Checked = true;
        if (!consent.SystemAccess || consent.Branches || submit.Text != "Review full access…") return false;
        toggle.Checked = false;
        return !consent.Register && consent.SystemAccess && submit.Text == "Review full access…";
    }

    private static bool VerifyBranches(Workspace workspace)
    {
        const string option = "--allow-code-branches";
        var branches = workspace.WithBranches();
        if (workspace.Branches || FolderOnly.Supports(branches) || !Current.Supports(branches) ||
            !(Current with { SystemAccess = false }).Supports(branches) ||
            Supervisor.Launch(Endpoint, null, workspace.WithSystemAccess()).ArgumentList.Contains(option)) return false;
        var args = Supervisor.Launch(Endpoint, null, branches).ArgumentList;
        return args.Count(arg => arg == option) == 1 && args.Contains("--require-code-only") &&
            !args.Contains("--allow-code-system-access") && !args.Contains("--register-code-folders") &&
            args.Contains("--deny-shell") && args.Contains("--deny-gui") && args.Contains("--no-reconnect");
    }

    private static bool VerifyFolder(DirectoryInfo root, string path, Dictionary<string, string> sample)
    {
        var second = root.CreateSubdirectory("other");
        try
        {
            sample.Remove("githubRepository");
            sample["folder"] = root.FullName;
            sample["label"] = "Calendar";
            var other = new Dictionary<string, string>(sample) { ["repository"] = second.FullName, ["label"] = "Mail" };
            void Save() => File.WriteAllText(path, JsonSerializer.Serialize(new { grants = new { calendar = sample, mail = other } }));
            Save();
            var workspace = Workspace.Load(path);
            if (!workspace.FolderAccess || workspace.Checks || workspace.RegisterFolders ||
                !workspace.DescribeAccess().Contains("Mail")) return false;
            var endpoint = Endpoint;
            using var consent = new FolderConsentDialog(endpoint, workspace, "Test device", FolderOnly);
            if (consent.Register || consent.Branches || !FolderOnly.Supports(workspace.WithRegistration()) ||
                !VerifyBranches(workspace)) return false;
            const string register = "--register-code-folders";
            var plain = Supervisor.Launch(endpoint, null, workspace);
            const string system = "--allow-code-system-access";
            if (plain.ArgumentList.Contains(register) || plain.ArgumentList.Contains(system) || consent.SystemAccess) return false;
            var full = Supervisor.Launch(endpoint, null, workspace.WithSystemAccess()).ArgumentList;
            if (!full.Contains(system) || !full.Contains("--deny-gui") || !full.Contains("--no-reconnect") ||
                full.Contains("--deny-shell") || full.Contains(register) || workspace.SystemAccess) return false;
            var args = Supervisor.Launch(endpoint, null, workspace.WithRegistration()).ArgumentList;
            if (!args.Contains(register) || !args.Contains("--require-code-only") || !args.Contains("--deny-shell") ||
                !args.Contains("--deny-gui") || args.Contains(root.FullName) || args.Count(arg => arg == "--allow-root") != 3 ||
                !args.Contains(sample["repository"]) || !args.Contains(second.FullName) || !args.Contains(sample["worktrees"])) return false;
            other["githubRepository"] = "example/mail";
            other["check"] = "npm test";
            Save();
            if (!Rejected(path)) return false;
            other.Remove("githubRepository");
            other.Remove("folder");
            Save();
            if (!Rejected(path)) return false;
            other["folder"] = sample["repository"];
            Save();
            return Rejected(path);
        }
        finally { second.Delete(); }
    }

    private static bool Rejected(string path)
    {
        try
        {
            Workspace.Load(path);
            return false;
        }
        catch (InvalidDataException) { return true; }
    }
}
