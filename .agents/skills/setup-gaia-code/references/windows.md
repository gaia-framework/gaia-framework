# Windows desktop

Use x64 Windows. If the release includes a signed GAIA Code MSI, check the file with `Get-AuthenticodeSignature` and confirm a valid signature from the expected publisher before running it. Check the publisher against the release's independent trust instructions. The Windows Assistant and Local Agent installers serve different purposes.

## Build from source

Install PowerShell 7, the .NET 10 SDK and the Windows App SDK tools for WinUI 3. Check `global.json` and `dotnet --list-sdks`. Use the WinUI application development workload when building in Visual Studio.

From a fresh `gaia-code-windows` checkout, follow `docs/development.md`. Read the full `gaia-windows` source commit from that revision's instructions. Cross-check the SDK checkout in its CI workflow and the exact package version in `src/GaiaCode.Shared/GaiaCode.Shared.csproj`. Do not substitute another commit based only on the package version.

In PowerShell set `$sdk` to that full source commit. Use an unused sibling directory and stop on any failed step.

```powershell
if ($sdk -notmatch '^[0-9a-f]{40}$') { throw 'Check the SDK pin.' }
git clone https://github.com/gaia-framework/gaia-windows.git ../gaia-windows &&
    git -C ../gaia-windows fetch origin $sdk &&
    git -C ../gaia-windows switch --detach $sdk
if ($LASTEXITCODE -or (git -C ../gaia-windows rev-parse HEAD) -ne $sdk) {
    throw 'Check the Gaia.Sdk revision before building.'
}
./eng/Build-Preview.ps1 -WindowsRepository ../gaia-windows &&
    dotnet run --project src/GaiaCode.WinUI/GaiaCode.WinUI.csproj --no-build
```

The helper packs the pinned SDK, builds the app, compares assemblies and runs tests. If a local cache contains a different SDK with the same version, follow the fresh cache procedure in the development guide.

## Connect

Enter the HTTPS endpoint ending in `/api/v1` under **GAIA API endpoint**, then **Pairing code → Connect**. HTTP is limited to loopback development. Verify **New session → Repository** and the base branch. Recover an interrupted connection using `docs/user-guide.md`. Protect encrypted drafts before **Disconnect** or **Forget workspace**.
