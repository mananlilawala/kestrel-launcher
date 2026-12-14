fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=../.env");

    if let Ok(env_text) = std::fs::read_to_string("../.env") {
        for line in env_text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == "KESTREL_DISCORD_CLIENT_ID" {
                    let val = v.trim().trim_matches('"').trim_matches('\'');
                    if !val.is_empty() {
                        println!("cargo:rustc-env=KESTREL_DISCORD_CLIENT_ID={val}");
                    }
                }
            }
        }
    }

    tauri_build::build()
}
