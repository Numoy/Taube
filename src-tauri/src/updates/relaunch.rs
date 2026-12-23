use std::ffi::{OsStr, OsString};
#[cfg(target_os = "macos")]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const SHELL: &str = "/bin/sh";
pub(super) const LSREGISTER: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
pub(super) const OPEN: &str = "/usr/bin/open";

#[cfg(target_os = "macos")]
const RELAUNCH_SCRIPT: &str = r#"pid=$1
max_polls=$2
lsregister=$3
open=$4
bundle=$5
exe=$6
shift 6
i=0
while /bin/kill -0 "$pid" 2>/dev/null && [ "$i" -lt "$max_polls" ]; do
  /bin/sleep 0.05
  i=$((i + 1))
done
if [ -x "$lsregister" ]; then
  "$lsregister" -f "$bundle" >/dev/null 2>&1 || true
fi
if [ "$#" -gt 0 ]; then
  "$open" -n "$bundle" --args "$@" || exec "$exe" "$@"
else
  "$open" -n "$bundle" || exec "$exe"
fi"#;

pub(super) const DEFAULT_MAX_POLLS: u32 = 200;

pub(super) fn bundle_root(executable: &Path) -> Option<PathBuf> {
    if !executable.is_absolute() {
        return None;
    }
    let macos = executable.parent()?;
    if macos.file_name() != Some(OsStr::new("MacOS")) {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name() != Some(OsStr::new("Contents")) {
        return None;
    }
    let bundle = contents.parent()?;
    if bundle.extension() != Some(OsStr::new("app")) {
        return None;
    }
    Some(bundle.to_path_buf())
}

pub(super) fn forward_args(args: impl IntoIterator<Item = OsString>) -> Vec<OsString> {
    args.into_iter()
        .filter(|arg| !arg.to_string_lossy().starts_with("-psn_"))
        .collect()
}

pub(super) fn schedule(pending: &AtomicBool, executable: Option<&Path>) -> bool {
    #[cfg(target_os = "macos")]
    if executable.and_then(bundle_root).is_some() {
        pending.store(true, Ordering::SeqCst);
        return true;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (pending, executable);
    false
}

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
pub(super) fn build_command(
    shell: &Path,
    lsregister: &Path,
    open: &Path,
    pid: u32,
    max_polls: u32,
    bundle: &Path,
    executable: &Path,
    args: &[OsString],
) -> Command {
    let mut command = Command::new(shell);
    command
        .arg("-c")
        .arg(RELAUNCH_SCRIPT)
        .arg("sh")
        .arg(pid.to_string())
        .arg(max_polls.to_string())
        .arg(lsregister)
        .arg(open)
        .arg(bundle)
        .arg(executable)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    command
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_pending<F>(
    pending: &AtomicBool,
    executable: Option<&Path>,
    args: impl IntoIterator<Item = OsString>,
    shell: &Path,
    lsregister: &Path,
    open: &Path,
    pid: u32,
    fallback: F,
) where
    F: FnOnce(),
{
    if !pending.swap(false, Ordering::SeqCst) {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let forwarded = forward_args(args);
        let spawned = executable
            .and_then(|exe| bundle_root(exe).map(|bundle| (bundle, exe)))
            .ok_or_else(|| std::io::Error::other("missing macOS application bundle"))
            .and_then(|(bundle, exe)| {
                build_command(
                    shell,
                    lsregister,
                    open,
                    pid,
                    DEFAULT_MAX_POLLS,
                    &bundle,
                    exe,
                    &forwarded,
                )
                .spawn()
                .map(|_| ())
            });
        if let Err(error) = spawned {
            eprintln!("Taube update relaunch helper failed: {error}");
            fallback();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (executable, args, shell, lsregister, open, pid);
        fallback();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use std::os::unix::fs::PermissionsExt;
    #[cfg(target_os = "macos")]
    use std::time::{Duration, Instant};

    #[cfg(target_os = "macos")]
    fn write_script(path: &Path, body: &str) {
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn bundle_root_matches_only_macos_application_bundles() {
        assert_eq!(
            bundle_root(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
            Some(PathBuf::from("/Applications/Taube.app"))
        );
        for invalid in [
            "/usr/local/bin/taube",
            "/Applications/Taube/Contents/MacOS/taube",
            "/Applications/Taube.app/MacOS/taube",
            "/Applications/Taube.app/Contents/Helpers/taube",
            "Taube.app/Contents/MacOS/taube",
            "taube",
        ] {
            assert_eq!(bundle_root(Path::new(invalid)), None, "{invalid}");
        }
    }

    #[test]
    fn forward_args_drops_process_serial_numbers_and_preserves_other_arguments() {
        let forwarded = forward_args([
            OsString::from("-psn_0_12345"),
            OsString::from("--project"),
            OsString::from("my workspace"),
        ]);
        assert_eq!(
            forwarded,
            vec![OsString::from("--project"), OsString::from("my workspace")]
        );
    }

    #[test]
    fn schedule_sets_pending_only_for_macos_bundles() {
        let pending = AtomicBool::new(false);
        assert!(schedule(
            &pending,
            Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
        ));
        assert!(pending.load(Ordering::SeqCst));

        pending.store(false, Ordering::SeqCst);
        assert!(!schedule(&pending, Some(Path::new("/tmp/taube"))));
        assert!(!pending.load(Ordering::SeqCst));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn relauncher_waits_for_exit_refreshes_launch_services_and_opens_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("events.log");
        let lsregister = dir.path().join("lsregister");
        let open = dir.path().join("open");
        write_script(
            &lsregister,
            &format!(
                "if /bin/kill -0 \"$OLD\" 2>/dev/null; then s=running; else s=exited; fi\nprintf 'lsregister:%s:%s\\n' \"$s\" \"$*\" >> '{}'",
                log.display()
            ),
        );
        write_script(
            &open,
            &format!(
                "if /bin/kill -0 \"$OLD\" 2>/dev/null; then s=running; else s=exited; fi\nprintf 'open:%s:%s\\n' \"$s\" \"$*\" >> '{}'",
                log.display()
            ),
        );
        let mut old = Command::new("/bin/sleep")
            .arg("30")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let old_pid = old.id();
        let mut command = build_command(
            Path::new(SHELL),
            &lsregister,
            &open,
            old_pid,
            DEFAULT_MAX_POLLS,
            Path::new("/Applications/Taube.app"),
            Path::new("/nonexistent"),
            &[],
        );
        let mut waiter = command.env("OLD", old_pid.to_string()).spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let waiter_pid = waiter.id().to_string();
        while waiter.try_wait().unwrap().is_none() {
            let polling = Command::new("/usr/bin/pgrep")
                .args(["-P", &waiter_pid, "sleep"])
                .stdout(Stdio::null())
                .status()
                .unwrap()
                .success();
            if polling {
                break;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(20));
        }

        old.kill().unwrap();
        old.wait().unwrap();
        let status = waiter.wait().unwrap();
        assert!(status.success());
        assert_eq!(
            std::fs::read_to_string(&log).unwrap(),
            "lsregister:exited:-f /Applications/Taube.app\nopen:exited:-n /Applications/Taube.app\n"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn relauncher_forwards_arguments_and_tolerates_failing_lsregister() {
        let dir = tempfile::tempdir().unwrap();
        let record = dir.path().join("open.log");
        let lsregister = dir.path().join("lsregister");
        let open = dir.path().join("open");
        write_script(&lsregister, "exit 1");
        write_script(
            &open,
            &format!("printf '%s\\n' \"$@\" > '{}'", record.display()),
        );
        let mut exited = Command::new("/usr/bin/true").spawn().unwrap();
        exited.wait().unwrap();

        let args = [OsString::from("--flag"), OsString::from("two words")];
        let status = build_command(
            Path::new(SHELL),
            &lsregister,
            &open,
            exited.id(),
            DEFAULT_MAX_POLLS,
            Path::new("/Applications/Taube.app"),
            Path::new("/nonexistent"),
            &args,
        )
        .spawn()
        .unwrap()
        .wait()
        .unwrap();
        assert!(status.success());
        assert_eq!(
            std::fs::read_to_string(&record).unwrap(),
            "-n\n/Applications/Taube.app\n--args\n--flag\ntwo words\n"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn relauncher_falls_back_to_direct_executable_when_open_fails() {
        let dir = tempfile::tempdir().unwrap();
        let record = dir.path().join("exe.log");
        let exe = dir.path().join("taube");
        write_script(
            &exe,
            &format!("printf 'run:%s\\n' \"$*\" >> '{}'", record.display()),
        );
        let mut exited = Command::new("/usr/bin/true").spawn().unwrap();
        exited.wait().unwrap();

        let status = build_command(
            Path::new(SHELL),
            Path::new("/nonexistent/lsregister"),
            Path::new("/usr/bin/false"),
            exited.id(),
            DEFAULT_MAX_POLLS,
            Path::new("/Applications/Taube.app"),
            &exe,
            &[OsString::from("--flag"), OsString::from("two words")],
        )
        .spawn()
        .unwrap()
        .wait()
        .unwrap();
        assert!(status.success());

        let status = build_command(
            Path::new(SHELL),
            Path::new("/nonexistent/lsregister"),
            Path::new("/usr/bin/false"),
            exited.id(),
            DEFAULT_MAX_POLLS,
            Path::new("/Applications/Taube.app"),
            &exe,
            &[],
        )
        .spawn()
        .unwrap()
        .wait()
        .unwrap();
        assert!(status.success());
        assert_eq!(
            std::fs::read_to_string(&record).unwrap(),
            "run:--flag two words\nrun:\n"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn relauncher_proceeds_when_wait_budget_expires() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("timed_out");
        let open = dir.path().join("open");
        write_script(
            &open,
            &format!("printf '%s' \"$*\" > '{}'", marker.display()),
        );
        let mut lingering = Command::new("/bin/sleep")
            .arg("30")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let status = build_command(
            Path::new(SHELL),
            Path::new("/nonexistent/lsregister"),
            &open,
            lingering.id(),
            2,
            Path::new("/Applications/Taube.app"),
            Path::new("/nonexistent"),
            &[],
        )
        .spawn()
        .unwrap()
        .wait()
        .unwrap();
        let _ = lingering.kill();
        let _ = lingering.wait();
        assert!(status.success());
        assert_eq!(
            std::fs::read_to_string(&marker).unwrap(),
            "-n /Applications/Taube.app"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn run_pending_skips_when_not_scheduled_and_uses_fallback_on_error() {
        let pending = AtomicBool::new(false);
        let mut fallback_calls = 0;
        run_pending(
            &pending,
            None,
            [],
            Path::new(SHELL),
            Path::new(LSREGISTER),
            Path::new(OPEN),
            0,
            || fallback_calls += 1,
        );
        assert_eq!(fallback_calls, 0);

        pending.store(true, Ordering::SeqCst);
        run_pending(
            &pending,
            Some(Path::new("/tmp/not-a-bundle")),
            [],
            Path::new(SHELL),
            Path::new(LSREGISTER),
            Path::new(OPEN),
            0,
            || fallback_calls += 1,
        );
        assert_eq!(fallback_calls, 1);
        assert!(!pending.load(Ordering::SeqCst));

        pending.store(true, Ordering::SeqCst);
        run_pending(
            &pending,
            Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
            [],
            Path::new("/nonexistent/sh"),
            Path::new(LSREGISTER),
            Path::new(OPEN),
            0,
            || fallback_calls += 1,
        );
        assert_eq!(fallback_calls, 2);

        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("launched");
        let open = dir.path().join("open");
        write_script(
            &open,
            &format!("printf '%s' \"$*\" > '{}'", marker.display()),
        );
        let mut exited = Command::new("/usr/bin/true").spawn().unwrap();
        exited.wait().unwrap();

        pending.store(true, Ordering::SeqCst);
        run_pending(
            &pending,
            Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
            [OsString::from("-psn_0_99")],
            Path::new(SHELL),
            Path::new("/nonexistent/lsregister"),
            &open,
            exited.id(),
            || fallback_calls += 1,
        );
        assert_eq!(fallback_calls, 2);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !marker.exists() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(
            std::fs::read_to_string(&marker).unwrap(),
            "-n /Applications/Taube.app"
        );
    }
}
