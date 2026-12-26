use super::{LIMIT, Value, response};
use crate::ai::local_agent::process_tree::ProcessTree;
use std::{path::Path, process::Stdio};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdout, Command},
};

pub(super) struct Pipe {
    _tree: ProcessTree,
    child: Child,
    reader: BufReader<ChildStdout>,
    _dir: tempfile::TempDir,
}

impl Pipe {
    pub fn spawn(program: &str, args: &[String]) -> Result<Self, String> {
        let path = Path::new(program);
        if !path.is_absolute()
            || !path.is_file()
            || args.len() > 64
            || args
                .iter()
                .any(|a| a.len() > 4096 || a.contains(['\r', '\n']))
        {
            return Err("请填写可信程序的绝对路径和有效参数。".into());
        }
        #[cfg(windows)]
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err("请选择 .exe 程序。".into());
        }
        let dir = tempfile::tempdir().map_err(|_| "无法创建 MCP 工作目录。")?;
        let mut cmd = Command::new(path);
        cmd.args(args)
            .current_dir(&dir)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for name in [
            "PATH",
            "HOME",
            "USERPROFILE",
            "SystemRoot",
            "TEMP",
            "TMP",
            "TMPDIR",
            "LANG",
            "APPDATA",
            "LOCALAPPDATA",
        ] {
            if let Some(v) = std::env::var_os(name) {
                cmd.env(name, v);
            }
        }
        #[cfg(unix)]
        cmd.process_group(0);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut child = cmd
            .spawn()
            .map_err(|_| "本地 MCP 启动失败，请检查程序权限。")?;
        let tree = ProcessTree::attach(&child).map_err(|_| "无法管理本地 MCP 进程。")?;
        let reader = BufReader::new(child.stdout.take().ok_or("无法读取 MCP 输出。")?);
        Ok(Self {
            _tree: tree,
            child,
            reader,
            _dir: dir,
        })
    }
    pub async fn exchange(
        &mut self,
        body: Value,
        id: u64,
        notification: bool,
    ) -> Result<Value, String> {
        let line = format!("{body}\n");
        self.child
            .stdin
            .as_mut()
            .ok_or("MCP 进程已停止。")?
            .write_all(line.as_bytes())
            .await
            .map_err(|_| "无法写入 MCP 请求。")?;
        if notification {
            return Ok(Value::Null);
        }
        let mut stream = (&mut self.reader).take(LIMIT as u64);
        loop {
            let mut line = String::new();
            stream
                .read_line(&mut line)
                .await
                .map_err(|_| "无法读取 MCP 响应。")?;
            if !line.ends_with('\n') {
                return Err("MCP 进程已退出或响应过大。".into());
            }
            let msg: Value = serde_json::from_str(&line).map_err(|_| "MCP 输出不是 JSON。")?;
            if msg.get("method").is_none() {
                return response(msg, id);
            }
        }
    }
}
