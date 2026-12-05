use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WindowMaterialKind {
    LiquidGlass,
    Vibrancy,
    Mica,
    None,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowMaterialSupport {
    pub window_mode: bool,
    pub kind: WindowMaterialKind,
    pub reduced_transparency: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowMaterialRequest {
    pub enabled: bool,
    pub dark: bool,
    pub reduced_transparency: bool,
}
