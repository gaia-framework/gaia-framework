import CryptoKit
import Foundation

/// A folder is a discovery scope only. An agent receives an explicit list of
/// repositories, never access to the parent or to future clones.
struct FolderGrant: Sendable, Equatable {
    let folder: URL
    let config: URL

    struct Preview: Decodable, Sendable {
        struct Repository: Decodable, Sendable {
            let repository: String
            let branch: String
            let status: String
            let reason: String?
            let owned: Bool
        }
        let version: Int
        let operation: String
        let folder: String
        let applied: Bool
        let previewHash: String
        let repositories: [Repository]

        var changes: [Repository] {
            repositories.filter { operation == "revoke" ? $0.owned : $0.status == "available" }
        }

        var summary: String {
            repositories.map { row in
                let note = row.reason.map { " · " + $0 } ?? ""
                return "\(row.repository)\n\(row.branch) · \(row.status)\(note)"
            }.joined(separator: "\n\n")
        }
    }

    init(folder: URL, store: URL = CodeGrant.store) throws {
        let root = CodeGrant.canonical(folder)
        guard root.isFileURL, root.path != "/", root.path != NSHomeDirectory(),
              !CodeGrant.overlaps(root, store),
              root.path.rangeOfCharacter(from: .controlCharacters) == nil else { throw CodeGrant.Problem.invalid }
        let digest = SHA256.hash(data: Data(root.path.utf8)).map { String(format: "%02x", $0) }.joined()
        // This container is outside the single-grant handle namespace.
        self.config = store.appendingPathComponent(".folders", isDirectory: true)
            .appendingPathComponent(digest, isDirectory: true).appendingPathComponent("grants.json")
        self.folder = root
    }

    private func validateStorage(create: Bool) throws {
        let directory = config.deletingLastPathComponent()
        let parent = directory.deletingLastPathComponent()
        for path in [parent.deletingLastPathComponent(), parent, directory] {
            if create {
                try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true,
                                                        attributes: [.posixPermissions: 0o700])
            }
            try CodeGrant.requirePrivate(path)
        }
        if try CodeGrant.exists(config) { try CodeGrant.requirePrivate(config, file: true) }
    }

    /// The bundled CLI owns discovery, ignored paths, grant writes and revocation.
    /// A changed preview must be reviewed again before the CLI will accept --apply.
    func update(executable: URL, worktrees: URL?, approved: Preview? = nil) throws -> Preview {
        try validateStorage(create: worktrees != nil)
        let operation = worktrees == nil ? "revoke" : "grant"
        var arguments = ["--code-config", config.path, "--code-folder", folder.path]
        if let worktrees {
            let trees = CodeGrant.canonical(worktrees)
            try CodeGrant.requirePrivate(trees)
            guard !CodeGrant.overlaps(trees, folder), !CodeGrant.overlaps(trees, config) else {
                throw CodeGrant.Problem.invalid
            }
            arguments += ["--worktrees", trees.path]
        } else {
            arguments.append("--revoke")
        }
        if let approved {
            guard !approved.applied, approved.folder == folder.path, approved.operation == operation,
                  !approved.changes.isEmpty else { throw CodeGrant.Problem.invalid }
            arguments += ["--apply", "--expected-preview", approved.previewHash]
        }
        let data = try execute(executable, arguments: arguments)
        let result = try JSONDecoder().decode(Preview.self, from: data)
        guard result.version == 1, result.folder == folder.path, result.operation == operation,
              result.applied == (approved != nil), result.previewHash.utf8.count == 64,
              result.previewHash.allSatisfy(\.isHexDigit),
              result.repositories.allSatisfy({
                  $0.repository.rangeOfCharacter(from: .controlCharacters) == nil &&
                  $0.branch.rangeOfCharacter(from: .controlCharacters) == nil
              }) else { throw CodeGrant.Problem.failed }
        return result
    }

    private func execute(_ executable: URL, arguments: [String]) throws -> Data {
        let task = Process()
        let pipe = Pipe()
        task.executableURL = executable
        task.environment = ["HOME": NSHomeDirectory(), "PATH": _PATH_DEFPATH]
        task.currentDirectoryURL = config.deletingLastPathComponent()
        task.arguments = arguments
        task.standardInput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.standardOutput = pipe
        try task.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard task.terminationReason == .exit, task.terminationStatus == 0 else { throw CodeGrant.Problem.failed }
        return data
    }
}

extension FolderGrant {
    /// One-time connection. Never save a folder as a single-repository
    /// reconnect profile or silently enable newly added grants.
    struct Connection: Equatable {
        let group: FolderGrant
        let repositories: [CodeGrant]
        fileprivate let fingerprint: Data

