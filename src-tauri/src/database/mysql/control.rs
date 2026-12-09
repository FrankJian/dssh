use super::*;
use std::{
    collections::HashMap,
    sync::{Mutex as StdMutex, Weak},
};
use tokio::sync::OwnedSemaphorePermit;
static TARGETS: OnceLock<StdMutex<HashMap<Vec<u8>, Weak<Semaphore>>>> = OnceLock::new();
/// Same saved target/configuration shares one control socket, even across tabs.
/// Weak entries are removed before insertion; this registry cannot grow with history.
pub(super) fn slot(config: &DatabaseConfig) -> AppResult<Arc<Semaphore>> {
    let key = serde_json::to_vec(config).map_err(|_| unavailable())?;
    let mut entries = TARGETS
        .get_or_init(StdMutex::default)
        .lock()
        .map_err(|_| unavailable())?;
    entries.retain(|_, slot| slot.strong_count() > 0);
    if let Some(slot) = entries.get(&key).and_then(Weak::upgrade) {
        return Ok(slot);
    }
    let slot = Arc::new(Semaphore::new(1));
    entries.insert(key, Arc::downgrade(&slot));
    Ok(slot)
}
pub(super) struct ControlConnection {
    connection: Option<Conn>,
    permits: Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)>,
}
impl ControlConnection {
    pub async fn open(opts: Opts, profile: Arc<Semaphore>) -> AppResult<Self> {
        let profile = profile.acquire_owned().await.map_err(|_| unavailable())?;
        let global = CANCELLATIONS
            .get_or_init(|| Arc::new(Semaphore::new(4)))
            .clone()
            .try_acquire_owned()
            .map_err(|_| AppError::new("database_cancel_limit", "取消控制连接暂时繁忙。"))?;
        let connection = Conn::new(opts).await.map_err(mysql_error)?;
        Ok(Self {
            connection: Some(connection),
            permits: Some((profile, global)),
        })
    }
    pub fn connection(&mut self) -> &mut Conn {
        self.connection.as_mut().expect("owned control connection")
    }
}
impl Drop for ControlConnection {
    fn drop(&mut self) {
        if let Some(connection) = self.connection.take() {
            let permits = self.permits.take();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move {
                    let _permits = permits;
                    let _ =
                        tokio::time::timeout(Duration::from_secs(1), connection.disconnect()).await;
                });
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn controls_share_one_per_target_slot_and_expired_targets_are_removed() {
        let config = crate::database::postgres::tests::synthetic_config(3306);
        let a = slot(&config).unwrap();
        let b = slot(&config).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        let permit = a.clone().try_acquire_owned().unwrap();
        assert!(b.clone().try_acquire_owned().is_err());
        drop(permit);
        assert!(b.clone().try_acquire_owned().is_ok());
        let mut changed = config.clone();
        changed.name.push_str(" other");
        let c = slot(&changed).unwrap();
        assert!(!Arc::ptr_eq(&a, &c));
        let weak = Arc::downgrade(&c);
        drop(c);
        let _ = slot(&config).unwrap();
        assert!(weak.upgrade().is_none());
    }
}
