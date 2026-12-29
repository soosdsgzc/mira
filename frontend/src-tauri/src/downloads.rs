use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{ErrorKind, Read, Write},
    path::Path,
    time::Duration,
};

pub const MAX_SELECTION_EXPORT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const STREAM_BUF: usize = 64 * 1024;
const MAX_META_BYTES: u64 = 2 * 1024 * 1024;

// Accept only the listing export or the two-column UTF-8 price worksheet,
// no embedded newlines, and no spreadsheet formula as the leading value.
fn worksheet_csv(b: &[u8]) -> bool {
    const HEADER: &str = "\u{feff}SKU,商品标题,卖点一,卖点二,卖点三,商品描述,搜索关键词\r\n";
    const PRICE: &str = "\u{feff}SKU,价格\r\n";
    let (start, cols, rows) = if b.len() <= 1_048_576 && b.starts_with(HEADER.as_bytes()) {
        (HEADER.len(), 7, 100)
    } else if b.len() <= 192_000 && b.starts_with(PRICE.as_bytes()) {
        (PRICE.len(), 2, 360)
    } else {
        return false;
    };
    let Ok(data) = std::str::from_utf8(&b[start..]) else {
        return false;
    };
    if data.is_empty() || !data.ends_with("\r\n") || data.lines().count() > rows {
        return false;
    }
    data.lines().all(|line| {
        let mut rest = line;
        for col in 0..cols {
            let Some(cell) = rest.strip_prefix('"') else {
                return false;
            };
            if cell
                .trim_start()
                .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
            {
                return false;
            }
            rest = cell;
            loop {
                let Some((part, tail)) = rest.split_once('"') else {
                    return false;
                };
                if part.chars().any(char::is_control) {
                    return false;
                }
                if let Some(next) = tail.strip_prefix('"') {
                    rest = next;
                } else if col + 1 == cols {
                    return tail.is_empty();
                } else if let Some(next) = tail.strip_prefix(',') {
                    rest = next;
                    break;
                } else {
                    return false;
                }
            }
        }
        false
    })
}

