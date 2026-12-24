//! Bounded per-channel spool and subscriptions. The job monitor owns completion.
use super::*;
use std::{
    io::{Seek, SeekFrom},
    sync::Condvar,
};
fn path(key: &str, ch: &str) -> PathBuf {
    home().join("spool").join(format!("{key}.{ch}"))
}
const SEG: u64 = 16 * 1024 * 1024;
const CHANNELS: [&str; 3] = ["stdout", "stderr", "pty"];

// The spool is the only output buffer. Slow subscribers keep just a cursor.
// Publish the byte count after a write, and completion only after both drains exit.
#[derive(Default)]
struct Progress {
    ends: [u64; 3],
    result: Option<V>,
}
#[derive(Default)]
pub struct Updates {
    progress: Mutex<Progress>,
    changed: Condvar,
}
pub struct Subscription {
    key: String,
    updates: Arc<Updates>,
    channels: Vec<usize>,
    offsets: [u64; 3],
    follow: bool,
}
impl Subscription {
    pub fn stream(self, stream: &mut dyn streams::Sink) -> Result<()> {
        let mut offsets = self.offsets;
        let mut buf = Vec::new();
        loop {
            let mut progress = self.updates.progress.lock().unwrap();
            let ready = |p: &Progress| {
                p.result.is_some() || self.channels.iter().any(|&i| p.ends[i] > offsets[i])
            };
            if self.follow && !ready(&progress) {
                let (next, timeout) = self
                    .updates
                    .changed
                    .wait_timeout_while(progress, Duration::from_secs(1), |p| !ready(p))
                    .unwrap();
                if timeout.timed_out() {
                    drop(next);
                    stream.idle()?;
                    continue;
                }
                progress = next;
            }
            if self.channels.is_empty() {
                if let Some(result) = &progress.result {
                    let data = serde_json::to_vec(result)?;
                    drop(progress);
                    return stream.send(&data);
                }
                continue;
            }
            let ends = progress.ends;
            let done = progress.result.is_some();
            drop(progress);
            // Alternate channels, even if one keeps producing data.
            loop {
                let mut sent = false;
                for &i in &self.channels {
                    if offsets[i] >= ends[i] {
                        continue;
                    }
                    let end = self.updates.progress.lock().unwrap().ends[i];
                    let (mut file, start) = segment(&self.key, i, offsets[i], end)?;
                    // Output data holds the channel index, absolute offset and output bytes.
                    let size = (end - start).min(SEG - start % SEG).min(65536) as usize;
                    buf.resize(9 + size, 0);
                    buf[0] = i as u8;
                    buf[1..9].copy_from_slice(&start.to_le_bytes());
                    file.read_exact(&mut buf[9..])?;
                    stream.send(&buf)?;
                    offsets[i] = start + size as u64;
                    sent = true;
                }
                if !sent {
                    break;
                }
            }
            if done || !self.follow {
                return Ok(());
            }
        }
    }
}
pub enum Log {
    Running(Arc<Updates>),
    Finished([u64; 3]),
}
impl Log {
    pub fn finish(&mut self, info: &mut V) {
        let Self::Running(updates) = self else {
            return;
        };
        let ends = {
            let mut progress = updates.progress.lock().unwrap();
            info["outputTruncated"] = progress.ends.iter().any(|&n| n > 2 * SEG).into();
            progress.result = Some(info.clone());
            updates.changed.notify_all();
            progress.ends
        };
        *self = Self::Finished(ends);
    }

