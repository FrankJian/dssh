use crate::config::DATABASE_FILE_NAME;

mod database_browse;
pub mod database_history;
mod database_library;
pub mod database_repository;
pub mod profile_repository;
pub mod rdp_repository;
pub mod smb_repository;

pub use profile_repository::ProfileRepository;

#[derive(Debug, Clone)]
pub struct StorageConfig {
    pub database_file_name: &'static str,
}

impl Default for StorageConfig {
    fn default() -> Self {
        Self {
            database_file_name: DATABASE_FILE_NAME,
        }
    }
}

pub mod jumpserver_repository;

pub mod artifactory_repository;
mod connection_folders;
mod ssh_credentials;

mod local_agents;
pub(crate) mod mcp;
