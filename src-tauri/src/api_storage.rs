use crate::{
    app::AppState,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
const MAX_BYTES: u64 = 5 * 1024 * 1024;
fn failure(code: &str, message: &str) -> AppError {
    AppError::new(code, message)
}
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
#[derive(Clone)]
struct OpenFile {
    owner: String,
    path: PathBuf,
}
#[derive(Default, Clone)]
pub struct ApiStorage {
    files: Arc<Mutex<HashMap<String, OpenFile>>>,
}
impl ApiStorage {
    pub fn close_owner(&self, owner: &str) {
        if let Ok(mut files) = self.files.lock() {
            files.retain(|_, file| file.owner != owner);
        }
    }
    fn file(&self, owner: &str, id: &str) -> AppResult<PathBuf> {
        self.files
            .lock()
            .map_err(|_| failure("api_storage", "集合文件管理暂不可用。"))?
            .get(id)
            .filter(|file| file.owner == owner)
            .map(|file| file.path.clone())
            .ok_or_else(|| failure("api_storage_owner", "集合文件未在当前窗口打开。"))
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskDocument {
    id: String,
    name: String,
    text: String,
    version: String,
}
fn unlocked(window: &WebviewWindow) -> AppResult<()> {
    if window.state::<AppState>().app_lock.status()?.locked {
        return Err(failure("app_locked", "应用已锁定，请先解锁。"));
    }
    Ok(())
}
fn read_file(path: &Path) -> AppResult<(String, String)> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| {
        failure(
            "api_file_read",
            "无法读取集合文件，请检查文件是否存在及访问权限。",
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > MAX_BYTES {
        return Err(failure(
            "api_file_type",
            "请选择不超过 5 MiB 的普通集合文件，不支持符号链接。",
        ));
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| failure("api_file_read", "无法读取集合文件。"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(failure("api_file_size", "集合文件超过 5 MiB。"));
    }
    let version = digest(&bytes);
    let text = String::from_utf8(bytes)
        .map_err(|_| failure("api_file_encoding", "集合文件必须使用 UTF-8 编码。"))?;
    Ok((text, version))
}
fn write_file(path: &Path, text: &str, expected: Option<&str>) -> AppResult<String> {
    if text.len() as u64 > MAX_BYTES {
        return Err(failure("api_file_size", "集合文件超过 5 MiB。"));
    }
    if let Some(expected) = expected
        && read_file(path)?.1 != expected
    {
        return Err(failure(
            "api_file_conflict",
            "集合文件已被外部修改。请先重新载入或另存为，未保存内容仍保留。",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| failure("api_file_path", "请选择有效的本地保存位置。"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|_| failure("api_file_write", "无法创建集合临时文件，请检查目录权限。"))?;
    temporary
        .write_all(text.as_bytes())
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|_| failure("api_file_write", "无法写入集合文件。"))?;
    // Recheck immediately before replacement to detect changes during the write.
    if let Some(expected) = expected
        && read_file(path)?.1 != expected
    {
        return Err(failure(
            "api_file_conflict",
            "保存期间集合文件发生变化，请重新载入或另存为。",
        ));
    }
    temporary
        .persist(path)
        .map_err(|_| failure("api_file_write", "无法替换集合文件，请检查访问权限。"))?;
    Ok(digest(text.as_bytes()))
}
fn register(
    storage: &ApiStorage,
    owner: &str,
    path: PathBuf,
    text: String,
    version: String,
) -> AppResult<DiskDocument> {
    let id = format!("{:032x}", rand::random::<u128>());
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    storage
        .files
        .lock()
        .map_err(|_| failure("api_storage", "集合文件管理暂不可用。"))?
        .insert(
            id.clone(),
            OpenFile {
                owner: owner.into(),
                path,
            },
        );
    Ok(DiskDocument {
        id,
        name,
        text,
        version,
    })
}
#[tauri::command]
pub async fn api_open_collection_file(
    window: WebviewWindow,
    storage: State<'_, ApiStorage>,
) -> AppResult<Option<DiskDocument>> {
    unlocked(&window)?;
    let storage = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("打开 API 集合")
            .add_filter("API Collection", &["json", "bru", "yaml", "yml"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        unlocked(&window)?;
        let path = file
            .into_path()
            .map_err(|_| failure("api_file_path", "请选择本地集合文件。"))?;
        let (text, version) = read_file(&path)?;
        register(&storage, window.label(), path, text, version).map(Some)
    })
    .await
    .map_err(|_| failure("api_storage", "打开集合任务失败。"))?
}
#[tauri::command]
pub async fn api_collection_file_version(
    window: WebviewWindow,
    storage: State<'_, ApiStorage>,
    id: String,
) -> AppResult<String> {
    unlocked(&window)?;
    let path = storage.file(window.label(), &id)?;
    tauri::async_runtime::spawn_blocking(move || read_file(&path).map(|(_, version)| version))
        .await
        .map_err(|_| failure("api_storage", "读取集合任务失败。"))?
}

#[tauri::command]
pub async fn api_reload_collection_file(
    window: WebviewWindow,
    storage: State<'_, ApiStorage>,
    id: String,
) -> AppResult<DiskDocument> {
    unlocked(&window)?;
    let path = storage.file(window.label(), &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (text, version) = read_file(&path)?;
        Ok(DiskDocument {
            id,
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            text,
            version,
        })
    })
    .await
    .map_err(|_| failure("api_storage", "读取集合任务失败。"))?
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocument {
    id: Option<String>,
    expected_version: Option<String>,
    text: String,
}
#[tauri::command]
pub async fn api_save_collection_file(
    window: WebviewWindow,
    storage: State<'_, ApiStorage>,
    request: SaveDocument,
) -> AppResult<Option<DiskDocument>> {
    unlocked(&window)?;
    let storage = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = request.id {
            let path = storage.file(window.label(), &id)?;
            let expected = request
                .expected_version
                .ok_or_else(|| failure("api_file_conflict", "缺少文件版本，请重新打开集合。"))?;
            let version = write_file(&path, &request.text, Some(&expected))?;
            return Ok(Some(DiskDocument {
                id,
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                text: request.text,
                version,
            }));
        }
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("另存 API 工作区")
            .set_file_name("duo-api-workspace.json")
            .add_filter("Duo SSH Collection", &["json"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        unlocked(&window)?;
        let path = file
            .into_path()
            .map_err(|_| failure("api_file_path", "请选择本地保存位置。"))?;
        let expected = if path.exists() {
            Some(read_file(&path)?.1)
        } else {
            None
        };
        let version = write_file(&path, &request.text, expected.as_deref())?;
        register(&storage, window.label(), path, request.text, version).map(Some)
    })
    .await
    .map_err(|_| failure("api_storage", "保存集合任务失败。"))?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResponse {
    name: String,
    contents: String,
    encoding: ResponseEncoding,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ResponseEncoding {
    Utf8,
    Base64,
}
const MAX_RESPONSE_EXPORT: usize = 32 * 1024 * 1024;
fn response_bytes(request: &SaveResponse) -> AppResult<Vec<u8>> {
    use base64::Engine;
    if request.contents.len() > MAX_RESPONSE_EXPORT {
        return Err(failure("api_response_size", "响应文件超过 32 MiB。"));
    }
    match request.encoding {
        ResponseEncoding::Utf8 => Ok(request.contents.as_bytes().to_vec()),
        ResponseEncoding::Base64 => base64::engine::general_purpose::STANDARD
            .decode(&request.contents)
            .map_err(|_| {
                failure(
                    "api_response_encoding",
                    "响应二进制数据无效，请重新发送请求。",
                )
            }),
    }
}
#[tauri::command]
pub async fn api_save_response_file(
    window: WebviewWindow,
    request: SaveResponse,
) -> AppResult<bool> {
    unlocked(&window)?;
    let bytes = response_bytes(&request)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Only the native picker grants a destination; never accept a caller-supplied path.
        let name = request
            .name
            .rsplit(['/', '\\'])
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or("response.txt");
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("下载响应")
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        unlocked(&window)?;
        let path = file
            .into_path()
            .map_err(|_| failure("api_file_path", "请选择本地保存位置。"))?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(path.parent().unwrap_or_else(|| Path::new(".")))
                .map_err(|_| failure("api_response_write", "无法保存响应，请检查目录访问权限。"))?;
        temporary
            .write_all(&bytes)
            .and_then(|_| temporary.as_file().sync_all())
            .map_err(|_| {
                failure(
                    "api_response_write",
                    "响应写入失败，请检查磁盘空间和访问权限。",
                )
            })?;
        temporary
            .persist(&path)
            .map_err(|_| failure("api_response_write", "无法替换响应文件，请检查访问权限。"))?;
        Ok(true)
    })
    .await
    .map_err(|_| failure("api_response_write", "保存响应失败，请重试。"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn response_export_preserves_utf8_and_binary_and_rejects_invalid_data() {
        let mut request = SaveResponse {
            name: "response.json".into(),
            contents: "{\"正文\":true}".into(),
            encoding: ResponseEncoding::Utf8,
        };
        assert_eq!(
            response_bytes(&request).unwrap(),
            request.contents.as_bytes()
        );
        request.encoding = ResponseEncoding::Base64;
        request.contents = "AP8B".into();
        assert_eq!(response_bytes(&request).unwrap(), [0, 255, 1]);
        request.contents = "invalid!".into();
        assert!(response_bytes(&request).is_err());
        request.contents = "x".repeat(MAX_RESPONSE_EXPORT + 1);
        assert!(response_bytes(&request).is_err());
    }
    #[test]
    fn atomic_save_rejects_external_changes_and_keeps_both_versions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("collection.json");
        let version = write_file(&path, "original", None).unwrap();
        std::fs::write(&path, "external").unwrap();
        assert_eq!(
            write_file(&path, "draft", Some(&version)).unwrap_err().code,
            "api_file_conflict"
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "external");
        let next = write_file(&path, "updated", Some(&digest(b"external"))).unwrap();
        assert_eq!(next, read_file(&path).unwrap().1);
    }
    #[test]
    fn disk_handles_belong_to_the_opening_window() {
        let storage = ApiStorage::default();
        let doc = register(
            &storage,
            "main",
            PathBuf::from("example.json"),
            "{}".into(),
            "v".into(),
        )
        .unwrap();
        assert!(storage.file("other", &doc.id).is_err());
        storage.close_owner("main");
        assert!(storage.file("main", &doc.id).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn refuses_symlink_targets() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        let link = dir.path().join("link");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(read_file(&link).is_err());
        assert!(write_file(&link, "replace", Some("x")).is_err());
        assert_eq!(std::fs::read_to_string(target).unwrap(), "keep");
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CollectionFile {
    path: String,
    text: String,
}
fn allowed_relative(value: &str) -> AppResult<PathBuf> {
    if value.is_empty() || value.contains(['\\', ':']) {
        return Err(failure("api_folder_path", "集合中存在无效文件路径。"));
    }
    let path = Path::new(value);
    if path
        .components()
        .any(|p| !matches!(p, std::path::Component::Normal(_)))
        || !(value.ends_with(".bru") || value == "bruno.json")
    {
        return Err(failure(
            "api_folder_path",
            "集合路径必须位于目录内，且使用支持的请求或配置文件类型。",
        ));
    }
    Ok(path.into())
}
fn read_folder(root: &Path) -> AppResult<Vec<CollectionFile>> {
    read_file(&root.join("bruno.json"))?;
    fn visit(
        root: &Path,
        relative: &Path,
        output: &mut Vec<CollectionFile>,
        size: &mut usize,
        depth: usize,
        visited: &mut usize,
    ) -> AppResult<()> {
        if depth > 16 {
            return Err(failure("api_folder_depth", "集合目录层级超过 16 层。"));
        }
        for entry in std::fs::read_dir(root.join(relative))
            .map_err(|_| failure("api_folder_read", "无法读取集合目录。"))?
        {
            *visited += 1;
            if *visited > 10000 {
                return Err(failure("api_folder_size", "集合目录项超过 10000 个。"));
            }
            let entry = entry.map_err(|_| failure("api_folder_read", "无法读取集合目录项。"))?;
            let file_type = entry
                .file_type()
                .map_err(|_| failure("api_folder_read", "无法读取目录项类型。"))?;
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            if [".git", "node_modules", ".DS_Store"]
                .iter()
                .any(|skip| name == *skip)
            {
                continue;
            }
            let path = relative.join(name);
            if file_type.is_dir() {
                visit(root, &path, output, size, depth + 1, visited)?;
            } else if file_type.is_file()
                && (path.extension().is_some_and(|e| e == "bru") || path == Path::new("bruno.json"))
            {
                if output.len() >= 1000 {
                    return Err(failure("api_folder_size", "集合超过 1000 个文件。"));
                }
                let (text, _) = read_file(&root.join(&path))?;
                *size += text.len();
                if *size > 20 * 1024 * 1024 {
                    return Err(failure("api_folder_size", "集合总大小超过 20 MiB。"));
                }
                output.push(CollectionFile {
                    path: path.to_string_lossy().replace('\\', "/"),
                    text,
                });
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(root, Path::new(""), &mut files, &mut 0, 0, &mut 0)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}
#[tauri::command]
pub async fn api_import_collection_folder(
    window: WebviewWindow,
) -> AppResult<Option<Vec<CollectionFile>>> {
    unlocked(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("打开集合目录")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        unlocked(&window)?;
        let path = folder
            .into_path()
            .map_err(|_| failure("api_folder_path", "请选择本地目录。"))?;
        read_folder(&path).map(Some)
    })
    .await
    .map_err(|_| failure("api_folder_read", "打开集合目录任务失败。"))?
}
fn write_folder(parent: &Path, files: &[CollectionFile]) -> AppResult<String> {
    if files.is_empty()
        || files.len() > 1000
        || files.iter().map(|f| f.text.len()).sum::<usize>() > 20 * 1024 * 1024
    {
        return Err(failure("api_folder_size", "集合文件数量或总大小超出限制。"));
    }
    let mut paths = std::collections::HashSet::new();
    for file in files {
        let path = allowed_relative(&file.path)?;
        if !paths.insert(path) || file.text.len() as u64 > MAX_BYTES {
            return Err(failure("api_folder_path", "集合包含重复文件或文件过大。"));
        }
    }
    let temporary = tempfile::Builder::new()
        .prefix(".duo-api-")
        .tempdir_in(parent)
        .map_err(|_| failure("api_folder_write", "无法创建集合目录。"))?;
    for file in files {
        let path = temporary.path().join(allowed_relative(&file.path)?);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|_| failure("api_folder_write", "无法创建集合子目录。"))?;
        }
        write_file(&path, &file.text, None)?;
    }
    let name = format!("Duo-API-{:016x}", rand::random::<u64>());
    let destination = parent.join(&name);
    if destination.exists() {
        return Err(failure("api_folder_write", "目标目录已存在，请重试。"));
    }
    std::fs::rename(temporary.path(), destination)
        .map_err(|_| failure("api_folder_write", "无法完成集合导出。"))?;
    Ok(name)
}
#[tauri::command]
pub async fn api_export_collection_folder(
    window: WebviewWindow,
    files: Vec<CollectionFile>,
) -> AppResult<Option<String>> {
    unlocked(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择集合导出的父目录")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        unlocked(&window)?;
        let parent = folder
            .into_path()
            .map_err(|_| failure("api_folder_path", "请选择本地目录。"))?;
        write_folder(&parent, &files).map(Some)
    })
    .await
    .map_err(|_| failure("api_folder_write", "导出集合目录任务失败。"))?
}
#[cfg(test)]
mod folder_tests {
    use super::*;
    #[test]
    fn folder_export_is_atomic_and_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        for path in [
            "../escape.bru",
            "/absolute.bru",
            "x\\escape.bru",
            "C:escape.bru",
            "secrets.txt",
        ] {
            assert!(
                write_folder(
                    dir.path(),
                    &[CollectionFile {
                        path: path.into(),
                        text: "x".into()
                    }]
                )
                .is_err()
            );
        }
        let files = vec![
            CollectionFile {
                path: "bruno.json".into(),
                text: "{}".into(),
            },
            CollectionFile {
                path: "nested/request.bru".into(),
                text: "request".into(),
            },
        ];
        let name = write_folder(dir.path(), &files).unwrap();
        let read = read_folder(&dir.path().join(name)).unwrap();
        assert_eq!(read.len(), 2);
        assert_eq!(read[1].text, "request");
    }
}
