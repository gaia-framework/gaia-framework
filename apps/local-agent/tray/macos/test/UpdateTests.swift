import Foundation
import CryptoKit

/// Pass a locally built unsigned pilot .pkg, never a production package.
/// The optional loopback peer serves the directory containing the package.
@main
struct UpdateTests {
    static func main() async throws {
        checkPolicy()
        let package = URL(fileURLWithPath: CommandLine.arguments[1])
        let key = P256.Signing.PrivateKey()
        let pub = key.publicKey.derRepresentation
        let bytes = try Data(contentsOf: package, options: .mappedIfSafe)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let expiry = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
        let manifest = """
        {"schema":1,"product":"gaia-local-agent","version":"1.0.1","channel":"preview",
         "os":"macos","arch":"\(AgentUpdate.architecture)","sha256":"\(digest)","size":\(bytes.count),
         "protocolMin":1,"protocolMax":2,"minimumVersion":"1.0.0","expiresAt":"\(expiry)"}
        """
        func signed(_ text: String, current: String = "1.0.0") throws -> AgentUpdate? {
            let data = Data(text.utf8)
            let proof = try key.signature(for: data).derRepresentation
            return try AgentUpdate.verify(data, signature: proof, key: pub, channel: "preview", installed: current)
        }
        let release = try signed(manifest)!
        try release.validate(package)
        let same = try signed(manifest, current: "1.0.1")
        precondition(same == nil)
        let body = Data(manifest.utf8)
        let signature = try key.signature(for: body).derRepresentation
        let differentKey = P256.Signing.PrivateKey().publicKey.derRepresentation
        let floor = ReleaseFloor(manifest: body, signature: signature)
        let saved = try JSONDecoder().decode(ReleaseFloor.self, from: JSONEncoder().encode(floor))
        let minimum = try saved.minimum(key: pub, channel: "preview")
        let newest = try ReleaseFloor.newer("1.0.10", "1.0.9")
        precondition(minimum == "1.0.0" && newest == "1.0.10")
        precondition((try? saved.minimum(key: differentKey, channel: "preview")) == nil)
        precondition((try? saved.minimum(key: pub, channel: "stable")) == nil)
        print("PASS authenticated minimum version record, channel and key checks, version ordering")
        precondition((try? AgentUpdate.verify(body, signature: signature, key: differentKey,
                                               channel: "preview", installed: "1.0.0")) == nil)
        precondition((try? AgentUpdate.verify(body + Data([32]), signature: signature, key: pub,
                                               channel: "preview", installed: "1.0.0")) == nil)
        for (before, after) in [("macos", "windows"), ("preview", "stable"),
                                ("1.0.1","0.9.0"), ("1.0.1","01.0.1"),
                                ("1.0.0","1.0.2"), ("gaia-local-agent","other"),
                                (AgentUpdate.architecture,"other"), (expiry,"2020-01-01T00:00:00Z"),
                                (#""schema":1"#, #""schema":1,"schema":1"#),
                                (#""protocolMin":1"#, #""protocolMin":2"#)] {
            let text = manifest.replacingOccurrences(of: before, with: after)
            do {
                _ = try signed(text)
                preconditionFailure("Accepted invalid signed data")
            } catch AgentUpdate.Issue.invalid, AgentUpdate.Issue.incompatible {
                continue
            }
        }
        let changed = try signed(manifest.replacingOccurrences(of: digest, with: String(repeating:"0", count:64)))!
        precondition((try? changed.validate(package)) == nil)
        precondition((try? release.verifyInstaller(package, team: "TESTTEAM01")) == nil)
        precondition(UpdateFeed.trusted() == nil)
        print("PASS release signature, digest, current version, mutation, wrong key, OS, architecture, protocol, channel, expiration, rollback, unsigned installer")
        if CommandLine.arguments.count > 2 {
            let port = UInt16(CommandLine.arguments[2])!
            let directory = package.deletingLastPathComponent()
            let url = URL(string: "http://127.0.0.1:\(port)/")!
            let feed = UpdateFeed(root: url, channel: "preview", key: pub, team: "TESTTEAM01")
            let metadata = directory.appendingPathComponent("manifest.json")
            let detached = directory.appendingPathComponent("manifest.sig")
            try body.write(to: metadata, options: .withoutOverwriting)
            defer { try? FileManager.default.removeItem(at: metadata) }
            try signature.write(to: detached, options: .withoutOverwriting)
            defer { try? FileManager.default.removeItem(at: detached) }
            let checked = try await feed.check(installed: "1.0.0")
            precondition(checked?.sha256 == digest)
            do {
                _ = try await feed.stage(release)
                preconditionFailure("Unsigned test installer must be rejected")
            } catch AgentUpdate.Issue.untrusted {
                print("PASS loopback signed check, download, rejection before handoff")
            }
        }
    }

    private static func checkPolicy() {
        let midnight = Date(timeIntervalSince1970: 0)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let policy = UpdatePolicy(window: "22:00-01:00")
        precondition(policy.hold(for: "1.2.3", record: nil, now: midnight, calendar: calendar) == nil)
        precondition(policy.hold(for: "1.2.3", record: nil, now: midnight.addingTimeInterval(3600),
                                 calendar: calendar) == .outsideWindow("22:00-01:00"))
        precondition(policy.hold(for: "1.2.3", record: nil, now: midnight.addingTimeInterval(-7200),
                                 calendar: calendar) == nil)
        for invalid in ["", "12:00-12:00", "12:30-24:00", "09:30-12:60", "9:00-12:00"] {
            precondition(UpdatePolicy(window: invalid).hold(for: "1.0.0", record: nil) == .invalid)
        }
        precondition(UpdatePolicy(external: true).hold(for: "1.0.0", record: nil) == .external)
        precondition(UpdatePolicy(pinned: "1.0.1").hold(for: "1.0.2", record: nil) == .pinned("1.0.1"))
        precondition(UpdatePolicy(pinned: "1.0.1").hold(for: "1.0.1", record: nil) == nil)
        precondition(UpdatePolicy(pinned: "1.0.1").hold(for: "1.0.1", record: "1.0.2") == .belowFloor)
        precondition(!UpdatePolicy(minimum: "1.0.2").permitsRuntime("1.0.1", record: "1.0.0"))
        precondition(!UpdatePolicy(minimum: "1.0.2").permitsRuntime("1.0.3", record: "1.0.4"))
        precondition(UpdatePolicy(minimum: "1.0.2").permitsRuntime("1.0.2", record: nil))
        print("PASS policy windows and boundaries, external management, pin and dual minimum enforcement")
    }
}
