import Foundation

private final class TemporaryVault: ConnectionVault {
    var data: Data?
    var locked = false
    func load() throws -> Data {
        guard let data, !locked else { throw ReconnectProfile.Issue.unavailable }
        return data
    }
    func save(_ data: Data) throws {
        guard self.data == nil, !locked else { throw ReconnectProfile.Issue.unavailable }
        self.data = data
    }
    func clear() throws {
        guard !locked else { throw ReconnectProfile.Issue.unavailable }
        self.data = nil
    }
}

/// Built separately. No launch agent, login item, keychain or live device is used.
@main
struct AgentTests {
    @MainActor static func main() throws {
        let repo = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: repo.appendingPathComponent(".git"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: repo) }
        let key = "gdk_test_disposable_credential"
        let host = "server"
        let invalid = ["http://\(host)/api/v1", "https://a:b@\(host)/api/v1", "https://\(host)/api/v1?x=y",
                       "https://\(host)/", "https://\(host)/api/v2", "https://\(host)/api//v1"]
        for url in invalid { precondition(DeviceConfiguration(server: url, folder: repo, deviceKey: key) == nil) }
        let fixtureHost = "example.invalid"
        let config = DeviceConfiguration(server: "https://\(fixtureHost)/api/v1", folder: repo, deviceKey: key)!
        let task = Process()
        config.configure(task, executable: repo.appendingPathComponent("unused"))
        precondition(task.environment?["PATH"] == _PATH_DEFPATH)
        precondition(task.environment?["LOCAL_AGENT_DEVICE_KEY"] == key && task.environment?["API_KEY"] == nil)
        precondition(task.arguments!.allSatisfy { !$0.contains(key) })
        precondition(["--deny-shell","--deny-write","--deny-gui"].allSatisfy { task.arguments!.contains($0) })
        precondition(AgentSigning.team() == nil)
        precondition(!AgentSigning.trustedPackage())
        precondition(ReconnectPolicy.signed() == nil)
        try verifyRestarts()
        try verifyReconnect(config)
        try verifyGrant(in: repo, readOnly: config)
        print("PASS unsafe endpoints rejected, isolated process environment, read-only permissions, ad hoc team denied")
        let own = "identifier \"org.gaiaframework.LocalAgentProbe\""
        run(listenerRequirement: own, peerRequirement: own, expect: "registered")
        run(listenerRequirement: own, peerRequirement: own, version: 2, expect: "unsupported")
        run(listenerRequirement: own, peerRequirement: own, user: geteuid() + 1, expect: "denied")
        run(listenerRequirement: "identifier \"invalid.identity\"", peerRequirement: own, expect: "denied")
        run(listenerRequirement: own, peerRequirement: "identifier \"invalid.identity\"", expect: "denied")
        run(listenerRequirement: own, peerRequirement: own, updates: true, expect: "requested")
        run(listenerRequirement: own, peerRequirement: own, version: 2, updates: true, expect: "unsupported")
        run(listenerRequirement: "identifier \"invalid.identity\"", peerRequirement: own, updates: true, expect: "denied")
    }

    static func verifyRestarts() throws {
        // Exercise a real signal on an isolated test child, never the installed agent.
        let child = Process()
        child.executableURL = URL(fileURLWithPath: NSOpenStepRootDirectory(), isDirectory: true)
            .appendingPathComponent("bin/sleep")
        child.arguments = ["5"]
        try child.run()
        guard child.isRunning, kill(child.processIdentifier, SIGKILL) == 0 else { throw CodeGrant.Problem.failed }
        child.waitUntilExit()
        var budget = ChildRestartBudget()
        func delay(_ reason: Process.TerminationReason = .uncaughtSignal, _ status: Int32 = SIGKILL,
                   active: Bool = true, saved: Bool = true, stopping: Bool = false, terminal: Bool = false) -> Int? {
            budget.next(reason: reason, status: status, registered: active, optedIn: saved,
                        stopping: stopping, terminalFailure: terminal)
        }
        precondition(delay(.exit, 0) == nil && delay(.exit, 1) == nil)
        precondition(delay(.uncaughtSignal, SIGTERM) == nil && delay(.uncaughtSignal, SIGINT) == nil)
        precondition(delay(active: false) == nil && delay(saved: false) == nil)
        precondition(delay(stopping: true) == nil && delay(terminal: true) == nil)
        precondition(budget.attempts == 0)
        precondition(delay(child.terminationReason, child.terminationStatus) == 2)
        precondition(delay(.uncaughtSignal, SIGSEGV) == 8)
        precondition(delay(.uncaughtSignal, SIGABRT) == 30)
        precondition(delay() == nil && budget.attempts == budget.limit)
        print("PASS isolated SIGKILL, 2/8/30 second budget, manual and unregistered exit exclusions")
    }

    @MainActor static func verifyReconnect(_ config: DeviceConfiguration) throws {
        var state: ReconnectPolicy.State = .off
        let vault = TemporaryVault()
        let policy = ReconnectPolicy(vault: vault, state: state) { state = $0 }
        let profile = try ReconnectProfile(config, grant: nil, deviceID: "registered-test")
        precondition((try? policy.resume()) == nil)
        try policy.remember(profile)
        precondition(state == .enabled && (try? policy.resume()) == profile)
        precondition((try? policy.restart(expected: profile, trustedPackage: true)) == nil)
        policy.pause()
        precondition(state == .paused)
        let reopened = ReconnectPolicy(vault: vault, state: state) { state = $0 }
        precondition((try? reopened.resume()) == profile)
        try FileManager.default.moveItem(at: config.root.appendingPathComponent(".git"),
                                         to: config.root.appendingPathComponent("previous"))
        try FileManager.default.createDirectory(at: config.root.appendingPathComponent(".git"), withIntermediateDirectories: false)
        precondition((try? reopened.resume()) == nil)
        vault.locked = true
        try? reopened.forget()
        precondition(state == .removalPending && vault.data != nil)
        vault.locked = false
        precondition((try? reopened.resume()) == nil)
        try reopened.forget()
        precondition(state == .off && vault.data == nil)
        let prefix = "LOCAL_AGENT_LIFECYCLE "
        precondition(ConnectionEvent.parse(prefix + #"{"state":"retry_waiting","reason":"backend_unreachable"}"#)?.displayState == "reconnecting")
        precondition(ConnectionEvent.parse(prefix + #"{"state":"registered","deviceId":"test"}"#)?.deviceId == "test")
        for reason in ["auth_failed","device_revoked","permission_denied","session_expired"] {
            let result = ConnectionEvent.parse(prefix + #"{"reason":"\#(reason)","state":"error"}"#)
            precondition(result?.displayState == "attention" && result?.permanent == true)
        }
        precondition(ConnectionEvent.parse("registered") == nil)
        print("PASS opt-in reconnect, changed checkout rejected, locked-vault forgetting, permanent failures and transient retries")
    }

    private static func publicationGrant(repository: URL, worktrees: URL, store: URL) throws -> CodeGrant {
        let image = "node@sha256:" + String(repeating: "a", count: 64)
        func grant(_ destination: String, checks: Bool = true) throws -> CodeGrant {
            try CodeGrant(handle: "export", repository: repository, worktrees: worktrees,
                          branch: "develop", verification: checks ? ("node --test", image) : ("", ""),
                          githubRepository: destination, store: store)
        }
        let destination = "Example/Week_View"
        precondition((try? grant(destination, checks: false)) == nil)
        for value in ["", "user", "org/repo.git", "user/name/branch", "https://github.com/\(destination)",
                      "user/../repo", "user/repo\n", " user/repo", "--flag/repo", "user/répo"] {
            precondition((try? grant(value)) == nil)
        }
        let authorized = try grant(destination)
        precondition(authorized.grantArguments.suffix(2) == ["--github-repository", destination])
        precondition(authorized.display.contains("GitHub export → \(destination)"))
        print("PASS exact GitHub export consent, destination and fixed check requirements")
        return authorized
    }

    private static func verifyRepositorySync(_ grant: CodeGrant, checkOnly: CodeGrant, device: DeviceConfiguration) throws {
        let config = DeviceConfiguration(server: device.endpoint.absoluteString,
            folder: URL(fileURLWithPath: grant.details.repository), deviceKey: device.key)!
        let child = Process()
        config.configure(child, executable: config.root.appendingPathComponent("unused"), grant: grant)
        let manual = child.arguments!
        precondition(!manual.contains("--register-code-folders"))
        let legacy = #"{"version":1,"signedCodeWorkspace":true,"requireCodeOnly":true,"registerCodeFolders":true}"#
        let older = try JSONDecoder().decode(CodeAgentFeatures.self, from: Data(legacy.utf8))
        precondition(!older.enableCodeBranches(child, persistent: false))
        precondition(!manual.contains("--allow-code-branches"))
        precondition(!older.registerRepository(grant, on: child, savedConnection: false))
        let unsupported = CodeAgentFeatures(version: 1, signedCodeWorkspace: true, requireCodeOnly: true,
                                            registerCodeFolders: false, registerCodeRepository: true,
                                            allowCodeSystemAccess: nil, allowCodeBranches: nil)
        precondition(!unsupported.registerRepository(grant, on: child, savedConnection: false))
        let features = CodeAgentFeatures(version: 1, signedCodeWorkspace: true, requireCodeOnly: true,
                                         registerCodeFolders: true, registerCodeRepository: true,
                                         allowCodeSystemAccess: true, allowCodeBranches: true)
        precondition(!features.supportsRegistration(checkOnly))
        precondition(!features.registerRepository(grant, on: Process(), savedConnection: false))
        precondition(!features.registerRepository(grant, on: child, savedConnection: true))
        precondition(child.arguments == manual)
        precondition(features.registerRepository(grant, on: child, savedConnection: false))
        precondition(child.arguments == manual + ["--require-code-only", "--register-code-folders"])
        precondition(child.arguments?.contains("--deny-gui") == true)
        precondition(child.arguments?.contains("--allow-code-system-access") == false)
        precondition(!features.enableCodeBranches(child, persistent: true))
        precondition(features.enableCodeBranches(child, persistent: false))
        precondition(child.arguments == manual + ["--require-code-only", "--register-code-folders", "--allow-code-branches"])
        let ordinary = Process()
        config.configure(ordinary, executable: config.root.appendingPathComponent("unused"))
        precondition(!features.enableCodeBranches(ordinary, persistent: false))
        let independent = Process()
        config.configure(independent, executable: config.root.appendingPathComponent("unused"), grant: grant)
        precondition(features.enableCodeBranches(independent, persistent: false))
        precondition(independent.arguments == manual + ["--require-code-only", "--allow-code-branches"])
        print("PASS extra branches require a fresh Code-only connection and remain independent of full access and sync")
        precondition(child.environment?["GITHUB_TOKEN"] == nil)
        print("PASS single-repository sync requires both capabilities, destination, check and fresh consent")
    }

    private static func verifyPublicationGrant(_ fixture: CodeGrant, cli: URL, store: URL) throws {
        try fixture.apply(revoke: false, executable: cli)
        let restored = try CodeGrant.read(fixture.handle, store: store)
        precondition(restored.details == fixture.details)
        precondition(CodeAgentFeatures.probe(cli)?.supportsRegistration(restored) == true)
        let adopted = store.deletingLastPathComponent().appendingPathComponent("export-adoption")
        let (source, consent) = try CodeGrant.inspect(fixture.config, store: adopted)
        precondition(source.details == fixture.details)
        try source.adopt(consent, store: adopted)
        let original = try String(contentsOf: fixture.config, encoding: .utf8)
        let destination = "\"githubRepository\":"
        let duplicate = original.replacingOccurrences(of: destination, with: destination + "\"other/repo\", " + destination)
        for changed in [duplicate, original.replacingOccurrences(of: "\"debug\": false", with: "\"debug\": true")] {
            precondition(changed != original)
            try Data(changed.utf8).write(to: fixture.config)
            precondition((try? CodeGrant.read(fixture.handle, store: store)) == nil)
            precondition((try? CodeGrant.inspect(fixture.config, store: adopted)) == nil)
        }
        let redirected = original.replacingOccurrences(of: "Example/Week_View", with: "Example/Other")
        try Data(redirected.utf8).write(to: fixture.config)
        precondition(CodeGrant.active(store: adopted).isEmpty)
        try Data(original.utf8).write(to: fixture.config)
        precondition(CodeGrant.active(store: adopted).first?.details == fixture.details)
        try fixture.apply(revoke: true, executable: cli)
        print("PASS real CLI GitHub grant, adoption, duplicate fields, debugger escalation and destination change")
    }

    private static func verifyFolder(_ repository: URL, cli: URL, store: URL) throws {
        let manager = FileManager.default
        let home = store.deletingLastPathComponent()
        let parent = home.appendingPathComponent("trusted projects", isDirectory: true)
        let trees = home.appendingPathComponent("folder worktrees", isDirectory: true)
        for url in [trees, parent] {
            try manager.createDirectory(at: url, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        }
        let group = try FolderGrant(folder: parent, store: store)
        precondition((try? FolderGrant(folder: store, store: store)) == nil)
        precondition((try? group.update(executable: cli, worktrees: parent)) == nil)
        let first = parent.appendingPathComponent("Calendar", isDirectory: true)
        let second = parent.appendingPathComponent("Widget", isDirectory: true)
        try manager.copyItem(at: repository, to: first)
        let stale = try group.update(executable: cli, worktrees: trees)
        precondition(stale.changes.count == 1 && !manager.fileExists(atPath: group.config.path))
        try manager.copyItem(at: repository, to: second)
        precondition((try? group.update(executable: cli, worktrees: trees, approved: stale)) == nil)
        let preview = try group.update(executable: cli, worktrees: trees)
        precondition(preview.changes.count == 2 && !preview.applied)
        _ = try group.update(executable: cli, worktrees: trees, approved: preview)
        precondition(FolderGrant.active(store: store) == [group])
        let child = Process()
        let access = try group.connection()
        try access.configure(child)
        let args = child.arguments ?? []
        precondition(args.contains(first.path) && args.contains(second.path) && args.contains(trees.path))
        precondition(!args.contains(parent.path) && args.contains("--deny-shell") && args.contains("--deny-gui"))
        precondition(args.contains("--require-code-only") && !args.contains("--register-code-folders"))
        precondition(access.supportsRegistration(executable: cli))
        precondition(!access.supportsRegistration(executable: trees))
        let capabilities = CodeAgentFeatures(version: 1, signedCodeWorkspace: true, requireCodeOnly: true,
                                             registerCodeFolders: true, registerCodeRepository: true,
                                             allowCodeSystemAccess: true, allowCodeBranches: true)
        precondition(!capabilities.supportsRegistration(access.repositories[0]))
        precondition(!capabilities.enableSystemAccess(Process(), persistent: false))
        precondition(!capabilities.enableSystemAccess(child, persistent: true))
        precondition(child.arguments == args)
        precondition(!capabilities.enableCodeBranches(child, persistent: true))
        precondition(capabilities.enableCodeBranches(child, persistent: false))
        precondition(child.arguments == args + ["--allow-code-branches"])
        precondition(capabilities.enableSystemAccess(child, persistent: false))
        precondition(child.arguments?.contains("--allow-code-system-access") == true)
        precondition(child.arguments?.contains("--require-code-only") == true)
        precondition(child.arguments?.contains("--deny-shell") == false && child.arguments?.contains("--deny-gui") == true)
        let optedIn = Process()
        try access.configure(optedIn, register: true)
        precondition(optedIn.arguments?.contains("--register-code-folders") == true)
        let saved = try Data(contentsOf: group.config)
        let elevated = String(decoding: saved, as: UTF8.self)
            .replacingOccurrences(of: "\"branch\":", with: "\"debug\":true,\"branch\":")
        try Data(elevated.utf8).write(to: group.config)
        precondition((try? access.configure(Process())) == nil)
        try saved.write(to: group.config)
        try manager.removeItem(at: first)
        precondition((try? group.connection()) == nil)
        let revoke = try group.update(executable: cli, worktrees: nil)
        precondition(revoke.changes.count == 2)
        _ = try group.update(executable: cli, worktrees: nil, approved: revoke)
        precondition(FolderGrant.active(store: store).isEmpty)
        print("PASS reviewed folder grants, stale approval, scoped roots, authority changes and partial deletion")
    }

    @MainActor static func verifyGrant(in repo: URL, readOnly: DeviceConfiguration) throws {
        let parent = CodeGrant.canonical(repo.deletingLastPathComponent()).appendingPathComponent(UUID().uuidString)
        let worktrees = parent.appendingPathComponent("work trees")
        let store = parent.appendingPathComponent("private")
        try FileManager.default.createDirectory(at: worktrees, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: parent) }
        func grant(_ name: String = "example", _ branch: String = "develop", _ root: URL? = nil,
                   _ check: String = "", _ image: String = "") throws -> CodeGrant {
            try CodeGrant(handle: name, repository: root ?? repo, worktrees: worktrees,
                          branch: branch, verification: (check, image), store: store)
        }
        precondition((try? grant("../test")) == nil)
        precondition((try? grant("repo", "--code-revoke")) == nil)
        precondition((try? grant("repo", "main", parent)) == nil)
        precondition((try? grant("repo", "main", nil, "node --test", "node:latest")) == nil)
        let allowed = try grant()
        precondition(!allowed.grantArguments.contains("--github-repository") && allowed.display.contains("GitHub export off"))
        let local = CommandLine.arguments.count == 3 ? URL(fileURLWithPath: CommandLine.arguments[2]) : repo
        let publication = try publicationGrant(repository: local, worktrees: worktrees, store: store)
        let configured = Process()
        let executable = repo.appendingPathComponent("unused")
        readOnly.configure(configured, executable: executable, grant: allowed)
        precondition(configured.environment?["PATH"] == _PATH_DEFPATH)
        let arguments = configured.arguments ?? []
        precondition(arguments.contains("--code-config") && arguments.contains("--deny-shell") &&
                     arguments.contains("--deny-gui") && !arguments.contains("--deny-write") &&
                     arguments.filter { $0 == "--allow-root" }.count == 2 &&
                     !arguments.contains(readOnly.key))
        let fixed = try grant("repo", "main", nil, "node --test", "node@sha256:" + String(repeating:"a",count:64))
        try verifyRepositorySync(publication, checkOnly: fixed, device: readOnly)
        precondition(fixed.grantArguments.contains("node --test"))
        let approvedCheck = Process()
        readOnly.configure(approvedCheck, executable: executable, grant: fixed)
        precondition(approvedCheck.environment?["PATH"] == "\(_PATH_DEFPATH):/usr/local/bin:/opt/homebrew/bin")
        print("PASS Code grant separation, permissions, handles, approved checks and pinned images")
        if CommandLine.arguments.count == 3 {
            let cli = URL(fileURLWithPath: CommandLine.arguments[1])
            try verifyPublicationGrant(publication, cli: cli, store: store)
            let fixture = try grant("example", "develop", local)
            try fixture.apply(revoke: false, executable: cli)
            try verifyFolder(local, cli: cli, store: store)
            precondition(CodeGrant.active(store: store).map(\.handle) == ["example"])
            let adopted = parent.appendingPathComponent("adoption")
            let (old, approved) = try CodeGrant.inspect(fixture.config, store: adopted)
            let journal = URL(fileURLWithPath: fixture.config.path + ".example.recent")
            let records = Data(#"[["12345678-1234-1234-1234-123456789000",1888888888888]]"#.utf8)
            try records.write(to: journal)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: journal.path)
            let lock = fixture.config.path + ".example.lock"
            precondition(FileManager.default.createFile(atPath: lock, contents: Data()))
            precondition((try? old.adopt(approved, store: adopted)) == nil)
            try FileManager.default.removeItem(atPath: lock)
            try old.adopt(approved, store: adopted)
            precondition((try? old.adopt(approved, store: adopted)) == nil)
            precondition(CodeGrant.active(store: adopted).first?.config == fixture.config)
            precondition((try? Data(contentsOf: journal)) == records)
            print("PASS idle-only adoption, duplicate rejected, original config and nonce history retained")
            let device = DeviceConfiguration(server: readOnly.endpoint.absoluteString,
                                             folder: URL(fileURLWithPath: fixture.details.repository),
                                             deviceKey: readOnly.key)!
            let remembered = try ReconnectProfile(device, grant: fixture, deviceID: "registered-test")
            precondition((try? remembered.validated(store: store)) != nil)
            let temporary = TemporaryVault()
            var state: ReconnectPolicy.State = .off
            let retries = ReconnectPolicy(vault: temporary, state: state) { state = $0 }
            try retries.remember(remembered)
            precondition(state == .enabled)
            precondition((try? retries.restart(expected: remembered, trustedPackage: false, store: store)) == nil)
            let different = try ReconnectProfile(device, grant: fixture, deviceID: "other")
            precondition((try? retries.restart(expected: different, trustedPackage: true, store: store)) == nil)
            let (next, grant) = try retries.restart(expected: remembered, trustedPackage: true, store: store)
            precondition(next.endpoint == device.endpoint && next.root == device.root &&
                         grant.config == fixture.config && grant.details.branch == "develop")
            temporary.locked = true
            precondition((try? retries.restart(expected: remembered, trustedPackage: true, store: store)) == nil)
            temporary.locked = false
            retries.pause()
            precondition(state == .paused)
            precondition((try? retries.restart(expected: remembered, trustedPackage: true, store: store)) == nil)
            let enabled = ReconnectPolicy(vault: temporary, state: .enabled) { value in
                preconditionFailure("Restart validation unexpectedly persisted \(value)")
            }
            print("PASS signature, device, Keychain, manual pause and exact grant restart checks")
            precondition((try? fixture.apply(revoke: false, executable: cli)) == nil)
            try fixture.apply(revoke: true, executable: cli)
            precondition(CodeGrant.active(store: store).isEmpty)
            precondition(CodeGrant.active(store: adopted).isEmpty)
            precondition((try? remembered.validated(store: store)) == nil)
            precondition((try? enabled.restart(expected: remembered, trustedPackage: true, store: store)) == nil)
            try fixture.apply(revoke: false, executable: cli)
            precondition((try? remembered.validated(store: store)) == nil)
            precondition(CodeGrant.active(store: adopted).isEmpty)
            precondition((try? enabled.restart(expected: remembered, trustedPackage: true, store: store)) == nil)
            try fixture.apply(revoke: true, executable: cli)
            print("PASS revoked and reissued grant rejected for saved connection")
            print("PASS disposable CLI grant, duplicate prevention, rediscovery and revocation")
        }
    }

    static func run(listenerRequirement: String, peerRequirement: String, user: uid_t = geteuid(),
                    version: Int = 1, updates: Bool = false, expect: String) {
        let listener = NSXPCListener.anonymous()
        let checks = DispatchSemaphore(value: 0)
        let host = AgentIPC(listener: listener, requirement: listenerRequirement, version: "1.0.0", user: user) {
            checks.signal()
        }
        host.update("registered")
        host.start()
        defer { host.stop() }
        let client = NSXPCConnection(listenerEndpoint: listener.endpoint)
        client.remoteObjectInterface = NSXPCInterface(with: AgentStatus.self)
        client.setCodeSigningRequirement(peerRequirement)
        client.resume()
        defer { client.invalidate() }
        let completed = DispatchSemaphore(value: 0)
        let status = client.remoteObjectProxyWithErrorHandler { _ in
            precondition(expect == "denied")
            completed.signal()
        } as! AgentStatus
        let callback: (String, String) -> Void = { v, result in
            precondition(result == expect && v == (version == 1 ? "1.0.0" : ""))
            completed.signal()
        }
        if updates { status.requestUpdateCheck(version, reply: callback) }
        else { status.status(version, reply: callback) }
        precondition(completed.wait(timeout: .now() + 4) == .success)
        precondition((checks.wait(timeout: .now()) == .success) == (expect == "requested"))
        print("PASS XPC", expect)
    }
}
