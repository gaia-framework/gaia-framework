import Foundation

/// Managed preferences may narrow the signed channel. They cannot replace
/// the bundled key, redirect downloads or approve an installation.
struct UpdatePolicy {
    enum Hold: Equatable {
        case external, invalid, pinned(String), outsideWindow(String), belowFloor

        var message: String {
            switch self {
            case .external: return "Updates managed by your administrator"
            case .invalid: return "Review update policy with your administrator"
            case let .pinned(value): return "Only version \(value) is approved"
            case let .outsideWindow(value): return "Update window \(value) local time"
            case .belowFloor: return "Request a newer release from your administrator"
            }
        }
    }

    let external: Bool
    let pinned: String?
    let window: String?
    let minimum: String?

    init(external: Bool = false, pinned: String? = nil, window: String? = nil, minimum: String? = nil) {
        self.external = external
        self.pinned = pinned
        self.window = window
        self.minimum = minimum
    }

    static func managed(_ defaults: UserDefaults = .standard) -> Self {
        func managedValue(_ key: String) -> String? {
            guard defaults.objectIsForced(forKey: key) else { return nil }
            return defaults.object(forKey: key) as? String ?? ""
        }
        let external = defaults.objectIsForced(forKey: "GAIAExternalUpdates") &&
            (defaults.object(forKey: "GAIAExternalUpdates") as? Bool ?? true)
        return Self(external: external, pinned: managedValue("GAIAPinnedVersion"),
                    window: managedValue("GAIAMaintenanceWindow"), minimum: managedValue("GAIAMinimumVersion"))
    }

    func permitsRuntime(_ version: String, record: String?) -> Bool {
        do {
            let installed = try AgentUpdate.components(version)
            for minimum in [record, self.minimum].compactMap({ $0 }) {
                if installed.lexicographicallyPrecedes(try AgentUpdate.components(minimum)) { return false }
            }
            return true
        } catch { return false }
    }

    func hold(for version: String, record: String?, now: Date = Date(), calendar: Calendar = .current) -> Hold? {
        if external { return .external }
        guard permitsRuntime(version, record: record) else { return .belowFloor }
        if let pinned {
            guard (try? AgentUpdate.components(pinned)) != nil else { return .invalid }
            if version != pinned { return .pinned(pinned) }
        }
        if let window {
            let fields = window.split(separator: "-", omittingEmptySubsequences: false)
            guard fields.count == 2, let start = minute(fields[0]), let end = minute(fields[1]), start != end else {
                return .invalid
            }
            let current = calendar.component(.hour, from: now) * 60 + calendar.component(.minute, from: now)
            let open = start < end ? (start..<end).contains(current) : current >= start || current < end
            if !open { return .outsideWindow(window) }
        }
        return nil
    }

    private func minute(_ value: Substring) -> Int? {
        guard value.utf8.count == 5, value.dropFirst(2).first == ":",
              value.filter({ $0.isASCII && $0.isNumber }).count == 4,
              let hour = Int(value.prefix(2)), let minute = Int(value.suffix(2)),
              (0...23).contains(hour), (0...59).contains(minute) else { return nil }
        return 60 * hour + minute
    }
}

/// Retain only signed public release data. Expired records may constrain
/// execution, but are never used to approve a download or installation.
struct ReleaseFloor: Codable, Sendable {
    let manifest: Data
    let signature: Data

    func minimum(key: Data, channel: String) throws -> String {
        try AgentUpdate.authenticated(manifest, signature: signature, key: key, channel: channel).minimumVersion
    }

    static func newer(_ a: String?, _ b: String) throws -> String {
        let next = try AgentUpdate.components(b)
        guard let a else { return b }
        return try next.lexicographicallyPrecedes(AgentUpdate.components(a)) ? a : b
    }
}
