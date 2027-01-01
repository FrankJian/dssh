use super::ProfileRepository;
use crate::{
    ai::mcp::Selection,
    error::{AppError, AppResult},
};
use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

#[derive(Clone, Deserialize, Serialize)]
pub struct Service {
    pub id: String,
    pub revision: String,
    pub name: String,
    #[serde(flatten)]
    pub config: Selection,
}

#[derive(Clone, Deserialize)]
pub struct Reference {
    pub id: String,
    pub revision: String,
}

fn error(msg: impl Into<String>) -> AppError {
    AppError::new("ai_mcp", msg)
}
fn stale() -> AppError {
    error("MCP 服务已修改或删除，请重新选择。")
}
fn unavailable() -> AppError {
    error("无法访问 MCP 凭据，请检查系统凭据库或重新填写请求头。")
}
fn parse(json: &str) -> AppResult<Service> {
    serde_json::from_str(json).map_err(|_| error("无法读取 MCP 服务配置。"))
}

#[cfg(not(test))]
fn vault(db: &Connection, create: bool) -> AppResult<Aes256Gcm> {
    let saved: Option<String> = db
        .query_row(
            "SELECT key_id FROM ai_mcp_vault WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let id = match &saved {
        Some(id) => id.clone(),
        None if create => format!("{:032x}", rand::random::<u128>()),
        _ => return Err(unavailable()),
    };
    let entry = keyring::Entry::new("com.dssh.desktop.mcp", &id).map_err(|_| unavailable())?;
    if saved.is_none() {
        let key = Zeroizing::new(rand::random::<[u8; 32]>());
        entry.set_secret(&key[..]).map_err(|_| unavailable())?;
        db.execute("INSERT INTO ai_mcp_vault VALUES(1,?1)", [id])?;
    }
    let key = Zeroizing::new(entry.get_secret().map_err(|_| unavailable())?);
    Aes256Gcm::new_from_slice(&key).map_err(|_| unavailable())
}

#[cfg(test)]
fn vault(_: &Connection, _: bool) -> AppResult<Aes256Gcm> {
    Ok(Aes256Gcm::new_from_slice(&[0; 32]).unwrap())
}

