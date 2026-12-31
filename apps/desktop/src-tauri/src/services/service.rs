use std::{
    env,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use reqwest::Client;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};

use super::AppState;

#[derive(Clone)]
pub struct ServiceClient {
    pub base_url: String,
    token: String,
    http: Client,
}

impl ServiceClient {
    pub fn new(base_url: String, token: String) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            token,
            http: Client::builder()
                .timeout(Duration::from_secs(30))
                // The session token is only valid for the configured loopback service.
                // Never let an unexpected redirect forward it to another origin.
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("HTTP client"),
        }
    }

    pub async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> CoreResult<Value> {
        self.request_with_idempotency(method, path, body, None)
            .await
    }

    async fn request_with_idempotency(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        idempotency_key: Option<&str>,
    ) -> CoreResult<Value> {
        let mut request = self
            .http
            .request(method, format!("{}/api/v1{}", self.base_url, path))
            .header("X-Session-Token", &self.token)
            .header("X-Protocol-Version", "v1")
            .header("X-Request-Id", Uuid::new_v4().to_string());
        if let Some(key) = idempotency_key {
            request = request.header("Idempotency-Key", key);
        }
        let response = match body {
            Some(value) => request.json(&value),
            None => request,
        }
        .send()
        .await
        .map_err(|error| CoreError::ServiceUnavailable(error.to_string()))?;
        let status = response.status();
        let envelope: Value = response
            .json()
            .await
            .map_err(|error| CoreError::ServiceUnavailable(error.to_string()))?;
        if envelope.get("success").and_then(Value::as_bool) == Some(false) {
            let error = envelope.get("error").cloned().unwrap_or_else(|| json!({}));
            return Err(CoreError::Remote {
                code: error
                    .get("code")
                    .and_then(Value::as_str)
                    .unwrap_or("SERVICE_UNAVAILABLE")
                    .to_string(),
                message: error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("AI 服务返回错误")
                    .to_string(),
            });
        }
        if !status.is_success() {
            return Err(CoreError::ServiceUnavailable(format!(
                "AI service returned HTTP {status}"
            )));
        }
        Ok(envelope.get("data").cloned().unwrap_or(Value::Null))
    }

    pub async fn get(&self, path: &str) -> CoreResult<Value> {
        self.request(reqwest::Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: Value) -> CoreResult<Value> {
        self.request(reqwest::Method::POST, path, Some(body)).await
    }

    pub async fn post_idempotent(
        &self,
        path: &str,
        body: Value,
        idempotency_key: &str,
    ) -> CoreResult<Value> {
        self.request_with_idempotency(
            reqwest::Method::POST,
            path,
            Some(body),
            Some(idempotency_key),
        )
        .await
    }

    pub async fn delete(&self, path: &str) -> CoreResult<Value> {
        self.request(reqwest::Method::DELETE, path, None).await
    }

    pub async fn health(&self) -> CoreResult<Value> {
        let response = self
            .http
            .get(format!("{}/api/v1/health", self.base_url))
            .send()
            .await
            .map_err(|error| CoreError::ServiceUnavailable(error.to_string()))?;
        if !response.status().is_success() {
            return Err(CoreError::ServiceUnavailable(format!(
                "HTTP {}",
                response.status()
            )));
        }
        Ok(response.json().await?)
    }

    pub async fn cancel(&self, remote_task_id: &str) -> CoreResult<Value> {
        self.post(&format!("/tasks/{remote_task_id}/cancel"), json!({}))
            .await
    }
}

fn choose_port() -> CoreResult<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| CoreError::ServiceUnavailable(error.to_string()))?;
    Ok(listener
        .local_addr()
        .map_err(|error| CoreError::ServiceUnavailable(error.to_string()))?
        .port())
}

fn repository_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .unwrap_or(Path::new("."))
        .to_path_buf()
}

fn find_python(service_dir: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = env::var("MELODYSTORY_PYTHON") {
        return Some(PathBuf::from(explicit));
    }
    let venv = if cfg!(windows) {
        service_dir.join(".venv/Scripts/python.exe")
    } else {
        service_dir.join(".venv/bin/python")
    };
    venv.is_file().then_some(venv)
}

