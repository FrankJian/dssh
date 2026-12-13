#!/usr/bin/env python3
"""Type-check the real Windows toast transport without building Tauri/C++.

This is cross-target API validation only, never a substitute for Windows runtime QA.
Requires `rustup target add x86_64-pc-windows-msvc`.
"""
from pathlib import Path
import json
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
source = root / 'src-tauri/src/terminal/attention/windows.rs'
with tempfile.TemporaryDirectory(prefix='dssh-toast-check-') as directory:
    package = Path(directory)
    (package / 'src').mkdir()
    (package / 'Cargo.toml').write_text('''[package]
name = "dssh-toast-typecheck"
version = "0.0.0"
edition = "2024"
[dependencies]
windows = { version = "=0.62.2", features = ["Data_Xml_Dom", "Foundation", "UI_Notifications", "Win32_System_WinRT"] }
''')
    (package / 'src/main.rs').write_text(
        '#![allow(dead_code)]\n#[path = ' + json.dumps(str(source), ensure_ascii=False) + '] mod transport;\n'
        'fn assert_send_sync<T: Send + Sync>() {}\n'
        'fn main() { assert_send_sync::<transport::Transport>(); }\n'
    )
    # Homebrew cargo/rustc may not use rustup's installed cross-target std.
    cargo = subprocess.check_output(['rustup', 'which', '--toolchain', 'stable', 'cargo'], text=True).strip()
    rustc = subprocess.check_output(['rustup', 'which', '--toolchain', 'stable', 'rustc'], text=True).strip()
    environment = {**os.environ, 'RUSTC': rustc}
    subprocess.run([cargo, 'check', '--manifest-path', str(package / 'Cargo.toml'),
                    '--target', 'x86_64-pc-windows-msvc'], check=True, env=environment)
