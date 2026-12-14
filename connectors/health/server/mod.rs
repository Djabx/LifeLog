//! Import of an Apple Health export (`export.zip` > `export.xml`), done on the server.
//!
//! The XML can weigh gigabytes: it is read as a stream, element by element. `xml` reads it,
//! `catalog` knows what the types are, `collect` turns samples into entries (the same rules as
//! the app used when it did this itself), `job` runs an import in the background.

pub mod catalog;
pub mod collect;
pub mod job;
pub mod routes;

/// The file import's routes, mounted by the core under `/api/v1/import/health` (see `build.rs`).
pub fn import_routes() -> axum::Router<crate::AppState> {
    use axum::routing::{get, post};
    axum::Router::new()
        .route("/", post(routes::upload))
        .route("/{id}", get(routes::status))
        .route("/{id}/run", post(routes::start))
}
pub mod xml;

pub use job::Job;
