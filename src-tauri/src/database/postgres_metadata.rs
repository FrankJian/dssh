//! Bounded RowDescription capture: the simple-query API otherwise discards type OIDs.
use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseColumn, DatabaseValueKind},
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

pub const DESCRIPTION_BYTES: usize = 256 * 1024;
const QUEUE_BYTES: usize = 512 * 1024;
const QUEUE_COUNT: usize = 128;
#[derive(Clone, Debug)]
pub struct PgColumn {
    pub name: String,
    pub table_oid: u32,
    pub attribute: i16,
    pub type_oid: u32,
}
impl PgColumn {
    pub fn public(&self) -> DatabaseColumn {
        DatabaseColumn {
            name: self.name.clone(),
            type_name: tokio_postgres::types::Type::from_oid(self.type_oid)
                .map(|t| t.name().to_string())
                .unwrap_or_else(|| format!("oid:{}", self.type_oid)),
            nullable: None,
            // Resolving a catalog name must happen separately, never guessed from a label.
            origin: None,
        }
    }
    pub fn kind(&self) -> DatabaseValueKind {
        match self.type_oid {
            16 => DatabaseValueKind::Boolean,
            20 | 21 | 23 | 26 => DatabaseValueKind::Integer,
            700 | 701 | 1700 => DatabaseValueKind::Decimal,
            17 => DatabaseValueKind::Binary,
            1082 | 1083 | 1114 | 1184 | 1186 | 1266 => DatabaseValueKind::DateTime,
            114 | 3802 => DatabaseValueKind::Json,
            _ => DatabaseValueKind::Text,
        }
    }
}
#[derive(Default)]
struct State {
    queue: VecDeque<(usize, Vec<PgColumn>)>,
    bytes: usize,
}
#[derive(Clone, Default)]
pub struct MetadataQueue(Arc<Mutex<State>>);
impl MetadataQueue {
    pub fn diagnostics(&self) -> AppResult<(u32, u32)> {
        let state = self.0.lock().map_err(|_| invalid())?;
        Ok((state.queue.len() as u32, state.bytes as u32))
    }

    pub fn push(&self, body: &[u8]) -> AppResult<()> {
        let mut state = self.0.lock().map_err(|_| invalid())?;
        if body.len() > DESCRIPTION_BYTES
            || state.bytes + body.len() > QUEUE_BYTES
            || state.queue.len() >= QUEUE_COUNT
        {
            return Err(invalid());
        }
        let columns = parse(body)?;
        state.bytes += body.len();
        state.queue.push_back((body.len(), columns));
        Ok(())
    }
    pub fn pop(&self) -> AppResult<Vec<PgColumn>> {
        let mut state = self.0.lock().map_err(|_| invalid())?;
        let (bytes, columns) = state.queue.pop_front().ok_or_else(invalid)?;
        state.bytes -= bytes;
        Ok(columns)
    }
    pub fn clear(&self) -> AppResult<()> {
        let mut state = self.0.lock().map_err(|_| invalid())?;
        state.queue.clear();
        state.bytes = 0;
        Ok(())
    }
}
fn parse(body: &[u8]) -> AppResult<Vec<PgColumn>> {
    if body.len() < 2 {
        return Err(invalid());
    }
    let count = u16::from_be_bytes(body[..2].try_into().unwrap()) as usize;
    if count == 0 || count > 4096 {
        return Err(invalid());
    }
    let mut pos = 2;
    let mut columns = Vec::with_capacity(count);
    for _ in 0..count {
        let rest = body.get(pos..).ok_or_else(invalid)?;
        let end = rest.iter().position(|b| *b == 0).ok_or_else(invalid)?;
        let name = std::str::from_utf8(&rest[..end])
            .map_err(|_| invalid())?
            .to_owned();
        pos += end + 1;
        let fields = body.get(pos..pos + 18).ok_or_else(invalid)?;
        if fields[16..18] != [0, 0] {
            return Err(invalid());
        } // simple query always uses text format
        columns.push(PgColumn {
            name,
            table_oid: u32::from_be_bytes(fields[..4].try_into().unwrap()),
            attribute: i16::from_be_bytes(fields[4..6].try_into().unwrap()),
            type_oid: u32::from_be_bytes(fields[6..10].try_into().unwrap()),
        });
        pos += 18;
    }
    if pos != body.len() {
        return Err(invalid());
    }
    Ok(columns)
}
fn invalid() -> AppError {
    AppError::new(
        "database_metadata_limit",
        "结果列元数据无效或超过预算，请缩小脚本或列范围。",
    )
}

