use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("项目不存在")]
    ProjectNotFound,
    #[error("记录不存在")]
    NotFound,
    #[error("内容已锁定，不能自动覆盖")]
    Locked,
    #[error("任务状态冲突：{0}")]
    TaskConflict(String),
    #[error("请求无效：{0}")]
    Invalid(String),
    #[error("文件处理失败：{0}")]
    File(String),
    #[error("存储失败：{0}")]
    Storage(String),
    #[error("AI 服务不可用：{0}")]
    ServiceUnavailable(String),
    #[error("{message}")]
    Remote { code: String, message: String },
}

impl CoreError {
    pub fn code(&self) -> &str {
        match self {
            Self::ProjectNotFound => "PROJECT_NOT_FOUND",
            Self::NotFound => "FILE_NOT_FOUND",
            Self::Locked | Self::TaskConflict(_) => "TASK_CONFLICT",
            Self::Invalid(_) => "INVALID_REQUEST",
            Self::File(_) => "FILE_INVALID",
            Self::Storage(_) => "STORAGE_ERROR",
            Self::ServiceUnavailable(_) => "SERVICE_UNAVAILABLE",
            Self::Remote { code, .. } => code,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub details: serde_json::Value,
}

impl From<CoreError> for ApiError {
    fn from(value: CoreError) -> Self {
        Self {
            code: value.code().to_string(),
            message: value.to_string(),
            details: serde_json::json!({}),
        }
    }
}

impl From<rusqlite::Error> for CoreError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(value.to_string())
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(value: serde_json::Error) -> Self {
        Self::Storage(value.to_string())
    }
}

impl From<std::io::Error> for CoreError {
    fn from(value: std::io::Error) -> Self {
        Self::File(value.to_string())
    }
}

impl From<reqwest::Error> for CoreError {
    fn from(value: reqwest::Error) -> Self {
        Self::ServiceUnavailable(value.to_string())
    }
}

impl From<zip::result::ZipError> for CoreError {
    fn from(value: zip::result::ZipError) -> Self {
        Self::File(value.to_string())
    }
}

pub type CoreResult<T> = Result<T, CoreError>;

#[derive(Debug, Serialize)]
pub struct ApiResponse<T: Serialize> {
    pub success: bool,
    pub request_id: String,
    pub data: Option<T>,
    pub error: Option<ApiError>,
}

impl<T: Serialize> ApiResponse<T> {
    pub fn ok(data: T) -> Self {
        Self {
            success: true,
            request_id: uuid::Uuid::new_v4().to_string(),
            data: Some(data),
            error: None,
        }
    }
}

pub fn respond<T: Serialize>(result: CoreResult<T>, request_id: String) -> ApiResponse<T> {
    match result {
        Ok(data) => ApiResponse {
            success: true,
            request_id,
            data: Some(data),
            error: None,
        },
        Err(error) => ApiResponse {
            success: false,
            request_id,
            data: None,
            error: Some(error.into()),
        },
    }
}
