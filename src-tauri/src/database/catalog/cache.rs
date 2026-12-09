use crate::{
    error::{AppError, AppResult},
    models::database_catalog::DatabaseCatalogPage,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore};
const MAX_BYTES: usize = 8 * 1024 * 1024;
struct Cached {
    scope: String,
    version: u64,
    value: Arc<DatabaseCatalogPage>,
    bytes: usize,
    touched: u64,
    created: Instant,
}
#[derive(Default)]
struct State {
    clock: u64,
    versions: HashMap<String, u64>,
    values: HashMap<String, Cached>,
    locks: HashMap<String, Arc<AsyncMutex<()>>>,
}
#[derive(Clone)]
pub struct CatalogCache {
    state: Arc<Mutex<State>>,
    admitted: Arc<Semaphore>,
    active: Arc<Semaphore>,
}
pub struct CatalogTicket {
    pub version: u64,
    scope: String,
    key: String,
    lock: Arc<AsyncMutex<()>>,
    _admission: OwnedSemaphorePermit,
}
impl Default for CatalogCache {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(State::default())),
            admitted: Arc::new(Semaphore::new(32)),
            active: Arc::new(Semaphore::new(4)),
        }
    }
}
fn failed() -> AppError {
    AppError::new(
        "database_catalog_limit",
        "结构查询队列或缓存已满，请稍后重试。",
    )
}
impl State {
    fn tick(&mut self) -> AppResult<u64> {
        self.clock = self.clock.checked_add(1).ok_or_else(failed)?;
        Ok(self.clock)
    }
}
impl CatalogTicket {
    pub async fn lock(&self) -> AppResult<OwnedMutexGuard<()>> {
        tokio::time::timeout(Duration::from_secs(15), self.lock.clone().lock_owned())
            .await
            .map_err(|_| failed())
    }
}
impl CatalogCache {
    pub fn ticket(
        &self,
        profile: &str,
        scope: String,
        key: String,
        refresh: bool,
    ) -> AppResult<CatalogTicket> {
        if scope.len() > 8192 || key.len() > 8192 {
            return Err(failed());
        }
        let admission = self
            .admitted
            .clone()
            .try_acquire_owned()
            .map_err(|_| failed())?;
        let mut state = self.state.lock().map_err(|_| failed())?;
        if refresh || !state.versions.contains_key(&scope) {
            let version = state.tick()?;
            if !state.versions.contains_key(&scope)
                && state.versions.len() >= 128
                && let Some(old) = state
                    .versions
                    .iter()
                    .min_by_key(|(_, version)| **version)
                    .map(|(key, _)| key.clone())
            {
                state.versions.remove(&old);
                state.values.retain(|_, value| value.scope != old);
            }
            state.versions.insert(scope.clone(), version);
            state.values.retain(|_, value| value.scope != scope);
        }
        let version = *state.versions.get(&scope).ok_or_else(failed)?;
        if !state.locks.contains_key(profile) {
            state.locks.retain(|_, lock| Arc::strong_count(lock) > 1);
            if state.locks.len() >= 32 {
                return Err(failed());
            }
        }
        let lock = state
            .locks
            .entry(profile.into())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone();
        Ok(CatalogTicket {
            version,
            scope,
            key,
            lock,
            _admission: admission,
        })
    }
    pub fn current(&self, ticket: &CatalogTicket) -> bool {
        self.state
            .lock()
            .is_ok_and(|state| state.versions.get(&ticket.scope) == Some(&ticket.version))
    }
    pub fn get(&self, ticket: &CatalogTicket) -> AppResult<Option<Arc<DatabaseCatalogPage>>> {
        let mut state = self.state.lock().map_err(|_| failed())?;
        let tick = state.tick()?;
        if state.versions.get(&ticket.scope) != Some(&ticket.version) {
            return Ok(None);
        }
        Ok(state
            .values
            .get_mut(&ticket.key)
            .filter(|value| {
                value.scope == ticket.scope
                    && value.version == ticket.version
                    && value.created.elapsed() < Duration::from_secs(30)
            })
            .map(|value| {
                value.touched = tick;
                value.value.clone()
            }))
    }
    pub async fn active(&self) -> AppResult<OwnedSemaphorePermit> {
        tokio::time::timeout(Duration::from_secs(15), self.active.clone().acquire_owned())
            .await
            .map_err(|_| failed())?
            .map_err(|_| failed())
    }
    /// Drop every cached page after a process-wide suspension gap. Versions
    /// advance so any in-flight metadata response is rejected as stale.
    pub fn clear(&self) {
        if let Ok(mut state) = self.state.lock() {
            let scopes = state.versions.keys().cloned().collect::<Vec<_>>();
            for scope in scopes {
                state.clock = state.clock.saturating_add(1);
                let clock = state.clock;
                state.versions.insert(scope, clock);
            }
            state.values.clear();
        }
    }
    pub fn put(
        &self,
        ticket: &CatalogTicket,
        page: DatabaseCatalogPage,
    ) -> AppResult<Arc<DatabaseCatalogPage>> {
        let size = serde_json::to_vec(&page).map_err(|_| failed())?.len();
        if size > 1024 * 1024 {
            return Err(failed());
        }
        let bytes = size + ticket.key.len() + ticket.scope.len() + 256;
        let mut state = self.state.lock().map_err(|_| failed())?;
        if state.versions.get(&ticket.scope) != Some(&ticket.version) {
            return Err(AppError::new(
                "database_catalog_changed",
                "结构已刷新，请重新加载当前范围。",
            ));
        }
        state.values.remove(&ticket.key);
        state
            .values
            .retain(|_, value| value.created.elapsed() < Duration::from_secs(30));
        while state.values.len() >= 128
            || state
                .values
                .values()
                .map(|value| value.bytes)
                .sum::<usize>()
                + bytes
                > MAX_BYTES
        {
            let old = state
                .values
                .iter()
                .min_by_key(|(_, value)| value.touched)
                .map(|(key, _)| key.clone())
                .ok_or_else(failed)?;
            state.values.remove(&old);
        }
        let touched = state.tick()?;
        let page = Arc::new(page);
        state.values.insert(
            ticket.key.clone(),
            Cached {
                scope: ticket.scope.clone(),
                version: ticket.version,
                value: page.clone(),
                bytes,
                touched,
                created: Instant::now(),
            },
        );
        Ok(page)
    }
    #[cfg(test)]
    pub(crate) fn admitted(&self) -> usize {
        32 - self.admitted.available_permits()
    }
    #[cfg(test)]
    fn usage(&self) -> (usize, usize) {
        let state = self.state.lock().unwrap();
        (
            state.values.len(),
            state.values.values().map(|value| value.bytes).sum(),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::database_catalog::*;
    fn page(version: u64) -> DatabaseCatalogPage {
        DatabaseCatalogPage {
            cache_version: version.to_string(),
            status: DatabaseCatalogStatus::Complete,
            columns: vec!["name".into()],
            rows: vec![],
            next: None,
            visible_only: true,
            note: None,
        }
    }
    #[test]
    fn scope_refresh_rejects_late_publish_without_clearing_other_sections() {
        let cache = CatalogCache::default();
        let a = cache
            .ticket("p", "objects".into(), "page".into(), false)
            .unwrap();
        let b = cache
            .ticket("p", "columns".into(), "column".into(), false)
            .unwrap();
        cache.put(&a, page(a.version)).unwrap();
        cache.put(&b, page(b.version)).unwrap();
        let fresh = cache
            .ticket("p", "objects".into(), "page".into(), true)
            .unwrap();
        assert!(!cache.current(&a));
        assert!(cache.put(&a, page(a.version)).is_err());
        assert!(cache.get(&b).unwrap().is_some());
        assert!(cache.get(&fresh).unwrap().is_none());
    }
    #[tokio::test]
    async fn profile_singleflight_and_global_connections_and_queue_are_bounded() {
        let cache = CatalogCache::default();
        let first = cache
            .ticket("p", "scope".into(), "key".into(), false)
            .unwrap();
        let second = cache
            .ticket("p", "scope".into(), "key".into(), false)
            .unwrap();
        let guard = first.lock().await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(10), second.lock())
                .await
                .is_err()
        );
        cache.put(&first, page(first.version)).unwrap();
        drop(guard);
        let _second = second.lock().await.unwrap();
        assert!(cache.get(&second).unwrap().is_some());
        let permits = futures::future::join_all((0..4).map(|_| cache.active())).await;
        assert!(permits.iter().all(Result::is_ok));
        assert!(
            tokio::time::timeout(Duration::from_millis(10), cache.active())
                .await
                .is_err()
        );
        let mut queued = Vec::new();
        for _ in 0..30 {
            queued.push(
                cache
                    .ticket("p", "scope".into(), "key".into(), false)
                    .unwrap(),
            );
        }
        assert!(
            cache
                .ticket("p", "scope".into(), "key".into(), false)
                .is_err()
        );
        drop(queued);
        assert!(
            cache
                .ticket("p", "scope".into(), "key".into(), false)
                .is_ok()
        );
    }
    #[test]
    fn cache_eviction_accounts_for_pages_and_limits_all_scope_metadata() {
        let cache = CatalogCache::default();
        for i in 0..300 {
            let ticket = cache
                .ticket("p", format!("scope{i}"), format!("key{i}"), false)
                .unwrap();
            let mut p = page(ticket.version);
            p.rows = (0..25)
                .map(|_| {
                    vec![DatabaseCatalogCell {
                        text: Some("x".repeat(4096)),
                        truncated: false,
                    }]
                })
                .collect();
            cache.put(&ticket, p).unwrap();
            let (entries, bytes) = cache.usage();
            assert!(entries <= 128);
            assert!(bytes <= MAX_BYTES);
        }
        let state = cache.state.lock().unwrap();
        assert!(state.versions.len() <= 128);
        assert!(state.locks.len() <= 32);
    }
    #[test]
    fn expired_reads_and_evicted_scope_versions_cannot_resurrect_old_pages() {
        let cache = CatalogCache::default();
        let old = cache
            .ticket("p", "old".into(), "old-page".into(), false)
            .unwrap();
        cache.put(&old, page(old.version)).unwrap();
        cache
            .state
            .lock()
            .unwrap()
            .values
            .get_mut("old-page")
            .unwrap()
            .created = Instant::now() - Duration::from_secs(31);
        assert!(cache.get(&old).unwrap().is_none());
        for i in 0..140 {
            let ticket = cache
                .ticket("p", format!("scope-{i}"), format!("key-{i}"), false)
                .unwrap();
            cache.put(&ticket, page(ticket.version)).unwrap();
        }
        let recreated = cache
            .ticket("p", "old".into(), "old-page".into(), false)
            .unwrap();
        assert_ne!(old.version, recreated.version);
        assert!(cache.put(&old, page(old.version)).is_err());
        assert!(cache.get(&recreated).unwrap().is_none());
    }
}
