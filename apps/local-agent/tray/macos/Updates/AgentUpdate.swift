import Foundation
import CryptoKit

struct AgentUpdate: Decodable, Sendable {
    enum Issue: Error { case untrusted, incompatible, invalid, transport, busy }
    let schema: Int
    let product: String
    let version: String
    let channel: String
    let os: String
    let arch: String
    let sha256: String
    let size: Int64
    let protocolMin: Int
    let protocolMax: Int
    let minimumVersion: String
    let expiresAt: String

    #if arch(arm64)
    static let architecture = "arm64"
    #else
    static let architecture = "x64"
    #endif

    static func components(_ value: String) throws -> [Int] {
        let fields = value.split(separator: ".", omittingEmptySubsequences: false)
        let numbers = fields.compactMap { Int($0) }
        guard fields.count == 3, numbers.count == 3, numbers.allSatisfy({ (0...99999999).contains($0) }),
              numbers.map(String.init).joined(separator: ".") == value else { throw Issue.invalid }
        return numbers
    }

    func valid(at now: Date) -> Bool {
        let parser = ISO8601DateFormatter()
        if expiresAt.contains(".") { parser.formatOptions.insert(.withFractionalSeconds) }
        guard expiresAt.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$"#,
                              options: .regularExpression) != nil,
              let expiration = parser.date(from: expiresAt) else { return false }
        return expiration > now
    }

    static func authenticated(_ data: Data, signature: Data, key: Data, channel: String) throws -> AgentUpdate {
        guard data.count <= 16384, signature.count <= 128, key.count <= 256,
              let signer = try? P256.Signing.PublicKey(derRepresentation: key), signer.derRepresentation == key,
              let proof = try? P256.Signing.ECDSASignature(derRepresentation: signature),
              signer.isValidSignature(proof, for: data) else { throw Issue.untrusted }
        // All 12 required values are scalars without commas. Counting separators
        // also rejects repeated keys that JSONDecoder would otherwise merge.
        guard let text = String(data: data, encoding: .utf8), !text.hasPrefix("\u{feff}"),
              data.count(where: { $0 == 44 }) == 11,
              let manifest = try? JSONDecoder().decode(Self.self, from: data),
              manifest.schema == 1, manifest.product == "gaia-local-agent",
              manifest.os == "macos", manifest.arch == architecture,
              ["stable","preview"].contains(channel), manifest.channel == channel,
              manifest.size > 0, manifest.size <= 512 * 1024 * 1024,
              manifest.sha256.utf8.count == 64,
              manifest.sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { throw Issue.invalid }
        guard (0...1).contains(manifest.protocolMin), manifest.protocolMax >= 1 else { throw Issue.incompatible }
        let next = try components(manifest.version)
        guard try !next.lexicographicallyPrecedes(components(manifest.minimumVersion)) else { throw Issue.invalid }
        return manifest
    }

    static func verify(_ data: Data, signature: Data, key: Data, channel: String,
                       installed: String, now: Date = Date()) throws -> AgentUpdate? {
        let manifest = try authenticated(data, signature: signature, key: key, channel: channel)
        guard manifest.valid(at: now) else { throw Issue.invalid }
        let next = try components(manifest.version)
        let local = try components(installed)
        guard !next.lexicographicallyPrecedes(local) else { throw Issue.invalid }
        return local == next ? nil : manifest
    }

    func validate(_ package: URL) throws {
        var file = stat()
        guard valid(at: Date()), urlIsRegular(package, file: &file), file.st_size == size else { throw Issue.invalid }
        var digest = SHA256()
        let reader = try FileHandle(forReadingFrom: package)
        defer { try? reader.close() }
        while let bytes = try reader.read(upToCount: 1024 * 1024), !bytes.isEmpty { digest.update(data: bytes) }
        let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
        guard hash == sha256 else { throw Issue.untrusted }
    }

    private func urlIsRegular(_ path: URL, file: inout stat) -> Bool {
        lstat(path.path, &file) == 0 && file.st_mode & S_IFMT == S_IFREG &&
            file.st_uid == geteuid() && file.st_nlink == 1 && file.st_mode & 0o022 == 0
    }

    /// Require the native Installer identity and Gatekeeper in addition to the
    /// detached manifest signature. No package scripts or files are unpacked.
    func verifyInstaller(_ package: URL, team: String) throws {
        try validate(package)
        let tool = Process()
        let pipe = Pipe()
        // Use only the operating system's administrative tools, never the inherited PATH.
        let tools = URL(fileURLWithPath: NSOpenStepRootDirectory(), isDirectory: true)
            .appendingPathComponent("usr/sbin", isDirectory: true)
        tool.executableURL = tools.appendingPathComponent("pkgutil")
        tool.arguments = ["--check-signature", package.path]
        tool.environment = ["LC_ALL":"C", "LANG":"C"]
        tool.standardOutput = pipe
        tool.standardError = FileHandle.nullDevice
        try tool.run()
        let output = pipe.fileHandleForReading.readDataToEndOfFile()
        tool.waitUntilExit()
        guard tool.terminationStatus == 0, team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil,
              String(decoding: output, as: UTF8.self).split(separator: "\n").contains(where: {
                  let line = $0.trimmingCharacters(in: .whitespaces)
                  return line.hasPrefix("1. Developer ID Installer: ") && line.hasSuffix("(\(team))")
              }) else { throw Issue.untrusted }
        let gatekeeper = Process()
        gatekeeper.executableURL = tools.appendingPathComponent("spctl")
        gatekeeper.arguments = ["--assess", "--type", "install", package.path]
        gatekeeper.standardOutput = FileHandle.nullDevice
        gatekeeper.standardError = FileHandle.nullDevice
        try gatekeeper.run()
        gatekeeper.waitUntilExit()
        guard gatekeeper.terminationStatus == 0 else { throw Issue.untrusted }
    }
}

