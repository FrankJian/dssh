//! Session identity and execution classification, independent of deployment environments.
use super::safety::{SqlClassification, SqlIntent};
use crate::models::database::*;
#[derive(Clone)]
pub struct SessionBinding {
    pub owner: String,
    pub session: String,
    pub generation: String,
    pub profile: String,
    pub revision: String,
    pub config: DatabaseConfig,
    pub context: DatabaseExecutionContext,
}
pub struct SessionPolicy {
    binding: SessionBinding,
}
#[derive(Clone)]
pub struct ExecutionPolicy {
    pub rollback: bool,
    pub writable: bool,
    pub statement_count: u32,
    pub operation: Option<String>,
}
impl SessionPolicy {
    pub fn new(binding: SessionBinding) -> Self {
        Self { binding }
    }
    pub fn binding(&self) -> &SessionBinding {
        &self.binding
    }
    pub fn update_context(&mut self, context: DatabaseExecutionContext) {
        self.binding.context = context;
    }
    pub fn rebind_owner(&mut self, owner: &str, generation: &str) {
        self.binding.owner = owner.into();
        self.binding.generation = generation.into();
    }
    pub fn consume(&self, classification: &SqlClassification) -> ExecutionPolicy {
        ExecutionPolicy {
            rollback: classification.intent == SqlIntent::Rollback,
            writable: !classification.reads_only,
            statement_count: classification.statement_count as u32,
            operation: None,
        }
    }
}