fn extension(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"PK\x03\x04") && b.len() <= 256 * 1024 * 1024 {
        Some("zip")
    } else if worksheet_csv(b) {
        Some("csv")
    } else if b.len() > 100 * 1024 * 1024 {
        None
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if b.starts_with(b"\xff\xd8\xff") {
        Some("jpg")
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

// Only the file stem is user-facing. Its extension comes from the payload.
// Never interpret a suggested name as a relative path or replace an existing file.
fn safe_stem(encoded: &str) -> Option<String> {
    let value = percent_encoding::percent_decode_str(encoded)
        .decode_utf8()
        .ok()?;
    let name = value.trim();
    if name.starts_with('.')
        || name.contains("..")
        || name.chars().any(|c| {
            c.is_control()
                || matches!(c, '/' | '\\' | ':' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s).trim();
    (!stem.is_empty() && stem.len() <= 210).then(|| stem.to_owned())
}

pub fn save(folder: &Path, bytes: &[u8], suggested: &str) -> Result<String, String> {
    let ext = extension(bytes).ok_or("文件无效或超过下载限制")?;
    let stem = safe_stem(suggested).unwrap_or_else(|| {
        format!(
            "AI-Studio-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..10]
        )
    });
    for n in 1..=999 {
        let name = if n == 1 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let target = folder.join(&name);
        let mut file = match File::create_new(&target) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("请允许访问下载文件夹并检查剩余空间".into()),
        };
        if file.write_all(bytes).and_then(|_| file.sync_all()).is_err() {
            let _ = std::fs::remove_file(target);
            return Err("写入下载文件夹失败".into());
        }
        return Ok(name);
    }
    Err("重名文件过多，请修改前缀".into())
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn valid_export_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

fn safe_zip_name(name: &str) -> Option<String> {
    if !name.ends_with(".zip") {
        return None;
    }
    let stem = &name[..name.len() - 4];
    if stem.is_empty()
        || stem.starts_with('.')
        || stem.contains("..")
        || stem.len() > 210
        || stem.chars().any(|c| {
            c.is_control()
                || matches!(c, '/' | '\\' | ':' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    Some(name.to_owned())
}

#[derive(Debug)]
struct ExportMeta {
    size: u64,
    sha256: String,
    name: String,
}

#[derive(Clone, Copy)]
enum Archive {
    Selection,
    Delivery,
}

impl Archive {
    fn path(self, id: &str) -> String {
        let resource = match self {
            Self::Selection => "selection-exports",
            Self::Delivery => "delivery-files",
        };
        format!("/api/v1/studio-batch/{resource}/{id}")
    }
}

#[cfg(test)]
fn parse_export_meta(export_id: &str, body: &[u8]) -> Result<ExportMeta, String> {
    parse_meta(Archive::Selection, export_id, body)
}

fn parse_meta(kind: Archive, export_id: &str, body: &[u8]) -> Result<ExportMeta, String> {
    let value: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| "导出记录格式无效".to_string())?;
    let obj = value
        .as_object()
        .ok_or_else(|| "导出记录格式无效".to_string())?;
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "导出记录编号缺失".to_string())?;
    if id != export_id {
        return Err("导出记录编号不匹配".into());
    }
    if obj.get("status").and_then(|v| v.as_str()) != Some("succeeded") {
        return Err("导出尚未成功，未完成的包不可下载".into());
    }
    let expected_url = format!("{}/file", kind.path(export_id));
    if obj.get("file_url").and_then(|v| v.as_str()) != Some(expected_url.as_str()) {
        return Err("导出文件地址无效".into());
    }
    let size = obj
        .get("size")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "导出包大小缺失".to_string())?;
    let limit = match kind {
        Archive::Selection => MAX_SELECTION_EXPORT_BYTES,
        Archive::Delivery => 512 * 1024 * 1024,
    };
    if size == 0 || size > limit {
        return Err("导出包大小超出安全限制".into());
    }
    let sha256 = obj
        .get("sha256")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "导出包摘要缺失".to_string())?;
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err("导出包摘要格式无效".into());
    }
    let raw_name = obj
        .get("download_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "导出文件名缺失".to_string())?;
    let name = safe_zip_name(raw_name).ok_or_else(|| "导出文件名不安全".to_string())?;
    Ok(ExportMeta {
        size,
        sha256: sha256.to_owned(),
        name,
    })
}

fn stream_export_to_folder<R: Read>(
    folder: &Path,
    meta: &ExportMeta,
    mut reader: R,
    content_length: Option<u64>,
) -> Result<String, String> {
    if !folder.is_dir() {
        return Err("无法定位下载文件夹".into());
    }
    if meta.size == 0 || meta.size > MAX_SELECTION_EXPORT_BYTES {
        return Err("导出包大小超出安全限制".into());
    }
    if let Some(len) = content_length {
        if len != meta.size {
            return Err("导出包长度与记录不一致".into());
        }
    }
    let temp = folder.join(format!(
        ".AI-Studio-export-{}.part",
        uuid::Uuid::new_v4().simple()
    ));
    let result = (|| -> Result<String, String> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| "无法创建临时下载文件".to_string())?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; STREAM_BUF];
        let mut total = 0u64;
        let mut head = [0u8; 4];
        let mut head_len = 0usize;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|_| "读取导出包失败".to_string())?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > meta.size || total > MAX_SELECTION_EXPORT_BYTES {
                return Err("导出包大小与记录不一致".into());
            }
            if head_len < 4 {
                let take = (4 - head_len).min(n);
                head[head_len..head_len + take].copy_from_slice(&buf[..take]);
                head_len += take;
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n])
                .map_err(|_| "写入下载文件夹失败".to_string())?;
        }
        if total != meta.size {
            return Err("导出包长度与记录不一致".into());
        }
        if head_len < 4
            || !(head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06"))
        {
            return Err("导出包格式无效，不是完整 ZIP".into());
        }
        let digest = hex_digest(&hasher.finalize());
        if digest != meta.sha256 {
            return Err("导出包摘要校验失败，文件可能损坏".into());
        }
        file.sync_all()
            .map_err(|_| "写入下载文件夹失败".to_string())?;
        drop(file);
        let stem = &meta.name[..meta.name.len() - 4];
        for n in 1..=999u32 {
            let name = if n == 1 {
                meta.name.clone()
            } else {
                format!("{stem}-{n}.zip")
            };
            let target = folder.join(&name);
            match std::fs::hard_link(&temp, &target) {
                Ok(()) => {
                    let _ = std::fs::remove_file(&temp);
                    return Ok(name);
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(_) => return Err("写入下载文件夹失败".into()),
            }
        }
        Err("重名文件过多，请修改前缀".into())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

/// Stream one succeeded selection export record from the fixed local bridge to the download
/// folder. Only a validated 32-hex record id is accepted; never a path, URL or raw payload.
pub fn save_selection_export(
    base: &str,
    token: &str,
    folder: &Path,
    export_id: &str,
) -> Result<String, String> {
    save_archive(Archive::Selection, base, token, folder, export_id)
}

pub fn save_delivery_file(
    base: &str,
    token: &str,
    folder: &Path,
    file_id: &str,
) -> Result<String, String> {
    save_archive(Archive::Delivery, base, token, folder, file_id)
}

fn save_archive(
    kind: Archive,
    base: &str,
    token: &str,
    folder: &Path,
    export_id: &str,
) -> Result<String, String> {
    if !valid_export_id(export_id) {
        return Err("导出编号无效".into());
    }
    let port = base.strip_prefix("http://127.0.0.1:")
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse::<u16>().ok());
    if port.unwrap_or(0) == 0 {
        return Err("本机服务地址无效".into());
    }
    let auth = format!("Bearer {token}");
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(120))
        .build();
    let meta_url = format!("{base}{}", kind.path(export_id));
    let meta_res = match agent
        .request("GET", &meta_url)
        .set("Authorization", &auth)
        .set("Connection", "close")
        .call()
    {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(_) => return Err("本机服务未连接".into()),
    };
    if meta_res.status() != 200 {
        return Err(format!("读取导出记录失败（HTTP {}）", meta_res.status()));
    }
    let mut body = Vec::new();
    meta_res
        .into_reader()
        .take(MAX_META_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|_| "读取导出记录失败".to_string())?;
    if body.len() as u64 > MAX_META_BYTES {
        return Err("导出记录过大".into());
    }
    let meta = parse_meta(kind, export_id, &body)?;
    let file_url = format!("{meta_url}/file");
    let file_res = match agent
        .request("GET", &file_url)
        .set("Authorization", &auth)
        .set("Connection", "close")
        .call()
    {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(_) => return Err("本机服务未连接".into()),
    };
    if file_res.status() != 200 {
        return Err(format!("读取导出包失败（HTTP {}）", file_res.status()));
    }
    let content_type = file_res
        .header("content-type")
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.split(';').next().unwrap_or("").trim() != "application/zip" {
        return Err("导出包内容类型无效".into());
    }
    let content_length = file_res
        .header("content-length")
        .and_then(|v| v.trim().parse::<u64>().ok());
    if let Some(len) = content_length {
        if len != meta.size {
            return Err("导出包长度与记录不一致".into());
        }
    }
    stream_export_to_folder(folder, &meta, file_res.into_reader(), content_length)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permit_only_valid_listing_csv() {
        let header = "\u{feff}SKU,商品标题,卖点一,卖点二,卖点三,商品描述,搜索关键词\r\n";
        let data =
            format!("{header}\"P1\",\"杯子\",\"圆形\",\"\",\"\",\"蓝色\"\"杯\",\"杯,蓝\"\r\n");
        assert_eq!(extension(data.as_bytes()), Some("csv"));
        assert_eq!(extension(data.replace("杯子", "=1+1").as_bytes()), None);
        assert_eq!(extension(data.replace("杯子", "杯\n子").as_bytes()), None);
        assert_eq!(extension(header.as_bytes()), None);
        assert_eq!(extension(b"SKU,test"), None);
    }
    #[test]
    fn accept_price_template_without_formulas_or_extra_columns() {
        let header = "\u{feff}SKU,价格\r\n";
        let data = format!("{header}\"EX-01\",\"199\"\r\n\"EX-02\",\"0\"\r\n");
        assert_eq!(extension(data.as_bytes()), Some("csv"));
        assert_eq!(extension(data.replace("199", " =CMD()").as_bytes()), None);
        assert_eq!(extension(data.replace("199", "1\",\"2").as_bytes()), None);
        assert_eq!(extension(data.replace("EX-02", "＠X").as_bytes()), None);
        let long = format!("{header}{}", "\"A\",\"1\"\r\n".repeat(361));
        assert_eq!(extension(long.as_bytes()), None);
    }
    #[test]
    fn restrict_types() {
        assert_eq!(extension(b"\x89PNG\r\n\x1a\n"), Some("png"));
        assert_eq!(extension(b"\xff\xd8\xff\xee"), Some("jpg"));
        assert_eq!(extension(b"RIFF0000WEBP"), Some("webp"));
        assert_eq!(extension(b"RIFF0000WAVE"), None);
        assert_eq!(extension(b"PK\x03\x04"), Some("zip"));
        assert_eq!(extension(b"<svg/>"), None);
    }
    #[test]
    fn refuse_path_like_stems() {
        for s in [
            "..%2Ffile.jpg",
            ".hidden",
            "%5Cbad.jpg",
            "a%00.jpg",
            "user:file",
            "a%E2%80%AE.png",
        ] {
            assert_eq!(safe_stem(s), None);
        }
        assert_eq!(
            safe_stem("%E6%98%A0%E9%80%A0-001.png").as_deref(),
            Some("映造-001")
        );
    }
    #[test]
    fn names_are_unique_and_use_content_extension() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let a = save(&dir, b"\xff\xd8\xff1", "item.png").unwrap();
        let b = save(&dir, b"\xff\xd8\xff2", "item.png").unwrap();
        assert_eq!(a, "item.jpg");
        assert_eq!(b, "item-2.jpg");
        assert_eq!(std::fs::read(dir.join(a)).unwrap(), b"\xff\xd8\xff1");
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn digest_hex(data: &[u8]) -> String {
        let mut h = Sha256::new();
        h.update(data);
        hex_digest(&h.finalize())
    }

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    fn meta_for(name: &str, data: &[u8]) -> ExportMeta {
        ExportMeta {
            size: data.len() as u64,
            sha256: digest_hex(data),
            name: safe_zip_name(name).unwrap(),
        }
    }

    fn meta_json(id: &str, size: u64, sha: &str, name: &str, status: &str) -> Vec<u8> {
        format!(
            "{{\"id\":\"{id}\",\"status\":\"{status}\",\"size\":{size},\"sha256\":\"{sha}\",\"download_name\":\"{name}\",\"file_url\":\"/api/v1/studio-batch/selection-exports/{id}/file\"}}"
        )
        .into_bytes()
    }

    #[test]
    fn delivery_file_id_binds_only_to_the_local_delivery_record() {
        let uid = "0123456789abcdef0123456789abcdef";
        let bytes = b"PK\x03\x04test";
        let raw = meta_json(uid, bytes.len() as u64, &digest_hex(bytes), "交付测试.zip", "succeeded");
        let changed = String::from_utf8(raw.clone()).unwrap().replace("selection-exports", "delivery-files");
        assert!(parse_meta(Archive::Delivery, uid, &raw).is_err());
        assert!(parse_meta(Archive::Selection, uid, changed.as_bytes()).is_err());
        assert_eq!(parse_meta(Archive::Delivery, uid, changed.as_bytes()).unwrap().size, bytes.len() as u64);
        assert!(parse_meta(Archive::Delivery, uid, changed.replace("delivery-files", "delivery-files/x").as_bytes()).is_err());
    }

    #[test]
    fn delivery_bridge_rejects_external_hosts_and_untrusted_paths() {
        let dir = temp_dir();
        let uid = "0123456789abcdef0123456789abcdef";
        for base in ["http://example.com", "http://127.0.0.1:80@external.invalid",
                     "http://127.0.0.1:80/path", "http://127.0.0.1:0", "http://127.0.0.1:65536"] {
            assert_eq!(save_delivery_file(base, "t", &dir, uid).unwrap_err(), "本机服务地址无效");
        }
        assert!(save_delivery_file("http://127.0.0.1:1", "t", &dir, "../x").is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn delivery_stream_uses_the_authenticated_local_metadata_and_file_routes() {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;
        let dir = temp_dir();
        let uid = "0123456789abcdef0123456789abcdef";
        let data = b"PK\x03\x04delivery-file-payload";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let meta = String::from_utf8(meta_json(uid, data.len() as u64, &digest_hex(data),
                                                  "映造-001_EX-01.zip", "succeeded")).unwrap()
                .replace("selection-exports", "delivery-files");
            for (suffix, mime, bytes) in [
                ("", "application/json", meta.as_bytes()),
                ("/file", "application/zip", data.as_slice()),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
                let path = format!("GET /api/v1/studio-batch/delivery-files/{uid}{suffix} HTTP/1.1");
                assert_eq!(request.next().unwrap(), path);
                assert!(request.take_while(|s| !s.is_empty())
                    .any(|line| line.eq_ignore_ascii_case("Authorization: Bearer test")));
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
                stream.write_all(bytes).unwrap();
            }
        });
        let name = save_delivery_file(&base, "test", &dir, uid).unwrap();
        server.join().unwrap();
        assert_eq!(name, "映造-001_EX-01.zip");
        assert_eq!(std::fs::read(dir.join(&name)).unwrap(), data);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn metadata_size_limit_is_specific_to_delivery_packages() {
        let id = "0123456789abcdef0123456789abcdef";
        let raw = meta_json(id, 512 * 1024 * 1024 + 1, &digest_hex(b"zip"), "ok.zip", "succeeded");
        let changed = String::from_utf8(raw.clone()).unwrap().replace("selection-exports", "delivery-files");
        assert!(parse_meta(Archive::Selection, id, &raw).is_ok());
        assert!(parse_meta(Archive::Delivery, id, changed.as_bytes()).is_err());
    }

    struct FailingReader {
        sent: usize,
        fail_after: usize,
        data: Vec<u8>,
    }
    impl Read for FailingReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.sent >= self.fail_after {
                return Err(std::io::Error::new(ErrorKind::Other, "boom"));
            }
            let take = (self.fail_after - self.sent).min(buf.len()).min(self.data.len() - self.sent);
            if take == 0 {
                return Ok(0);
            }
            buf[..take].copy_from_slice(&self.data[self.sent..self.sent + take]);
            self.sent += take;
            Ok(take)
        }
    }

    #[test]
    fn selection_export_ids_are_strict() {
        assert!(valid_export_id("0123456789abcdef0123456789abcdef"));
        for bad in [
            "0123456789ABCDEF0123456789abcdef",
            "0123456789abcdef",
            "g123456789abcdef0123456789abcdef",
            "../0123456789abcdef0123456789abcd",
            "0123456789abcdef0123456789abcdef/",
            "",
            "0123456789abcdef0123456789abcde ",
        ] {
            assert!(!valid_export_id(bad), "unexpected valid id {bad:?}");
        }
    }

    #[test]
    fn selection_export_metadata_validates_status_id_name_digest_and_size() {
        let id = "0123456789abcdef0123456789abcdef";
        let data = b"PK\x03\x04good";
        let digest = digest_hex(data);
        let good = meta_json(id, data.len() as u64, &digest, "选稿-示例.zip", "succeeded");
        let meta = parse_export_meta(id, &good).unwrap();
        assert_eq!(meta.size, data.len() as u64);
        assert_eq!(meta.name, "选稿-示例.zip");
        // status must be succeeded
        let failed = meta_json(id, data.len() as u64, &digest, "a.zip", "failed");
        assert!(parse_export_meta(id, &failed).unwrap_err().contains("尚未成功"));
        // id mismatch
        let other = "ffffffffffffffffffffffffffffffff";
        let wrong_id = meta_json(other, data.len() as u64, &digest, "a.zip", "succeeded");
        assert!(parse_export_meta(id, &wrong_id).unwrap_err().contains("不匹配"));
        // filename safety / extension
        for bad_name in ["../a.zip", "dir/a.zip", "a\\b.zip", "a.zip.zip/", ".zip", "a.txt", "a\u{0007}.zip"] {
            let body = meta_json(id, data.len() as u64, &digest, bad_name, "succeeded");
            assert!(parse_export_meta(id, &body).is_err(), "bad name accepted: {bad_name:?}");
        }
        // digest format
        let bad_sha = "A".repeat(64);
        assert!(parse_export_meta(id, &meta_json(id, data.len() as u64, &bad_sha, "a.zip", "succeeded")).is_err());
        // size bounds
        assert!(parse_export_meta(id, &meta_json(id, 0, &digest, "a.zip", "succeeded")).is_err());
        assert!(parse_export_meta(id, &meta_json(id, MAX_SELECTION_EXPORT_BYTES + 1, &digest, "a.zip", "succeeded")).is_err());
        // file_url must be the fixed record file URL
        let wrong_url = String::from_utf8(good.clone()).unwrap().replace("/file", "/other");
        assert!(parse_export_meta(id, wrong_url.as_bytes()).is_err());
        assert!(parse_export_meta(id, b"not json").is_err());
    }

    #[test]
    fn stream_export_errors_clean_temp_and_verify_format_size_digest() {
        let dir = temp_dir();
        let data = b"PK\x03\x04hello-selection-export";
        let meta = meta_for("选稿-测试.zip", data);
        // bad magic
        let bad_data = b"NOTZIP-payload";
        let mut bad_meta = meta_for("选稿-测试.zip", bad_data);
        assert!(stream_export_to_folder(&dir, &bad_meta, &bad_data[..], Some(bad_data.len() as u64)).unwrap_err().contains("格式"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        // too small / too large
        assert!(stream_export_to_folder(&dir, &meta, &data[..data.len() - 2], None).unwrap_err().contains("长度"));
        let mut too_big = data.to_vec();
        too_big.extend_from_slice(b"extra");
        assert!(stream_export_to_folder(&dir, &meta, &too_big[..], None).unwrap_err().contains("大小"));
        // content-length mismatch
        assert!(stream_export_to_folder(&dir, &meta, &data[..], Some(meta.size + 1)).unwrap_err().contains("长度"));
        // digest mismatch
        let mut wrong_digest = meta_for("选稿-测试.zip", data);
        wrong_digest.sha256 = "0".repeat(64);
        assert!(stream_export_to_folder(&dir, &wrong_digest, &data[..], Some(meta.size)).unwrap_err().contains("摘要"));
        // reader io error mid-stream
        let failing = FailingReader { sent: 0, fail_after: 5, data: data.to_vec() };
        assert!(stream_export_to_folder(&dir, &meta, failing, None).unwrap_err().contains("读取"));
        // oversized metadata guard
        bad_meta.size = MAX_SELECTION_EXPORT_BYTES + 1;
        bad_meta.sha256 = meta.sha256.clone();
        assert!(stream_export_to_folder(&dir, &bad_meta, &data[..], None).unwrap_err().contains("大小"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        // valid streamed package
        let saved = stream_export_to_folder(&dir, &meta, &data[..], Some(meta.size)).unwrap();
        assert_eq!(saved, "选稿-测试.zip");
        assert_eq!(std::fs::read(dir.join(&saved)).unwrap(), data);
        assert!(!std::fs::read_dir(&dir).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".part")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stream_export_never_overwrites_duplicate_file_names() {
        let dir = temp_dir();
        let data = b"PK\x03\x04duplicate-safe";
        let meta = meta_for("选稿-同名.zip", data);
        std::fs::write(dir.join("选稿-同名.zip"), b"keep-me").unwrap();
        let second = stream_export_to_folder(&dir, &meta, &data[..], Some(meta.size)).unwrap();
        let third = stream_export_to_folder(&dir, &meta, &data[..], Some(meta.size)).unwrap();
        assert_eq!(second, "选稿-同名-2.zip");
        assert_eq!(third, "选稿-同名-3.zip");
        assert_eq!(std::fs::read(dir.join("选稿-同名.zip")).unwrap(), b"keep-me");
        assert_eq!(std::fs::read(dir.join(&second)).unwrap(), data);
        assert_eq!(std::fs::read(dir.join(&third)).unwrap(), data);
        assert!(!std::fs::read_dir(&dir).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".part")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn save_export_command_rejects_bad_ids_and_non_local_hosts() {
        let dir = temp_dir();
        assert!(save_selection_export("http://127.0.0.1:1234", "t", &dir, "../x").unwrap_err().contains("编号"));
        assert!(save_selection_export("http://127.0.0.1:1234", "t", &dir, "0123456789ABCDEF0123456789abcdef").unwrap_err().contains("编号"));
        let id = "0123456789abcdef0123456789abcdef";
        assert!(save_selection_export("http://example.com", "t", &dir, id).unwrap_err().contains("本机服务"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

}
