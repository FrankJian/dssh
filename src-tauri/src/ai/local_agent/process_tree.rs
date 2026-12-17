use crate::error::{AppError, AppResult};

pub struct ProcessTree {
    #[cfg(unix)]
    pid: i32,
    #[cfg(windows)]
    job: usize,
}

impl ProcessTree {
    pub fn attach(child: &tokio::process::Child) -> AppResult<Self> {
        #[cfg(unix)]
        {
            let pid = child
                .id()
                .ok_or_else(|| AppError::new("local_agent_spawn", "Agent 进程已退出。"))?;
            Ok(Self { pid: pid as i32 })
        }
        #[cfg(windows)]
        {
            use std::ffi::c_void;
            #[repr(C)]
            #[derive(Default)]
            struct BasicLimits {
                process_time: i64,
                job_time: i64,
                flags: u32,
                minimum_working_set: usize,
                maximum_working_set: usize,
                active_process_limit: u32,
                affinity: usize,
                priority_class: u32,
                scheduling_class: u32,
            }
            #[repr(C)]
            #[derive(Default)]
            struct ExtendedLimits {
                basic: BasicLimits,
                io_counters: [u64; 6],
                process_memory: usize,
                job_memory: usize,
                peak_process_memory: usize,
                peak_job_memory: usize,
            }
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
                fn SetInformationJobObject(
                    job: *mut c_void,
                    class: i32,
                    information: *const c_void,
                    length: u32,
                ) -> i32;
                fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
                fn CloseHandle(handle: *mut c_void) -> i32;
            }
            let process = child
                .raw_handle()
                .ok_or_else(|| AppError::new("local_agent_spawn", "Agent 进程已退出。"))?;
            // SAFETY: The returned handle is uniquely owned until Drop. The
            // information buffer has the documented JobObjectExtendedLimitInformation layout.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err(AppError::new(
                        "local_agent_job",
                        "无法创建 Agent 进程作业。",
                    ));
                }
                let mut limits = ExtendedLimits::default();
                limits.basic.flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if SetInformationJobObject(
                    job,
                    9,
                    (&limits as *const ExtendedLimits).cast(),
                    std::mem::size_of::<ExtendedLimits>() as u32,
                ) == 0
                    || AssignProcessToJobObject(job, process) == 0
                {
                    CloseHandle(job);
                    return Err(AppError::new(
                        "local_agent_job",
                        "无法管理 Agent 子进程，已取消启动。",
                    ));
                }
                Ok(Self { job: job as usize })
            }
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(unix)]
        // SAFETY: The child owns a fresh process group and has not been reaped,
        // so its pid cannot have been reused for an unrelated process group.
        unsafe {
            libc::kill(-self.pid, libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
            }
            // SAFETY: This is the unique live job handle created in attach.
            unsafe {
                CloseHandle(self.job as *mut std::ffi::c_void);
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn teardown_targets_only_its_own_process_group() {
        use std::process::Stdio;
        let mut child = tokio::process::Command::new("/bin/sh")
            .args(["-c", "sleep 60 & wait"])
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let tree = ProcessTree::attach(&child).unwrap();
        let mut unrelated = tokio::process::Command::new("/bin/sleep")
            .arg("60")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        drop(tree);
        let status = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait())
            .await
            .unwrap()
            .unwrap();
        assert!(!status.success());
        assert!(unrelated.try_wait().unwrap().is_none());
        unrelated.kill().await.unwrap();
        unrelated.wait().await.unwrap();
    }
}
