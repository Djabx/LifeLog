//! What the file imports (Apple Health, Strava export) share: a waiting upload is a job that
//! belongs to one person, goes through `analyzed` → `running` → `done`/`failed`, and is found by
//! its id. Jobs live in memory and their files in [`dir`]: a restart loses both, and the person
//! uploads the file again (an import is idempotent, so nothing is read twice into the data).

use crate::error::{coded, AppError};
use crate::AppState;
use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// An import job, as the registry needs to see it.
pub trait ImportJob {
    /// What the status route answers.
    type Progress: Clone;
    fn user_id(&self) -> &str;
    /// The uploaded file.
    fn path(&self) -> &Path;
    fn state(&self) -> &str;
    /// Moves the job from `analyzed` to `running`.
    fn begin(&mut self);
    fn progress(&self) -> Self::Progress;
}

/// A job, shared with the task that runs it.
pub type Shared<J> = Arc<Mutex<J>>;

/// The jobs of one kind of import, by id.
pub struct Jobs<J>(Mutex<HashMap<String, Shared<J>>>);

impl<J> Default for Jobs<J> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    crate::lock(m)
}

impl<J: ImportJob> Jobs<J> {
    /// The job of this person, or not found (also for somebody else's).
    pub fn find(&self, user: &str, id: &str) -> Result<Shared<J>, AppError> {
        let job = lock(&self.0).get(id).cloned().ok_or(AppError::NotFound)?;
        if lock(&job).user_id() != user {
            return Err(AppError::NotFound);
        }
        Ok(job)
    }

    /// One waiting upload per person: the previous one (not running) and its file go.
    pub fn drop_waiting(&self, user: &str) {
        let old: Vec<(String, Shared<J>)> = lock(&self.0)
            .iter()
            .filter(|(_, j)| {
                let j = lock(j);
                j.user_id() == user && j.state() != "running"
            })
            .map(|(k, j)| (k.clone(), j.clone()))
            .collect();
        for (k, j) in old {
            lock(&self.0).remove(&k);
            let _ = std::fs::remove_file(lock(&j).path());
        }
    }

    pub fn insert(&self, id: &str, job: J) {
        lock(&self.0).insert(id.to_string(), Arc::new(Mutex::new(job)));
    }

    /// Marks the job as running, once: a second start is a conflict.
    pub fn start(&self, user: &str, id: &str) -> Result<Shared<J>, AppError> {
        let job = self.find(user, id)?;
        {
            let mut j = lock(&job);
            if j.state() != "analyzed" {
                return Err(AppError::Conflict(
                    "this import has already been started".into(),
                ));
            }
            j.begin();
        }
        Ok(job)
    }

    pub fn status(&self, user: &str, id: &str) -> Result<J::Progress, AppError> {
        Ok(lock(&*self.find(user, id)?).progress())
    }
}

/// The jobs of every file import, one [`Jobs`] per job type: a connector asks for its own with
/// [`Registry::of`], so the core state names none of them.
#[derive(Default)]
pub struct Registry(Mutex<HashMap<TypeId, Arc<dyn Any + Send + Sync>>>);

impl Registry {
    /// The jobs of type `J`, made empty the first time they are asked for.
    pub fn of<J: ImportJob + Send + 'static>(&self) -> Arc<Jobs<J>> {
        let any = lock(&self.0)
            .entry(TypeId::of::<J>())
            .or_insert_with(|| Arc::new(Jobs::<J>::default()))
            .clone();
        any.downcast::<Jobs<J>>().expect("jobs of their own type")
    }
}

/// The routes of every connector's file import, found by `build.rs`: those of `<id>` under
/// `/import/<id>`.
pub fn routes() -> axum::Router<AppState> {
    include!(concat!(env!("OUT_DIR"), "/connector_imports.rs"))
}

/// Asked before each batch that an import writes: whether the tiles it fills are still there. One merged or
/// deleted meanwhile would take the rest in the trash. The import stops, and can be run again.
pub async fn tiles_there(
    state: &AppState,
    user: &str,
    tiles: impl IntoIterator<Item = &String>,
) -> anyhow::Result<()> {
    for t in tiles {
        if !state.db.tile_exists(user, t).await? {
            return Err(coded(
                "import.tile_gone",
                "a tile was merged or deleted during the import: import the file again",
            ));
        }
    }
    Ok(())
}

/// Where uploaded exports wait: next to the attached files, emptied at startup.
pub fn dir(state: &AppState) -> PathBuf {
    state.config.attachments_dir.join(".imports")
}

/// Empties the folder of waiting exports (a restart loses the jobs, not the disk space).
pub fn cleanup(state: &AppState) {
    let _ = std::fs::remove_dir_all(dir(state));
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        user: String,
        path: PathBuf,
        state: String,
    }
    impl ImportJob for Fake {
        type Progress = String;
        fn user_id(&self) -> &str {
            &self.user
        }
        fn path(&self) -> &Path {
            &self.path
        }
        fn state(&self) -> &str {
            &self.state
        }
        fn begin(&mut self) {
            self.state = "running".into();
        }
        fn progress(&self) -> String {
            self.state.clone()
        }
    }

    fn job(user: &str, name: &str) -> (Fake, PathBuf) {
        let path =
            std::env::temp_dir().join(format!("lifelog-imports-{name}-{}", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        let f = Fake {
            user: user.into(),
            path: path.clone(),
            state: "analyzed".into(),
        };
        (f, path)
    }

    #[test]
    fn a_job_belongs_to_its_person_and_starts_once() {
        let jobs = Jobs::<Fake>::default();
        let (j, path) = job("ann", "a");
        jobs.insert("1", j);
        assert!(matches!(jobs.find("bob", "1"), Err(AppError::NotFound)));
        assert!(matches!(jobs.find("ann", "nope"), Err(AppError::NotFound)));
        assert_eq!(jobs.status("ann", "1").unwrap(), "analyzed");
        jobs.start("ann", "1").unwrap();
        assert_eq!(jobs.status("ann", "1").unwrap(), "running");
        assert!(matches!(jobs.start("ann", "1"), Err(AppError::Conflict(_))));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_new_upload_replaces_the_waiting_one_but_not_a_running_one() {
        let jobs = Jobs::<Fake>::default();
        let (waiting, p1) = job("ann", "w");
        let (running, p2) = job("ann", "r");
        let (other, p3) = job("bob", "o");
        jobs.insert("w", waiting);
        jobs.insert("r", running);
        jobs.insert("o", other);
        jobs.start("ann", "r").unwrap();
        jobs.drop_waiting("ann");
        assert!(jobs.find("ann", "w").is_err());
        assert!(!p1.exists(), "its file goes with it");
        assert!(jobs.find("ann", "r").is_ok());
        assert!(jobs.find("bob", "o").is_ok());
        for p in [p2, p3] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn the_registry_keeps_one_jobs_per_type() {
        let reg = Registry::default();
        reg.of::<Fake>().insert(
            "j",
            Fake {
                user: "u".into(),
                path: PathBuf::from("/nowhere"),
                state: "analyzed".into(),
            },
        );
        // Asked again, the same jobs come back.
        assert_eq!(reg.of::<Fake>().status("u", "j").unwrap(), "analyzed");
        assert!(reg.of::<Fake>().status("v", "j").is_err());
    }
}
