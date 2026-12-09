use crate::error::{AppError, AppResult};
use zeroize::Zeroizing;

pub trait DatabaseSecretStore: Send + Sync + 'static {
    fn read(&self, reference: &str) -> AppResult<Zeroizing<String>>;
    fn write(&self, reference: &str, value: &str) -> AppResult<()>;
    fn remove(&self, reference: &str) -> AppResult<()>;
}

pub struct SystemDatabaseSecrets;

fn entry(reference: &str) -> AppResult<keyring::Entry> {
    if !reference.starts_with("database:") {
        return Err(unavailable());
    }
    keyring::Entry::new("com.dssh.desktop.database", reference).map_err(|_| unavailable())
}
fn unavailable() -> AppError {
    AppError::new(
        "database_secret_store",
        "系统凭据存储不可用或访问被拒绝；可仅为本次连接输入密码。",
    )
}
impl DatabaseSecretStore for SystemDatabaseSecrets {
    fn read(&self, reference: &str) -> AppResult<Zeroizing<String>> {
        entry(reference)?
            .get_password()
            .map(Zeroizing::new)
            .map_err(|_| unavailable())
    }
    fn write(&self, reference: &str, value: &str) -> AppResult<()> {
        entry(reference)?
            .set_password(value)
            .map_err(|_| unavailable())
    }
    fn remove(&self, reference: &str) -> AppResult<()> {
        match entry(reference)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(unavailable()),
        }
    }
}