fn read(db: &Connection, id: &str, revision: &str, values: bool) -> AppResult<Service> {
    let (json, blob): (String, Option<Vec<u8>>) = db
        .query_row(
            "SELECT config_json, encrypted_headers FROM ai_mcp_services WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(stale)?;
    let mut service = parse(&json)?;
    if service.id != id || service.revision != revision {
        return Err(stale());
    }
    if values && !service.config.headers.is_empty() {
        let blob = blob.ok_or_else(unavailable)?;
        let (nonce, data) = blob.split_at_checked(12).ok_or_else(unavailable)?;
        let nonce = Nonce::try_from(nonce).map_err(|_| unavailable())?;
        let plain = Zeroizing::new(
            vault(db, false)?
                .decrypt(
                    &nonce,
                    Payload {
                        msg: data,
                        aad: json.as_bytes(),
                    },
                )
                .map_err(|_| unavailable())?,
        );
        let stored: Vec<String> = serde_json::from_slice(&plain).map_err(|_| unavailable())?;
        if stored.len() != service.config.headers.len() {
            return Err(unavailable());
        }
        for (h, v) in service.config.headers.iter_mut().zip(stored) {
            h.value = Some(v);
        }
    }
    Ok(service)
}

fn resolve(db: &Connection, service: &mut Service) -> AppResult<()> {
    if !service.revision.is_empty() {
        let missing = service.config.headers.iter().any(|h| h.value.is_none());
        let old = read(db, &service.id, &service.revision, missing)?;
        if missing {
            for h in &mut service.config.headers {
                if h.value.is_none() {
                    if service.config.url == old.config.url
                        && service.config.args == old.config.args
                    {
                        h.value = old
                            .config
                            .headers
                            .iter()
                            .find(|prev| prev.id == h.id && prev.name.eq_ignore_ascii_case(&h.name))
                            .and_then(|prev| prev.value.clone());
                    }
                    if h.value.is_none() {
                        return Err(error("地址或请求头名称已修改，请重新填写值。"));
                    }
                }
            }
        }
    }
    service.config.validate().map_err(error)?;
    Ok(())
}

impl ProfileRepository {
    pub fn mcp_list(&self) -> AppResult<Vec<Service>> {
        let db = self.connection()?;
        let mut stmt = db.prepare("SELECT config_json FROM ai_mcp_services ORDER BY rowid")?;
        stmt.query_map([], |row| row.get::<_, String>(0))?
            .map(|row| parse(&row?))
            .collect()
    }

    pub fn mcp_preview(&self, mut service: Service) -> AppResult<Selection> {
        resolve(&self.connection()?, &mut service)?;
        Ok(service.config)
    }

    pub fn mcp_load(&self, refs: &[Reference]) -> AppResult<Vec<Selection>> {
        let db = self.connection()?;
        refs.iter()
            .map(|r| Ok(read(&db, &r.id, &r.revision, true)?.config))
            .collect()
    }

    pub fn mcp_save(&self, mut service: Service) -> AppResult<Service> {
        service.name = service.name.trim().to_string();
        if service.name.is_empty() || service.name.len() > 256 {
            return Err(error("请填写服务名称。"));
        }
        let tools = &service.config.tools;
        if tools.is_empty()
            || tools.len() > 16
            || tools.iter().enumerate().any(|(i, t)| {
                t.is_empty()
                    || t.len() > 57
                    || tools[..i].contains(t)
                    || !t
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
        {
            return Err(error("请选择 1 到 16 个有效工具。"));
        }
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        resolve(&tx, &mut service)?;
        if service.revision.is_empty() {
            service.id = format!("{:032x}", rand::random::<u128>());
        }
        service.revision = format!("{:032x}", rand::random::<u128>());
        let values = Zeroizing::new(
            service
                .config
                .headers
                .iter_mut()
                .map(|h| {
                    h.has_value = true;
                    h.value.take().unwrap_or_default()
                })
                .collect::<Vec<_>>(),
        );
        let json = serde_json::to_string(&service).map_err(|_| error("无法保存 MCP 服务。"))?;
        let blob = if values.is_empty() {
            None
        } else {
            let plain = Zeroizing::new(serde_json::to_vec(&*values).map_err(|_| unavailable())?);
            let bytes = rand::random::<[u8; 12]>();
            let nonce = Nonce::try_from(&bytes[..]).map_err(|_| unavailable())?;
            let cipher = vault(&tx, true)?
                .encrypt(
                    &nonce,
                    Payload {
                        msg: &plain,
                        aad: json.as_bytes(),
                    },
                )
                .map_err(|_| unavailable())?;
            Some([bytes.as_slice(), &cipher].concat())
        };
        tx.execute("INSERT INTO ai_mcp_services VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, encrypted_headers=excluded.encrypted_headers",params![service.id,json,blob])?;
        tx.commit()?;
        Ok(service)
    }

    pub fn mcp_delete(&self, r: Reference) -> AppResult<()> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        read(&tx, &r.id, &r.revision, false)?;
        tx.execute("DELETE FROM ai_mcp_services WHERE id=?1", [r.id])?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_values_are_write_only_bound_and_versioned() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.db").unwrap();
        let service:Service=serde_json::from_value(serde_json::json!({
            "name":"metrics","url":"http://example.invalid/mcp","id":"","revision":"","tools":["lookup"],
            "headers":[{"name":"X-Route","id":"route","value":"fixture-route"}]
        })).unwrap();
        let saved = repo.mcp_save(service).unwrap();
        let r = Reference {
            id: saved.id.clone(),
            revision: saved.revision.clone(),
        };
        let repo = ProfileRepository::initialize(dir.path(), "test.db").unwrap();
        let mut form = repo.mcp_list().unwrap().pop().unwrap();
        assert!(form.config.headers[0].has_value);
        assert!(
            !serde_json::to_string(&form)
                .unwrap()
                .contains("fixture-route")
        );
        assert_eq!(
            repo.mcp_preview(form.clone()).unwrap().headers[0]
                .value
                .as_deref(),
            Some("fixture-route")
        );
        let mut changed = form.clone();
        changed.config.url = changed.config.url.replacen("http:", "https:", 1);
        assert!(repo.mcp_preview(changed).is_err());
        form.config.url.push_str("/other");
        assert!(repo.mcp_preview(form).is_err());
        let saved = repo.mcp_save(saved).unwrap();
        assert!(repo.mcp_load(&[r]).is_err());
        let r = Reference {
            id: saved.id,
            revision: saved.revision,
        };
        assert_eq!(
            repo.mcp_load(std::slice::from_ref(&r)).unwrap()[0].headers[0]
                .value
                .as_deref(),
            Some("fixture-route")
        );
        repo.mcp_delete(r).unwrap();
        assert!(repo.mcp_list().unwrap().is_empty());
    }
}