        var summary: String {
            repositories.map { "\($0.details.repository) · \($0.details.branch)\nWorktrees: \($0.details.worktrees)" }
                .joined(separator: "\n\n")
        }

        static let registrationLimit = 128

        func supportsRegistration(executable: URL) -> Bool {
            repositories.count <= Self.registrationLimit
                && CodeAgentFeatures.probe(executable)?.registerCodeFolders == true
        }

        func configure(_ task: Process, register: Bool = false) throws {
            guard try group.connection() == self else { throw CodeGrant.Problem.invalid }
            var arguments = ["--auto-session", "--reconnect", "--lifecycle-events", "--deny-gui",
                             "--deny-shell", "--require-code-only", "--code-config", group.config.path]
            if register {
                guard repositories.count <= Self.registrationLimit else { throw CodeGrant.Problem.invalid }
                arguments.append("--register-code-folders")
            }
            let roots = Set(repositories.flatMap { [$0.details.repository, $0.details.worktrees] })
            for path in roots.sorted() { arguments += ["--allow-root", path] }
            task.arguments = arguments
        }
    }

    /// Only accept the exact schema emitted by this menu. Broader CLI grants
    /// (checks, debugger or GitHub export) cannot ride along with a connection.
    func connection() throws -> Connection {
        try validateStorage(create: false)
        let data = try Data(contentsOf: config)
        let rows = try Self.rows(data)
        let names = ["repository", "branch", "folder", "label", "worktrees", "revision", "keyFile"]
        guard !rows.isEmpty, CodeGrant.quoteCount(data) == 2 + rows.count * (2 + 4 * names.count) else {
            throw CodeGrant.Problem.invalid
        }
        let grants = try rows.keys.sorted().map { handle -> CodeGrant in
            guard let row = rows[handle], Set(row.keys) == Set(names), row["folder"] == folder.path,
                  let path = row["repository"], path.hasPrefix(folder.path + "/"),
                  let branch = row["branch"], let trees = row["worktrees"], let revision = row["revision"],
                  UUID(uuidString: revision) != nil else { throw CodeGrant.Problem.invalid }
            let root = URL(fileURLWithPath: path)
            let worktrees = URL(fileURLWithPath: trees)
            let key = config.deletingLastPathComponent().appendingPathComponent("\(handle)-\(revision).key")
            let grant = try CodeGrant(handle: handle, repository: root, worktrees: worktrees,
                                      branch: branch, check: "", image: "")
            guard row["keyFile"] == key.path, grant.details.repository == path, grant.details.worktrees == trees,
                  !CodeGrant.overlaps(folder, worktrees), !CodeGrant.overlaps(worktrees, config) else {
                throw CodeGrant.Problem.invalid
            }
            try CodeGrant.requirePrivate(key, file: true, limit: 32)
            try CodeGrant.requirePrivate(worktrees)
            let marker = root.appendingPathComponent(".git")
            var status = stat()
            guard try Data(contentsOf: key).count == 32, lstat(marker.path, &status) == 0,
                  status.st_mode & S_IFMT == S_IFDIR else { throw CodeGrant.Problem.invalid }
            return grant
        }
        return Connection(group: self, repositories: grants, fingerprint: Data(SHA256.hash(data: data)))
    }

    private static func rows(_ data: Data) throws -> [String: [String: String]] {
        guard let document = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              document.count == 1, let rows = document["grants"] as? [String: [String: String]] else {
            throw CodeGrant.Problem.invalid
        }
        return rows
    }

    // Preserve a revoke path even when a repository has been moved or deleted.
    static func active(store: URL = CodeGrant.store) -> [Self] {
        let parent = store.appendingPathComponent(".folders", isDirectory: true)
        guard (try? CodeGrant.requirePrivate(store)) != nil, (try? CodeGrant.requirePrivate(parent)) != nil,
              let children = try? FileManager.default.contentsOfDirectory(atPath: parent.path) else { return [] }
        return children.sorted().compactMap { name in
            let directory = parent.appendingPathComponent(name, isDirectory: true)
            let config = directory.appendingPathComponent("grants.json")
            guard (try? CodeGrant.requirePrivate(directory)) != nil,
                  (try? CodeGrant.requirePrivate(config, file: true)) != nil,
                  let entries = try? rows(Data(contentsOf: config)), let path = entries.values.first?["folder"],
                  let group = try? Self(folder: URL(fileURLWithPath: path), store: store),
                  group.config.path == config.path else { return nil }
            return group
        }
    }
}
