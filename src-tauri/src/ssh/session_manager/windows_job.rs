use portable_pty::Child;
use std::{
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    process::Command,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::HANDLE,
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JobObjectBasicAccountingInformation, QueryInformationJobObject, TerminateJobObject,
    },
};

pub(super) struct ShellJob(OwnedHandle);

impl ShellJob {
    pub(super) fn attach(child: &dyn Child) -> Option<Self> {
        let process = child.as_raw_handle()?;
        // The child owns the process handle. Each terminal owns a fresh, unnamed job.
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let owned = OwnedHandle::from_raw_handle(job.0);
            AssignProcessToJobObject(job, HANDLE(process)).ok()?;
            Some(Self(owned))
        }
    }

    fn active(&self) -> windows::core::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe {
            QueryInformationJobObject(
                Some(HANDLE(self.0.as_raw_handle())),
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut info).cast(),
                size_of_val(&info) as u32,
                None,
            )?;
        }
        Ok(info.ActiveProcesses)
    }

    fn terminate(&self) -> bool {
        if unsafe { TerminateJobObject(HANDLE(self.0.as_raw_handle()), 1) }.is_err() {
            return false;
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match self.active() {
                Ok(0) => return true,
                Ok(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => return false,
            }
        }
    }
}

pub(super) fn terminate(job: Option<&ShellJob>, child: &mut dyn Child) -> bool {
    if job.is_some_and(ShellJob::terminate) {
        return true;
    }
    // Some host jobs prohibit nested jobs. Only target a still-live shell.
    let killed = matches!(child.try_wait(), Ok(None))
        && child.process_id().is_some_and(|pid| {
            Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .output()
                .is_ok_and(|output| output.status.success())
        });
    if !killed {
        let _ = child.kill();
    }
    job.map_or(killed, |job| matches!(job.active(), Ok(0)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, process::Stdio};

    #[test]
    fn closing_terminal_reaps_foreground_child_and_shell() {
        let mut shell = Command::new("cmd.exe")
            .arg("/D")
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let job = ShellJob::attach(&shell).expect("attach test shell");
        shell
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"ping.exe -n 12 127.0.0.1\r\n")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(4);
        while job.active().unwrap() < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let before = job.active().unwrap();
        assert!(terminate(Some(&job), &mut shell));
        shell.wait().unwrap();
        assert!(before >= 2);
        assert_eq!(job.active().unwrap(), 0);
    }
}
