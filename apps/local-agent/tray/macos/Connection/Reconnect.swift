import Foundation
import Security
import CryptoKit
import LocalAuthentication

/// No terminal output or device secrets are persisted outside the signed menu's Keychain item.
struct ReconnectProfile: Codable, Equatable {
    enum Issue: Error { case invalid, unavailable }

    private struct Folder: Codable, Equatable {
        let device: dev_t
        let inode: ino_t

        init(_ url: URL) throws {
            var value = stat()
            guard lstat(url.path, &value) == 0, value.st_mode & S_IFMT == S_IFDIR,
                  CodeGrant.canonical(url).path == url.path else { throw Issue.invalid }
            device = value.st_dev
            inode = value.st_ino
        }
    }

    private let endpoint: String
    private let repository: String
    private let key: String
    private let root: Folder
    private let git: Folder
    private let handle: String?
    private let fingerprint: Data?
    private let worktrees: Folder?
    let deviceID: String

    init(_ config: DeviceConfiguration, grant: CodeGrant?, deviceID: String) throws {
        guard !deviceID.isEmpty, deviceID.utf8.count < 256,
              deviceID.rangeOfCharacter(from: .controlCharacters) == nil else { throw Issue.invalid }
        self.deviceID = deviceID
        endpoint = config.endpoint.absoluteString
        repository = config.root.path
        key = config.key
        root = try Folder(config.root)
        git = try Folder(config.root.appendingPathComponent(".git"))
        handle = grant?.handle
        if let grant {
            guard repository == grant.details.repository else { throw Issue.invalid }
            fingerprint = Data(SHA256.hash(data: try Data(contentsOf: grant.config)))
            worktrees = try Folder(URL(fileURLWithPath: grant.details.worktrees))
        } else {
            fingerprint = nil
            worktrees = nil
        }
    }

    /// Revalidate the exact grant and paths. Never downgrade a missing Code grant to file access.
    func validated(store: URL = CodeGrant.store) throws -> (DeviceConfiguration, CodeGrant?) {
        guard let config = DeviceConfiguration(server: endpoint, folder: URL(fileURLWithPath: repository), deviceKey: key)
        else { throw Issue.invalid }
        let grant = try handle.map { try CodeGrant.read($0, store: store) }
        guard try Self(config, grant: grant, deviceID: deviceID) == self else { throw Issue.invalid }
        return (config, grant)
    }
}

/// The registration event is the only event allowed to enroll a remembered connection.
/// The service owns transport retries, including backoff and session replacement.
struct ConnectionEvent: Decodable {
    let state: String
    let reason: String?
    let deviceId: String?

    var permanent: Bool {
        ["auth_failed","device_revoked","permission_denied","session_expired",
         "session_verification_failed","invalid_configuration","device_event_delivery_failed"].contains(reason ?? "")
    }

    var displayState: String? {
        if permanent { return "attention" }
        switch state {
        case "verifying_session": return "connecting"
        case "retry_waiting", "reconnecting": return "reconnecting"
        case "starting","connecting","connected","registered","disconnected","error","stopped": return state
        default: return nil
        }
    }

    static func parse(_ line: String) -> Self? {
        let prefix = "LOCAL_AGENT_LIFECYCLE "
        guard line.hasPrefix(prefix), line.utf8.count < 65536 else { return nil }
        return try? JSONDecoder().decode(Self.self, from: Data(line.dropFirst(prefix.count).utf8))
    }
}

/// Count crashes across successful registrations. A process that immediately
/// registers and crashes must not gain an unlimited restart loop.
struct ChildRestartBudget {
    private let seconds = [2, 8, 30]
    private(set) var attempts = 0
    var limit: Int { seconds.count }

    mutating func next(reason: Process.TerminationReason, status: Int32, registered: Bool,
                       optedIn: Bool, stopping: Bool, terminalFailure: Bool) -> Int? {
        guard registered, optedIn, !stopping, !terminalFailure, reason == .uncaughtSignal,
              [SIGABRT,SIGSEGV,SIGILL,SIGBUS,SIGFPE,SIGTRAP,SIGKILL].contains(status),
              attempts < limit else { return nil }
        defer { attempts += 1 }
        return seconds[attempts]
    }
}

protocol ConnectionVault {
    func load() throws -> Data
    func save(_ data: Data) throws
    func clear() throws
}

struct ConnectionKeychain: ConnectionVault {
    private let service: String
    init?(team: String?) {
        guard let team, !team.isEmpty else { return nil }
        service = team + ".org.gaiaframework.LocalAgent.reconnect"
    }

    private var query: [String: Any] {
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: "connection",
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
            kSecUseAuthenticationContext as String: context
        ]
    }

    func load() throws -> Data {
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { throw ReconnectProfile.Issue.unavailable }
        return data
    }

    func save(_ data: Data) throws {
        var request = query
        request[kSecValueData as String] = data
        request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw ReconnectProfile.Issue.unavailable }
    }

    func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ReconnectProfile.Issue.unavailable }
    }
}

/// The preference is a nonsecret switch, independent of the login item.
/// A failed Keychain deletion must never cause a reconnect on the next launch.
@MainActor
final class ReconnectPolicy {
    enum State: String { case off, enabled, paused, removalPending }
    private let vault: any ConnectionVault
    private let persist: (State) -> Void
    private(set) var state: State {
        didSet { persist(state) }
    }

    init(vault: any ConnectionVault, state: State, persist: @escaping (State) -> Void) {
        self.vault = vault
        self.state = state
        self.persist = persist
    }

    static func signed() -> ReconnectPolicy? {
        guard let vault = ConnectionKeychain(team: AgentSigning.team()) else { return nil }
        let key = "ReconnectStateV1"
        return ReconnectPolicy(vault: vault, state: State(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .off) {
            UserDefaults.standard.set($0.rawValue, forKey: key)
        }
    }

    func remember(_ profile: ReconnectProfile) throws {
        guard state == .off else { throw ReconnectProfile.Issue.invalid }
        try vault.save(JSONEncoder().encode(profile))
        state = .enabled
    }

    func resume() throws -> ReconnectProfile {
        guard state == .enabled || state == .paused else { throw ReconnectProfile.Issue.invalid }
        let profile = try JSONDecoder().decode(ReconnectProfile.self, from: vault.load())
        _ = try profile.validated()
        state = .enabled
        return profile
    }

    func pause() {
        if state == .enabled { state = .paused }
    }

    func restart(expected: ReconnectProfile, trustedPackage: Bool,
                 store: URL = CodeGrant.store) throws -> (DeviceConfiguration, CodeGrant) {
        guard state == .enabled, trustedPackage else { throw ReconnectProfile.Issue.invalid }
        let saved = try JSONDecoder().decode(ReconnectProfile.self, from: vault.load())
        guard saved == expected else { throw ReconnectProfile.Issue.invalid }
        let (device, grant) = try saved.validated(store: store)
        guard let grant else { throw ReconnectProfile.Issue.invalid }
        return (device, grant)
    }

    func forget() throws {
        guard state != .off else { return }
        state = .removalPending
        try vault.clear()
        state = .off
    }
}
