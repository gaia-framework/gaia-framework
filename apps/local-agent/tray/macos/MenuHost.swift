import AppKit
import ServiceManagement

@main @MainActor
final class MenuHost: NSObject, NSApplicationDelegate {
    private let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "preview"
    private let icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let service = SMAppService.agent(plistName: "org.gaiaframework.LocalAgent.plist")
    private var channel: AgentIPC?
    private var process: Process?
    private var server = ""
    private var repository = ""
    private var state = "idle"
    private var lockFile: FileHandle?
    private var lastUpdate: Date?
    private var quitting = false
    private var configuring = false
    private var activeGrant: String?
    private let reconnect = ReconnectPolicy.signed()
    private var warning: String?
    private var restartBudget = ChildRestartBudget()
    private var pendingRestart: Task<Void, Never>?
    private let feed = UpdateFeed.trusted()
    private var candidate: AgentUpdate?
    private var checking = false
    private var updateLabel = "No update check yet"
    private var lastCheck: Date?
    private var automatic: Task<Void,Never>?
    private var automated: Bool { UserDefaults.standard.bool(forKey: "automaticAgentUpdates") }
    private var canInstall: Bool { process == nil && !configuring && pendingRestart == nil && !quitting }
    private var policy: UpdatePolicy { .managed() }
    private var allowedToStart: Bool {
        do { return policy.permitsRuntime(version, record: try feed?.floor()) }
        catch { return false }
    }

