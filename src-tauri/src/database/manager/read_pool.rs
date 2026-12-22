//! Idle only. Active requests keep their original concurrency permits.
//! The owning session drops both slots when its catalog lifetime ends.
use super::*;
use std::time::Duration;
use tokio::sync::{Semaphore, SemaphorePermit};

static IDLE: Semaphore = Semaphore::const_new(4);
const TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(super) struct Readers {
    page: Slot<DatabaseConnection>,
    count: Slot<DatabaseConnection>,
}

impl Readers {
    pub(super) fn slot(&mut self, count_only: bool) -> &mut Slot<DatabaseConnection> {
        if count_only {
            &mut self.count
        } else {
            &mut self.page
        }
    }
}

struct Idle<T> {
    value: T,
    _permit: SemaphorePermit<'static>,
    deadline: tokio::time::Instant,
}

pub(super) struct Slot<T> {
    idle: Option<Arc<Mutex<Option<Idle<T>>>>>,
    timer: Option<tokio::task::AbortHandle>,
}

impl<T> Default for Slot<T> {
    fn default() -> Self {
        Self {
            idle: None,
            timer: None,
        }
    }
}

impl<T> Drop for Slot<T> {
    fn drop(&mut self) {
        if let Some(timer) = self.timer.take() {
            timer.abort();
        }
    }
}

impl<T: Send + 'static> Slot<T> {
    pub(super) fn take(&mut self) -> Option<T> {
        if let Some(timer) = self.timer.take() {
            timer.abort();
        }
        let idle = self.idle.take()?.lock().ok()?.take()?;
        (tokio::time::Instant::now() < idle.deadline).then_some(idle.value)
    }

    pub(super) fn put(&mut self, value: T) {
        self.store(value, &IDLE, TTL);
    }

    fn store(&mut self, value: T, budget: &'static Semaphore, ttl: Duration) {
        drop(self.take());
        let Ok(permit) = budget.try_acquire() else {
            return;
        };
        let deadline = tokio::time::Instant::now() + ttl;
        let idle = Arc::new(Mutex::new(Some(Idle {
            value,
            _permit: permit,
            deadline,
        })));
        // Each expiry targets its own allocation, never a later check-in.
        let weak = Arc::downgrade(&idle);
        self.idle = Some(idle);
        self.timer = Some(
            tokio::spawn(async move {
                tokio::time::sleep_until(deadline).await;
                if let Some(item) = weak.upgrade()
                    && let Ok(mut guard) = item.lock()
                {
                    guard.take();
                }
            })
            .abort_handle(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn independent_exclusive_slots_reuse_and_release_capacity() {
        static BUDGET: Semaphore = Semaphore::const_new(2);
        let mut page = Slot::default();
        let mut count = Slot::default();
        let mut other = Slot::default();
        count.store(10, &BUDGET, TTL);
        let mut opened = 0;
        for _ in 0..5 {
            let reader = page.take().unwrap_or_else(|| {
                opened += 1;
                opened
            });
            assert!(page.take().is_none());
            page.store(reader, &BUDGET, TTL);
        }
        assert_eq!(opened, 1);
        other.store(20, &BUDGET, TTL);
        assert!(other.take().is_none());
        assert_eq!(count.take(), Some(10));
        drop(page);
        assert_eq!(BUDGET.available_permits(), 2);
    }

    #[tokio::test]
    async fn idle_expiry_releases_without_another_checkout() {
        static BUDGET: Semaphore = Semaphore::const_new(1);
        let mut slot = Slot::default();
        slot.store(1, &BUDGET, Duration::from_millis(5));
        let permit = tokio::time::timeout(Duration::from_secs(2), BUDGET.acquire())
            .await
            .unwrap()
            .unwrap();
        assert!(slot.take().is_none());
        drop(permit);
    }
}