struct UpdateFeed: Sendable {
    let root: URL
    let channel: String
    let key: Data
    let team: String

    static func trusted() -> Self? {
        guard let team = AgentSigning.team(), AgentSigning.trustedPackage(),
              let endpoint = Bundle.main.object(forInfoDictionaryKey: "GAIAUpdateURL") as? String,
              let root = URL(string: endpoint), root.scheme == "https", root.host?.isEmpty == false,
              root.user == nil, root.password == nil, root.query == nil, root.fragment == nil,
              let channel = Bundle.main.object(forInfoDictionaryKey: "GAIAUpdateChannel") as? String,
              ["stable","preview"].contains(channel),
              let location = Bundle.main.url(forResource: "UpdateKey", withExtension: "der"),
              let key = try? Data(contentsOf: location) else { return nil }
        return Self(root: root, channel: channel, key: key, team: team)
    }

    private var floorName: String { "GAIAReleaseFloor." + channel }

    func floor() throws -> String? {
        guard let record = UserDefaults.standard.data(forKey: floorName) else { return nil }
        return try JSONDecoder().decode(ReleaseFloor.self, from: record).minimum(key: key, channel: channel)
    }

    func check(installed: String) async throws -> AgentUpdate? {
        let manifest = try await fetch("manifest.json", limit: 16384)
        defer { try? FileManager.default.removeItem(at: manifest) }
        let signature = try await fetch("manifest.sig", limit: 128)
        defer { try? FileManager.default.removeItem(at: signature) }
        let record = try ReleaseFloor(manifest: Data(contentsOf: manifest), signature: Data(contentsOf: signature))
        let release = try AgentUpdate.verify(record.manifest, signature: record.signature, key: key,
                                             channel: channel, installed: installed)
        if root.scheme == "https" {
            let next = try record.minimum(key: key, channel: channel)
            if try ReleaseFloor.newer(floor(), next) == next {
                UserDefaults.standard.set(try JSONEncoder().encode(record), forKey: floorName)
            }
        }
        return release
    }

    func stage(_ candidate: AgentUpdate) async throws -> URL {
        let file = try await fetch("agent.pkg", limit: candidate.size)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let package = directory.appendingPathComponent("agent.pkg")
        defer { try? FileManager.default.removeItem(at: file) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        do {
            try FileManager.default.moveItem(at: file, to: package)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: package.path)
            try candidate.verifyInstaller(package, team: team)
            return package
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    private func fetch(_ name: String, limit: Int64) async throws -> URL {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 300
        let client = URLSession(configuration: config)
        defer { client.invalidateAndCancel() }
        let request = root.appendingPathComponent(name)
        let (file, response) = try await client.download(from: request, delegate: BoundedDownload(limit: limit))
        guard response.url == request, (response as? HTTPURLResponse)?.statusCode == 200,
              let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0, size <= limit else {
            try? FileManager.default.removeItem(at: file)
            throw AgentUpdate.Issue.transport
        }
        return file
    }
}

private final class BoundedDownload: NSObject, URLSessionDownloadDelegate {
    let limit: Int64
    init(limit: Int64) { self.limit = limit }
    func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
                    newRequest _: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesWritten > limit || totalBytesExpectedToWrite > limit { downloadTask.cancel() }
    }
    func urlSession(_: URLSession, downloadTask _: URLSessionDownloadTask, didFinishDownloadingTo _: URL) {
        // The async download caller owns the temporary file and validates the response before use.
    }
}
