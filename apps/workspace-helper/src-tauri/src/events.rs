use crate::ai;
use crate::state::SharedState;
use tauri::{AppHandle, Emitter};

pub const RUNTIME_STATUS: &str = "runtime-status";
pub const CONFIG_CHANGED: &str = "config-changed";
pub const API_SERVER_STATUS: &str = "api-server-status";

pub fn emit_runtime_status(app: &AppHandle, shared: &SharedState) {
    if let Ok(state) = shared.0.lock() {
        let _ = app.emit(RUNTIME_STATUS, state.snapshot());
    }
}

pub fn emit_config_changed(app: &AppHandle, shared: &SharedState) {
    if let Ok(state) = shared.0.lock() {
        let mut config = state.config.clone();
        ai::refresh_provider_secret_flags(&mut config);
        let _ = app.emit(CONFIG_CHANGED, config);
    }
}

pub fn emit_api_server_status(app: &AppHandle, shared: &SharedState) {
    if let Ok(state) = shared.0.lock() {
        let _ = app.emit(API_SERVER_STATUS, state.runtime.api_server.clone());
    }
}
