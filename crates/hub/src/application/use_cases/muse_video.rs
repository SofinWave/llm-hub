//! `MuseVideoJobs`: muse.ai video jobs started from MCP tool calls.
//!
//! Jobs live in memory (lost on restart; the files stay). A call waits for a
//! bounded time and returns the job as it stands, so long renders never hold
//! a tool call past the client's timeout.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::application::errors::ProxyError;
use crate::application::ports::{
    BridgeStatus, InputImage, MuseBridgeSettings, VideoBridge, VideoFiles, VideoSpec,
};

/// Largest first-frame image accepted.
pub const MAX_FIRST_FRAME_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Running,
    Done,
    Failed,
}

impl JobState {
    pub fn is_finished(self) -> bool {
        matches!(self, JobState::Done | JobState::Failed)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct JobView {
    pub job_id: String,
    pub state: JobState,
    pub progress: Option<String>,
    pub prompt: String,
    pub created_at_ms: i64,
    pub path: Option<String>,
    pub file_name: Option<String>,
    pub reply_text: Option<String>,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct StartVideo {
    pub prompt: String,
    pub aspect_ratio: Option<String>,
    pub duration_seconds: Option<u32>,
    /// A file under the inputs folder (absolute, or relative to it), or an
    /// `https://` image URL.
    pub first_frame: Option<String>,
}

struct JobEntry {
    user_id: i64,
    view: watch::Sender<JobView>,
    cancel: CancellationToken,
}

#[derive(Default)]
struct Jobs {
    map: HashMap<String, JobEntry>,
    order: VecDeque<String>,
}

impl Jobs {
    /// Someone else's job is as unknown as one that never existed.
    fn of(&self, user_id: i64, job_id: &str) -> Result<&JobEntry, ProxyError> {
        self.map
            .get(job_id)
            .filter(|e| e.user_id == user_id)
            .ok_or_else(|| ProxyError::BadRequest(format!("unknown job {job_id:?}")))
    }
}

pub struct MuseVideoJobs {
    bridge: Arc<dyn VideoBridge>,
    files: Arc<dyn VideoFiles>,
    settings: Arc<dyn MuseBridgeSettings>,
    http: reqwest::Client,
    retain: usize,
    jobs: Mutex<Jobs>,
}

impl MuseVideoJobs {
    pub fn new(
        bridge: Arc<dyn VideoBridge>,
        files: Arc<dyn VideoFiles>,
        settings: Arc<dyn MuseBridgeSettings>,
        http: reqwest::Client,
        retain: usize,
    ) -> Self {
        Self {
            bridge,
            files,
            settings,
            http,
            retain,
            jobs: Mutex::new(Jobs::default()),
        }
    }

    fn jobs(&self) -> std::sync::MutexGuard<'_, Jobs> {
        self.jobs.lock().expect("muse jobs lock")
    }

    pub fn bridge_status(&self, user_id: i64) -> BridgeStatus {
        self.bridge.status(user_id)
    }

    pub fn video_owner(&self, file_name: &str) -> Option<i64> {
        self.files.owner(file_name)
    }

    pub fn videos_dir(&self) -> PathBuf {
        self.files.videos_dir()
    }

    pub fn inputs_dir(&self) -> PathBuf {
        self.files.inputs_dir()
    }

    /// Validate, load the first frame, and start rendering in the background.
    pub async fn start(
        self: &Arc<Self>,
        user_id: i64,
        req: StartVideo,
    ) -> Result<JobView, ProxyError> {
        let prompt = req.prompt.trim().to_string();
        if prompt.is_empty() {
            return Err(ProxyError::BadRequest("prompt must not be empty".into()));
        }
        if let Some(ar) = &req.aspect_ratio
            && !valid_aspect_ratio(ar)
        {
            return Err(ProxyError::BadRequest(format!(
                "aspect_ratio must look like 16:9, got {ar:?}"
            )));
        }
        if let Some(d) = req.duration_seconds
            && !(1..=60).contains(&d)
        {
            return Err(ProxyError::BadRequest(
                "duration_seconds must be between 1 and 60".into(),
            ));
        }
        let first_frame = match req.first_frame.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(src) => Some(self.load_first_frame(src).await?),
        };
        let timeout = Duration::from_secs(self.settings.job_timeout_secs().await?);

        let job_id = uuid::Uuid::new_v4().simple().to_string();
        let created_at_ms = chrono::Utc::now().timestamp_millis();
        let busy = self.bridge.status(user_id).busy;
        let view = JobView {
            job_id: job_id.clone(),
            state: if busy {
                JobState::Queued
            } else {
                JobState::Running
            },
            progress: busy.then(|| "waiting for earlier videos".to_string()),
            prompt: prompt.clone(),
            created_at_ms,
            path: None,
            file_name: None,
            reply_text: None,
            error_code: None,
            error: None,
        };
        let (view_tx, _) = watch::channel(view.clone());
        let cancel = CancellationToken::new();
        {
            let mut jobs = self.jobs();
            jobs.map.insert(
                job_id.clone(),
                JobEntry {
                    user_id,
                    view: view_tx.clone(),
                    cancel: cancel.clone(),
                },
            );
            jobs.order.push_back(job_id.clone());
            prune(&mut jobs, user_id, self.retain);
        }

        let spec = VideoSpec {
            prompt: prompt.clone(),
            aspect_ratio: req.aspect_ratio,
            duration_seconds: req.duration_seconds,
            first_frame,
            timeout,
        };
        let this = self.clone();
        tokio::spawn(async move {
            let (ptx, mut prx) = tokio::sync::mpsc::unbounded_channel::<String>();
            let notes = view_tx.clone();
            let relay = tokio::spawn(async move {
                while let Some(note) = prx.recv().await {
                    notes.send_modify(|v| {
                        v.state = JobState::Running;
                        v.progress = Some(note);
                    });
                }
            });
            let result = this.bridge.render(user_id, spec, ptx, cancel).await;
            relay.abort();
            let outcome = match result {
                Ok(video) => this
                    .files
                    .save(user_id, &job_id, created_at_ms, &video, &prompt)
                    .map(|saved| (saved, video.reply_text))
                    .map_err(|e| ("internal".to_string(), e.to_string(), None)),
                Err(f) => Err((f.code, f.message, f.reply_text)),
            };
            view_tx.send_modify(|v| match outcome {
                Ok((saved, reply)) => {
                    v.state = JobState::Done;
                    v.progress = None;
                    v.path = Some(saved.path.display().to_string());
                    v.file_name = Some(saved.file_name);
                    v.reply_text = Some(reply);
                }
                Err((code, message, reply)) => {
                    v.state = JobState::Failed;
                    v.progress = None;
                    v.error_code = Some(code);
                    v.error = Some(message);
                    v.reply_text = reply;
                }
            });
        });
        Ok(view)
    }

    /// Wait up to `wait` for the job to finish; return it as it stands.
    pub async fn wait(
        &self,
        user_id: i64,
        job_id: &str,
        wait: Duration,
    ) -> Result<JobView, ProxyError> {
        let mut rx = {
            let jobs = self.jobs();
            let entry = jobs.of(user_id, job_id)?;
            entry.view.subscribe()
        };
        let _ = tokio::time::timeout(wait, rx.wait_for(|v| v.state.is_finished())).await;
        let view = rx.borrow().clone();
        Ok(view)
    }

    /// The user's recent jobs, newest first.
    pub fn list(&self, user_id: i64, limit: usize) -> Vec<JobView> {
        let jobs = self.jobs();
        jobs.order
            .iter()
            .rev()
            .filter_map(|id| jobs.map.get(id))
            .filter(|e| e.user_id == user_id)
            .take(limit)
            .map(|e| e.view.borrow().clone())
            .collect()
    }

    pub fn cancel(&self, user_id: i64, job_id: &str) -> Result<JobView, ProxyError> {
        let jobs = self.jobs();
        let entry = jobs.of(user_id, job_id)?;
        entry.cancel.cancel();
        let view = entry.view.borrow().clone();
        Ok(view)
    }

    async fn load_first_frame(&self, src: &str) -> Result<InputImage, ProxyError> {
        if src.starts_with("https://") {
            return self.fetch_first_frame(src).await;
        }
        if src.contains("://") {
            return Err(ProxyError::BadRequest(
                "first_frame URLs must use https".into(),
            ));
        }
        let inputs = self.files.inputs_dir();
        let path = resolve_input_path(&inputs, src)?;
        let mime = image_mime_for(&path).ok_or_else(|| {
            ProxyError::BadRequest("first_frame must be a .png, .jpg, .jpeg, .webp or .gif".into())
        })?;
        let bytes = std::fs::read(&path)?;
        if bytes.len() > MAX_FIRST_FRAME_BYTES {
            return Err(ProxyError::BadRequest(
                "first_frame is larger than 10 MB".into(),
            ));
        }
        Ok(InputImage {
            mime: mime.to_string(),
            bytes,
        })
    }

    async fn fetch_first_frame(&self, url: &str) -> Result<InputImage, ProxyError> {
        let bad = |m: String| ProxyError::BadRequest(m);
        let mut resp = self
            .http
            .get(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| bad(format!("could not download first_frame: {e}")))?;
        if !resp.status().is_success() {
            return Err(bad(format!(
                "could not download first_frame: HTTP {}",
                resp.status()
            )));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap_or("").trim().to_string())
            .unwrap_or_default();
        if !mime.starts_with("image/") {
            return Err(bad(format!(
                "first_frame is not an image (content-type {mime:?})"
            )));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| bad(format!("could not download first_frame: {e}")))?
        {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > MAX_FIRST_FRAME_BYTES {
                return Err(bad("first_frame is larger than 10 MB".into()));
            }
        }
        Ok(InputImage { mime, bytes })
    }
}

/// Keep the user's unfinished jobs and their newest `retain` finished ones.
fn prune(jobs: &mut Jobs, user_id: i64, retain: usize) {
    let mut finished_seen = 0;
    let mut drop_ids = Vec::new();
    for id in jobs.order.iter().rev() {
        if let Some(e) = jobs.map.get(id)
            && e.user_id == user_id
            && e.view.borrow().state.is_finished()
        {
            finished_seen += 1;
            if finished_seen > retain {
                drop_ids.push(id.clone());
            }
        }
    }
    for id in drop_ids {
        jobs.map.remove(&id);
        jobs.order.retain(|x| x != &id);
    }
}

fn valid_aspect_ratio(s: &str) -> bool {
    let Some((w, h)) = s.split_once(':') else {
        return false;
    };
    let ok = |p: &str| (1..=2).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit());
    ok(w) && ok(h)
}