pub fn initialize(data_root: PathBuf) -> AppState {
    let _ = std::fs::create_dir_all(&data_root);
    let token =
        env::var("MELODYSTORY_SERVICE_TOKEN").unwrap_or_else(|_| Uuid::new_v4().to_string());
    let mut process = None;
    let base_url = if let Ok(explicit) = env::var("MELODYSTORY_AI_URL") {
        explicit
    } else {
        let port = choose_port().unwrap_or(8765);
        let url = format!("http://127.0.0.1:{port}");
        let service_dir = repository_root().join("services/ai-service");
        if env::var("MELODYSTORY_AUTO_START_SERVICE").unwrap_or_else(|_| "1".into()) != "0" {
            if let Some(python) = find_python(&service_dir) {
                let mut command = Command::new(python);
                command
                    .current_dir(&service_dir)
                    .args([
                        "-m",
                        "uvicorn",
                        "app.main:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        &port.to_string(),
                        "--log-level",
                        "warning",
                    ])
                    .env("MELODYSTORY_SERVICE_TOKEN", &token)
                    .env("MELODYSTORY_STATE_DIR", data_root.join("service-state"))
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    command.creation_flags(0x08000000);
                }
                process = command.spawn().ok();
            }
        }
        url
    };
    let state = AppState {
        data_root,
        service: ServiceClient::new(base_url, token),
        service_process: Arc::new(Mutex::new(process)),
        registry_lock: Arc::new(Mutex::new(())),
        project_io_lock: Arc::new(Mutex::new(())),
    };
    if env::var("MELODYSTORY_AUTO_START_SERVICE").unwrap_or_else(|_| "1".into()) != "0" {
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if reqwest::blocking::get(format!("{}/api/v1/health", state.service.base_url))
                .map(|response| response.status().is_success())
                .unwrap_or(false)
            {
                break;
            }
            thread::sleep(Duration::from_millis(120));
        }
    }
    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;

    // Tauri's async runtime is process-global; serialize tests that initialize it.
    static ASYNC_CLIENT_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn service_client_never_follows_redirects_or_forwards_session_token() {
        let _guard = ASYNC_CLIENT_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let destination = TcpListener::bind("127.0.0.1:0").expect("destination listener");
        destination
            .set_nonblocking(true)
            .expect("nonblocking destination");
        let destination_url = format!(
            "http://127.0.0.1:{}/steal",
            destination
                .local_addr()
                .expect("destination address")
                .port()
        );
        let origin = TcpListener::bind("127.0.0.1:0").expect("origin listener");
        let origin_url = format!(
            "http://127.0.0.1:{}",
            origin.local_addr().expect("origin address").port()
        );
        let server = thread::spawn(move || {
            let (mut stream, _) = origin.accept().expect("accept request");
            let mut request = [0_u8; 4096];
            let _ = stream.read(&mut request);
            let body =
                r#"{"success":true,"request_id":"test","data":{"redirected":true},"error":null}"#;
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: {destination_url}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("redirect response");
        });
        let client = ServiceClient::new(origin_url, "session-secret".into());
        let error = tauri::async_runtime::block_on(client.get("/models"))
            .expect_err("redirect response must not be followed");
        assert!(matches!(error, CoreError::ServiceUnavailable(_)));
        server.join().expect("origin server");
        assert!(
            destination.accept().is_err(),
            "redirect target must never receive the session token"
        );
    }

    #[test]
    fn task_submission_forwards_the_local_task_id_as_idempotency_key() {
        let _guard = ASYNC_CLIENT_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let origin = TcpListener::bind("127.0.0.1:0").expect("origin listener");
        let origin_url = format!(
            "http://127.0.0.1:{}",
            origin.local_addr().expect("origin address").port()
        );
        let server = thread::spawn(move || {
            let (mut stream, _) = origin.accept().expect("accept request");
            let mut request = [0_u8; 8192];
            let size = stream.read(&mut request).expect("read request");
            let request = String::from_utf8_lossy(&request[..size]).to_string();
            let body = r#"{"success":true,"request_id":"test","data":{"task_id":"remote-1"},"error":null}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("response");
            request
        });
        let client = ServiceClient::new(origin_url, "session-secret".into());
        let result = tauri::async_runtime::block_on(client.post_idempotent(
            "/projects/p/tasks",
            json!({"input": true}),
            "local-task-42",
        ))
        .expect("idempotent request");
        assert_eq!(result["task_id"], "remote-1");
        let request = server.join().expect("origin server");
        assert!(request
            .to_ascii_lowercase()
            .contains("idempotency-key: local-task-42"));
    }
}
