use std::fs::{self, OpenOptions};
use std::io::{Error, ErrorKind, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn app_save_download(
    app: AppHandle,
    filename: String,
    contents: String,
) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .download_dir()
        .map_err(|_| "Could not find your Downloads folder.")?;
    tauri::async_runtime::spawn_blocking(move || save_download(&directory, &filename, &contents))
        .await
        .map_err(|_| "Could not save the download.")?
}

fn save_download(directory: &Path, filename: &str, contents: &str) -> Result<PathBuf, String> {
    let (stem, extension) = filename
        .rsplit_once('.')
        .filter(|(stem, extension)| {
            stem.starts_with("clockalong-")
                && stem.chars().all(|c| c.is_alphanumeric() || c == '-')
                && matches!(*extension, "json" | "txt")
        })
        .ok_or("Invalid download filename.")?;

    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    for index in 0..1000 {
        let path = if index == 0 {
            directory.join(filename)
        } else {
            directory.join(format!("{stem} ({index}).{extension}"))
        };
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(download_error(error)),
        };
        if let Err(error) = file
            .write_all(contents.as_bytes())
            .and_then(|_| file.sync_all())
        {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(download_error(error));
        }
        return Ok(path);
    }
    Err("Too many copies of this file in Downloads.".into())
}

fn download_error(error: Error) -> String {
    match error.kind() {
        ErrorKind::PermissionDenied => {
            "Clockalong needs access to Downloads. Check Files & Folders in System Settings.".into()
        }
        _ => format!("Could not save the file to Downloads. {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Downloads {
        path: PathBuf,
    }

    impl Downloads {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("clockalong-export-{}", rand::random::<u64>()));
            fs::create_dir(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for Downloads {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn repeated_exports_preserve_the_first_file_and_return_the_saved_copy() {
        let downloads = Downloads::new();
        let filename = "clockalong-trigger-review.json";
        let first = save_download(&downloads.path, filename, "original").unwrap();
        let copy = save_download(&downloads.path, filename, "updated ✓").unwrap();

        assert_eq!(first, downloads.path.join(filename));
        assert_eq!(
            copy,
            downloads.path.join("clockalong-trigger-review (1).json")
        );
        assert_eq!(fs::read_to_string(first).unwrap(), "original");
        assert_eq!(fs::read_to_string(copy).unwrap(), "updated ✓");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn denied_downloads_access_reports_where_to_fix_it_and_leaves_no_backup() {
        use std::os::unix::fs::PermissionsExt;

        let downloads = Downloads::new();
        fs::set_permissions(&downloads.path, fs::Permissions::from_mode(0o500)).unwrap();
        let result = save_download(&downloads.path, "clockalong-settings.json", "{}");

        assert!(result.unwrap_err().contains("Files & Folders"));
        assert!(fs::read_dir(&downloads.path).unwrap().next().is_none());
    }

    #[test]
    fn exports_reject_paths_and_unexpected_file_types() {
        let downloads = Downloads::new();
        fs::create_dir(downloads.path.join("clockalong-folder")).unwrap();
        for name in [
            "clockalong-folder/other.json",
            "clockalong-logs.sh",
            "clockalong-logs.command.txt",
            "settings.json",
        ] {
            assert!(save_download(&downloads.path, name, "").is_err(), "{name}");
            assert!(!downloads.path.join(name).exists(), "{name}");
        }
    }
}
