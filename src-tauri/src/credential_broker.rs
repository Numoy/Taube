use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
#[cfg(any(birdsql_credential_broker, test))]
use std::path::Path;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_DATA: usize = 2 * 1024 * 1024;
const MAX_WIRE: usize = 12 * 1024 * 1024;

#[derive(Serialize)]
struct Request<'a> {
    operation: &'a str,
    service: &'a str,
    account: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<&'a [u8]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    status: i32,
    data: Option<Vec<u8>>,
}

pub(super) fn required() -> bool {
    !cfg!(debug_assertions) || cfg!(birdsql_credential_broker)
}

#[cfg(any(birdsql_credential_broker, test))]
fn verified_path(executable: &Path, expected: &[u8]) -> Result<PathBuf, String> {
    let directory = executable
        .parent()
        .filter(|path| path.file_name().is_some_and(|name| name == "MacOS"))
        .and_then(Path::parent)
        .filter(|path| path.file_name().is_some_and(|name| name == "Contents"))
        .ok_or("The credential broker requires the installed BirdSQL application bundle.")?;
    let path = directory.join("Helpers/birdsql-credentials");
    let metadata = std::fs::symlink_metadata(&path)
        .map_err(|_| "The signed BirdSQL credential broker is missing. Reinstall BirdSQL.")?;
    let mut actual = Vec::new();
    if metadata.is_file() && metadata.len() == expected.len() as u64 && !expected.is_empty() {
        std::fs::File::open(&path)
            .and_then(|file| {
                file.take(expected.len() as u64 + 1)
                    .read_to_end(&mut actual)
            })
            .map_err(|_| "Cannot verify the signed BirdSQL credential broker.")?;
    }
    if expected.is_empty() || actual != expected {
        return Err(
            "The BirdSQL credential broker does not match this signed build. Reinstall BirdSQL."
                .into(),
        );
    }
    Ok(path)
}

#[cfg(birdsql_credential_broker)]
fn broker_path() -> Result<PathBuf, String> {
    let executable =
        std::env::current_exe().map_err(|_| "Cannot locate the installed BirdSQL application.")?;
    verified_path(
        &executable,
        include_bytes!(concat!(env!("OUT_DIR"), "/birdsql-credentials")),
    )
}

#[cfg(not(birdsql_credential_broker))]
fn broker_path() -> Result<PathBuf, String> {
    Err("This release does not include the signed BirdSQL credential broker. Reinstall a correctly packaged build.".into())
}

#[cfg(birdsql_credential_broker)]
fn verify_child(pid: u32) -> Result<(), String> {
    use security_framework::os::macos::code_signing::{
        Flags, GuestAttributes, SecCode, SecRequirement,
    };
    let mut attributes = GuestAttributes::new();
    attributes.set_pid(i32::try_from(pid).map_err(|_| "Invalid credential broker process.")?);
    let code = SecCode::copy_guest_with_attribues(None, &attributes, Flags::NONE)
        .map_err(|_| "Cannot authenticate the running BirdSQL credential broker.")?;
    let requirement: SecRequirement =
        format!("cdhash H\"{}\"", env!("BIRDSQL_CREDENTIAL_BROKER_CDHASH"))
            .parse()
            .map_err(|_| "Invalid embedded credential broker identity.")?;
    code.check_validity(Flags::STRICT_VALIDATE, &requirement)
        .map_err(|_| {
            "The running BirdSQL credential broker failed code signature validation.".into()
        })
}

#[cfg(not(birdsql_credential_broker))]
fn verify_child(_pid: u32) -> Result<(), String> {
    Err("The credential broker identity is unavailable in this build.".into())
}

fn decode_response(bytes: &[u8], operation: &str) -> Result<Option<Vec<u8>>, String> {
    let response: Response = serde_json::from_slice(bytes)
        .map_err(|_| "The BirdSQL credential broker returned an invalid response.")?;
    if response
        .data
        .as_ref()
        .is_some_and(|data| data.len() > MAX_DATA)
        || (operation != "read" && response.data.is_some())
        || (response.status != 0 && response.data.is_some())
    {
        return Err("The BirdSQL credential broker returned an invalid response.".into());
    }
    match response.status {
        0 if operation == "read" && response.data.is_none() => {
            Err("The BirdSQL credential broker returned no credential data.".into())
        }
        0 => Ok(response.data),
        -25300 if operation == "read" => Ok(None),
        status => Err(format!(
            "macOS Keychain access failed (status {status}). Unlock your login keychain and allow BirdSQL Credentials access, then retry."
        )),
    }
}

