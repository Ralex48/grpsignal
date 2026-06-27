mod ai;
mod ai_control;
mod ai_learning;
mod candidate_review_worker;
mod commands;
mod config;
mod deep_link;
mod events;
mod launcher;
mod server;
mod source_history;
mod state;

use commands::{ServerSlot, SystemLoadSlot};
use state::{ApiServerStatus, AppState, RuntimeState, SharedState};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

fn grpsignal_deep_link_args() -> Vec<String> {
    deep_link::urls_from_args(std::env::args())
}

fn emit_grpsignal_deep_links(app: &tauri::AppHandle, urls: Vec<String>) {
    if urls.is_empty() {
        return;
    }
    deep_link::push_pending(&urls);
    let _ = app.emit("grpsignal-deep-link", urls);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focus();
    }
}

fn focus_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let urls = argv
                .into_iter()
                .filter(|arg| arg.starts_with("grpsignal://"))
                .collect::<Vec<_>>();
            if urls.is_empty() {
                focus_main_window(app);
            } else {
                emit_grpsignal_deep_links(app, urls);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let startup_deep_links = grpsignal_deep_link_args();
            let config_dir = app
                .path()
                .app_config_dir()
                .expect("app config dir unavailable");
            let config_path = config_dir.join("config.json");
            let learning_path = config_dir.join("ai-learning.json");
            let source_history_path = config_dir.join("source-history.sqlite");
            let loaded = config::load(&config_path);
            // Persist immediately so a first-run pairing token survives.
            let _ = config::save(&config_path, &loaded);
            let configured_port = loaded.api_port;

            let shared = SharedState(Arc::new(Mutex::new(AppState {
                config_path,
                learning_path,
                learning_lock: Arc::new(Mutex::new(())),
                config: loaded,
                runtime: RuntimeState::default(),
            })));
            app.manage(shared.clone());
            let source_history = source_history::SourceHistoryManager::start(source_history_path);
            app.manage(source_history.clone());

            let server_outcome = server::start_with_fallback(
                app.handle().clone(),
                shared.clone(),
                source_history.clone(),
                configured_port,
            );
            let server_slot = match server_outcome {
                Ok(started) => {
                    let port = started.port;
                    if let Ok(mut state) = shared.0.lock() {
                        if state.config.api_port != port {
                            state.config.api_port = port;
                            let _ = config::save(&state.config_path, &state.config);
                        }
                        state.runtime.api_server = ApiServerStatus {
                            running: true,
                            port,
                            error: None,
                        };
                    }
                    ServerSlot(Mutex::new(Some(started.handle)))
                }
                Err(error) => {
                    if let Ok(mut state) = shared.0.lock() {
                        state.runtime.api_server = ApiServerStatus {
                            running: false,
                            port: configured_port,
                            error: Some(error),
                        };
                    }
                    ServerSlot(Mutex::new(None))
                }
            };
            app.manage(server_slot);
            let system_load = SystemLoadSlot::new();
            system_load.start_sampler();
            app.manage(system_load);
            candidate_review_worker::start(app.handle().clone(), shared.clone(), source_history);
            if !startup_deep_links.is_empty() {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    for delay in [
                        Duration::from_millis(500),
                        Duration::from_millis(2_000),
                        Duration::from_millis(5_000),
                    ] {
                        std::thread::sleep(delay);
                        emit_grpsignal_deep_links(&app_handle, startup_deep_links.clone());
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::save_license_activation,
            commands::clear_license_activation,
            commands::get_startup_deep_links,
            commands::take_pending_deep_links,
            commands::get_runtime_status,
            commands::get_browser_availability,
            commands::get_system_load,
            commands::list_ai_providers,
            commands::save_ai_provider,
            commands::delete_ai_provider,
            commands::test_ai_provider,
            commands::draft_ai_search_profile,
            commands::suggest_ai_groups,
            commands::apply_ai_search_draft,
            commands::set_ai_assistant_job_modes,
            commands::set_ai_learning_enabled,
            commands::get_ai_learning_summary,
            commands::clear_ai_learning,
            commands::list_ai_local_profiles,
            commands::create_ai_local_profile,
            commands::rename_ai_local_profile,
            commands::select_ai_local_profile,
            commands::delete_ai_local_profile,
            commands::save_candidate_review_profile,
            commands::list_candidate_review_intents,
            commands::set_candidate_review_slot,
            commands::save_group,
            commands::remove_group,
            commands::set_browser,
            commands::set_active_limit_override,
            commands::set_standby,
            commands::reorder_workspace_slots,
            commands::set_theme,
            commands::launch_slot,
            commands::focus_slot,
            commands::open_workspace,
            commands::restore_workspace,
            commands::simulate_heartbeat,
            commands::queue_term_command,
            commands::queue_extension_command,
            commands::open_external,
            commands::query_report_matches,
            commands::delete_report_matches,
            commands::save_report_export,
            commands::approve_pairing,
            commands::deny_pairing,
            commands::regenerate_token,
            commands::set_api_port,
            commands::restart_api_server,
        ])
        .run(tauri::generate_context!())
        .expect("error while running grpsignal Workspace Helper");
}