    private func installHold(_ candidate: AgentUpdate) -> UpdatePolicy.Hold? {
        do { return policy.hold(for: candidate.version, record: try feed?.floor()) }
        catch { return .invalid }
    }

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = MenuHost()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_: Notification) {
        guard geteuid() != 0, takeUserLock() else { NSApp.terminate(nil); return }
        if CommandLine.arguments.contains("--managed"), let team = AgentSigning.team() {
            let request: (@Sendable () -> Void)?
            if feed != nil && !policy.external {
                request = { [weak self] in Task { @MainActor [weak self] in self?.check(manual: false) } }
            } else { request = nil }
            channel = AgentIPC(listener: .init(machServiceName: AgentIPC.name),
                               requirement: AgentSigning.codeRequirement(for: team), version: version,
                               requestCheck: request)
            channel?.start()
        }
        refresh("idle")
        if allowedToStart && reconnect?.state == .enabled { resumeConnection() }
        configureChecks()
    }

    private func takeUserLock() -> Bool {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("org.gaiaframework.LocalAgent.lock")
        let descriptor = open(file.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { return false }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { return false }
        lockFile = handle
        return true
    }

    private func refresh(_ next: String) {
        state = next
        lastUpdate = Date()
        redraw()
    }

    private func redraw() {
        let eligible = allowedToStart
        let next = eligible || process != nil ? state : "attention"
        channel?.update(next)
        let live = next == "registered"
        let title = next == "attention" ? "Action needed" : next.capitalized
        let full = process?.arguments?.contains("--allow-code-system-access") == true
        let connectionSymbol = live ? "desktopcomputer.and.arrow.down" : "desktopcomputer"
        let symbol = full ? "exclamationmark.shield.fill" : connectionSymbol
        let name = full ? "GAIA Local Agent · Full access enabled" : "GAIA Local Agent"
        icon.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
        icon.button?.toolTip = name + " · " + title
        let menu = NSMenu()
        menu.autoenablesItems = false
        func add(_ label: String, _ action: Selector? = nil) {
            let item = menu.addItem(withTitle: label, action: action, keyEquivalent: "")
            item.target = self
            item.isEnabled = action != nil
        }
        add("GAIA Local Agent \(version) · \(title)")
        if !eligible { add("Update required before starting new connections") }
        if let warning { add(warning) }
        if let stamp = lastUpdate { add("Last event " + stamp.formatted(date: .omitted, time: .standard)) }
        if process != nil {
            if full { add("Full access enabled · Disconnect to revoke") }
            if process?.arguments?.contains("--allow-code-branches") == true {
                add("Other local branches enabled · Disconnect to revoke")
            }
            add(server)
            add(activeGrant.map { "Code worktrees · " + $0 } ?? ("Read only · " + repository))
            if reconnect?.state == .enabled { add("Reconnect on open · On") }
            add(reconnect?.state == .enabled ? "Disconnect and forget…" : "Disconnect…", #selector(disconnect))
        } else if pendingRestart != nil {
            add("Cancel restart", #selector(cancelRestart))
        } else if let reconnect, reconnect.state != .off, !configuring {
            if eligible && reconnect.state != .removalPending {
                add("Resume saved connection", #selector(resumeConnection))
            }
            add("Forget saved connection…", #selector(forgetConnection))
        } else if !configuring {
            if eligible {
                add("Connect read-only repository…", #selector(connectReadOnly))
                menu.addItem(.separator())
                add("Grant Code repository…", #selector(grantRepository))
                add("Grant Code folder…", #selector(grantFolder))
                add("Adopt existing Code grant…", #selector(adoptRepository))
            }
            for group in FolderGrant.active() {
                let entry = menu.addItem(withTitle: "Folder · \(group.folder.lastPathComponent)", action: nil, keyEquivalent: "")
                entry.toolTip = group.folder.path
                let options = NSMenu()
                func option(_ title: String, _ selector: Selector) {
                    let item = options.addItem(withTitle: title, action: selector, keyEquivalent: "")
                    item.target = self
                    item.representedObject = group
                }
                if eligible {
                    option("Connect for Code…", #selector(connectFolder(_:)))
                    option("Review new repositories…", #selector(rescanFolder(_:)))
                    option("Manual linking instructions…", #selector(folderInstructions(_:)))
                }
                option("Revoke folder grants…", #selector(revokeFolder(_:)))
                entry.submenu = options
            }
            for grant in CodeGrant.active() {
                let entry = menu.addItem(withTitle: "\(grant.handle) · \(grant.details.branch)", action: nil, keyEquivalent: "")
                let options = NSMenu()
                for (title, selector) in [("Connect for Code…", #selector(connectGrant(_:))), ("Revoke grant…", #selector(revokeGrant(_:)))] {
                    if !eligible && selector == #selector(connectGrant(_:)) { continue }
                    let command = options.addItem(withTitle: title, action: selector, keyEquivalent: "")
                    command.target = self
                    command.representedObject = grant.handle
                }
                entry.submenu = options
            }
        }
        menu.addItem(.separator())
        add(channel == nil ? "Desktop status unavailable" : "Desktop status enabled")
        if policy.external {
            add(UpdatePolicy.Hold.external.message)
        } else if let feed {
            add("Updates · " + feed.channel.capitalized + " · " + updateLabel)
            if !checking && !configuring {
                add("Check for updates", #selector(manualCheck))
                add(automated ? "Disable daily checks" : "Check daily", #selector(toggleChecks))
                if let candidate {
                    if let hold = installHold(candidate) {
                        add(hold.message)
                    } else if canInstall {
                        add("Review update to " + candidate.version + "…", #selector(install))
                    } else { add("Finish work and disconnect before updating") }
                }
            }
        } else { add("Updates managed outside this app") }
        if AgentSigning.team() != nil && process == nil && !configuring && pendingRestart == nil {
            switch service.status {
            case .enabled: add("Disable login startup…", #selector(toggleStartup))
            case .requiresApproval: add("Review login permission…", #selector(reviewPermission))
            default: add("Enable at login…", #selector(toggleStartup))
            }
        }
        add("Quit GAIA Local Agent", #selector(quit))
        icon.menu = menu
    }

    @objc private func reviewPermission() { SMAppService.openSystemSettingsLoginItems() }

    private func configureChecks() {
        automatic?.cancel()
        guard automated, feed != nil, !policy.external else { return }
        automatic = Task { [weak self] in
            while !Task.isCancelled {
                self?.check(manual: false)
                do { try await Task.sleep(for: .seconds(86400)) } catch { return }
            }
        }
    }

    @objc private func toggleChecks() {
        UserDefaults.standard.set(!automated, forKey: "automaticAgentUpdates")
        configureChecks()
        redraw()
    }

    @objc private func manualCheck() { check(manual: true) }

    private func check(manual: Bool) {
        guard let feed, !policy.external, !quitting, !checking, !configuring else { return }
        if !manual, let lastCheck, Date().timeIntervalSince(lastCheck) < 300 { return }
        checking = true
        lastCheck = Date()
        candidate = nil
        updateLabel = "Checking…"
        redraw()
        Task {
            do {
                candidate = try await feed.check(installed: version)
                updateLabel = candidate.map { "Version \($0.version) available" } ?? "Up to date"
            } catch AgentUpdate.Issue.transport {
                updateLabel = "Check failed"
            } catch is URLError {
                updateLabel = "Connection unavailable"
            } catch {
                updateLabel = "Couldn’t verify this release"
            }
            checking = false
            if pendingRestart != nil && !allowedToStart { cancelRestart() }
            redraw()
        }
    }

    @objc private func install() {
        guard let feed, let candidate, !checking, canInstall, installHold(candidate) == nil,
              confirm("Review version \(candidate.version)?",
                      "Finish any work in other Mac accounts first. GAIA verifies the update and opens Apple Installer, then quits. Confirm installation there. Your repository grants and login preferences stay in place."),
              !checking, canInstall, installHold(candidate) == nil else { redraw(); return }
        configuring = true
        updateLabel = "Verifying package…"
        redraw()
        Task {
            var staged: URL?
            do {
                // Recheck after consent. A superseding release needs its own decision.
                guard let current = try await feed.check(installed: version),
                      current.version == candidate.version, current.sha256 == candidate.sha256,
                      current.size == candidate.size, installHold(current) == nil else { throw AgentUpdate.Issue.invalid }
                let package = try await feed.stage(current)
                staged = package
                guard !quitting, process == nil, pendingRestart == nil, current.valid(at: Date()),
                      AgentSigning.trustedPackage(), installHold(current) == nil else { throw AgentUpdate.Issue.busy }
                // Never open a third-party application registered for packages.
                let installer = URL(fileURLWithPath: NSOpenStepRootDirectory(), isDirectory: true)
                    .appendingPathComponent("System/Library/CoreServices/Installer.app", isDirectory: true)
                _ = try await NSWorkspace.shared.open([package], withApplicationAt: installer, configuration: .init())
                configuring = false
                NSApp.terminate(nil)
            } catch {
                if let staged { try? FileManager.default.removeItem(at: staged.deletingLastPathComponent()) }
                self.candidate = nil
                configuring = false
                updateLabel = "Update stopped"
                redraw()
                notify("The package could not be verified or opened. The current installation is unchanged.")
            }
        }
    }

    @objc private func toggleStartup() {
        guard process == nil, AgentSigning.team() != nil else { return }
        let disable = service.status == .enabled
        guard confirm(disable ? "Disable login startup?" : "Start this menu at login?",
                      "Changes apply at the next login. This menu will close. Only a connection you explicitly saved can start automatically.") else { return }
        do {
            if disable { try service.unregister() } else { try service.register() }
            if service.status == .requiresApproval { reviewPermission() }
            NSApp.terminate(nil)
        } catch { notify("Couldn’t change login startup. Check System Settings.") }
    }

    @objc private func resumeConnection() {
        guard allowedToStart, process == nil, !configuring, pendingRestart == nil, let reconnect else { return }
        do {
            guard AgentSigning.trustedPackage() else { throw ReconnectProfile.Issue.invalid }
            let profile = try reconnect.resume()
            let (config, grant) = try profile.validated()
            restartBudget = ChildRestartBudget()
            launch(config, grant: grant, saved: profile)
        } catch {
            reconnect.pause()
            warning = "Check the installed app, Keychain, folders and grant."
            refresh("attention")
        }
    }

    @objc private func cancelRestart() {
        pendingRestart?.cancel()
        pendingRestart = nil
        reconnect?.pause()
        warning = nil
        refresh("stopped")
    }

    private func scheduleRestart(after seconds: Int, expected: ReconnectProfile) {
        guard pendingRestart == nil, let reconnect else { return }
        guard allowedToStart else { cancelRestart(); return }
        warning = "Agent exited unexpectedly. Restart \(restartBudget.attempts) of \(restartBudget.limit) in \(seconds)s."
        pendingRestart = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            let trusted = await Task.detached { AgentSigning.trustedPackage() }.value
            guard !Task.isCancelled, let self, !self.quitting, self.process == nil else { return }
            self.pendingRestart = nil
            guard self.allowedToStart else { self.cancelRestart(); return }
            do {
                let (config, grant) = try reconnect.restart(expected: expected, trustedPackage: trusted)
                self.launch(config, grant: grant, saved: expected)
            } catch {
                reconnect.pause()
                self.warning = "Restart paused. Check the installed app, Keychain and grant."
                self.refresh("attention")
            }
        }
        refresh("reconnecting")
    }

    @objc private func forgetConnection() {
        guard process == nil, confirm("Forget this connection?", "Remove its device key from Keychain. Server enrollment and repository grants will remain.") else { return }
        forget()
        refresh(warning == nil ? "idle" : "attention")
    }

    private func forget() {
        warning = nil
        do { try reconnect?.forget() }
        catch { warning = "Reconnect disabled. Unlock Keychain and retry removal." }
    }

    @objc private func connectReadOnly() {
        guard allowedToStart, process == nil, !configuring else { return }
        NSApp.activate(ignoringOtherApps: true)
        if let folder = choose("Choose a Git repository to share for reading") { connect(folder, grant: nil) }
    }

    private func choose(_ title: String) -> URL? {
        let picker = NSOpenPanel()
        picker.title = title
        picker.canChooseDirectories = true
        picker.canChooseFiles = false
        picker.allowsMultipleSelection = false
        return picker.runModal() == .OK ? picker.url : nil
    }

    @objc private func adoptRepository() {
        guard allowedToStart, canInstall, let folder = choose("Choose the private folder containing grants.json") else { return }
        do {
            let (grant, approved) = try CodeGrant.inspect(CodeGrant.canonical(folder).appendingPathComponent("grants.json"))
            guard confirmGrant("Link this existing CLI grant?", grant,
                "\n\nStop the previous helper first. The original signing key, approval and audit history stay in this folder. Revoking in this menu also revokes CLI access. This won’t connect automatically."),
                allowedToStart, canInstall else { return }
            try grant.adopt(approved)
            redraw()
        } catch {
            notify("Choose an idle, private folder with a single valid Code grant. A name already in use can’t be adopted.")
        }
    }

    @objc private func grantRepository() {
        guard allowedToStart, process == nil, !configuring else { return }
        NSApp.activate(ignoringOtherApps: true)
        guard let root = choose("Choose a trusted Git repository"),
              let worktrees = choose("Choose a private worktree folder outside the repository") else { return }
        let form = NSAlert()
        form.messageText = "Grant a repository to GAIA Code"
        form.informativeText = "Choose a lowercase name and an existing local branch. "
            + "GitHub export requires a fixed check in a pinned Docker image. "
            + "Enter the exact GitHub owner/repo or leave it empty to keep export off. Never enter secrets."
        func input(_ title: String) -> NSTextField {
            let field = NSTextField(string: "")
            field.placeholderString = title
            field.setAccessibilityLabel(title)
            field.widthAnchor.constraint(equalToConstant: 370).isActive = true
            return field
        }
        let name = input("Grant name")
        let branch = input("Base branch")
        let check = input("Check command (optional)")
        let image = input("Image@sha256:digest (if using checks)")
        let github = input("GitHub owner/repo (optional)")
        let stack = NSStackView(views: [name, branch, check, image, github])
        stack.orientation = .vertical
        stack.frame = NSRect(origin: .zero, size: stack.fittingSize)
        form.accessoryView = stack
        form.window.initialFirstResponder = name
        form.addButton(withTitle: "Review")
        form.addButton(withTitle: "Cancel")
        guard form.runModal() == .alertFirstButtonReturn else { return }
        let destination = github.stringValue
        guard let grant = try? CodeGrant(handle: name.stringValue, repository: root, worktrees: worktrees,
            branch: branch.stringValue, verification: (check.stringValue, image.stringValue),
            githubRepository: destination.isEmpty ? nil : destination) else {
            notify("Use a lowercase name, a branch and separate folders. A check requires a pinned Docker image. "
                + "GitHub export also requires a check and owner/repo without a URL or .git suffix.")
            return
        }
        guard confirmGrant("Grant access to this checkout?", grant,
            "\n\nAfter linking and connecting, GAIA can read repository data, create worktrees, edit files and make approved Git changes. Choose only trusted projects.") else { return }
        change(grant, revoke: false)
    }

    private func choice(_ sender: NSMenuItem) -> CodeGrant? {
        guard process == nil, !configuring, let handle = sender.representedObject as? String,
              let grant = try? CodeGrant.read(handle) else { return nil }
        return grant
    }

    @objc private func connectGrant(_ sender: NSMenuItem) {
        guard allowedToStart, let grant = choice(sender) else { return }
        connect(URL(fileURLWithPath: grant.details.repository), grant: grant)
    }

    @objc private func revokeGrant(_ sender: NSMenuItem) {
        guard let grant = choice(sender), confirm("Revoke this local grant?",
            grant.display + "\n\nNew operations will be denied. Existing worktrees and changes remain on disk.") else { return }
        change(grant, revoke: true)
    }

    private func change(_ grant: CodeGrant, revoke: Bool) {
        guard revoke || allowedToStart else { redraw(); return }
        let executable = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/gaia-local-agent")
        configuring = true
        refresh("configuring")
        Task {
            let result = await Task.detached { try grant.apply(revoke: revoke, executable: executable) }.result
            configuring = false
            refresh("idle")
            switch result {
            case .success:
                if revoke {
                    notify("Grant revoked. Remove the matching target on the server.")
                } else if CodeAgentFeatures.probe(executable)?.supportsRegistration(grant) == true {
                    notify("Grant saved. Choose Connect for Code to sync this repository with a trusted server, "
                        + "or link the configuration manually.\n\n\(grant.config.path)")
                } else {
                    notify("Grant saved. Link this configuration on the trusted host, then choose Connect for Code in the menu.\n\n\(grant.config.path)")
                }
            case .failure:
                notify("Couldn’t update the grant. Check the name, local branch, Git configuration and folder permissions.")
            }
        }
    }

    private func connect(_ folder: URL, grant: CodeGrant?, group: FolderGrant.Connection? = nil) {
        let prompt = NSAlert()
        prompt.messageText = "Connect a registered device"
        prompt.informativeText = "Use the HTTPS server that issued the key. Saving a connection in Keychain lets this Mac reconnect when the menu opens."
        let server = NSTextField(string: "")
        let exampleHost = "gaia.example.com"
        server.placeholderString = "https://\(exampleHost)\(DeviceConfiguration.apiPath)"
        let key = NSSecureTextField(string: "")
        key.placeholderString = "Device key"
        let remember = NSButton(checkboxWithTitle: "Save in Keychain and reconnect on open", target: nil, action: nil)
        remember.state = .off
        remember.isEnabled = group == nil && reconnect?.state == .off
        if reconnect == nil { remember.title = "Signed build required for automatic reconnect" }
        if group != nil {
            prompt.informativeText = "Use the HTTPS server that issued the key. Review the repositories before connecting."
            remember.title = "Folder connections are temporary"
        }
        let binary = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/gaia-local-agent")
        let full = NSButton(checkboxWithTitle: "Offer full access for this connection only", target: nil, action: nil)
        full.state = .off
        let features = grant != nil || group != nil ? CodeAgentFeatures.probe(binary) : nil
        let offersFull = features?.allowCodeSystemAccess == true
        let branches = NSButton(checkboxWithTitle: "Offer other local branches for this connection", target: nil, action: nil)
        branches.state = .off
        let offersBranches = features?.allowCodeBranches == true
        var fields: [NSView] = [server, key, remember]
        if offersBranches { fields.append(branches) }
        if offersFull { fields.append(full) }
        let stack = NSStackView(views: fields)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.frame = NSRect(x: 0, y: 0, width: 360, height: 96 + 34 * CGFloat(fields.count - 3))
        server.widthAnchor.constraint(equalToConstant: 360).isActive = true
        key.widthAnchor.constraint(equalToConstant: 360).isActive = true
        prompt.accessoryView = stack
        prompt.window.initialFirstResponder = server
        prompt.addButton(withTitle: "Review")
        prompt.addButton(withTitle: "Cancel")
        guard prompt.runModal() == .alertFirstButtonReturn else { return }
        guard let config = DeviceConfiguration(server: server.stringValue, folder: folder, deviceKey: key.stringValue) else {
            notify("Choose a repository root with a .git directory, a trusted HTTPS /api/v1 endpoint and a device key.")
            return
        }
        key.stringValue = ""
        let systemAccess = offersFull && full.state == .on
        let otherBranches = offersBranches && branches.state == .on
        if (systemAccess || otherBranches) && remember.state == .on {
            notify("Other local branches and full access are temporary. Turn off Save in Keychain before enabling either option.")
            return
        }
        var syncRepositories = false
        if let group {
            guard let choice = Self.reviewConnection(group, endpoint: config.endpoint,
                supported: group.supportsRegistration(executable: binary), systemAccess: systemAccess) else { return }
            syncRepositories = choice
        } else if let grant {
            guard config.root.path == grant.details.repository,
                  let choice = reviewRepository(grant, endpoint: config.endpoint,
                      supported: features?.supportsRegistration(grant) == true, systemAccess: systemAccess) else { return }
            syncRepositories = choice
        } else {
            guard confirm("Allow reading this repository?",
                "\(config.endpoint.absoluteString)\n\(config.root.path)\n\nAuthorized device actions can read files, including untracked files and secrets in this folder. Writing, shell and GUI access are disabled.") else { return }
        }
        if otherBranches {
            let source = group.map { "\($0.repositories.count) approved repositories" } ?? config.root.lastPathComponent
            guard confirm("Allow other local branches?",
                "\(config.endpoint.absoluteString)\n\(source)\n\nThe server can list local branch names and start work from their committed files, including unpublished work. Existing repository and task permissions still apply. Disconnect to stop offering these branches.",
                action: "Allow for this connection") else { return }
        }
        if systemAccess && !Self.confirmSystemAccess(server: config.endpoint) { return }
        restartBudget = ChildRestartBudget()
        launch(config, grant: grant, remember: remember.state == .on && remember.isEnabled,
               group: group, consent: CodeConsent(syncRepositories: syncRepositories,
                                                  systemAccess: systemAccess, otherBranches: otherBranches))
    }

    // Explicit choices apply to this launch only. Reconnect starts with every option off.
    private struct CodeConsent {
        var syncRepositories = false
        var systemAccess = false
        var otherBranches = false
    }

    private func launch(_ config: DeviceConfiguration, grant: CodeGrant?, remember: Bool = false,
                        saved: ReconnectProfile? = nil, group: FolderGrant.Connection? = nil,
                        consent: CodeConsent = CodeConsent()) {
        guard allowedToStart else { redraw(); return }
        guard process == nil, pendingRestart == nil, !configuring else { return }
        if let grant {
            guard let checked = try? CodeGrant.read(grant.handle), checked == grant else {
                notify("The approved repository changed. Review the current grant before connecting.")
                return
            }
        }
        warning = nil
        let child = Process()
        let binary = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/gaia-local-agent")
        config.configure(child, executable: binary, grant: grant)
        if let group {
            guard grant == nil, !remember, saved == nil,
                  config.root.path == group.repositories.first?.details.repository,
                  (try? group.configure(child, register: consent.syncRepositories)) != nil else {
                notify("Folder access changed. Review the selected repositories again before connecting.")
                return
            }
        } else if consent.syncRepositories {
            guard let grant, CodeAgentFeatures.probe(binary)?.registerRepository(
                grant, on: child, savedConnection: saved != nil) == true else {
                notify("Repository sync is unavailable. Review the selected grant and agent version before connecting.")
                return
            }
        }
        if consent.otherBranches {
            guard grant != nil || group != nil,
                  CodeAgentFeatures.probe(binary)?.enableCodeBranches(child, persistent: remember || saved != nil) == true else {
                notify("Other branches are unavailable. Review the agent version and use a temporary Code connection.")
                return
            }
        }
        if consent.systemAccess {
            guard CodeAgentFeatures.probe(binary)?.enableSystemAccess(child, persistent: remember || saved != nil) == true else {
                notify("Full access is unavailable. Review the agent version and use a temporary Code connection.")
                return
            }
        }
        if let saved { child.environment?["LOCAL_AGENT_DEVICE_ID"] = saved.deviceID }
        let pipe = Pipe()
        child.standardOutput = pipe
        do {
            try child.run()
            process = child
            activeGrant = grant?.handle ?? group.map { "\($0.repositories.count) repositories" }
            server = config.endpoint.absoluteString
            repository = config.root.lastPathComponent
            refresh("connecting")
            Task {
                var pendingEnrollment = remember
                var profile = saved
                var identity = saved?.deviceID
                var registered = false
                var terminalFailure = false
                do {
                    for try await line in pipe.fileHandleForReading.bytes.lines {
                        guard process === child else { return }
                        guard state != "disconnecting", let event = ConnectionEvent.parse(line),
                              let next = event.displayState else { continue }
                        if event.permanent || (next == "registered" && identity != nil && event.deviceId != identity) {
                            terminalFailure = true
                            reconnect?.pause()
                            warning = "Check enrollment and device credentials before reconnecting."
                            refresh("attention")
                            if child.isRunning { child.terminate() }
                            break
                        }
                        if next == "registered" {
                            identity = event.deviceId
                            registered = identity?.isEmpty == false
                            if pendingEnrollment, let id = event.deviceId {
                                pendingEnrollment = false
                                do {
                                    let accepted = try ReconnectProfile(config, grant: grant, deviceID: id)
                                    try reconnect?.remember(accepted)
                                    profile = accepted
                                }
                                catch { warning = "Couldn’t save connection. Temporary access only." }
                            }
                        }
                        if next == "stopped" { terminalFailure = true }
                        refresh(next)
                    }
                } catch {
                    terminalFailure = true
                    if child.isRunning { child.terminate() }
                }
                await Task.detached { child.waitUntilExit() }.value
                guard process === child else { return }
                process = nil
                let stopping = quitting || state == "disconnecting"
                if let profile, grant != nil,
                   let delay = restartBudget.next(reason: child.terminationReason, status: child.terminationStatus,
                       registered: registered, optedIn: reconnect?.state == .enabled,
                       stopping: stopping, terminalFailure: terminalFailure) {
                    scheduleRestart(after: delay, expected: profile)
                    return
                }
                if !stopping, warning == nil, profile != nil {
                    warning = restartBudget.attempts == restartBudget.limit
                        ? "Restart limit reached. Review the agent before resuming."
                        : "Agent stopped. Check the connection before resuming."
                }
                if !quitting { reconnect?.pause() }
                let finalState = state == "disconnecting" ? "idle" : "stopped"
                refresh(warning != nil ? "attention" : finalState)
                if quitting {
                    channel?.stop()
                    NSApp.reply(toApplicationShouldTerminate: true)
                }
            }
        } catch {
            reconnect?.pause()
            warning = "Couldn’t launch the packaged Local Agent."
            refresh("attention")
        }
    }

    @objc private func disconnect() {
        guard let process, process.isRunning, confirm("Disconnect this device?", "Active requests may be interrupted. Saved reconnect credentials will be removed. Server enrollment will remain valid.") else { return }
        forget()
        refresh("disconnecting")
        if process.isRunning { process.terminate() }
    }

    @objc private func quit() { NSApp.terminate(nil) }

    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
        if configuring { return .terminateCancel }
        if pendingRestart != nil { cancelRestart() }
        if let process, process.isRunning {
            guard confirm("Stop the Local Agent?", "This interrupts the connection. Check any unfinished requests before retrying.") else { return .terminateCancel }
            quitting = true
            refresh("disconnecting")
            process.terminate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
                guard let self, self.quitting, self.process === process else { return }
                self.quitting = false
                NSApp.reply(toApplicationShouldTerminate: false)
                self.notify("Stop has not been confirmed. The agent menu will stay open.")
            }
            return .terminateLater
        }
        channel?.stop()
        return .terminateNow
    }

    private func reviewRepository(_ grant: CodeGrant, endpoint: URL, supported: Bool, systemAccess: Bool) -> Bool? {
        let scope = systemAccess ? "Full access requires a separate confirmation. Desktop control stays off."
            : "Only signed Code worktree actions are enabled. No unrestricted terminal or desktop control."
        let title = "Connect this Code grant?"
        guard supported, let destination = grant.details.githubRepository else {
            return confirmGrant(title, grant, "\n\n" + scope, server: endpoint) ? false : nil
        }
        let consent = NSButton(checkboxWithTitle: "Sync this repository with the server", target: nil, action: nil)
        consent.state = .off
        let message = """
            \(endpoint.absoluteString)

            \(scope)

            Sync sends \(destination) for automatic matching, plus the repository name, branch, handle, \
            grant revision, check availability and path fingerprint. Server policy and your linked GitHub \
            account permissions apply. Sync excludes local Git credentials. This choice lasts for this connection only.
            """
        guard Self.folderReview(title, message, text: grant.display, action: "Allow GitHub export",
                                consent: consent, detailsHeight: 220)
            else { return nil }
        return consent.state == .on
    }

    private func confirmGrant(_ title: String, _ grant: CodeGrant, _ explanation: String, server: URL? = nil) -> Bool {
        let endpoint = server.map { $0.absoluteString + "\n\n" } ?? ""
        let action = grant.details.githubRepository == nil ? "Continue" : "Allow GitHub export"
        return confirm(title, endpoint + grant.display + explanation, action: action)
    }

    private func confirm(_ title: String, _ details: String, action: String = "Continue") -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = details
        alert.addButton(withTitle: action).keyEquivalent = ""
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\r"
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func notify(_ text: String) {
        let alert = NSAlert()
        alert.messageText = text
        alert.runModal()
    }
}

extension MenuHost {
    @objc private func grantFolder() {
        guard allowedToStart, canInstall else { return }
        NSApp.activate(ignoringOtherApps: true)
        guard let folder = choose("Choose a parent folder containing trusted Git repositories") else { return }
        guard let group = try? FolderGrant(folder: folder) else {
            notify("Choose a dedicated projects folder outside the agent’s configuration. Do not use your home folder.")
            return
        }
        reviewFolder(group, revoke: false)
    }

    @objc private func rescanFolder(_ sender: NSMenuItem) {
        guard let group = sender.representedObject as? FolderGrant else { return }
        reviewFolder(group, revoke: false)
    }

    @objc private func revokeFolder(_ sender: NSMenuItem) {
        guard let group = sender.representedObject as? FolderGrant else { return }
        reviewFolder(group, revoke: true)
    }

    @objc private func connectFolder(_ sender: NSMenuItem) {
        guard allowedToStart, canInstall, let group = sender.representedObject as? FolderGrant else { return }
        guard let connection = try? group.connection(), let first = connection.repositories.first else {
            notify("Couldn’t verify all repositories. Check the grants, paths and permissions before connecting.")
            return
        }
        connect(URL(fileURLWithPath: first.details.repository), grant: nil, group: connection)
    }

    private func reviewFolder(_ group: FolderGrant, revoke: Bool) {
        guard canInstall, revoke || allowedToStart else { return }
        let selected = revoke ? nil : choose("Choose a private worktree folder outside the projects folder")
        guard revoke || selected != nil else { return }
        let worktrees = selected.map(CodeGrant.canonical)
        let binary = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/gaia-local-agent")
        configuring = true
        refresh("configuring")
        Task {
            defer {
                configuring = false
                refresh("idle")
            }
            do {
                let preview = try await Task.detached {
                    try group.update(executable: binary, worktrees: worktrees)
                }.value
                guard !quitting else { return }
                guard !preview.changes.isEmpty else {
                    Self.folderReview("No changes available", group.folder.path, text: preview.summary, action: nil)
                    return
                }
                let message = revoke
                    ? "These grants will stop working. Existing worktrees, separate grants and audit records remain."
                    : "Only available repositories will be added. When linked and connected, GAIA can read these repositories, "
                      + "edit worktrees and make approved Git changes. No shell, desktop or GitHub export. "
                      + "Review new clones separately.\n\nWorktrees: \(worktrees?.path ?? "")"
                let title = revoke ? "Revoke folder grants?" : "Grant access to these repositories?"
                let action = (revoke ? "Revoke" : "Grant") + " (\(preview.changes.count))"
                guard Self.folderReview(title, group.folder.path + "\n\n" + message, text: preview.summary, action: action),
                      !quitting, revoke || allowedToStart else { return }
                _ = try await Task.detached {
                    try group.update(executable: binary, worktrees: worktrees, approved: preview)
                }.value
                if revoke {
                    notify("Folder grants revoked. Remove matching targets from the server separately.")
                } else {
                    notify("Access saved. Choose Connect for Code in the folder menu to review and sync "
                        + "these repositories with your trusted server. Manual linking is available if needed.")
                }
            } catch {
                notify("Couldn’t update folder access. Check the repository list and private folder permissions, then review again.")
            }
        }
    }

    @objc private func folderInstructions(_ sender: NSMenuItem) {
        guard let group = sender.representedObject as? FolderGrant else { return }
        showLinking(group)
    }

    private func showLinking(_ group: FolderGrant) {
        let command = """
            node apps/code-frontend/tools/repository.ts link-folder CONFIG GROUP AGENT_CONFIG FOLDER OWNER_ID DEVICE_ID LABEL

            AGENT_CONFIG: \(group.config.path)
            FOLDER: \(group.folder.path)
            """
        Self.folderReview("Manually link repositories",
            "From the trusted Framework checkout, fill in the arguments below. Use a lowercase group name and quote paths. "
            + "Review the preview before adding --apply. Keep the configuration and keys private. "
            + "Then choose Connect for Code in the folder menu.", text: command, action: nil)
    }

    // nil means cancelled. Connections are temporary and consent never persists across launches.
    private static func confirmSystemAccess(server: URL) -> Bool {
        let warning = NSAlert()
        warning.alertStyle = .warning
        warning.messageText = "Offer full access on this Mac?"
        warning.informativeText = "\(server.absoluteString)\n\nAuthorized tasks can run arbitrary commands as you, "
            + "read and change files outside these repositories and use your credentials, including GitHub credentials. "
            + "This can bypass repository and publishing restrictions.\n\nThe server and each task must also allow full access. "
            + "Disconnect in the menu bar to end it. This choice is never saved."
        warning.addButton(withTitle: "Cancel").keyEquivalent = "\r"
        warning.addButton(withTitle: "Enable for this connection").keyEquivalent = ""
        return warning.runModal() == .alertSecondButtonReturn
    }

    private static func reviewConnection(_ group: FolderGrant.Connection, endpoint: URL, supported: Bool,
                                         systemAccess: Bool = false) -> Bool? {
        let consent = NSButton(checkboxWithTitle: "Sync approved repositories with this server", target: nil, action: nil)
        consent.state = .off
        consent.isEnabled = supported
        let explanation = supported
            ? "Sync sends names, branches, handles, grant revisions, check availability and path fingerprints "
              + "on connection and reconnect. The server must allow this account and device. Leave off for manual linking."
            : "Use manual linking with this agent or for groups larger than \(FolderGrant.Connection.registrationLimit)."
        let scope = systemAccess
            ? "Workspace grants cover the listed repositories. Full access can go beyond them and requires a separate confirmation."
            : "Only the listed repositories and worktrees will be available. Shell, desktop control and GitHub export stay off."
        let message = "\(endpoint.absoluteString)\n\n" + scope + "\n\n" + explanation
        guard folderReview("Connect these repositories?", message, text: group.summary,
                           action: "Connect", consent: consent) else { return nil }
        return supported && consent.state == .on
    }

    @discardableResult
    private static func folderReview(_ title: String, _ message: String, text: String, action: String?,
                                     consent: NSButton? = nil, detailsHeight: CGFloat = 180) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        if !text.isEmpty {
            let scroll = NSTextView.scrollableTextView()
            scroll.frame = NSRect(x: 0, y: 0, width: 460, height: 200)
            if let view = scroll.documentView as? NSTextView {
                view.isEditable = false
                view.textContainerInset = NSSize(width: 8, height: 8)
                view.font = .systemFont(ofSize: NSFont.systemFontSize)
                view.string = text
            }
            if let consent {
                let stack = NSStackView(views: [scroll, consent])
                stack.orientation = .vertical
                stack.alignment = .leading
                stack.spacing = 12
                scroll.widthAnchor.constraint(equalToConstant: 460).isActive = true
                scroll.heightAnchor.constraint(equalToConstant: detailsHeight).isActive = true
                stack.frame.size = stack.fittingSize
                alert.accessoryView = stack
            } else {
                alert.accessoryView = scroll
            }
        }
        if let action { alert.addButton(withTitle: action).keyEquivalent = "" }
        alert.addButton(withTitle: action == nil ? "Done" : "Cancel").keyEquivalent = "\r"
        return alert.runModal() == .alertFirstButtonReturn && action != nil
    }
}