    pub fn remove(&self, key: &str) -> Result<()> {
        let Self::Finished(ends) = self else {
            bail!("CONFLICT")
        };
        for (ch, &end) in ends.iter().enumerate() {
            let last = end.saturating_sub(1) / SEG;
            for i in last.saturating_sub(1)..=last {
                let p = path(key, CHANNELS[ch]).with_added_extension(i.to_string());
                if let Err(e) = fs::remove_file(p) {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        return Err(e.into());
                    }
                }
            }
        }
        Ok(())
    }

    pub fn read(&self, key: &str, ch: &str, from: u64) -> Result<(File, u64)> {
        let i = channel_index(ch)?;
        let end = match self {
            Self::Running(u) => u.progress.lock().unwrap().ends[i],
            Self::Finished(ends) => ends[i],
        };
        if end == 0 && from == 0 && matches!(self, Self::Finished(_)) {
            // A channel which wasn't attached has no segment.
            let file = File::open(path(key, ch).with_added_extension("0"))
                .map_err(|_| anyhow::anyhow!("NOT_FOUND"))?;
            return Ok((file, 0));
        }
        segment(key, i, from, end)
    }
}
fn channel_index(ch: &str) -> Result<usize> {
    CHANNELS
        .iter()
        .position(|&name| name == ch)
        .ok_or(anyhow::anyhow!("INVALID_ARGUMENT"))
}
fn segment(key: &str, channel: usize, from: u64, end: u64) -> Result<(File, u64)> {
    ensure!(from < end, "NOT_FOUND");
    let first = ((end - 1) / SEG).saturating_sub(1);
    let start = from.max(first * SEG);
    let mut file =
        File::open(path(key, CHANNELS[channel]).with_added_extension((start / SEG).to_string()))?;
    file.seek(SeekFrom::Start(start % SEG))?;
    Ok((file, start))
}

// Rebuild the segment index once on startup, including jobs interrupted by a restart.
pub fn restore(jobs: &mut Map<jobs::Job>) -> Result<()> {
    if jobs.is_empty() {
        return Ok(());
    }
    for item in fs::read_dir(home().join("spool"))?.flatten() {
        let name = item.file_name();
        let Some(name) = name.to_str() else { continue };
        let mut parts = name.split('.');
        let (Some(key), Some(ch), Some(n), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Some(job) = jobs.get_mut(key) else {
            continue;
        };
        let (Log::Finished(ends), Ok(i), Ok(n)) =
            (&mut job.log, channel_index(ch), n.parse::<u64>())
        else {
            continue;
        };
        let end = n
            .saturating_mul(SEG)
            .saturating_add(item.metadata()?.len().min(SEG));
        ends[i] = ends[i].max(end);
    }
    Ok(())
}

impl jobs::Job {
    pub fn subscribe(&self, wait: bool, p: &V, from: u64) -> Result<Subscription> {
        let key = s(&self.info, "id")?.to_owned();
        let channels = if wait {
            vec![]
        } else if !p["channel"].is_null() {
            vec![channel_index(s(p, "channel")?)?]
        } else if flag(&self.info, "terminal") {
            vec![2]
        } else {
            vec![0, 1]
        };
        let updates = match &self.log {
            Log::Running(updates) => updates.clone(),
            Log::Finished(ends) => Arc::new(Updates {
                progress: Mutex::new(Progress {
                    ends: *ends,
                    result: Some(self.info.clone()),
                }),
                ..Default::default()
            }),
        };
        Ok(Subscription {
            key,
            updates,
            channels,
            offsets: [from; 3],
            follow: wait || flag(p, "follow"),
        })
    }
}
pub fn drain(
    mut r: impl Read + Send + 'static,
    key: &str,
    channel: usize,
    updates: Arc<Updates>,
) -> thread::JoinHandle<()> {
    let file = path(key, CHANNELS[channel]);
    thread::spawn(move || {
        let mut buf = [0; 65536];
        let mut offset = 0;
        // A completed, silent channel must still be readable via admin.logs.
        // Create the first segment before the first read, even on immediate EOF.
        let mut out = File::create(file.with_added_extension("0")).ok();
        while let Ok(n) = r.read(&mut buf) {
            if n == 0 {
                break;
            }
            let mut part = &buf[..n];
            while !part.is_empty() {
                if offset % SEG == 0 && (offset != 0 || out.is_none()) {
                    let i = offset / SEG;
                    out = File::create(file.with_added_extension(i.to_string())).ok();
                    if i >= 2 {
                        let _ = fs::remove_file(file.with_added_extension((i - 2).to_string()));
                    }
                }
                let size = part.len().min((SEG - offset % SEG) as usize);
                if let Some(f) = &mut out {
                    if f.write_all(&part[..size]).is_err() {
                        out = None
                    }
                }
                offset += size as u64;
                part = &part[size..];
            }
            if out.is_some() {
                updates.progress.lock().unwrap().ends[channel] = offset;
                updates.changed.notify_all();
            }
        }
    })
}