/// Decode both bytea text encodings while retaining at most `limit` bytes.
/// The tail is still validated and counted; a preview is never an original value.
pub struct BinaryPreview {
    pub bytes: Vec<u8>,
    pub truncated: bool,
}
pub fn decode_bytea_preview(text: &str) -> AppResult<BinaryPreview> {
    decode_binary(text, super::batch::VALUE_PREVIEW_BYTES)
}
#[cfg(test)]
fn decode_bytea(text: &str) -> AppResult<Vec<u8>> {
    Ok(decode_binary(text, super::batch::VALUE_MAX_BYTES)?.bytes)
}
fn decode_binary(text: &str, limit: usize) -> AppResult<BinaryPreview> {
    let input = text.as_bytes();
    if input.len() > super::batch::VALUE_MAX_BYTES * 4 + 2 {
        return Err(invalid());
    }
    let mut out = Vec::with_capacity(input.len().min(limit));
    let mut decoded = 0;
    if let Some(hex) = text.strip_prefix("\\x") {
        if !hex.len().is_multiple_of(2) || hex.len() / 2 > super::batch::VALUE_MAX_BYTES {
            return Err(invalid());
        }
        for pair in hex.as_bytes().as_chunks::<2>().0 {
            let high = (pair[0] as char).to_digit(16).ok_or_else(invalid)?;
            let low = (pair[1] as char).to_digit(16).ok_or_else(invalid)?;
            if out.len() < limit {
                out.push((high * 16 + low) as u8);
            }
            decoded += 1;
        }
    } else {
        let mut pos = 0;
        while pos < input.len() {
            let value = if input[pos] != b'\\' {
                let value = input[pos];
                pos += 1;
                value
            } else if input.get(pos + 1) == Some(&b'\\') {
                pos += 2;
                b'\\'
            } else {
                let digits = input.get(pos + 1..pos + 4).ok_or_else(invalid)?;
                if digits[0] > b'3' || !digits.iter().all(|c| (b'0'..=b'7').contains(c)) {
                    return Err(invalid());
                }
                pos += 4;
                (digits[0] - b'0') * 64 + (digits[1] - b'0') * 8 + (digits[2] - b'0')
            };
            decoded += 1;
            if decoded > super::batch::VALUE_MAX_BYTES {
                return Err(invalid());
            }
            if out.len() < limit {
                out.push(value);
            }
        }
    }
    Ok(BinaryPreview {
        bytes: out,
        truncated: decoded > limit,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    pub fn description() -> Vec<u8> {
        let mut body = vec![0, 1];
        body.extend_from_slice(b"value\0");
        body.extend_from_slice(&42u32.to_be_bytes());
        body.extend_from_slice(&3i16.to_be_bytes());
        body.extend_from_slice(&20u32.to_be_bytes());
        body.extend_from_slice(&8i16.to_be_bytes());
        body.extend_from_slice(&(-1i32).to_be_bytes());
        body.extend_from_slice(&0i16.to_be_bytes());
        body
    }
    #[test]
    fn exact_types_origins_and_queue_budget() {
        let queue = MetadataQueue::default();
        let body = description();
        queue.push(&body).unwrap();
        let columns = queue.pop().unwrap();
        assert_eq!((columns[0].table_oid, columns[0].attribute), (42, 3));
        assert_eq!(columns[0].public().type_name, "int8");
        assert_eq!(columns[0].kind(), DatabaseValueKind::Integer);
        for _ in 0..QUEUE_COUNT {
            queue.push(&body).unwrap();
        }
        assert!(queue.push(&body).is_err());
        queue.clear().unwrap();
        queue.push(&body).unwrap();
        assert!(queue.push(&body[..body.len() - 1]).is_err());
    }
    #[test]
    fn both_binary_modes_preserve_bytes_and_reject_malformed_values() {
        assert_eq!(decode_bytea("\\x00ff5c").unwrap(), [0, 255, 92]);
        assert_eq!(decode_bytea("\\000\\377\\\\").unwrap(), [0, 255, 92]);
        for value in ["\\x0", "\\xzz", "\\400", "\\1"] {
            assert!(decode_bytea(value).is_err());
        }
    }
    #[test]
    fn binary_previews_validate_the_tail_without_allocating_a_full_value() {
        let large = format!("\\x{}", "ab".repeat(1024 * 1024));
        let preview = decode_bytea_preview(&large).unwrap();
        assert_eq!(preview.bytes.len(), 4096);
        assert!(preview.bytes.capacity() <= 4096);
        assert!(preview.truncated);
        let malformed = format!("{large}zz");
        assert!(decode_bytea_preview(&malformed).is_err());
        let escaped = "\\377".repeat(10000);
        let preview = decode_bytea_preview(&escaped).unwrap();
        assert_eq!(preview.bytes, vec![255; 4096]);
        assert!(preview.truncated);
        assert!(preview.bytes.capacity() <= 4096);
    }
}
