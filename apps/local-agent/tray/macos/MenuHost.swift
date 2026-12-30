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
        icon.button?.image = NSImage(systemSymbolName: live ? "desktopcomputer.and.arrow.down" : "desktopcomputer", accessibilityDescription: "GAIA Local Agent")
        icon.button?.toolTip = "GAIA Local Agent · " + title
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
                add("Adopt existing Code grant…", #selector(adoptRepository))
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
            guard confirm("Link this existing CLI grant?", grant.display +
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
        form.informativeText = "Choose a short lowercase name and an existing local branch. Optionally allow one fixed check inside a pinned Docker image. Never include secrets."
        let fields = ["Grant name", "Branch", "Check command (optional)", "Image@sha256:digest (if using checks)"].map { title in
            let field = NSTextField(string: "")
            field.placeholderString = title
            field.setAccessibilityLabel(title)
            field.widthAnchor.constraint(equalToConstant: 370).isActive = true
            return field
        }
        let stack = NSStackView(views: fields)
        stack.orientation = .vertical
        stack.frame = NSRect(x: 0, y: 0, width: 370, height: 126)
        form.accessoryView = stack
        form.window.initialFirstResponder = fields.first
        form.addButton(withTitle: "Review")
        form.addButton(withTitle: "Cancel")
        guard form.runModal() == .alertFirstButtonReturn else { return }
        guard let grant = try? CodeGrant(handle: fields[0].stringValue, repository: root,
            worktrees: worktrees, branch: fields[1].stringValue, check: fields[2].stringValue,
            image: fields[3].stringValue) else {
            notify("Use a lowercase name, a branch and separate folders. A check requires a pinned Docker image.")
            return
        }
        guard confirm("Grant access to this checkout?", grant.display +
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
                notify(revoke ? "Grant revoked. Remove the matching target on the server." :
                    "Grant saved. Link this configuration on the trusted host, then choose Connect for Code in the menu.\n\n\(grant.config.path)")
            case .failure:
                notify("Couldn’t update the grant. Check the name, local branch, Git configuration and folder permissions.")
            }
        }
    }

    private func connect(_ folder: URL, grant: CodeGrant?) {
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
        remember.isEnabled = reconnect?.state == .off
        if reconnect == nil { remember.title = "Signed build required for automatic reconnect" }
        let stack = NSStackView(views: [server, key, remember])
        stack.orientation = .vertical
        stack.frame = NSRect(x: 0, y: 0, width: 360, height: 96)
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
        if let grant {
            guard config.root.path == grant.details.repository, confirm("Connect this Code grant?",
                "\(config.endpoint.absoluteString)\n\(grant.display)\n\nOnly signed Code worktree actions are enabled. No unrestricted terminal or desktop control.") else { return }
        } else {
            guard confirm("Allow reading this repository?",
                "\(config.endpoint.absoluteString)\n\(config.root.path)\n\nAuthorized device actions can read files, including untracked files and secrets in this folder. Writing, shell and GUI access are disabled.") else { return }
        }
        restartBudget = ChildRestartBudget()
        launch(config, grant: grant, remember: remember.state == .on && remember.isEnabled)
    }

    private func launch(_ config: DeviceConfiguration, grant: CodeGrant?, remember: Bool = false, saved: ReconnectProfile? = nil) {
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
        if let saved { child.environment?["LOCAL_AGENT_DEVICE_ID"] = saved.deviceID }
        let pipe = Pipe()
        child.standardOutput = pipe
        do {
            try child.run()
            process = child
            activeGrant = grant?.handle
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

    private func confirm(_ title: String, _ details: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = details
        alert.addButton(withTitle: "Continue").keyEquivalent = ""
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\r"
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func notify(_ text: String) {
        let alert = NSAlert()
        alert.messageText = text
        alert.runModal()
    }
}
