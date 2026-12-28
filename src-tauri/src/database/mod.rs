//! Database transport-independent primitives. Runtime resources remain backend-owned.
pub mod batch;
pub mod bridge;
pub mod browse;
pub mod browse_index;
pub mod cancel_stream;
pub mod capabilities;
pub mod catalog;
pub mod connection;
pub mod export;
pub mod export_stream;
pub mod flow;
pub mod grid_edit;
mod limited_read;
pub mod manager;
pub mod mysql;
pub mod postgres;
pub mod postgres_metadata;
pub mod postgres_origins;
pub mod postgres_query;
#[cfg(test)]
mod postgres_ssh_tests;
pub mod postgres_stream;
pub mod profiles;
pub mod query_output;
pub mod safety;
pub mod secrets;
pub mod session_policy;
pub mod sqlite;
