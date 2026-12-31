const COMMANDS: &[&str] = &["pick_images", "open_local_file"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .build();
}
