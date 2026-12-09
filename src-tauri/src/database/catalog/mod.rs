//! Independent, bounded structure reads. User SQL never enters this module.
mod plan;
pub use plan::CatalogPlan;
pub mod cache;
pub mod read;
#[cfg(test)]
mod tests;
