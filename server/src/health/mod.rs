//! Import of an Apple Health export (`export.zip` > `export.xml`), done on the server.
//!
//! The XML can weigh gigabytes: it is read as a stream, element by element. `xml` reads it,
//! `catalog` knows what the types are, `collect` turns samples into entries (the same rules as
//! the app used when it did this itself), `job` runs an import in the background.

pub mod catalog;
pub mod collect;
pub mod job;
pub mod routes;
pub mod xml;

pub use job::Jobs;