/// Resolve `src` (absolute, or relative to `inputs`) and require the real
/// path to sit inside `inputs`, so `..` and symlinks cannot reach elsewhere.
fn resolve_input_path(inputs: &Path, src: &str) -> Result<PathBuf, ProxyError> {
    let candidate = if Path::new(src).is_absolute() {
        PathBuf::from(src)
    } else {
        inputs.join(src)
    };
    let outside = || {
        ProxyError::BadRequest(format!(
            "first_frame must be a file in {}",
            inputs.display()
        ))
    };
    let real = candidate.canonicalize().map_err(|_| outside())?;
    let root = inputs.canonicalize().map_err(|_| outside())?;
    if !real.starts_with(&root) || !real.is_file() {
        return Err(outside());
    }
    Ok(real)
}

fn image_mime_for(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::ports::{RenderFailure, RenderedVideo, SavedVideo};
    use async_trait::async_trait;
    use tokio::sync::mpsc::UnboundedSender;

    /// Bridge whose renders are answered by the test through a channel.
    struct FakeBridge {
        seen: Mutex<Vec<VideoSpec>>,
        answer: Mutex<Option<Result<RenderedVideo, RenderFailure>>>,
        hang: bool,
    }

    impl FakeBridge {
        fn answering(answer: Result<RenderedVideo, RenderFailure>) -> Arc<Self> {
            Arc::new(Self {
                seen: Mutex::new(vec![]),
                answer: Mutex::new(Some(answer)),
                hang: false,
            })
        }
        fn hanging() -> Arc<Self> {
            Arc::new(Self {
                seen: Mutex::new(vec![]),
                answer: Mutex::new(None),
                hang: true,
            })
        }
    }

    #[async_trait]
    impl VideoBridge for FakeBridge {
        fn status(&self, _: i64) -> BridgeStatus {
            BridgeStatus::default()
        }
        async fn render(
            &self,
            _: i64,
            spec: VideoSpec,
            progress: UnboundedSender<String>,
            cancel: CancellationToken,
        ) -> Result<RenderedVideo, RenderFailure> {
            self.seen.lock().unwrap().push(spec);
            let _ = progress.send("rendering".into());
            if self.hang {
                cancel.cancelled().await;
                return Err(RenderFailure::new("cancelled", "the job was cancelled"));
            }
            self.answer.lock().unwrap().take().expect("one answer")
        }
    }

    const ANN: i64 = 1;
    const BOB: i64 = 2;

    struct FakeSettings;
    #[async_trait::async_trait]
    impl MuseBridgeSettings for FakeSettings {
        async fn job_timeout_secs(&self) -> Result<u64, ProxyError> {
            Ok(900)
        }
        async fn set_job_timeout_secs(&self, _: u64) -> Result<(), ProxyError> {
            Ok(())
        }
    }

    struct TempFiles(PathBuf);
    impl VideoFiles for TempFiles {
        fn save(
            &self,
            _: i64,
            job_id: &str,
            _: i64,
            video: &RenderedVideo,
            _: &str,
        ) -> Result<SavedVideo, ProxyError> {
            let file_name = format!("{job_id}.mp4");
            let path = self.videos_dir().join(&file_name);
            std::fs::write(&path, &video.bytes)?;
            Ok(SavedVideo { path, file_name })
        }
        fn owner(&self, _: &str) -> Option<i64> {
            None
        }
        fn videos_dir(&self) -> PathBuf {
            self.0.join("muse-videos")
        }
        fn inputs_dir(&self) -> PathBuf {
            self.0.join("muse-inputs")
        }
    }

    fn temp_files() -> Arc<TempFiles> {
        let dir = std::env::temp_dir().join(format!("muse-jobs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("muse-videos")).unwrap();
        std::fs::create_dir_all(dir.join("muse-inputs")).unwrap();
        Arc::new(TempFiles(dir))
    }

    fn jobs_with(
        bridge: Arc<FakeBridge>,
        files: Arc<TempFiles>,
        retain: usize,
    ) -> Arc<MuseVideoJobs> {
        Arc::new(MuseVideoJobs::new(
            bridge,
            files,
            Arc::new(FakeSettings),
            reqwest::Client::new(),
            retain,
        ))
    }

    fn video() -> RenderedVideo {
        RenderedVideo {
            mime: "video/mp4".into(),
            bytes: vec![7, 7, 7],
            reply_text: "Here it is".into(),
        }
    }

    fn prompt(p: &str) -> StartVideo {
        StartVideo {
            prompt: p.into(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn start_then_wait_returns_saved_file() {
        let files = temp_files();
        let jobs = jobs_with(FakeBridge::answering(Ok(video())), files.clone(), 50);
        let started = jobs.start(ANN, prompt("a cat")).await.unwrap();
        let done = jobs
            .wait(ANN, &started.job_id, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(done.state, JobState::Done);
        assert_eq!(done.reply_text.as_deref(), Some("Here it is"));
        let path = done.path.unwrap();
        assert_eq!(std::fs::read(path).unwrap(), vec![7, 7, 7]);
    }

    #[tokio::test(start_paused = true)]
    async fn wait_returns_running_view_after_timeout() {
        let jobs = jobs_with(FakeBridge::hanging(), temp_files(), 50);
        let started = jobs.start(ANN, prompt("a cat")).await.unwrap();
        let view = jobs
            .wait(ANN, &started.job_id, Duration::from_secs(1))
            .await
            .unwrap();
        assert_eq!(view.state, JobState::Running);
        assert_eq!(view.progress.as_deref(), Some("rendering"));
    }

    #[tokio::test]
    async fn render_failure_is_reported_on_the_job() {
        let failure = RenderFailure {
            code: "quota".into(),
            message: "usage limit reached".into(),
            reply_text: Some("sorry".into()),
        };
        let jobs = jobs_with(FakeBridge::answering(Err(failure)), temp_files(), 50);
        let started = jobs.start(ANN, prompt("a cat")).await.unwrap();
        let view = jobs
            .wait(ANN, &started.job_id, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(view.state, JobState::Failed);
        assert_eq!(view.error_code.as_deref(), Some("quota"));
        assert_eq!(view.error.as_deref(), Some("usage limit reached"));
        assert_eq!(view.reply_text.as_deref(), Some("sorry"));
    }

    #[tokio::test]
    async fn start_validates_prompt_aspect_and_duration() {
        let jobs = jobs_with(FakeBridge::hanging(), temp_files(), 50);
        for bad in [
            prompt("   "),
            StartVideo {
                aspect_ratio: Some("wide".into()),
                ..prompt("x")
            },
            StartVideo {
                aspect_ratio: Some("160:9".into()),
                ..prompt("x")
            },
            StartVideo {
                duration_seconds: Some(0),
                ..prompt("x")
            },
            StartVideo {
                duration_seconds: Some(61),
                ..prompt("x")
            },
            StartVideo {
                first_frame: Some("http://example.com/a.png".into()),
                ..prompt("x")
            },
        ] {
            assert!(
                matches!(
                    jobs.start(ANN, bad.clone()).await,
                    Err(ProxyError::BadRequest(_))
                ),
                "{bad:?}"
            );
        }
        let ok = StartVideo {
            aspect_ratio: Some("9:16".into()),
            duration_seconds: Some(8),
            ..prompt("x")
        };
        assert!(jobs.start(ANN, ok).await.is_ok());
    }

    #[tokio::test]
    async fn first_frame_rejects_paths_outside_inputs() {
        let files = temp_files();
        let jobs = jobs_with(FakeBridge::hanging(), files.clone(), 50);
        let outside = files.0.join("secret.png");
        std::fs::write(&outside, b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, files.inputs_dir().join("link.png")).unwrap();
        for src in [
            "../secret.png".to_string(),
            outside.display().to_string(),
            "/etc/hosts".to_string(),
            "link.png".to_string(),
            "missing.png".to_string(),
        ] {
            let req = StartVideo {
                first_frame: Some(src.clone()),
                ..prompt("x")
            };
            assert!(
                matches!(jobs.start(ANN, req).await, Err(ProxyError::BadRequest(_))),
                "{src}"
            );
        }
    }

    #[tokio::test]
    async fn first_frame_loads_from_inputs_dir() {
        let files = temp_files();
        let bridge = FakeBridge::answering(Ok(video()));
        let jobs = jobs_with(bridge.clone(), files.clone(), 50);
        std::fs::write(files.inputs_dir().join("cat.PNG"), b"png!").unwrap();
        let abs = files.inputs_dir().join("cat.PNG").display().to_string();
        let started = jobs
            .start(
                ANN,
                StartVideo {
                    first_frame: Some(abs),
                    ..prompt("x")
                },
            )
            .await
            .unwrap();
        jobs.wait(ANN, &started.job_id, Duration::from_secs(5))
            .await
            .unwrap();
        let seen = bridge.seen.lock().unwrap();
        assert_eq!(
            seen[0].first_frame,
            Some(InputImage {
                mime: "image/png".into(),
                bytes: b"png!".to_vec()
            })
        );
        assert_eq!(seen[0].timeout, Duration::from_secs(900));
    }

    #[tokio::test]
    async fn list_is_newest_first_and_capped() {
        let files = temp_files();
        let jobs = jobs_with(FakeBridge::hanging(), files, 2);
        let mut ids = vec![];
        for p in ["one", "two", "three"] {
            let v = jobs.start(ANN, prompt(p)).await.unwrap();
            jobs.cancel(ANN, &v.job_id).unwrap();
            jobs.wait(ANN, &v.job_id, Duration::from_secs(5))
                .await
                .unwrap();
            ids.push(v.job_id);
        }
        // Starting the fourth prunes finished jobs beyond the newest two.
        let four = jobs.start(ANN, prompt("four")).await.unwrap();
        let listed: Vec<String> = jobs.list(ANN, 10).into_iter().map(|v| v.prompt).collect();
        assert_eq!(listed, vec!["four", "three", "two"]);
        assert_eq!(jobs.list(ANN, 1)[0].job_id, four.job_id);
        assert!(jobs.wait(ANN, &ids[0], Duration::ZERO).await.is_err());
    }

    #[tokio::test]
    async fn cancel_fires_the_token() {
        let jobs = jobs_with(FakeBridge::hanging(), temp_files(), 50);
        let v = jobs.start(ANN, prompt("x")).await.unwrap();
        jobs.cancel(ANN, &v.job_id).unwrap();
        let view = jobs
            .wait(ANN, &v.job_id, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(view.error_code.as_deref(), Some("cancelled"));
        assert!(jobs.cancel(ANN, "nope").is_err());
    }

    #[tokio::test]
    async fn jobs_belong_to_the_user_who_started_them() {
        let jobs = jobs_with(FakeBridge::hanging(), temp_files(), 1);
        let v = jobs.start(ANN, prompt("x")).await.unwrap();
        assert!(jobs.list(BOB, 10).is_empty());
        assert!(jobs.cancel(BOB, &v.job_id).is_err());
        assert!(jobs.wait(BOB, &v.job_id, Duration::ZERO).await.is_err());

        // Bob's jobs do not push Ann's finished ones out.
        jobs.cancel(ANN, &v.job_id).unwrap();
        jobs.wait(ANN, &v.job_id, Duration::from_secs(5))
            .await
            .unwrap();
        for _ in 0..3 {
            let b = jobs.start(BOB, prompt("y")).await.unwrap();
            jobs.cancel(BOB, &b.job_id).unwrap();
            jobs.wait(BOB, &b.job_id, Duration::from_secs(5))
                .await
                .unwrap();
        }
        assert_eq!(jobs.list(ANN, 10).len(), 1);
    }

    async fn download(reply: wiremock::ResponseTemplate) -> Result<InputImage, String> {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::path("/a.png"))
            .respond_with(reply)
            .mount(&server)
            .await;
        jobs_with(FakeBridge::hanging(), temp_files(), 50)
            .fetch_first_frame(&format!("{}/a.png", server.uri()))
            .await
            .map_err(|e| e.to_string())
    }

    #[tokio::test]
    async fn first_frame_download_takes_images_only() {
        use wiremock::ResponseTemplate;
        let image = download(
            ResponseTemplate::new(200).set_body_raw(b"img".to_vec(), "image/webp; charset=x"),
        )
        .await
        .unwrap();
        assert_eq!(image.mime, "image/webp");
        assert_eq!(image.bytes, b"img");

        for (reply, expected) in [
            (ResponseTemplate::new(404), "404"),
            (
                ResponseTemplate::new(200).set_body_raw(b"<html>".to_vec(), "text/html"),
                "not an image",
            ),
            (
                ResponseTemplate::new(200)
                    .set_body_raw(vec![0u8; 10 * 1024 * 1024 + 1], "image/png"),
                "larger than 10 MB",
            ),
        ] {
            let err = download(reply).await.unwrap_err();
            assert!(err.contains(expected), "{err}");
        }
    }

    #[tokio::test]
    async fn first_frame_from_disk_needs_a_known_type_and_a_sane_size() {
        let files = temp_files();
        let jobs = jobs_with(FakeBridge::hanging(), files.clone(), 50);
        std::fs::write(files.inputs_dir().join("a.bmp"), b"x").unwrap();
        let big = std::fs::File::create(files.inputs_dir().join("big.jpg")).unwrap();
        big.set_len(10 * 1024 * 1024 + 1).unwrap();
        for (file, expected) in [
            ("a.bmp", "must be a .png"),
            ("big.jpg", "larger than 10 MB"),
        ] {
            let err = jobs
                .start(
                    ANN,
                    StartVideo {
                        first_frame: Some(file.into()),
                        ..prompt("x")
                    },
                )
                .await
                .unwrap_err();
            assert!(err.to_string().contains(expected), "{err}");
        }
    }
}
