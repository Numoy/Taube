import Foundation
import Security
import CryptoKit
import Darwin

func fail(_ message: String, _ status: OSStatus? = nil) -> Never {
    let suffix = status.map { " (status \($0))" } ?? ""
    FileHandle.standardError.write(Data((message + suffix + "\n").utf8))
    exit(1)
}

func requireSuccess(_ status: OSStatus, _ action: String) {
    guard status == errSecSuccess else { fail(action, status) }
}

func authorizations(_ acl: SecACL) -> [String] {
    guard let values = SecACLCopyAuthorizations(acl) as? [String], !values.isEmpty else { fail("Cannot inspect the selected signing key's ACL authorizations.") }
    return values
}

func contents(_ acl: SecACL) -> (CFArray?, CFString, SecKeychainPromptSelector) {
    var applications: CFArray?
    var description: CFString?
    var selector = SecKeychainPromptSelector(rawValue: 0)
    requireSuccess(SecACLCopyContents(acl, &applications, &description, &selector), "Cannot inspect the selected signing key's ACL contents.")
    return (applications, description ?? "BirdSQL Local Signing" as CFString, selector)
}

func accessList(_ item: SecKeychainItem) -> (SecAccess, [SecACL]) {
    var access: SecAccess?
    requireSuccess(SecKeychainItemCopyAccess(item, &access), "Cannot read the selected signing key's access policy.")
    guard let access else { fail("The selected signing key has no access policy.") }
    var list: CFArray?
    requireSuccess(SecAccessCopyACLList(access, &list), "Cannot enumerate the selected signing key's ACL entries.")
    guard let entries = list as? [SecACL], !entries.isEmpty else { fail("The selected signing key has no ACL entries.") }
    return (access, entries)
}

let protectedAuthorizations = [kSecACLAuthorizationSign as String, kSecACLAuthorizationExportClear as String, kSecACLAuthorizationExportWrapped as String, kSecACLAuthorizationDecrypt as String, kSecACLAuthorizationMAC as String, kSecACLAuthorizationDerive as String]

func signingPolicy(_ entries: [SecACL]) -> (count: Int, hardened: Bool) {
    var count = 0
    var hardened = true
    for entry in entries {
        let tags = authorizations(entry)
        guard !tags.contains(kSecACLAuthorizationAny as String) else { fail("The selected signing key has a broad authorization rule. Review it manually; no policy was changed.") }
        if tags.contains(where: protectedAuthorizations.contains) {
            count += 1
            let (applications, _, _) = contents(entry)
            hardened = hardened && applications != nil && CFArrayGetCount(applications!) == 0
        }
    }
    guard count > 0 else { fail("No signing authorization was found on the selected private key.") }
    return (count, hardened)
}


@main
enum SigningKeyAccess {
    static func main() throws {
        guard #available(macOS 12.0, *) else { fail("BirdSQL signing policy requires macOS 12 or newer.") }
        let arguments = CommandLine.arguments
        guard arguments.count == 4, ["inspect", "harden"].contains(arguments[1]) else { fail("Usage: signing-key-access inspect|harden CERTIFICATE_SHA1 ABSOLUTE_KEYCHAIN_PATH") }
        let mode = arguments[1]
        let fingerprint = arguments[2].lowercased()
        let path = arguments[3]
        guard fingerprint.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
              path.hasPrefix("/"), !path.utf8.contains(0) else { fail("Invalid signing certificate fingerprint or Keychain path.") }
        #if BIRDSQL_ACL_FIXTURE
        guard path == FixtureConfiguration.keychainPath, fingerprint == FixtureConfiguration.fingerprint else { fail("The fixture utility may access only its owned test identity.") }
        SecKeychainSetUserInteractionAllowed(false)
        #endif
        var keychain: SecKeychain?
        requireSuccess(SecKeychainOpen(path, &keychain), "Cannot open the specified signing Keychain.")
        guard let keychain else { fail("The specified signing Keychain is unavailable.") }
        var found: CFTypeRef?
        let query: [String: Any] = [kSecClass as String: kSecClassCertificate, kSecMatchSearchList as String: [keychain], kSecReturnRef as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
        requireSuccess(SecItemCopyMatching(query as CFDictionary, &found), "Cannot inspect signing certificates in the specified Keychain.")
        guard let certificates = found as? [SecCertificate] else { fail("Cannot read certificate references.") }
        let matches = certificates.filter { certificate in
            let data = SecCertificateCopyData(certificate) as Data
            return Insecure.SHA1.hash(data: data).map { String(format: "%02x", $0) }.joined() == fingerprint
        }
        guard matches.count == 1 else { fail("The exact pinned signing certificate was not uniquely found. No policy was changed.") }
        let certificate = matches[0]
        var name: CFString?
        requireSuccess(SecCertificateCopyCommonName(certificate, &name), "Cannot inspect the pinned signing certificate name.")
        guard (name as String?) == "BirdSQL Local Signing" else { fail("The pinned certificate is not the dedicated BirdSQL Local Signing identity. No policy was changed.") }
        var identity: SecIdentity?
        requireSuccess(SecIdentityCreateWithCertificate(keychain, certificate, &identity), "Cannot find the private key paired with the pinned BirdSQL certificate.")
        guard let identity else { fail("The dedicated BirdSQL signing identity is unavailable.") }
        var privateKey: SecKey?
        requireSuccess(SecIdentityCopyPrivateKey(identity, &privateKey), "Cannot reference the dedicated BirdSQL signing key.")
        guard let privateKey else { fail("The dedicated BirdSQL signing private key is unavailable.") }
        let item = unsafeBitCast(privateKey, to: SecKeychainItem.self)
        let (access, entries) = accessList(item)
        let before = signingPolicy(entries)
        if mode == "harden" && !before.hardened {
            for entry in entries {
                let tags = authorizations(entry)
                if !tags.contains(where: protectedAuthorizations.contains) { continue }
                let (applications, description, selector) = contents(entry)
                if applications != nil && CFArrayGetCount(applications!) == 0 { continue }
                let protectedSelector = selector.union(.requirePassphase)
                requireSuccess(SecACLSetContents(entry, [] as CFArray, description, protectedSelector), "Cannot protect the dedicated BirdSQL signing-key authorization rule.")
            }
            let planned = signingPolicy(entries)
            guard planned.hardened else { fail("Cannot prepare the protected signing policy. No stored policy was changed.") }
            let status = SecKeychainItemSetAccess(item, access)
            requireSuccess(status, "Cannot protect the BirdSQL signing key. Approve the macOS authorization prompt locally and retry; no Mac password is read by this utility.")
        }
        let (_, finalEntries) = accessList(item)
        let after = signingPolicy(finalEntries)
        if mode == "harden" && !after.hardened { fail("The signing key policy did not persist as requested.") }
        let result: [String: Any] = ["fingerprint": fingerprint, "protectedRules": after.count, "requiresSigningApproval": after.hardened, "changed": mode == "harden" && !before.hardened]
        var diagnostics = result
        diagnostics["rules"] = finalEntries.filter { authorizations($0).contains(where: protectedAuthorizations.contains) }.map { entry -> [String: Any] in
            let (applications, _, selector) = contents(entry)
            return ["authorizations": authorizations(entry), "applicationCount": applications.map(CFArrayGetCount) ?? -1, "promptFlags": selector.rawValue]
        }
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: diagnostics, options: [.sortedKeys]))
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
}
