//! Where WebView2 keeps the library (IndexedDB) and every setting (Local
//! Storage): `<user data dir>\EBWebView`. Windows only — WKWebView on macOS
//! has no movable data folder, so there the webview keeps its default.
//!
//! The folder has to be fixed before the window exists, and WebView2 holds it
//! open for as long as the app runs, so a move is two steps: the running app
//! writes `webview-dir-pending.txt` and restarts, and the next launch moves
//! the folder before it builds the window.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// Settled once per launch by `prepare`, before anything reads it.
static EFFECTIVE: OnceLock<PathBuf> = OnceLock::new();
/// Something the user must hear about from this launch's move / fallback.
static NOTICE: Mutex<Option<String>> = Mutex::new(None);
/// The folder the user last picked in the native dialog. The schedule command
/// takes no path, so a script can only move the data to a folder the user
/// chose themselves.
static PICKED: Mutex<Option<PathBuf>> = Mutex::new(None);

fn config_path() -> PathBuf {
  super::app_local_dir().join("webview-dir.txt")
}

fn pending_path() -> PathBuf {
  super::app_local_dir().join("webview-dir-pending.txt")
}

fn custom_dir() -> Option<PathBuf> {
  let s = std::fs::read_to_string(config_path()).ok()?;
  let s = s.trim();
  (!s.is_empty()).then(|| PathBuf::from(s))
}

/// The folder handed to WebView2, which puts `EBWebView` inside it.
pub(crate) fn user_data_dir() -> PathBuf {
  EFFECTIVE
    .get()
    .cloned()
    .unwrap_or_else(|| custom_dir().unwrap_or_else(super::app_local_dir))
}

pub(crate) fn is_default() -> bool {
  custom_dir().is_none()
}

/// Asked for by the page once it has loaded. A native box shown from
/// `setup()` never appeared — too early in startup — while the same box
/// raised from the page shows fine.
#[tauri::command]
pub(crate) fn take_webview_notice() -> Option<String> {
  NOTICE.lock().unwrap().take()
}

fn notice(msg: String) {
  *NOTICE.lock().unwrap() = Some(msg);
}

/// Run a scheduled move, then settle this launch's folder. Called before the
/// window is built.
pub(crate) fn prepare() -> PathBuf {
  if let Ok(to) = std::fs::read_to_string(pending_path()) {
    // Gone before the move starts: a crash mid-copy must not retry forever.
    let _ = std::fs::remove_file(pending_path());
    run_move(to.trim());
  }
  let mut dir = custom_dir().unwrap_or_else(super::app_local_dir);
  if custom_dir().is_some() && !dir.is_dir() {
    notice(format!(
      "书库数据文件夹 {} 找不到（磁盘没接上？），这次先用默认位置打开，书库会是空的。\n接上磁盘后重启 AutoBook 即可恢复。",
      dir.display()
    ));
    dir = super::app_local_dir();
  }
  let _ = EFFECTIVE.set(dir.clone());
  dir
}

fn run_move(to: &str) {
  let to_dir = if to.is_empty() { super::app_local_dir() } else { PathBuf::from(to) };
  let from = custom_dir().unwrap_or_else(super::app_local_dir).join("EBWebView");
  let dest = to_dir.join("EBWebView");
  let moved = if from.exists() { move_with_retry(&from, &dest) } else { Ok(true) };
  match moved {
    Ok(clean) => {
      let saved = if to.is_empty() {
        std::fs::remove_file(config_path()).or_else(|e| {
          if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }
        })
      } else {
        std::fs::write(config_path(), to)
      };
      if let Err(e) = saved {
        // The data now sits at `dest` but the next launch would look in the
        // old place: put it back rather than open an empty library.
        let back = super::move_directory_with(
          dest.to_string_lossy().into_owned(),
          from.to_string_lossy().into_owned(),
          None,
        );
        notice(format!("没能记下新位置（{e}），书库数据{}留在原处。", if back.is_ok() { "已移回，" } else { "没能移回，请手动检查；" }));
      } else if !clean {
        notice(format!("书库数据已搬到 {}，但旧文件夹里有些文件删不掉，可以稍后手动清理：{}", dest.display(), from.display()));
      }
    }
    Err(e) => notice(format!("书库数据没有搬动，仍在原来的位置：{e}")),
  }
}

