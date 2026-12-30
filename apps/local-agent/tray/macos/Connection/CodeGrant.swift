import Foundation
import CryptoKit

/// The menu stores one grant per private configuration. A connection cannot
/// accidentally enable another repository recorded by an earlier grant.
struct CodeGrant: Sendable, Equatable {
    struct Details: Decodable, Sendable, Equatable {
        let repository: String
        let worktrees: String
        let branch: String
        let check: String?
        let image: String?
        let githubRepository: String?
    }
    private struct Settings: Decodable { let grants: [String: Details] }
    enum Problem: Error { case invalid, unsafeFolder, failed }
    let handle: String
    private(set) var config: URL
    private var fingerprint: Data?
    let details: Details

    static var store: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/org.gaiaframework.LocalAgent/Code", isDirectory: true)
    }

    init(handle: String, repository: URL, worktrees: URL, branch: String,
         verification: (command: String, image: String) = ("", ""),
         githubRepository: String? = nil, store: URL = Self.store) throws {
        let (check, image) = verification
        let repository = Self.canonical(repository)
        let worktrees = Self.canonical(worktrees)
        let config = try Self.configURL(store, handle)
        guard repository.isFileURL, worktrees.isFileURL, repository.path != "/", worktrees.path != "/",
              !Self.overlaps(repository, worktrees), !Self.overlaps(repository, config), !Self.overlaps(worktrees, config),
              ![branch,check,image,repository.path,worktrees.path].contains(where: {
                  $0.rangeOfCharacter(from: .controlCharacters) != nil || $0.hasPrefix("--")
              }),
              branch.range(of: #"^[A-Za-z0-9_][A-Za-z0-9_./-]*$"#, options: .regularExpression) != nil,
              (check.isEmpty && image.isEmpty) || (!check.trimmingCharacters(in: .whitespaces).isEmpty &&
                  check.utf8.count <= 4096 &&
                  image.range(of: #"^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$"#, options: .regularExpression) != nil)
        else { throw Problem.invalid }
        if let destination = githubRepository {
            let pattern = #"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z"#
            guard !check.isEmpty, !destination.lowercased().hasSuffix(".git"),
                  destination.range(of: pattern, options: .regularExpression) != nil else { throw Problem.invalid }
        }
        self.handle = handle
        self.config = config
        details = Details(repository: repository.path, worktrees: worktrees.path, branch: branch,
                          check: check.isEmpty ? nil : check, image: image.isEmpty ? nil : image,
                          githubRepository: githubRepository)
    }

    private static func configURL(_ store: URL, _ handle: String) throws -> URL {
        guard handle.range(of: #"^[a-z0-9][a-z0-9_-]{0,62}$"#, options: .regularExpression) != nil,
              handle.rangeOfCharacter(from: .controlCharacters) == nil else { throw Problem.invalid }
        return store.appendingPathComponent(handle, isDirectory: true).appendingPathComponent("grants.json")
    }

    static func overlaps(_ a: URL, _ b: URL) -> Bool {
        let x = a.path.lowercased()
        let y = b.path.lowercased()
        return x == y || x.hasPrefix(y + "/") || y.hasPrefix(x + "/")
    }

    // Foundation can shorten /private/var to /var. The CLI checks literal
    // real paths, including for approved repositories on removable volumes.
    static func canonical(_ url: URL) -> URL {
        guard let pointer = realpath(url.path, nil) else { return url }
        defer { free(pointer) }
        return URL(fileURLWithPath: String(cString: pointer))
    }

    static func requirePrivate(_ url: URL, file: Bool = false, limit: off_t = 131072) throws {
        var data = stat()
        guard lstat(url.path, &data) == 0, data.st_uid == geteuid(), data.st_mode & 0o077 == 0,
              data.st_mode & S_IFMT == (file ? S_IFREG : S_IFDIR),
              !file || (data.st_nlink == 1 && data.st_size <= limit),
              canonical(url).path == url.path else { throw Problem.unsafeFolder }
    }

    static func read(_ handle: String, store: URL = Self.store) throws -> Self {
        let url = try configURL(store, handle)
        try requirePrivate(store)
        try requirePrivate(url.deletingLastPathComponent())
        let marker = url.deletingLastPathComponent().appendingPathComponent("adopted.json")
        if try exists(marker) {
            try requirePrivate(marker, file: true)
            let record = try JSONDecoder().decode(Reference.self, from: Data(contentsOf: marker))
            let (grant, fresh) = try inspect(URL(fileURLWithPath: record.path), store: store)
            guard grant.handle == handle, fresh == record,
                  !(try exists(url)) else { throw Problem.invalid }
            return grant
        }
        try requirePrivate(url, file: true)
        let bytes = try Data(contentsOf: url)
        let records = try validatedGrants(bytes)
        guard records.count == 1, let row = records[handle] else { throw Problem.invalid }
        var item = try Self(handle: handle, repository: URL(fileURLWithPath: row.repository),
                            worktrees: URL(fileURLWithPath: row.worktrees), branch: row.branch,
                            verification: (row.check ?? "", row.image ?? ""),
                            githubRepository: row.githubRepository, store: store)
        guard item.details.repository == row.repository && item.details.worktrees == row.worktrees else { throw Problem.invalid }
        item.fingerprint = Data(SHA256.hash(data: bytes))
        return item
    }

    // A CLI grant stores absolute key paths. Reuse its original config, lock,
    // nonce journal and audit log to avoid two independent replay histories.
    struct Reference: Codable, Equatable {
        let path: String
        let fingerprint: Data
    }

    static func exists(_ url: URL) throws -> Bool {
        var info = stat()
        if lstat(url.path, &info) == 0 { return true }
        guard errno == ENOENT else { throw Problem.unsafeFolder }
        return false
    }

    // Count delimiters after JSON validation, ignoring escaped quotes.
    static func quoteCount(_ data: Data) -> Int {
        var quotes = 0
        var escaped = false
        for byte in data {
            if escaped { escaped = false }
            else if byte == 92 { escaped = true }
            else if byte == 34 { quotes += 1 }
        }
        return quotes
    }

    // A grant must describe exactly the destination and authority that the CLI reads.
    // Node and JSONDecoder can disagree about repeated fields. Reject duplicates
    // and never silently adopt a CLI grant that enables the debugger.
    private static func validatedGrants(_ data: Data) throws -> [String: Details] {
        guard let document = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              document.count == 1, let records = document["grants"] as? [String: Any],
              records.count == 1, var fields = records.values.first as? [String: Any] else { throw Problem.invalid }
        let debug = fields.removeValue(forKey: "debug")
        if let debug {
            guard let flag = debug as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), !flag.boolValue
            else { throw Problem.invalid }
        }
        let allowed = ["repository", "worktrees", "branch", "check", "image", "githubRepository", "revision", "keyFile"]
        guard Set(fields.keys).isSubset(of: allowed), fields.values.allSatisfy({ $0 is String }),
              data.first == 123, quoteCount(data) == 4 + 4 * fields.count + (debug == nil ? 0 : 2)
        else { throw Problem.invalid }
        return try JSONDecoder().decode(Settings.self, from: data).grants
    }

    static func inspect(_ url: URL, store: URL = Self.store) throws -> (Self, Reference) {
        struct Legacy: Decodable {
            struct Identity: Decodable { let revision: String; let keyFile: String }
            let grants: [String: Identity]
        }
        let folder = url.deletingLastPathComponent()
        guard url.lastPathComponent == "grants.json", !overlaps(folder, store) else { throw Problem.invalid }
        try requirePrivate(folder)
        try requirePrivate(url, file: true)
        let data = try Data(contentsOf: url)
        let entries = try validatedGrants(data)
        let identities = try JSONDecoder().decode(Legacy.self, from: data).grants
        guard entries.count == 1, let (handle, row) = entries.first, let id = identities[handle],
              UUID(uuidString: id.revision) != nil else { throw Problem.invalid }
        let key = folder.appendingPathComponent("\(handle)-\(id.revision).key")
        guard key.path == id.keyFile, !overlaps(URL(fileURLWithPath: row.repository), folder),
              !overlaps(URL(fileURLWithPath: row.worktrees), folder) else { throw Problem.invalid }
        try requirePrivate(key, file: true)
        let keyBytes = try Data(contentsOf: key)
        guard keyBytes.count == 32 else { throw Problem.invalid }
        let journal = URL(fileURLWithPath: url.path + ".\(handle).recent")
        if try exists(journal) {
            try requirePrivate(journal, file: true, limit: 524288)
            guard try JSONSerialization.jsonObject(with: Data(contentsOf: journal)) is [[Any]] else { throw Problem.invalid }
        }
        let audit = URL(fileURLWithPath: url.path + ".audit")
        if try exists(audit) { try requirePrivate(audit, file: true, limit: .max) }
        var grant = try Self(handle: handle, repository: URL(fileURLWithPath: row.repository),
                             worktrees: URL(fileURLWithPath: row.worktrees), branch: row.branch,
                             verification: (row.check ?? "", row.image ?? ""),
                             githubRepository: row.githubRepository, store: store)
        guard row.repository == grant.details.repository, row.worktrees == grant.details.worktrees else { throw Problem.invalid }
        grant.config = url
        let fingerprint = Data(SHA256.hash(data: data + keyBytes))
        grant.fingerprint = fingerprint
        return (grant, Reference(path: url.path, fingerprint: fingerprint))
    }

    func adopt(_ approved: Reference, store: URL = Self.store) throws {
        let lock = config.path + ".\(handle).lock"
        let fd = open(lock, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY, 0o600)
        guard fd >= 0 else { throw Problem.failed }
        defer { close(fd); unlink(lock) }
        let (current, fresh) = try Self.inspect(config, store: store)
        guard approved == fresh, current.handle == handle else { throw Problem.invalid }
        let manager = FileManager.default
        try manager.createDirectory(at: store, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try Self.requirePrivate(store)
        let folder = try Self.configURL(store, handle).deletingLastPathComponent()
        guard mkdir(folder.path, 0o700) == 0 else { throw Problem.failed }
        let marker = folder.appendingPathComponent("adopted.json")
        do {
            try JSONEncoder().encode(approved).write(to: marker, options: .withoutOverwriting)
            try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: marker.path)
            _ = try Self.read(handle, store: store)
        } catch {
            try? manager.removeItem(at: marker)
            rmdir(folder.path)
            throw error
        }
    }

    static func active(store: URL = Self.store) -> [Self] {
        guard (try? requirePrivate(store)) != nil,
              let entries = try? FileManager.default.contentsOfDirectory(atPath: store.path) else { return [] }
        return entries.sorted().compactMap { try? read($0, store: store) }
    }

    var grantArguments: [String] {
        var args = ["--code-config",config.path,"--code-grant",handle,"--repository",details.repository,
                    "--branch",details.branch,"--worktrees",details.worktrees]
        if let check = details.check, let image = details.image { args += ["--check",check,"--image",image] }
        if let repository = details.githubRepository { args += ["--github-repository", repository] }
        return args
    }

    var display: String {
        var result = "\(handle) · \(details.branch)\nRepository: \(details.repository)\nWorktrees: \(details.worktrees)"
        if let check = details.check, let image = details.image { result += "\nFixed check: \(check)\nImage: \(image)" }
        else { result += "\nNo commands or checks" }
        if let destination = details.githubRepository {
            let disclosure = """
                GitHub export → \(destination)
                The GAIA server can receive the reviewed Git commits, including file contents and history since the base, for publication to this repository. Check for sensitive data before approving a push.
                """
            result = disclosure + "\n\n" + result
        } else {
            result += "\nGitHub export off"
        }
        return result
    }

    /// Only used from a direct menu action following confirmation. No device
    /// credential, shell interpreter, connection or server operation is involved.
    func apply(revoke: Bool, executable: URL) throws {
        let folder = config.deletingLastPathComponent()
        if !revoke, try Self.exists(folder.appendingPathComponent("adopted.json")) {
            throw Problem.invalid
        }
        for path in revoke ? [folder] : [folder.deletingLastPathComponent(), folder] {
            if !revoke {
                try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true,
                    attributes: [.posixPermissions: 0o700])
            }
            try Self.requirePrivate(path)
        }
        if FileManager.default.fileExists(atPath: config.path) { try Self.requirePrivate(config, file: true) }
        let task = Process()
        task.executableURL = executable
        task.environment = ["HOME": NSHomeDirectory(), "PATH": _PATH_DEFPATH]
        task.currentDirectoryURL = folder
        task.arguments = revoke ? ["--code-config",config.path,"--code-revoke",handle] : grantArguments
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        try task.run()
        task.waitUntilExit()
        guard task.terminationReason == .exit, task.terminationStatus == 0 else { throw Problem.failed }
    }
}
