//! The Windows job that holds what a child process starts, so a stop ends all
//! of it. A process tree is not enough: Git's shell starts a program through a
//! process that ends at once, so the program has no parent that still runs.
//! Used by scripts (coc-server) and Git calls (`git`).

use std::ffi::c_void;
use std::io;

type Handle = *mut c_void;

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> Handle;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn TerminateJobObject(job: Handle, code: u32) -> i32;
    fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, length: u32) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
}

/// `JobObjectExtendedLimitInformation`.
const EXTENDED_LIMIT_INFORMATION: i32 = 9;
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
const KILL_ON_JOB_CLOSE: u32 = 0x2000;

#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    per_process_user_time: i64,
    per_job_user_time: i64,
    flags: u32,
    minimum_working_set: usize,
    maximum_working_set: usize,
    active_processes: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}

fn checked(done: i32) -> io::Result<()> {
    if done == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub struct Job(Handle);

// SAFETY: a job handle may be used from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    /// A job with the process of `handle`, and all that it starts from now on.
    /// No process may leave it: Git's shell takes what it starts out of a job
    /// that allows that.
    ///
    /// # Safety
    /// `handle` must be an open handle to a process, valid for this call.
    pub unsafe fn of(handle: Handle) -> io::Result<Self> {
        // SAFETY: both arguments may be null.
        let job = Self(unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) });
        if job.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: both handles are open.
        checked(unsafe { AssignProcessToJobObject(job.0, handle) })?;
        Ok(job)
    }

    /// A job that ends every process in it once its last handle closes, so
    /// when this process ends, however it ends (Windows gives a killed
    /// process no chance to stop its children).
    pub fn ending_with_this_process() -> io::Result<Self> {
        // SAFETY: both arguments may be null.
        let job = Self(unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) });
        if job.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        let limits = ExtendedLimits {
            basic: BasicLimits { flags: KILL_ON_JOB_CLOSE, ..BasicLimits::default() },
            ..ExtendedLimits::default()
        };
        // SAFETY: the job is open and `limits` is the class's structure.
        checked(unsafe {
            SetInformationJobObject(
                job.0,
                EXTENDED_LIMIT_INFORMATION,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of::<ExtendedLimits>() as u32,
            )
        })?;
        Ok(job)
    }

    /// Adds the process of `handle`, and all that it starts from now on.
    ///
    /// # Safety
    /// `handle` must be an open handle to a process, valid for this call.
    pub unsafe fn add(&self, handle: Handle) -> io::Result<()> {
        // SAFETY: both handles are open.
        checked(unsafe { AssignProcessToJobObject(self.0, handle) })
    }

    /// Ends every process in the job.
    pub fn end(&self) -> io::Result<()> {
        // SAFETY: the job is open.
        checked(unsafe { TerminateJobObject(self.0, 1) })
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: open until now; null is refused.
        unsafe { CloseHandle(self.0) };
    }
}
