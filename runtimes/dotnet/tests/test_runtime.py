"""Compile and execute a .NET project without network or external packages."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class DotnetRuntimeTests(unittest.TestCase):
    def test_non_root_supported_sdk_builds_and_runs_offline(self):
        self.assertEqual(os.getuid(), 10001)
        version = subprocess.run(
            ["dotnet", "--version"], check=True, capture_output=True, text=True, timeout=30
        ).stdout.strip()
        self.assertTrue(version.startswith("10.0."), version)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Fixture.csproj").write_text(
                '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>'
                '<OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework>'
                '</PropertyGroup></Project>'
            )
            (root / "Program.cs").write_text(
                'using System; using System.Text.Json; '
                'Console.WriteLine(JsonSerializer.Serialize(new { result = 17 * 23 }));'
            )
            (root / "NuGet.Config").write_text(
                '<configuration><packageSources><clear /></packageSources></configuration>'
            )

            restored = subprocess.run(
                ["dotnet", "restore", "--configfile", str(root / "NuGet.Config")],
                cwd=root, check=False, capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(restored.returncode, 0, restored.stdout + restored.stderr)
            result = subprocess.run(
                ["dotnet", "run", "--no-restore", "--property:UseAppHost=false"],
                cwd=root, check=False, capture_output=True, text=True, timeout=60,
            )

            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout), {"result": 391})


if __name__ == "__main__":
    unittest.main(verbosity=2)
