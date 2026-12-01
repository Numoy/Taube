import Foundation
import Security
import Darwin

let maximumData = 2 * 1024 * 1024
let maximumWire = 12 * 1024 * 1024

struct Request: Decodable {
    let operation: String
    let service: String
    let account: String
    let data: [UInt8]?
}

struct Response: Encodable {
    let status: OSStatus
    let data: [UInt8]?
}

func finish(_ status: OSStatus, _ data: Data? = nil) -> Never {
    let response = Response(status: status, data: data.map(Array.init))
    if let encoded = try? JSONEncoder().encode(response), encoded.count <= maximumWire {
        FileHandle.standardOutput.write(encoded)
    }
    exit(status == errSecSuccess || status == errSecItemNotFound ? 0 : 1)
}

func codePath(_ code: SecCode) -> URL? {
    var information: CFDictionary?
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess,
          let staticCode,
          SecCodeCopySigningInformation(staticCode, [], &information) == errSecSuccess,
          let signing = information as? [String: Any],
          let path = signing[kSecCodeInfoMainExecutable as String] as? URL else { return nil }
    return path.resolvingSymlinksInPath().standardizedFileURL
}

func authenticatedParent() -> Bool {
    let parentPID = getppid()
    guard parentPID > 1,
          BrokerConfiguration.certificateSHA1.range(of: "^[a-fA-F0-9]{40}$", options: .regularExpression) != nil,
          BrokerConfiguration.parentIdentifier.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil else { return false }
    var parent: SecCode?
    var own: SecCode?
    let attributes = [kSecGuestAttributePid as String: parentPID] as CFDictionary
    guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &parent) == errSecSuccess,
          let parent,
          SecCodeCopySelf([], &own) == errSecSuccess,
          let own,
          let parentPath = codePath(parent),
          let ownPath = codePath(own) else { return false }
    let ownDirectory = ownPath.deletingLastPathComponent()
    let parentDirectory = parentPath.deletingLastPathComponent()
    guard ownPath.lastPathComponent == "birdsql-credentials",
          ownDirectory.lastPathComponent == "Helpers",
          parentDirectory.lastPathComponent == "MacOS",
          ownDirectory.deletingLastPathComponent().lastPathComponent == "Contents",
          ownDirectory.deletingLastPathComponent() == parentDirectory.deletingLastPathComponent() else { return false }
    let text = "identifier \"\(BrokerConfiguration.parentIdentifier)\" and certificate leaf = H\"\(BrokerConfiguration.certificateSHA1)\""
    var requirement: SecRequirement?
    guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
          let requirement,
          SecCodeCheckValidity(parent, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess else { return false }
    var information: CFDictionary?
    var staticParent: SecStaticCode?
    guard SecCodeCopyStaticCode(parent, [], &staticParent) == errSecSuccess,
          let staticParent,
          SecCodeCopySigningInformation(staticParent, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
          let signing = information as? [String: Any],
          let flags = signing[kSecCodeInfoFlags as String] as? NSNumber,
          flags.uint32Value & 0x10000 != 0 else { return false }
    let entitlements = signing[kSecCodeInfoEntitlementsDict as String] as? [String: Any] ?? [:]
    for key in ["com.apple.security.get-task-allow", "get-task-allow", "com.apple.security.cs.disable-library-validation", "com.apple.security.cs.allow-dyld-environment-variables", "com.apple.security.cs.allow-unsigned-executable-memory"] {
        if let value = entitlements[key] {
            guard let boolean = value as? NSNumber, !boolean.boolValue else { return false }
        }
    }
    return getppid() == parentPID
}

@main
enum BirdSQLCredentials {
    static func main() {
        guard authenticatedParent() else { finish(errSecAuthFailed) }
        SecKeychainSetUserInteractionAllowed(BrokerConfiguration.userInteractionAllowed)
        var input = Data()
        while true {
            let chunk = FileHandle.standardInput.readData(ofLength: 64 * 1024)
            if chunk.isEmpty { break }
            guard input.count + chunk.count <= maximumWire else { finish(errSecParam) }
            input.append(chunk)
        }
        guard let object = try? JSONSerialization.jsonObject(with: input) as? [String: Any],
              Set(object.keys).isSubset(of: ["operation", "service", "account", "data"]),
              let request = try? JSONDecoder().decode(Request.self, from: input),
              request.service == BrokerConfiguration.service,
              let accountData = request.account.data(using: .utf8),
              let identity = try? JSONDecoder().decode([String].self, from: accountData),
              identity.count == 2,
              identity.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 512 && $0.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) } }),
              request.account.utf8.count <= 8192,
              ["read", "write", "delete"].contains(request.operation),
              request.data == nil || request.operation == "write",
              request.data?.count ?? 0 <= maximumData else { finish(errSecParam) }
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: request.service, kSecAttrAccount as String: request.account]
        var explicitKeychain: SecKeychain?
        if let path = BrokerConfiguration.keychainPath {
            let status = SecKeychainOpen(path, &explicitKeychain)
            guard status == errSecSuccess, let explicitKeychain else { finish(status) }
            query[kSecMatchSearchList as String] = [explicitKeychain]
        }
        switch request.operation {
        case "read":
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            guard status == errSecSuccess else { finish(status) }
            guard let bytes = result as? Data, bytes.count <= maximumData else { finish(errSecDecode) }
            finish(status, bytes)
        case "write":
            guard let data = request.data else { finish(errSecParam) }
            let value = [kSecValueData as String: Data(data)]
            let status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
            if status != errSecItemNotFound { finish(status) }
            query.removeValue(forKey: kSecMatchSearchList as String)
            if let explicitKeychain { query[kSecUseKeychain as String] = explicitKeychain }
            query[kSecValueData as String] = Data(data)
            finish(SecItemAdd(query as CFDictionary, nil))
        case "delete":
            let status = SecItemDelete(query as CFDictionary)
            finish(status == errSecItemNotFound ? errSecSuccess : status)
        default:
            finish(errSecParam)
        }
    }
}
