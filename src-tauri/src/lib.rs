use std::fs;
use std::path::PathBuf;
use std::process::Command;

#[tauri::command]
fn save_file_to_disk(base64_data: String, target_dir: String, filename: String) -> Result<String, String> {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;
    
    let bytes = engine.decode(base64_data).map_err(|e| format!("Base64 decode failed: {}", e))?;
    
    let dir_path = PathBuf::from(&target_dir);
    if !dir_path.exists() {
        fs::create_dir_all(&dir_path).map_err(|e| format!("Failed to create directory {}: {}", target_dir, e))?;
    }
    
    let full_path = dir_path.join(&filename);
    fs::write(&full_path, bytes).map_err(|e| format!("Failed to write file {}: {}", full_path.display(), e))?;
    
    Ok(full_path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_in_explorer(folder_path: String) -> Result<(), String> {
    let path = PathBuf::from(&folder_path);
    if !path.exists() {
        let _ = fs::create_dir_all(&path);
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| format!("Explorer failed to open: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new("xdg-open")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| format!("File manager failed to open: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
fn rename_file_on_disk(old_path: String, new_base_name: String) -> Result<String, String> {
    let old_p = std::path::Path::new(&old_path);
    if !old_p.exists() {
        return Err(format!("Original file not found: {}", old_path));
    }
    let parent = old_p.parent().ok_or("Invalid file path")?;
    let ext = old_p.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
    let sanitized: String = new_base_name
        .trim()
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    if sanitized.is_empty() {
        return Err("New filename cannot be empty".into());
    }
    let new_p = parent.join(format!("{}.{}", sanitized, ext));
    if new_p != old_p {
        std::fs::rename(old_p, &new_p).map_err(|e| format!("Failed to rename file: {}", e))?;
    }
    Ok(new_p.to_string_lossy().to_string())
}

#[tauri::command]
fn draft_outlook_email(subject: String, body: String, attachment_paths: Vec<String>) -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let safe_subject = subject.replace('"', "`\"");
        let safe_body = body.replace('"', "`\"").replace('\n', "`r`n");

        let mut attach_cmds = String::new();
        let mut skipped_files: Vec<String> = Vec::new();

        for path in attachment_paths {
            let p = std::path::Path::new(&path);
            if p.exists() {
                if let Ok(meta) = std::fs::metadata(p) {
                    // Attach files under 22 MB (Outlook safe limit)
                    if meta.len() < 22 * 1024 * 1024 {
                        let safe_path = path.replace('"', "`\"");
                        attach_cmds.push_str(&format!("$mail.Attachments.Add(\"{}\") | Out-Null; ", safe_path));
                    } else {
                        let mb = meta.len() as f64 / (1024.0 * 1024.0);
                        let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or(&path);
                        skipped_files.push(format!("{} ({:.1} MB)", fname, mb));
                    }
                }
            }
        }

        let ps_script = format!(
            "$ol = New-Object -ComObject Outlook.Application;              $mail = $ol.CreateItem(0);              $mail.Subject = \"{}\";              $mail.Body = \"{}\";              {}              $mail.Display();",
            safe_subject, safe_body, attach_cmds
        );

        Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to launch Outlook draft: {}", e))?;

        return Ok(skipped_files);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (subject, body, attachment_paths);
        Err("Outlook COM automation is Windows-only.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![save_file_to_disk, open_in_explorer, draft_outlook_email, rename_file_on_disk])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