/// The app that scheduled the move has only just quit, and its WebView2
/// processes can hold the files for a few seconds after.
fn move_with_retry(from: &Path, to: &Path) -> Result<bool, String> {
  let mut last = String::new();
  for _ in 0..20 {
    match super::move_directory_with(
      from.to_string_lossy().into_owned(),
      to.to_string_lossy().into_owned(),
      None,
    ) {
      Ok(clean) => return Ok(clean),
      Err(e) => last = e,
    }
    std::thread::sleep(std::time::Duration::from_millis(500));
  }
  Err(last)
}

fn check_target(dir: &Path) -> Result<(), String> {
  let current = super::canonical_ish(&user_data_dir());
  let target = super::canonical_ish(dir);
  if target == current {
    return Err("书库数据已经在这个文件夹里了".into());
  }
  if target.starts_with(current.join("EBWebView")) {
    return Err("不能放进现有的数据文件夹里面".into());
  }
  if super::install_dir().is_some_and(|i| super::overlaps_install(dir, &i)) {
    return Err("这个文件夹和程序的安装位置重叠，请另选一个".into());
  }
  let dest = dir.join("EBWebView");
  if dest.exists() && !super::dir_is_empty(&dest) {
    return Err(format!("{} 里已经有一份数据，请先挪走或另选文件夹", dest.display()));
  }
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let probe = dir.join(".autobook-write-test");
  std::fs::write(&probe, b"1").map_err(|e| format!("这个文件夹不能写入：{e}"))?;
  let _ = std::fs::remove_file(probe);
  Ok(())
}

/// Native folder picker for the data folder. Checks the choice and remembers
/// it for `schedule_webview_move`; grants nothing to the webview's fs scope.
#[tauri::command]
pub(crate) async fn pick_webview_dir(
  app: tauri::AppHandle,
  title: Option<String>,
) -> Result<Option<String>, String> {
  use tauri_plugin_dialog::DialogExt;
  let mut builder = app.dialog().file().set_directory(user_data_dir());
  if let Some(title) = title {
    builder = builder.set_title(title);
  }
  let (tx, rx) = tokio::sync::oneshot::channel();
  builder.pick_folder(move |picked| {
    let _ = tx.send(picked);
  });
  let Some(picked) = rx.await.map_err(|e| e.to_string())? else {
    return Ok(None);
  };
  let path = picked.into_path().map_err(|e| e.to_string())?;
  check_target(&path)?;
  let shown = path.to_string_lossy().into_owned();
  *PICKED.lock().unwrap() = Some(path);
  Ok(Some(shown))
}

/// Restart and move the data to the folder just picked, or back to the
/// default with `to_default`. Never returns on success.
#[tauri::command]
pub(crate) fn schedule_webview_move(app: tauri::AppHandle, to_default: bool) -> Result<(), String> {
  let to = if to_default {
    check_target(&super::app_local_dir())?;
    String::new()
  } else {
    let picked = PICKED.lock().unwrap().take().ok_or("请先选择文件夹")?;
    check_target(&picked)?;
    picked.to_string_lossy().into_owned()
  };
  std::fs::create_dir_all(super::app_local_dir()).map_err(|e| e.to_string())?;
  std::fs::write(pending_path(), to).map_err(|e| e.to_string())?;
  super::QUIT_REQUESTED.store(true, std::sync::atomic::Ordering::SeqCst);
  app.restart();
}

#[cfg(test)]
mod tests {
  use super::check_target;

  /// Moving onto someone else's EBWebView would leave the app opening that
  /// copy and deleting ours — refused before the restart, not after.
  #[test]
  fn refuses_a_folder_that_already_holds_data() {
    let root = std::env::temp_dir().join(format!("autobook_wvdir_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("EBWebView/Default")).unwrap();
    assert!(check_target(&root).unwrap_err().contains("已经有一份数据"));
    std::fs::remove_dir_all(root.join("EBWebView/Default")).unwrap();
    assert_eq!(check_target(&root), Ok(()));
    assert!(!root.join(".autobook-write-test").exists());
    let _ = std::fs::remove_dir_all(&root);
  }
}
