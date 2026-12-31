pub mod edit_planner;
pub mod impact;
pub mod project;
pub mod service;
pub mod workflow;

pub use project::*;
pub use service::*;

use std::{
    path::PathBuf,
    process::Child,
    sync::{Arc, Mutex},
};

#[derive(Clone)]
pub struct AppState {
    pub data_root: PathBuf,
    pub service: ServiceClient,
    pub service_process: Arc<Mutex<Option<Child>>>,
    pub registry_lock: Arc<Mutex<()>>,
}
