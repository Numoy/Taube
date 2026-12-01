use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Purpose {
    Quit,
    Update,
}

struct Request {
    id: u64,
    purpose: Purpose,
    windows: BTreeSet<String>,
}

#[derive(Default)]
pub struct Shutdown {
    sequence: u64,
    request: Option<Request>,
}

#[derive(Debug, PartialEq)]
pub enum Progress {
    Waiting,
    Canceled(Purpose),
    Complete(Purpose),
}

impl Shutdown {
    pub fn start(&mut self, windows: BTreeSet<String>, purpose: Purpose) -> Result<u64, String> {
        if self.request.is_some() || windows.is_empty() {
            return Err("Finish the current quit or update request before trying again.".into());
        }
        self.sequence = self.sequence.wrapping_add(1).max(1);
        self.request = Some(Request {
            id: self.sequence,
            purpose,
            windows,
        });
        Ok(self.sequence)
    }

    pub fn acknowledge(&mut self, window: &str, id: u64, saved: bool) -> Progress {
        let Some(request) = self.request.as_mut() else {
            return Progress::Waiting;
        };
        if request.id != id || !request.windows.remove(window) {
            return Progress::Waiting;
        }
        let purpose = request.purpose;
        if !saved {
            self.request = None;
            return Progress::Canceled(purpose);
        }
        if request.windows.is_empty() {
            self.request = None;
            return Progress::Complete(purpose);
        }
        Progress::Waiting
    }

    pub fn destroyed(&mut self, window: &str) -> Progress {
        let Some(request) = self.request.as_ref() else {
            return Progress::Waiting;
        };
        let id = request.id;
        self.acknowledge(window, id, request.purpose == Purpose::Quit)
    }

    pub fn cancel_request(&mut self, id: u64) -> bool {
        if self
            .request
            .as_ref()
            .is_some_and(|request| request.id == id)
        {
            self.request = None;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn windows() -> BTreeSet<String> {
        ["main".into(), "project-second".into()]
            .into_iter()
            .collect()
    }

    #[test]
    fn update_waits_for_every_window_and_completes_only_once() {
        let mut shutdown = Shutdown::default();
        let id = shutdown.start(windows(), Purpose::Update).unwrap();
        assert_eq!(shutdown.acknowledge("main", id, true), Progress::Waiting);
        assert_eq!(shutdown.acknowledge("main", id, true), Progress::Waiting);
        assert_eq!(
            shutdown.acknowledge("project-second", id, true),
            Progress::Complete(Purpose::Update)
        );
        assert_eq!(
            shutdown.acknowledge("project-second", id, true),
            Progress::Waiting
        );
    }

    #[test]
    fn one_busy_window_cancels_and_old_or_foreign_acknowledgements_cannot_approve_a_retry() {
        let mut shutdown = Shutdown::default();
        let old = shutdown.start(windows(), Purpose::Update).unwrap();
        assert_eq!(
            shutdown.acknowledge("main", old, false),
            Progress::Canceled(Purpose::Update)
        );
        let new = shutdown.start(windows(), Purpose::Update).unwrap();
        assert_eq!(
            shutdown.acknowledge("project-second", old, true),
            Progress::Waiting
        );
        assert_eq!(
            shutdown.acknowledge("foreign", new, true),
            Progress::Waiting
        );
        assert_eq!(shutdown.acknowledge("main", new, true), Progress::Waiting);
        assert_eq!(
            shutdown.acknowledge("project-second", new, true),
            Progress::Complete(Purpose::Update)
        );
    }

    #[test]
    fn destroyed_unprepared_window_cancels_an_update_but_completes_a_normal_quit() {
        for purpose in [Purpose::Quit, Purpose::Update] {
            let mut shutdown = Shutdown::default();
            let id = shutdown.start(windows(), purpose).unwrap();
            assert!(shutdown.start(windows(), Purpose::Update).is_err());
            assert_eq!(shutdown.acknowledge("main", id, true), Progress::Waiting);
            assert_eq!(
                shutdown.destroyed("project-second"),
                if purpose == Purpose::Quit {
                    Progress::Complete(purpose)
                } else {
                    Progress::Canceled(purpose)
                }
            );
        }
    }

    #[test]
    fn a_stale_timeout_cannot_cancel_a_new_request() {
        let mut shutdown = Shutdown::default();
        let old = shutdown.start(windows(), Purpose::Update).unwrap();
        assert!(shutdown.cancel_request(old));
        let new = shutdown.start(windows(), Purpose::Update).unwrap();
        assert!(!shutdown.cancel_request(old));
        assert_eq!(shutdown.acknowledge("main", old, true), Progress::Waiting);
        assert_eq!(shutdown.acknowledge("main", new, true), Progress::Waiting);
        assert_eq!(
            shutdown.acknowledge("project-second", new, true),
            Progress::Complete(Purpose::Update)
        );
    }
}