pub(super) fn request(
    operation: &str,
    service: &str,
    account: &str,
    data: Option<&[u8]>,
) -> Result<Option<Vec<u8>>, String> {
    if data.is_some_and(|bytes| bytes.len() > MAX_DATA) {
        return Err("The credential envelope exceeds the secure storage limit.".into());
    }
    let input = serde_json::to_vec(&Request {
        operation,
        service,
        account,
        data,
    })
    .map_err(|_| "Cannot encode the credential broker request.")?;
    if input.len() > MAX_WIRE {
        return Err("The credential request exceeds the secure storage limit.".into());
    }
    let path = broker_path()?;
    let mut child = Command::new(path)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Cannot start the signed BirdSQL credential broker.")?;
    if let Err(error) = verify_child(child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let mut input_pipe = child
        .stdin
        .take()
        .ok_or("Cannot communicate with the signed BirdSQL credential broker.")?;
    let output_pipe = child
        .stdout
        .take()
        .ok_or("Cannot communicate with the signed BirdSQL credential broker.")?;
    let writer = std::thread::spawn(move || input_pipe.write_all(&input));
    let reader = std::thread::spawn(move || {
        let mut output = Vec::new();
        output_pipe
            .take(MAX_WIRE as u64 + 1)
            .read_to_end(&mut output)?;
        Ok::<_, std::io::Error>(output)
    });
    let started = Instant::now();
    let outcome = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < Duration::from_secs(180) => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => break Err(
                "The Keychain authorization request timed out. Retry and approve the macOS prompt."
                    .to_string(),
            ),
            Err(_) => {
                break Err("Cannot wait for the signed BirdSQL credential broker.".to_string());
            }
        }
    };
    if outcome.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    let wrote = writer.join();
    let output = reader.join();
    let status = outcome?;
    let bytes = output
        .map_err(|_| "Cannot read the credential broker response.")?
        .map_err(|_| "Cannot read the credential broker response.")?;
    if bytes.len() > MAX_WIRE {
        return Err("The credential broker response exceeds the secure storage limit.".into());
    }
    if !matches!(wrote, Ok(Ok(()))) && bytes.is_empty() {
        return Err("Cannot send the credential broker request.".into());
    }
    let result = decode_response(&bytes, operation)?;
    if !status.success() {
        return Err("The signed BirdSQL credential broker exited unexpectedly.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_requires_exact_regular_frozen_bytes_in_bundle() {
        let directory = tempfile::tempdir().unwrap();
        let contents = directory.path().join("BirdSQL.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::create_dir_all(contents.join("Helpers")).unwrap();
        let executable = contents.join("MacOS/fieldwork");
        let helper = contents.join("Helpers/birdsql-credentials");
        assert!(verified_path(&executable, b"frozen").is_err());
        std::fs::write(&helper, b"frozen").unwrap();
        assert_eq!(verified_path(&executable, b"frozen").unwrap(), helper);
        std::fs::write(&helper, b"forged").unwrap();
        assert!(verified_path(&executable, b"frozen").is_err());
        assert!(verified_path(&executable, b"").is_err());
        assert!(verified_path(&directory.path().join("fieldwork"), b"frozen").is_err());
        std::fs::remove_file(&helper).unwrap();
        let target = directory.path().join("external");
        std::fs::write(&target, b"frozen").unwrap();
        std::os::unix::fs::symlink(&target, &helper).unwrap();
        assert!(verified_path(&executable, b"frozen").is_err());
    }

    #[cfg(birdsql_credential_broker)]
    #[test]
    fn live_untrusted_child_is_rejected_before_credential_input() {
        let mut child = Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let result = verify_child(child.id());
        let _ = child.kill();
        let _ = child.wait();
        assert!(result.is_err());
    }

    #[test]
    fn broker_response_bounds_and_errors_do_not_expose_secrets() {
        assert_eq!(
            decode_response(br#"{"status":0,"data":[0,255,32]}"#, "read").unwrap(),
            Some(vec![0, 255, 32])
        );
        assert!(
            decode_response(br#"{"status":-25300}"#, "read")
                .unwrap()
                .is_none()
        );
        for response in [
            br#"{"status":0}"#.as_slice(),
            br#"{"status":-25293,"data":[115]}"#,
            br#"{"status":0,"extra":"secret"}"#,
            br#"{"status":0,"data":[256]}"#,
        ] {
            let error = decode_response(response, "read").unwrap_err();
            assert!(!error.contains("secret"));
        }
        assert!(decode_response(br#"{"status":0,"data":[1]}"#, "write").is_err());
        assert!(
            decode_response(br#"{"status":-25293}"#, "read")
                .unwrap_err()
                .contains("-25293")
        );
        assert_eq!(decode_response(br#"{"status":0}"#, "write").unwrap(), None);
        assert!(decode_response(br#"not json"#, "read").is_err());
        let oversized = serde_json::json!({"status": 0, "data": vec![1u8; MAX_DATA + 1]});
        assert!(decode_response(&serde_json::to_vec(&oversized).unwrap(), "read").is_err());
    }

    #[test]
    fn request_rejects_oversized_payload_and_reports_missing_broker_without_panicking() {
        let huge = vec![b'a'; MAX_DATA + 1];
        assert!(
            request("write", "svc", "acct", Some(&huge))
                .unwrap_err()
                .contains("storage limit")
        );
        if !cfg!(birdsql_credential_broker) {
            assert!(
                request("read", "svc", "acct", None)
                    .unwrap_err()
                    .contains("credential broker")
            );
        }
    }
}
