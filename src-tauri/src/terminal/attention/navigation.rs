//! Platform side effects are restricted to restoring a live, owned window and
//! emitting its existing session target. This policy cannot create a terminal.
use super::Attention;
use crate::error::{AppError, AppResult};

pub(super) trait Navigation {
    fn validate(&self, target: &Attention) -> AppResult<()>;
    fn owner(&self, session_id: &str) -> AppResult<String>;
    fn open_if_owned(&self, owner: &str, target: &Attention) -> AppResult<()>;
}

pub(super) fn navigate(navigation: &impl Navigation, target: &Attention) -> AppResult<()> {
    for attempt in 0..2 {
        navigation.validate(target)?;
        let owner = navigation.owner(&target.session_id)?;
        match navigation.open_if_owned(&owner, target) {
            Ok(()) => return Ok(()),
            Err(error)
                if attempt == 0
                    && matches!(
                        error.code.as_str(),
                        "terminal_owner" | "shell_integration_owner"
                    ) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        }
    }
    Err(AppError::new(
        "agent_attention_expired",
        "该交互提醒已失效。",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    struct Fixture {
        valid: Cell<bool>,
        owner: RefCell<String>,
        move_on_open: Cell<bool>,
        expire_on_move: bool,
        closed_window: bool,
        ambiguous: bool,
        attempts: Cell<usize>,
        opened: RefCell<Vec<(String, String)>>,
    }
    impl Default for Fixture {
        fn default() -> Self {
            Self {
                valid: Cell::new(true),
                owner: RefCell::new("main".into()),
                move_on_open: Cell::new(false),
                expire_on_move: false,
                closed_window: false,
                ambiguous: false,
                attempts: Cell::new(0),
                opened: RefCell::new(vec![]),
            }
        }
    }
    impl Navigation for Fixture {
        fn validate(&self, _: &Attention) -> AppResult<()> {
            if self.valid.get() {
                Ok(())
            } else {
                Err(AppError::new("agent_attention_expired", "失效"))
            }
        }
        fn owner(&self, _: &str) -> AppResult<String> {
            if self.ambiguous {
                Err(AppError::new("terminal_owner", "归属不明确"))
            } else {
                Ok(self.owner.borrow().clone())
            }
        }
        fn open_if_owned(&self, owner: &str, target: &Attention) -> AppResult<()> {
            self.attempts.set(self.attempts.get() + 1);
            if self.move_on_open.replace(false) {
                *self.owner.borrow_mut() = "detached-current".into();
                if self.expire_on_move {
                    self.valid.set(false);
                }
                return Err(AppError::new("shell_integration_owner", "归属变化"));
            }
            if self.closed_window {
                return Err(AppError::new("agent_attention_expired", "窗口已关闭"));
            }
            self.opened
                .borrow_mut()
                .push((owner.into(), target.session_id.clone()));
            Ok(())
        }
    }
    fn target() -> Attention {
        Attention {
            session_id: "original-pty".into(),
            generation: 7,
            request_id: "request-a".into(),
            pending: true,
            clicked: true,
            kind: super::super::NoticeKind::Interaction,
        }
    }
    #[test]
    fn a_move_retries_current_owner_and_restores_only_the_original_session() {
        let fixture = Fixture::default();
        fixture.move_on_open.set(true);
        navigate(&fixture, &target()).unwrap();
        assert_eq!(
            &*fixture.opened.borrow(),
            &[("detached-current".into(), "original-pty".into())]
        );
        assert_eq!(fixture.attempts.get(), 2);
    }
    #[test]
    fn expiration_during_move_revalidates_before_any_retry_side_effect() {
        let fixture = Fixture {
            expire_on_move: true,
            ..Default::default()
        };
        fixture.move_on_open.set(true);
        assert!(navigate(&fixture, &target()).is_err());
        assert!(fixture.opened.borrow().is_empty());
        assert_eq!(fixture.attempts.get(), 1);
    }
    #[test]
    fn closed_windows_stale_generations_and_restarted_processes_never_open_a_replacement() {
        let closed = Fixture {
            closed_window: true,
            ..Default::default()
        };
        assert!(navigate(&closed, &target()).is_err());
        assert!(closed.opened.borrow().is_empty());
        let stale = Fixture::default();
        stale.valid.set(false);
        assert!(navigate(&stale, &target()).is_err());
        assert_eq!(stale.attempts.get(), 0);
        let ambiguous = Fixture {
            ambiguous: true,
            ..Default::default()
        };
        assert!(navigate(&ambiguous, &target()).is_err());
        assert_eq!(ambiguous.attempts.get(), 0);
    }
    #[test]
    fn repeated_clicks_only_restore_the_same_existing_target() {
        let fixture = Fixture::default();
        navigate(&fixture, &target()).unwrap();
        navigate(&fixture, &target()).unwrap();
        assert_eq!(
            &*fixture.opened.borrow(),
            &[
                ("main".into(), "original-pty".into()),
                ("main".into(), "original-pty".into())
            ]
        );
    }
}
