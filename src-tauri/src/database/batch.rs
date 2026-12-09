use base64::{Engine, engine::general_purpose::STANDARD};

use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseBatch, DatabaseBatchColumn, DatabaseValueKind},
};

pub const BATCH_ROWS: usize = 500;
pub const BATCH_BYTES: usize = 512 * 1024;
pub const VALUE_PREVIEW_BYTES: usize = 4096;
pub const VALUE_MAX_BYTES: usize = 8 * 1024 * 1024;

struct Column {
    kind: DatabaseValueKind,
    data: Vec<u8>,
    ends: Vec<u32>,
    nulls: Vec<u8>,
    truncated: Vec<u8>,
}

/// Bounded builder; a rejected row leaves every column unchanged.
pub struct BatchBuilder {
    reservation: Option<super::flow::BuildReservation>,
    columns: Vec<Column>,
    rows: usize,
    raw_bytes: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RowAdmission {
    Added,
    Full,
}

impl BatchBuilder {
    #[cfg(test)]
    pub fn new(kinds: &[DatabaseValueKind]) -> AppResult<Self> {
        Self::create(kinds, None)
    }
    pub fn with_budget(
        kinds: &[DatabaseValueKind],
        budget: &super::flow::FlowBudget,
    ) -> AppResult<Self> {
        Self::create(kinds, Some(budget.reserve_build()?))
    }
    pub fn take_reservation(&mut self) -> Option<super::flow::BuildReservation> {
        self.reservation.take()
    }
    fn create(
        kinds: &[DatabaseValueKind],
        reservation: Option<super::flow::BuildReservation>,
    ) -> AppResult<Self> {
        if kinds.is_empty() || kinds.len() > 4096 {
            return Err(invalid("结果列数超出允许范围。"));
        }
        Ok(Self {
            reservation,
            columns: kinds
                .iter()
                .map(|kind| Column {
                    kind: *kind,
                    data: Vec::new(),
                    ends: Vec::new(),
                    nulls: Vec::new(),
                    truncated: Vec::new(),
                })
                .collect(),
            rows: 0,
            raw_bytes: 0,
        })
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    #[cfg(test)]
    pub fn push_row(&mut self, cells: &[Option<&[u8]>]) -> AppResult<RowAdmission> {
        self.push_previews(cells, &[])
    }
    pub fn push_previews(
        &mut self,
        cells: &[Option<&[u8]>],
        truncated_inputs: &[bool],
    ) -> AppResult<RowAdmission> {
        if cells.len() != self.columns.len()
            || (!truncated_inputs.is_empty() && truncated_inputs.len() != cells.len())
        {
            return Err(invalid("结果行与列数不一致。"));
        }
        if self.rows >= BATCH_ROWS {
            return Ok(RowAdmission::Full);
        }
        let mut previews = Vec::with_capacity(cells.len());
        let mut added = 0usize;
        for (cell, column) in cells.iter().zip(&self.columns) {
            let bytes = cell.unwrap_or_default();
            if bytes.len() > VALUE_MAX_BYTES {
                return Err(invalid("单个值超过可读取上限，请缩小查询或选择其他列。"));
            }
            let end = if column.kind == DatabaseValueKind::Binary {
                bytes.len().min(VALUE_PREVIEW_BYTES)
            } else {
                let text =
                    std::str::from_utf8(bytes).map_err(|_| invalid("数据库文本包含无效编码。"))?;
                let mut end = text.len().min(VALUE_PREVIEW_BYTES);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                end
            };
            added = added
                .checked_add(end)
                .ok_or_else(|| invalid("结果容量超出允许范围。"))?;
            previews.push((
                &bytes[..end],
                bytes.len() > end
                    || truncated_inputs
                        .get(previews.len())
                        .copied()
                        .unwrap_or(false),
            ));
        }
        // Upper bound for base64 + offsets + bitmaps + JSON punctuation. Reserve before copying.
        let estimated = (self.raw_bytes + added).div_ceil(3) * 4
            + self.columns.len() * ((self.rows + 1) * 12 + (self.rows + 1).div_ceil(8) * 8 + 128);
        if estimated > BATCH_BYTES {
            return if self.rows == 0 {
                Err(invalid("单行结果过宽，请选择更少的列。"))
            } else {
                Ok(RowAdmission::Full)
            };
        }
        for ((column, cell), (bytes, truncated)) in self.columns.iter_mut().zip(cells).zip(previews)
        {
            if self.rows.is_multiple_of(8) {
                column.nulls.push(0);
                column.truncated.push(0);
            }
            if cell.is_none() {
                column.nulls[self.rows / 8] |= 1 << (self.rows % 8);
            }
            if truncated {
                column.truncated[self.rows / 8] |= 1 << (self.rows % 8);
            }
            column.data.extend_from_slice(bytes);
            column.ends.push(column.data.len() as u32);
        }
        self.raw_bytes += added;
        self.rows += 1;
        Ok(RowAdmission::Added)
    }

    pub fn finish(self) -> DatabaseBatch {
        DatabaseBatch {
            row_count: self.rows as u32,
            columns: self
                .columns
                .into_iter()
                .map(|c| DatabaseBatchColumn {
                    value_kind: c.kind,
                    data: STANDARD.encode(c.data),
                    ends: c.ends,
                    nulls: c.nulls,
                    truncated: c.truncated,
                })
                .collect(),
        }
    }
}

fn invalid(message: &str) -> AppError {
    AppError::new("database_result_limit", message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_values_preserve_null_empty_binary_and_precision() {
        let mut b =
            BatchBuilder::new(&[DatabaseValueKind::Integer, DatabaseValueKind::Binary]).unwrap();
        b.push_row(&[Some(b"9007199254740993"), Some(&[0, 255])])
            .unwrap();
        b.push_row(&[None, Some(b"")]).unwrap();
        let result = b.finish();
        assert_eq!(
            STANDARD.decode(&result.columns[0].data).unwrap(),
            b"9007199254740993"
        );
        assert_eq!(result.columns[0].nulls, [2]);
        assert_eq!(result.columns[1].nulls, [0]);
        assert_eq!(STANDARD.decode(&result.columns[1].data).unwrap(), [0, 255]);
        assert_eq!(result.columns[1].ends, [2, 2]);
    }

    #[test]
    fn unicode_preview_never_splits_a_character_and_rejection_is_atomic() {
        let mut b = BatchBuilder::new(&[DatabaseValueKind::Text]).unwrap();
        let large = "中".repeat(2000);
        b.push_row(&[Some(large.as_bytes())]).unwrap();
        let too_large = vec![0; VALUE_MAX_BYTES + 1];
        assert!(b.push_row(&[Some(&too_large)]).is_err());
        assert_eq!(b.rows(), 1);
        let result = b.finish();
        let bytes = STANDARD.decode(&result.columns[0].data).unwrap();
        assert!(std::str::from_utf8(&bytes).is_ok());
        assert!(bytes.len() <= VALUE_PREVIEW_BYTES);
        assert_eq!(result.columns[0].truncated, [1]);
    }

    #[test]
    fn byte_and_row_limits_bound_serialized_batches() {
        let mut b = BatchBuilder::new(&[DatabaseValueKind::Text; 100]).unwrap();
        let value = "x".repeat(100);
        let row = vec![Some(value.as_bytes()); 100];
        while b.push_row(&row).unwrap() == RowAdmission::Added {}
        assert!(b.rows() < BATCH_ROWS);
        assert!(serde_json::to_vec(&b.finish()).unwrap().len() <= BATCH_BYTES);
        let mut b = BatchBuilder::new(&[DatabaseValueKind::Text]).unwrap();
        for _ in 0..BATCH_ROWS {
            assert_eq!(b.push_row(&[None]).unwrap(), RowAdmission::Added);
        }
        assert_eq!(b.push_row(&[None]).unwrap(), RowAdmission::Full);
    }
    #[test]
    fn preview_flags_survive_encoding_and_build_credit_lives_through_serialization() {
        let budget = super::super::flow::FlowBudget::default();
        let mut builder = BatchBuilder::with_budget(&[DatabaseValueKind::Binary], &budget).unwrap();
        assert_eq!(budget.build_bytes(), super::super::flow::QUERY_BUILD_BYTES);
        builder.push_previews(&[Some(&[0, 255])], &[true]).unwrap();
        let lease = builder.take_reservation();
        let batch = builder.finish();
        let _encoded = serde_json::to_vec(&batch).unwrap();
        assert_eq!(batch.columns[0].truncated, [1]);
        assert_eq!(budget.build_bytes(), super::super::flow::QUERY_BUILD_BYTES);
        drop(lease);
        assert_eq!(budget.build_bytes(), 0);
        assert!(BatchBuilder::with_budget(&[], &budget).is_err());
        assert_eq!(budget.build_bytes(), 0);
    }
    #[test]
    fn concurrent_builders_keep_construction_and_encoding_under_reservations() {
        let budget = super::super::flow::FlowBudget::default();
        let barrier = std::sync::Barrier::new(9);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                let budget = &budget;
                let barrier = &barrier;
                scope.spawn(move || {
                    let mut builder =
                        BatchBuilder::with_budget(&[DatabaseValueKind::Text; 10], budget).unwrap();
                    let value = vec![b'x'; 512];
                    let row = vec![Some(value.as_slice()); 10];
                    for _ in 0..60 {
                        assert_eq!(
                            builder.push_previews(&row, &[]).unwrap(),
                            RowAdmission::Added
                        );
                    }
                    barrier.wait();
                    barrier.wait();
                    let lease = builder.take_reservation();
                    let batch = builder.finish();
                    assert!(serde_json::to_vec(&batch).unwrap().len() <= BATCH_BYTES);
                    drop(lease);
                });
            }
            barrier.wait();
            assert_eq!(budget.build_bytes(), super::super::flow::GLOBAL_BUILD_BYTES);
            assert!(BatchBuilder::with_budget(&[DatabaseValueKind::Text], &budget).is_err());
            barrier.wait();
        });
        assert_eq!(budget.build_bytes(), 0);
    }
}
