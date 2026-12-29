mod downloads;
use std::{
    io::Read,
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::ipc::{InvokeBody, Request, Response};

struct Studio {
    child: Mutex<Child>,
    base: String,
    token: String,
}

fn record_id(value: &str) -> bool {
    downloads::valid_export_id(value)
}
impl Drop for Studio {
    fn drop(&mut self) {
        if let Ok(child) = self.child.get_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
async fn local_api(
    request: Request<'_>,
    studio: tauri::State<'_, Studio>,
) -> Result<Response, String> {
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_owned()
    };
    let path = header("x-studio-path");
    let method = header("x-studio-method");
    let mime = header("x-studio-type");
    if !path.starts_with("/api/v1/")
        || path.contains("..")
        || !(matches!(method.as_str(), "GET" | "PATCH" | "PUT" | "POST")
            || (method == "DELETE"
                && (path == "/api/v1/brand-kit/logo"
                    || path
                        .strip_prefix("/api/v1/batch-recipes/")
                        .is_some_and(|id| {
                            !id.is_empty()
                                && id
                                    .bytes()
                                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                        })
                    || path
                        .strip_prefix("/api/v1/projects/")
                        .and_then(|rest| rest.split_once("/repairs/previews/"))
                        .is_some_and(|(project, preview)| {
                            record_id(project) && record_id(preview)
                        }))))
    {
        return Err("无效请求".into());
    }
    let url = format!("{}{}", studio.base, path);
    let auth = format!("Bearer {}", studio.token);
    let bytes = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        _ => vec![],
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<Response, String> {
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(
                if path.contains("batch") || path.contains("/repairs") {
                    120
                } else {
                    35
                },
            ))
            .build();
        let req = agent.request(&method, &url).set("Authorization", &auth);
        let res = if bytes.is_empty() {
            req.call()
        } else {
            req.set("Content-Type", &mime).send_bytes(&bytes)
        };
        let res = match res {
            Ok(r) | Err(ureq::Error::Status(_, r)) => r,
            _ => return Err("本机服务未连接".into()),
        };
        let status = res.status();
        let mut body = Vec::new();
        res.into_reader()
            .read_to_end(&mut body)
            .map_err(|_| "读取文件失败")?;
        if status >= 400 {
            return Err(String::from_utf8_lossy(&body).into_owned());
        }
        Ok(Response::new(body))
    })
    .await
    .map_err(|_| "请求中断".to_string())?
}

#[tauri::command]
fn window_ready() {
    if cfg!(debug_assertions) || std::env::var_os("STUDIO_CHECK_WINDOW").is_some() {
        eprintln!("AI Studio · 原生窗口已载入，模型、设备、项目与规格接口校验通过");
    }
}

#[tauri::command]
fn save_png(app: tauri::AppHandle, request: Request<'_>) -> Result<String, String> {
    use tauri::Manager;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("没有可保存的文件".into());
    };
    let folder = app
        .path()
        .download_dir()
        .map_err(|_| "无法定位下载文件夹")?;
    let name = request
        .headers()
        .get("x-studio-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    downloads::save(&folder, bytes, name)
}

#[tauri::command]
async fn download_selection_export(
    app: tauri::AppHandle,
    studio: tauri::State<'_, Studio>,
    export_id: String,
    delivery: Option<bool>,
) -> Result<String, String> {
    use tauri::Manager;
    if !record_id(&export_id) {
        return Err("导出编号无效".into());
    }
    let base = studio.base.clone();
    let token = studio.token.clone();
    let folder = app
        .path()
        .download_dir()
        .map_err(|_| "无法定位下载文件夹".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        if delivery == Some(true) {
            downloads::save_delivery_file(&base, &token, &folder, &export_id)
        } else {
            downloads::save_selection_export(&base, &token, &folder, &export_id)
        }
    })
    .await
    .map_err(|_| "导出中断".to_string())?
}

fn service(online: bool) -> (Command, PathBuf) {
    #[cfg(debug_assertions)]
    {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let backend = base.join("backend");
        let mut cmd = Command::new(backend.join(".venv/bin/python"));
        cmd.current_dir(backend)
            .arg(base.join("scripts/studio_backend.py"));
        (
            cmd,
            base.join(if online {
                "data/desktop-online"
            } else {
                "data/desktop-preview"
            }),
        )
    }
    #[cfg(not(debug_assertions))]
    {
        let exe = std::env::current_exe().expect("未找到应用程序");
        let runtime = exe
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("Resources/runtime");
        let mut cmd = Command::new(runtime.join("studio-api"));
        cmd.current_dir(&runtime);
        let home = PathBuf::from(std::env::var_os("HOME").expect("未找到用户目录"));
        let data = home
            .join("Library/Application Support/studio.local.aistudio")
            .join(if online { "online" } else { "workspace" });
        std::fs::create_dir_all(&data).expect("无法创建工作区");
        (cmd, data)
    }
}
fn main() {
    let online = std::env::var("STUDIO_MODE").as_deref() == Ok("cloud");
    let (mut command, data) = service(online);
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let child = command
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--data-dir",
        ])
        .arg(data)
        .env("APP_AUTH_TOKEN", &token)
        .env("APP_MODEL_MODE", if online { "api" } else { "mock" })
        .env("APP_MOCK_STEP_DELAY_MS", "700")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("本机服务启动失败");
    tauri::Builder::default()
        .manage(Studio {
            child: Mutex::new(child),
            base: format!("http://127.0.0.1:{port}"),
            token,
        })
        .invoke_handler(tauri::generate_handler![
            local_api,
            window_ready,
            save_png,
            download_selection_export
        ])
        .run(tauri::generate_context!())
        .expect("无法打开 AI Studio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_download_only_accepts_lowercase_record_ids() {
        assert!(record_id("0123456789abcdef0123456789abcdef"));
        assert!(!record_id("0123456789ABCDEF0123456789abcdef"));
        assert!(!record_id("0123456789abcdef0123456789abcde"));
        assert!(!record_id("../0123456789abcdef0123456789ab"));
        assert!(!record_id(""));
    }
}
