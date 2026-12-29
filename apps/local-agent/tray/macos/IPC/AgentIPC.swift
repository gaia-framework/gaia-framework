import Foundation
import Security

@objc(GaiaLocalAgentStatus)
protocol AgentStatus {
    func status(_ version: Int, reply: @escaping (String, String) -> Void)
    func requestUpdateCheck(_ version: Int, reply: @escaping (String, String) -> Void)
}

enum AgentSigning {
    static func team() -> String? {
        var current: SecCode?
        var code: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &current) == errSecSuccess, let current,
              SecCodeCopyStaticCode(current, [], &code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let team = (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String,
              team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else { return nil }
        return team
    }

    static func codeRequirement(for team: String) -> String {
        "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\" and identifier \"org.gaiaframework.CodePilot\""
    }

    /// Verify both the parent application's seal and the helper at the exact
    /// path we will launch. A replaced ad-hoc or differently signed CLI is never
    /// given an enrolled device credential by the crash supervisor.
    static func trustedPackage() -> Bool {
        guard let team = team() else { return false }
        let app = Bundle.main.bundleURL
        let helper = app.appendingPathComponent("Contents/Helpers/gaia-local-agent")
        guard CodeGrant.canonical(helper).path == helper.path else { return false }
        let signer = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
        let application = signer + " and identifier \"org.gaiaframework.LocalAgent\""
        for (url, condition) in [(app, application), (helper, signer)] {
            var code: SecStaticCode?
            var rule: SecRequirement?
            let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
            guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
                  SecRequirementCreateWithString(condition as CFString, [], &rule) == errSecSuccess, let rule,
                  SecStaticCodeCheckValidity(code, flags, rule) == errSecSuccess else { return false }
        }
        return true
    }
}

/// No install, credential, command, path or checkout operation is exported.
final class AgentIPC: NSObject, NSXPCListenerDelegate, AgentStatus {
    static let name = "org.gaiaframework.LocalAgent.status"
    private let listener: NSXPCListener
    private let currentUser: uid_t
    private let version: String
    private let requestCheck: (@Sendable () -> Void)?
    private let lock = NSLock()
    private var current = "idle"

    init(listener: NSXPCListener, requirement: String, version: String, user: uid_t = geteuid(),
         requestCheck: (@Sendable () -> Void)? = nil) {
        self.listener = listener
        self.version = version
        self.requestCheck = requestCheck
        currentUser = user
        super.init()
        listener.setConnectionCodeSigningRequirement(requirement)
        listener.delegate = self
    }

    func start() { listener.resume() }
    func stop() { listener.invalidate() }
    func update(_ value: String) { lock.withLock { current = value } }

    func listener(_: NSXPCListener, shouldAcceptNewConnection client: NSXPCConnection) -> Bool {
        guard client.effectiveUserIdentifier == currentUser else { return false }
        client.exportedInterface = NSXPCInterface(with: AgentStatus.self)
        client.exportedObject = self
        client.resume()
        return true
    }

    func status(_ version: Int, reply: @escaping (String, String) -> Void) {
        guard version == 1 else { reply("", "unsupported"); return }
        reply(self.version, lock.withLock { current })
    }

    func requestUpdateCheck(_ version: Int, reply: @escaping (String, String) -> Void) {
        guard version == 1, let requestCheck else { reply("", "unsupported"); return }
        requestCheck()
        reply(self.version, "requested")
    }
}

struct DeviceConfiguration {
    private static let apiVersion = "v1"
    static let apiPath = "/api/\(apiVersion)"

    let endpoint: URL
    let root: URL
    let key: String

    init?(server: String, folder: URL, deviceKey: String) {
        guard let endpoint = URL(string: server), endpoint.scheme == "https",
              let host = endpoint.host, !host.isEmpty, endpoint.path == Self.apiPath,
              endpoint.user == nil, endpoint.password == nil, endpoint.query == nil,
              endpoint.fragment == nil, deviceKey.hasPrefix("gdk_"), deviceKey.count > 16,
              deviceKey.count <= 512, deviceKey.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "-_".contains($0)) }),
              folder.isFileURL else { return nil }
        let resolved = CodeGrant.canonical(folder)
        var directory: ObjCBool = false
        guard resolved.path != "/", resolved.path != NSHomeDirectory(),
              FileManager.default.fileExists(atPath: resolved.appendingPathComponent(".git").path, isDirectory: &directory),
              directory.boolValue else { return nil }
        self.endpoint = endpoint
        self.root = resolved
        self.key = deviceKey
    }

    /// Isolate this read-only connection from inherited API keys, shell settings
    /// and developer tooling. Do not place the device credential on the command line.
    func configure(_ process: Process, executable: URL, grant: CodeGrant? = nil) {
        process.executableURL = executable
        process.currentDirectoryURL = root
        process.environment = [
            "HOME": NSHomeDirectory(), "PATH": _PATH_DEFPATH,
            "BACKEND_API_URL": endpoint.absoluteString,
            "LOCAL_AGENT_DEVICE_KEY": key,
            "LOCAL_AGENT_ROOT_DIR": root.path,
            "LOCAL_AGENT_WORKING_DIRECTORY": root.path
        ]
        process.arguments = ["--auto-session", "--reconnect", "--lifecycle-events",
                             "--allow-root", root.path, "--deny-write", "--deny-shell", "--deny-gui"]
        if let grant {
            var args = ["--auto-session", "--reconnect", "--lifecycle-events", "--deny-gui",
                        "--code-config", grant.config.path, "--allow-root", root.path,
                        "--allow-root", grant.details.worktrees]
            if grant.details.check == nil {
                args.append("--deny-shell")
            } else {
                // Only an approved check may use tools outside Darwin's default search path.
                let system = URL(fileURLWithPath: NSOpenStepRootDirectory(), isDirectory: true)
                let tools = ["usr/local/bin", "opt/homebrew/bin"].map { system.appendingPathComponent($0).path }
                process.environment?["PATH"] = ([_PATH_DEFPATH] + tools).joined(separator: ":")
            }
            process.arguments = args
        }
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
    }
}
