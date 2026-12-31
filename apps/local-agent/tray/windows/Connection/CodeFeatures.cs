using System.Text.Json;

namespace Gaia.Agent.Tray;

// Individual grants reuse the folder registration transport. Older agents only accept folders.
internal readonly record struct CodeFeatures(bool CodeOnly, bool Folders, bool Repository, bool SystemAccess, bool Branches)
{
    internal static CodeFeatures Parse(string result)
    {
        using var json = JsonDocument.Parse(result, new JsonDocumentOptions { AllowDuplicateProperties = false });
        var value = json.RootElement;
        bool Enabled(string name) => value.TryGetProperty(name, out var flag) && flag.ValueKind == JsonValueKind.True;
        if (!value.TryGetProperty("version", out var version) || version.GetInt32() != 1 ||
            !Enabled("signedCodeWorkspace") || !Enabled("requireCodeOnly")) return default;
        return new(true, Enabled("registerCodeFolders"), Enabled("registerCodeRepository"),
            Enabled("allowCodeSystemAccess"), Enabled("allowCodeBranches"));
    }

    internal bool CanRegister(Workspace workspace) =>
        CodeOnly && Folders && workspace.RegistrationEligible && (workspace.FolderAccess || Repository);

    internal bool Supports(Workspace? workspace)
    {
        if (workspace == null) return CodeOnly;
        if (workspace.SystemAccess && !SystemAccess) return false;
        if (workspace.Branches && !Branches) return false;
        return CodeOnly && (!workspace.RegisterFolders || CanRegister(workspace));
    }
}
