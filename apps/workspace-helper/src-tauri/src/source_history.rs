use crate::config::now_ms;
use chrono::DateTime;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const WORKER_QUEUE_CAPACITY: usize = 64;
const STATE_PENDING: u8 = 0;
const STATE_READY: u8 = 1;
const STATE_FAILED: u8 = 2;
const SCHEMA_VERSION: i64 = 3;

const MAX_INGEST_ITEMS: usize = 1_000;
const MAX_ROWS: i64 = 50_000;
const RETENTION_MS: u64 = 90 * 24 * 60 * 60 * 1_000;
const CLEANUP_INTERVAL: Duration = Duration::from_secs(10 * 60);
const BUSY_TIMEOUT: Duration = Duration::from_millis(250);
const REPORT_QUERY_TIMEOUT: Duration = Duration::from_secs(5);

const TEXT_CHARS: usize = 12_000;
const LINK_CHARS: usize = 2_048;
const KEYWORD_CHARS: usize = 240;
const RAW_JSON_BYTES: usize = 16_384;
const GENERIC_RAW_STRING_CHARS: usize = 2_048;
const STABLE_ID_CHARS: usize = 2_048;
const AI_REVIEW_METADATA_CHARS: usize = 240;
const AI_REVIEW_KEY_CHARS: usize = 2_048;
const AI_REVIEW_REASON_CHARS: usize = 500;
const AI_REVIEW_JSON_STRING_CHARS: usize = 500;
const AI_REVIEW_JSON_MAX_ITEMS: usize = 12;
const AI_REVIEW_JSON_MAX_KEYS: usize = 32;
const AI_REVIEW_JSON_MAX_DEPTH: usize = 4;
const AI_REVIEW_JSON_BYTES: usize = 16_384;
const REPORT_DEFAULT_LIMIT: usize = 200;
const REPORT_MAX_LIMIT: usize = 500;
const DELETE_REPORT_MAX_IDS: usize = 500;
const SOURCE_ITEM_ID_CHARS: usize = 160;
const CANDIDATE_REVIEW_INTENT_TEXT_CHARS: usize = 1_000;
const CANDIDATE_REVIEW_INTENT_LIMIT_DEFAULT: usize = 20;
const CANDIDATE_REVIEW_INTENT_LIMIT_MAX: usize = 50;
#[derive(Clone)]
pub(crate) struct SourceHistoryManager {
    tx: SyncSender<WorkerMessage>,
    state: Arc<AtomicU8>,
}

impl SourceHistoryManager {
    pub(crate) fn start(db_path: PathBuf) -> Self {
        let (tx, rx) = sync_channel(WORKER_QUEUE_CAPACITY);
        let state = Arc::new(AtomicU8::new(STATE_PENDING));
        let worker_state = state.clone();
        thread::spawn(move || worker_loop(db_path, rx, worker_state));
        Self { tx, state }
    }

    pub(crate) fn submit_ingest(&self, batch: SourceHistoryIngestBatch) -> bool {
        if batch.items.is_empty() || self.state.load(Ordering::Relaxed) != STATE_READY {
            return false;
        }
        match self.tx.try_send(WorkerMessage::Ingest(batch)) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => false,
        }
    }

    pub(crate) fn submit_ai_review_result(&self, result: SourceHistoryAiReviewUpsert) -> bool {
        if self.state.load(Ordering::Relaxed) != STATE_READY {
            log_source_history_submit_failure("AI review persistence", "not_ready");
            return false;
        }
        match self.tx.try_send(WorkerMessage::AiReviewResult(result)) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) => {
                log_source_history_submit_failure("AI review persistence", "queue_full");
                false
            }
            Err(TrySendError::Disconnected(_)) => {
                log_source_history_submit_failure("AI review persistence", "disconnected");
                false
            }
        }
    }

    pub(crate) fn save_candidate_review_intent(
        &self,
        intent: SourceHistoryCandidateReviewIntentUpsert,
    ) -> Result<SourceHistoryCandidateReviewIntentRecord, String> {
        if self.state.load(Ordering::Relaxed) != STATE_READY {
            return Err("Source history is not ready.".into());
        }
        let (reply_tx, reply_rx) = sync_channel(1);
        match self
            .tx
            .try_send(WorkerMessage::SaveCandidateReviewIntent(intent, reply_tx))
        {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => return Err("Source history is busy.".into()),
            Err(TrySendError::Disconnected(_)) => {
                return Err("Source history is unavailable.".into());
            }
        }
        reply_rx
            .recv_timeout(REPORT_QUERY_TIMEOUT)
            .map_err(|_| "Source history query timed out.".to_string())?
    }

    pub(crate) fn list_candidate_review_intents(
        &self,
        filter: SourceHistoryCandidateReviewIntentFilter,
    ) -> Result<Vec<SourceHistoryCandidateReviewIntentRecord>, String> {
        if self.state.load(Ordering::Relaxed) != STATE_READY {
            return Err("Source history is not ready.".into());
        }
        let (reply_tx, reply_rx) = sync_channel(1);
        match self
            .tx
            .try_send(WorkerMessage::QueryCandidateReviewIntents(filter, reply_tx))
        {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => return Err("Source history is busy.".into()),
            Err(TrySendError::Disconnected(_)) => {
                return Err("Source history is unavailable.".into());
            }
        }
        reply_rx
            .recv_timeout(REPORT_QUERY_TIMEOUT)
            .map_err(|_| "Source history query timed out.".to_string())?
    }

    pub(crate) fn query_report_matches(
        &self,
        filter: SourceHistoryReportFilter,
    ) -> Result<SourceHistoryReportResult, String> {
        if self.state.load(Ordering::Relaxed) != STATE_READY {
            return Err("Source history is not ready.".into());
        }
        let (reply_tx, reply_rx) = sync_channel(1);
        match self
            .tx
            .try_send(WorkerMessage::QueryReport(filter, reply_tx))
        {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => return Err("Source history is busy.".into()),
            Err(TrySendError::Disconnected(_)) => {
                return Err("Source history is unavailable.".into());
            }
        }
        reply_rx
            .recv_timeout(REPORT_QUERY_TIMEOUT)
            .map_err(|_| "Source history query timed out.".to_string())?
    }

    pub(crate) fn delete_report_matches(
        &self,
        source_item_ids: Vec<String>,
    ) -> Result<SourceHistoryDeleteResult, String> {
        if self.state.load(Ordering::Relaxed) != STATE_READY {
            return Err("Source history is not ready.".into());
        }
        let (reply_tx, reply_rx) = sync_channel(1);
        match self.tx.try_send(WorkerMessage::DeleteReportMatches(
            source_item_ids,
            reply_tx,
        )) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => return Err("Source history is busy.".into()),
            Err(TrySendError::Disconnected(_)) => {
                return Err("Source history is unavailable.".into());
            }
        }
        reply_rx
            .recv_timeout(REPORT_QUERY_TIMEOUT)
            .map_err(|_| "Source history query timed out.".to_string())?
    }

    #[cfg(test)]
    fn for_test(state_value: u8, capacity: usize) -> (Self, Receiver<WorkerMessage>) {
        let (tx, rx) = sync_channel(capacity);
        (
            Self {
                tx,
                state: Arc::new(AtomicU8::new(state_value)),
            },
            rx,
        )
    }
}

#[derive(Debug)]
enum WorkerMessage {
    Ingest(SourceHistoryIngestBatch),
    AiReviewResult(SourceHistoryAiReviewUpsert),
    SaveCandidateReviewIntent(
        SourceHistoryCandidateReviewIntentUpsert,
        SyncSender<Result<SourceHistoryCandidateReviewIntentRecord, String>>,
    ),
    QueryCandidateReviewIntents(
        SourceHistoryCandidateReviewIntentFilter,
        SyncSender<Result<Vec<SourceHistoryCandidateReviewIntentRecord>, String>>,
    ),
    QueryReport(
        SourceHistoryReportFilter,
        SyncSender<Result<SourceHistoryReportResult, String>>,
    ),
    DeleteReportMatches(
        Vec<String>,
        SyncSender<Result<SourceHistoryDeleteResult, String>>,
    ),
}

#[derive(Clone, Debug)]
pub(crate) struct SourceHistoryIngestBatch {
    source_kind: String,
    raw_group_id: String,
    slot: Option<u8>,
    observed_at_ms: u64,
    items: Vec<SourceHistoryIngestItem>,
}

#[derive(Clone, Debug)]
struct SourceHistoryIngestItem {
    observed_at_ms: u64,
    stable_id: Option<String>,
    dedupe_link: Option<String>,
    text: Option<String>,
    text_truncated: bool,
    link: Option<String>,
    link_truncated: bool,
    matched_keyword: Option<String>,
    matched_keyword_truncated: bool,
    raw_item_json: Option<String>,
    raw_item_json_truncated: bool,
}

#[derive(Clone, Debug)]
struct CappedString {
    value: Option<String>,
    truncated: bool,
}

impl SourceHistoryIngestBatch {
    pub(crate) fn from_recent_matches(
        source_kind: &str,
        raw_group_id: &str,
        slot: Option<u8>,
        recent_matches: &Value,
    ) -> Option<Self> {
        let items = recent_matches.as_array()?;
        let source_kind = normalize_source_kind(source_kind);
        let observed_at_ms = now_ms();
        let items: Vec<SourceHistoryIngestItem> = items
            .iter()
            .take(MAX_INGEST_ITEMS)
            .filter_map(|item| compact_ingest_item(&source_kind, item, observed_at_ms))
            .collect();
        if items.is_empty() {
            None
        } else {
            Some(Self {
                source_kind,
                raw_group_id: raw_group_id.to_string(),
                slot,
                observed_at_ms,
                items,
            })
        }
    }

    #[cfg(test)]
    pub(crate) fn item_count(&self) -> usize {
        self.items.len()
    }
}

pub(crate) fn source_history_local_source_item_id_for_recent_match(
    source_kind: &str,
    raw_group_id: &str,
    item: &Value,
) -> Option<String> {
    let source_kind = normalize_source_kind(source_kind);
    let group_id = partition_group_id(raw_group_id);
    let item = compact_ingest_item(&source_kind, item, 0)?;
    let (dedupe_method, dedupe_key) = dedupe_for_item(&source_kind, &group_id, &item)?;
    Some(local_source_item_id(
        &source_kind,
        &group_id,
        &dedupe_method,
        &dedupe_key,
    ))
}

fn worker_loop(db_path: PathBuf, rx: Receiver<WorkerMessage>, state: Arc<AtomicU8>) {
    let mut conn = match open_or_init(&db_path) {
        Ok(conn) => conn,
        Err(_) => {
            state.store(STATE_FAILED, Ordering::Relaxed);
            return;
        }
    };
    state.store(STATE_READY, Ordering::Relaxed);
    let mut last_cleanup = Instant::now();
    for message in rx {
        match message {
            WorkerMessage::Ingest(batch) => {
                if let Err(error) = ingest_batch(&mut conn, batch) {
                    log_source_history_worker_error("ingest", &error);
                }
                if last_cleanup.elapsed() >= CLEANUP_INTERVAL {
                    let _ = cleanup(&conn, now_ms());
                    last_cleanup = Instant::now();
                }
            }
            WorkerMessage::AiReviewResult(result) => {
                if let Err(error) = upsert_ai_review_result(&conn, result) {
                    log_source_history_worker_message_error("AI review persistence", &error);
                }
            }
            WorkerMessage::SaveCandidateReviewIntent(intent, reply) => {
                let _ = reply.send(upsert_candidate_review_intent(&conn, intent));
            }
            WorkerMessage::QueryCandidateReviewIntents(filter, reply) => {
                let _ = reply.send(list_candidate_review_intents(&conn, &filter));
            }
            WorkerMessage::QueryReport(filter, reply) => {
                let _ = reply.send(query_source_history_report(&conn, &filter));
            }
            WorkerMessage::DeleteReportMatches(source_item_ids, reply) => {
                let _ = reply.send(delete_source_history_report_matches(
                    &mut conn,
                    source_item_ids,
                    now_ms(),
                ));
            }
        }
    }
}

fn log_source_history_worker_error(action: &str, error: &rusqlite::Error) {
    eprintln!(
        "Source History {action} failed: {}",
        sanitized_sqlite_error(error)
    );
}

fn log_source_history_worker_message_error(action: &str, error: &str) {
    eprintln!(
        "Source History {action} failed: {}",
        sanitized_source_history_error_message(error)
    );
}

fn log_source_history_submit_failure(action: &str, reason: &'static str) {
    eprintln!("Source History {action} failed: {reason}");
}

fn sanitized_sqlite_error(error: &rusqlite::Error) -> &'static str {
    sanitized_source_history_error_message(&error.to_string())
}

fn sanitized_source_history_error_message(message: &str) -> &'static str {
    let message = message.to_ascii_lowercase();
    if message.contains("on conflict")
        || message.contains("constraint")
        || message.contains("unique")
    {
        "sqlite_constraint"
    } else if message.contains("no such column")
        || message.contains("no such table")
        || message.contains("invalid column")
        || message.contains("schema")
    {
        "sqlite_schema"
    } else if message.contains("locked") || message.contains("busy") {
        "sqlite_busy"
    } else if message.contains("ai review")
        && (message.contains("invalid")
            || message.contains("required")
            || message.contains("require"))
    {
        "invalid_ai_review"
    } else {
        "unknown"
    }
}

fn open_or_init(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    create_secure_file_if_missing(path)?;
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(BUSY_TIMEOUT).map_err(|e| e.to_string())?;
    let _: String = conn
        .query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    migrate(&conn).map_err(|e| e.to_string())?;
    best_effort_user_only_permissions(path);
    cleanup(&conn, now_ms()).map_err(|e| e.to_string())?;
    Ok(conn)
}

#[cfg(unix)]
fn create_secure_file_if_missing(path: &Path) -> Result<(), String> {
    use std::fs::OpenOptions;
    use std::os::unix::fs::OpenOptionsExt;

    if path.exists() {
        return Ok(());
    }
    OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(path)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn create_secure_file_if_missing(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    fs::OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(path)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(unix)]
fn best_effort_user_only_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;

    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn best_effort_user_only_permissions(_path: &Path) {}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS source_history_items (
            id TEXT PRIMARY KEY,
            source_kind TEXT NOT NULL,
            group_id TEXT NOT NULL,
            slot INTEGER,
            dedupe_key TEXT NOT NULL,
            dedupe_method TEXT NOT NULL,
            first_seen_ms INTEGER NOT NULL,
            last_seen_ms INTEGER NOT NULL,
            seen_count INTEGER NOT NULL,
            text TEXT,
            text_truncated INTEGER NOT NULL DEFAULT 0,
            link TEXT,
            link_truncated INTEGER NOT NULL DEFAULT 0,
            matched_keyword TEXT,
            matched_keyword_truncated INTEGER NOT NULL DEFAULT 0,
            raw_item_json TEXT,
            raw_item_json_truncated INTEGER NOT NULL DEFAULT 0,
            UNIQUE(source_kind, group_id, dedupe_method, dedupe_key)
        );
        CREATE INDEX IF NOT EXISTS source_history_items_group_last_seen_idx
            ON source_history_items(group_id, last_seen_ms);
        CREATE INDEX IF NOT EXISTS source_history_items_last_seen_idx
            ON source_history_items(last_seen_ms);
        CREATE UNIQUE INDEX IF NOT EXISTS source_history_items_dedupe_method_key_idx
            ON source_history_items(source_kind, group_id, dedupe_method, dedupe_key);
        CREATE TABLE IF NOT EXISTS source_history_deleted_items (
            source_item_id TEXT PRIMARY KEY,
            deleted_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS source_history_deleted_items_deleted_at_idx
            ON source_history_deleted_items(deleted_at_ms);
        CREATE TABLE IF NOT EXISTS candidate_review_intents (
            intent_id TEXT PRIMARY KEY,
            intent_hash TEXT NOT NULL,
            profile_id TEXT NOT NULL,
            intent_text TEXT NOT NULL,
            provider_id TEXT,
            model_id TEXT,
            prompt_version TEXT NOT NULL,
            strictness TEXT,
            review_preset_id TEXT,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            use_count INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS candidate_review_intents_profile_updated_idx
            ON candidate_review_intents(profile_id, updated_at_ms);
        CREATE INDEX IF NOT EXISTS candidate_review_intents_hash_idx
            ON candidate_review_intents(intent_hash);
        CREATE TABLE IF NOT EXISTS ai_review_results (
            review_id TEXT PRIMARY KEY,
            review_key TEXT NOT NULL,
            candidate_key TEXT NOT NULL,
            local_source_item_id TEXT,
            source_kind TEXT NOT NULL,
            group_id TEXT NOT NULL,
            profile_id TEXT NOT NULL,
            intent_hash TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            model_id TEXT NOT NULL,
            prompt_version TEXT NOT NULL,
            generation_key TEXT NOT NULL,
            strictness TEXT,
            review_preset_id TEXT,
            status TEXT NOT NULL,
            decision TEXT,
            score INTEGER,
            confidence TEXT,
            reason TEXT,
            matched_facts_json TEXT,
            missing_info_json TEXT,
            risk_flags_json TEXT,
            vertical_fields_json TEXT,
            reviewed_at_ms INTEGER,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            UNIQUE(candidate_key, review_key)
        );
        CREATE INDEX IF NOT EXISTS ai_review_results_local_source_updated_idx
            ON ai_review_results(local_source_item_id, updated_at_ms);
        CREATE INDEX IF NOT EXISTS ai_review_results_candidate_updated_idx
            ON ai_review_results(source_kind, group_id, candidate_key, updated_at_ms);
        CREATE INDEX IF NOT EXISTS ai_review_results_profile_updated_idx
            ON ai_review_results(profile_id, updated_at_ms);
        CREATE INDEX IF NOT EXISTS ai_review_results_status_score_updated_idx
            ON ai_review_results(status, decision, score, updated_at_ms);
        "#,
    )?;
    repair_source_history_item_columns(conn)?;
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

fn repair_source_history_item_columns(conn: &Connection) -> rusqlite::Result<()> {
    ensure_source_history_item_column(conn, "slot", "slot INTEGER")?;
    ensure_source_history_item_column(
        conn,
        "text_truncated",
        "text_truncated INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_source_history_item_column(
        conn,
        "link_truncated",
        "link_truncated INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_source_history_item_column(conn, "matched_keyword", "matched_keyword TEXT")?;
    ensure_source_history_item_column(
        conn,
        "matched_keyword_truncated",
        "matched_keyword_truncated INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_source_history_item_column(conn, "raw_item_json", "raw_item_json TEXT")?;
    ensure_source_history_item_column(
        conn,
        "raw_item_json_truncated",
        "raw_item_json_truncated INTEGER NOT NULL DEFAULT 0",
    )?;
    Ok(())
}

fn ensure_source_history_item_column(
    conn: &Connection,
    column_name: &str,
    column_definition: &str,
) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(source_history_items)")?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .any(|name| name == column_name);
    if !exists {
        conn.execute(
            &format!("ALTER TABLE source_history_items ADD COLUMN {column_definition}"),
            [],
        )?;
    }
    Ok(())
}

fn ingest_batch(conn: &mut Connection, batch: SourceHistoryIngestBatch) -> rusqlite::Result<usize> {
    let source_kind = normalize_source_kind(&batch.source_kind);
    let group_id = partition_group_id(&batch.raw_group_id);
    let tx = conn.transaction()?;
    let mut stored = 0;
    for item in batch.items {
        let Some((dedupe_method, dedupe_key)) = dedupe_for_item(&source_kind, &group_id, &item)
        else {
            continue;
        };
        let id = local_source_item_id(&source_kind, &group_id, &dedupe_method, &dedupe_key);
        if source_history_item_is_deleted(&tx, &id)? {
            continue;
        }
        tx.execute(
            r#"
            INSERT INTO source_history_items (
                id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                first_seen_ms, last_seen_ms, seen_count,
                text, text_truncated, link, link_truncated,
                matched_keyword, matched_keyword_truncated,
                raw_item_json, raw_item_json_truncated
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
            ON CONFLICT(source_kind, group_id, dedupe_method, dedupe_key) DO UPDATE SET
                slot = excluded.slot,
                last_seen_ms = CASE
                    WHEN excluded.last_seen_ms > source_history_items.last_seen_ms
                    THEN excluded.last_seen_ms
                    ELSE source_history_items.last_seen_ms
                END,
                seen_count = source_history_items.seen_count + 1,
                text = excluded.text,
                text_truncated = excluded.text_truncated,
                link = CASE
                    WHEN excluded.link IS NOT NULL
                         AND (
                           source_history_items.link IS NULL
                           OR excluded.last_seen_ms >= source_history_items.last_seen_ms
                         )
                    THEN excluded.link
                    ELSE source_history_items.link
                END,
                link_truncated = CASE
                    WHEN excluded.link IS NOT NULL
                         AND (
                           source_history_items.link IS NULL
                           OR excluded.last_seen_ms >= source_history_items.last_seen_ms
                         )
                    THEN excluded.link_truncated
                    ELSE source_history_items.link_truncated
                END,
                matched_keyword = excluded.matched_keyword,
                matched_keyword_truncated = excluded.matched_keyword_truncated,
                raw_item_json = excluded.raw_item_json,
                raw_item_json_truncated = excluded.raw_item_json_truncated
            "#,
            params![
                id,
                source_kind,
                group_id,
                batch.slot.map(i64::from),
                dedupe_key,
                dedupe_method,
                item.observed_at_ms as i64,
                item.observed_at_ms.max(batch.observed_at_ms) as i64,
                item.text,
                bool_to_int(item.text_truncated),
                item.link,
                bool_to_int(item.link_truncated),
                item.matched_keyword,
                bool_to_int(item.matched_keyword_truncated),
                item.raw_item_json,
                bool_to_int(item.raw_item_json_truncated),
            ],
        )?;
        stored += 1;
    }
    tx.commit()?;
    Ok(stored)
}

fn cleanup(conn: &Connection, now: u64) -> rusqlite::Result<()> {
    cleanup_with_max_rows(conn, now, MAX_ROWS)
}

fn cleanup_with_max_rows(conn: &Connection, now: u64, max_rows: i64) -> rusqlite::Result<()> {
    let cutoff = now.saturating_sub(RETENTION_MS) as i64;
    conn.execute(
        "DELETE FROM source_history_items WHERE last_seen_ms < ?1",
        params![cutoff],
    )?;
    conn.execute(
        "DELETE FROM source_history_deleted_items WHERE deleted_at_ms < ?1",
        params![cutoff],
    )?;
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM source_history_items", [], |row| {
        row.get(0)
    })?;
    let excess = count.saturating_sub(max_rows);
    if excess > 0 {
        conn.execute(
            r#"
            DELETE FROM source_history_items
            WHERE id IN (
                SELECT id FROM source_history_items
                ORDER BY last_seen_ms ASC, id ASC
                LIMIT ?1
            )
            "#,
            params![excess],
        )?;
    }
    Ok(())
}

fn source_history_item_is_deleted(
    conn: &Connection,
    source_item_id: &str,
) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM source_history_deleted_items WHERE source_item_id = ?1)",
        params![source_item_id],
        |row| row.get::<_, i64>(0),
    )
    .map(|value| value != 0)
}

fn compact_ingest_item(
    source_kind: &str,
    item: &Value,
    batch_observed_at_ms: u64,
) -> Option<SourceHistoryIngestItem> {
    let object = item.as_object()?;
    let stable_id = stable_id_from_object(object);
    let dedupe_link = link_from_object(object).value;
    let text = capped_field(object.get("text"), TEXT_CHARS);
    let text_truncated_before_helper = text_truncated_from_object(object, text.value.as_deref());
    let useful_text = text
        .value
        .as_deref()
        .map_or(false, |value| !normalize_text(value).is_empty());
    if stable_id.is_none() && dedupe_link.is_none() && !useful_text {
        return None;
    }
    let link = capped_field(object.get("link"), LINK_CHARS);
    let matched_keyword = capped_field(object.get("keyword"), KEYWORD_CHARS);
    let observed_at_ms = observed_at_from_object(object).unwrap_or(batch_observed_at_ms);
    let raw_item_json = compact_raw_item_json(source_kind, object);
    Some(SourceHistoryIngestItem {
        observed_at_ms,
        stable_id,
        dedupe_link,
        text: text.value,
        text_truncated: text.truncated || text_truncated_before_helper,
        link: link.value,
        link_truncated: link.truncated,
        matched_keyword: matched_keyword.value,
        matched_keyword_truncated: matched_keyword.truncated,
        raw_item_json: raw_item_json.value,
        raw_item_json_truncated: raw_item_json.truncated,
    })
}

fn dedupe_for_item(
    source_kind: &str,
    group_id: &str,
    item: &SourceHistoryIngestItem,
) -> Option<(String, String)> {
    if let Some(stable_id) = item.stable_id.as_deref() {
        return Some((
            "source_item_id".into(),
            hash_parts(&[normalize_id(stable_id)]),
        ));
    }
    if let Some(link) = item.dedupe_link.as_deref() {
        return Some(("link".into(), hash_parts(&[normalize_link(link)])));
    }
    let text = item.text.as_deref().map(normalize_text).unwrap_or_default();
    if text.is_empty() {
        return None;
    }
    let link = item
        .dedupe_link
        .as_deref()
        .map(normalize_link)
        .unwrap_or_default();
    Some((
        "text_fingerprint".into(),
        hash_parts(&[source_kind.to_string(), group_id.to_string(), text, link]),
    ))
}

fn stable_id_from_object(object: &Map<String, Value>) -> Option<String> {
    ["id", "postId", "messageId", "sourceItemId", "itemId"]
        .iter()
        .find_map(|key| capped_field(object.get(*key), STABLE_ID_CHARS).value)
        .map(|value| normalize_id(&value))
        .filter(|value| !value.is_empty())
}

fn link_from_object(object: &Map<String, Value>) -> CappedString {
    ["link", "url", "href", "permalink"]
        .iter()
        .find_map(|key| {
            let capped = capped_field(object.get(*key), LINK_CHARS);
            capped.value.as_ref()?;
            Some(capped)
        })
        .unwrap_or(CappedString {
            value: None,
            truncated: false,
        })
}

fn observed_at_from_object(object: &Map<String, Value>) -> Option<u64> {
    object
        .get("observed_at_ms")
        .and_then(value_to_ms)
        .or_else(|| object.get("at").and_then(value_to_ms))
}

fn text_truncated_from_object(object: &Map<String, Value>, captured_text: Option<&str>) -> bool {
    let explicit = object
        .get("textTruncated")
        .or_else(|| object.get("text_truncated"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if explicit {
        return true;
    }
    let Some(original_length) = object
        .get("textOriginalLength")
        .or_else(|| object.get("text_original_length"))
        .and_then(value_to_u64)
    else {
        return false;
    };
    let captured_len = captured_text
        .map(|text| text.chars().count() as u64)
        .unwrap_or(0);
    original_length > captured_len
}

fn value_to_u64(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number
            .as_u64()
            .or_else(|| number.as_i64().and_then(|value| u64::try_from(value).ok())),
        Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn value_to_ms(value: &Value) -> Option<u64> {
    match value {
        Value::Number(_) => value_to_u64(value),
        Value::String(text) => {
            let trimmed = text.trim();
            trimmed.parse::<u64>().ok().or_else(|| {
                DateTime::parse_from_rfc3339(trimmed)
                    .ok()
                    .and_then(|date| u64::try_from(date.timestamp_millis()).ok())
            })
        }
        _ => None,
    }
}

fn compact_raw_item_json(source_kind: &str, object: &Map<String, Value>) -> CappedString {
    let mut compact = Map::new();
    for key in allowed_raw_keys(source_kind) {
        let Some(value) = object.get(*key) else {
            continue;
        };
        if let Some(value) = sanitize_raw_value(key, value) {
            compact.insert((*key).to_string(), value);
        }
    }
    let raw = Value::Object(compact);
    let Ok(serialized) = serde_json::to_string(&raw) else {
        return CappedString {
            value: None,
            truncated: false,
        };
    };
    let (value, truncated) = truncate_utf8_bytes(&serialized, RAW_JSON_BYTES);
    CappedString {
        value: Some(value),
        truncated,
    }
}

fn allowed_raw_keys(source_kind: &str) -> &'static [&'static str] {
    match source_kind {
        "telegram" => &[
            "at",
            "keyword",
            "text",
            "textTruncated",
            "textOriginalLength",
            "textLimit",
            "link",
            "ownerLink",
            "id",
            "sender",
            "time",
            "media",
            "mode",
        ],
        _ => &["id", "at", "keyword", "text", "link", "mode", "media"],
    }
}

fn sanitize_raw_value(key: &str, value: &Value) -> Option<Value> {
    match value {
        Value::Null => Some(Value::Null),
        Value::Bool(_) | Value::Number(_) => Some(value.clone()),
        Value::String(text) => {
            let cap = match key {
                "text" => TEXT_CHARS,
                "link" | "ownerLink" => LINK_CHARS,
                "keyword" => KEYWORD_CHARS,
                _ => GENERIC_RAW_STRING_CHARS,
            };
            Some(Value::String(truncate_chars(text.trim(), cap).0))
        }
        Value::Array(items) => Some(Value::Array(
            items
                .iter()
                .take(100)
                .filter_map(|item| sanitize_nested_raw_value(item))
                .collect(),
        )),
        Value::Object(object) => {
            let mut next = Map::new();
            for (nested_key, nested_value) in object {
                if is_post_intent_key(nested_key) {
                    continue;
                }
                if let Some(value) = sanitize_nested_raw_value(nested_value) {
                    next.insert(nested_key.clone(), value);
                }
            }
            Some(Value::Object(next))
        }
    }
}

fn sanitize_nested_raw_value(value: &Value) -> Option<Value> {
    match value {
        Value::Null => Some(Value::Null),
        Value::Bool(_) | Value::Number(_) => Some(value.clone()),
        Value::String(text) => Some(Value::String(
            truncate_chars(text.trim(), GENERIC_RAW_STRING_CHARS).0,
        )),
        Value::Array(items) => Some(Value::Array(
            items
                .iter()
                .take(100)
                .filter_map(|item| sanitize_nested_raw_value(item))
                .collect(),
        )),
        Value::Object(object) => {
            let mut next = Map::new();
            for (key, nested_value) in object {
                if is_post_intent_key(key) {
                    continue;
                }
                if let Some(value) = sanitize_nested_raw_value(nested_value) {
                    next.insert(key.clone(), value);
                }
            }
            Some(Value::Object(next))
        }
    }
}

fn is_post_intent_key(key: &str) -> bool {
    key == "post_intent" || key == "postIntent"
}

fn capped_field(value: Option<&Value>, max_chars: usize) -> CappedString {
    let Some(value) = value.and_then(value_to_compact_string) else {
        return CappedString {
            value: None,
            truncated: false,
        };
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return CappedString {
            value: None,
            truncated: false,
        };
    }
    let (value, truncated) = truncate_chars(trimmed, max_chars);
    CappedString {
        value: Some(value),
        truncated,
    }
}

fn value_to_compact_string(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Null | Value::Array(_) | Value::Object(_) => None,
    }
}

fn normalize_source_kind(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    if value.is_empty() {
        return "unknown".into();
    }
    let capped: String = value.chars().take(32).collect();
    if capped
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        capped
    } else {
        "unknown".into()
    }
}

fn partition_group_id(raw_group_id: &str) -> String {
    let value = raw_group_id.trim();
    if is_safe_local_group_id(value) {
        value.to_string()
    } else {
        format!(
            "group_{}",
            hash_parts(&[if value.is_empty() {
                "unknown".into()
            } else {
                value.to_string()
            }])
        )
    }
}

fn is_safe_local_group_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.contains("://")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn local_source_item_id(
    source_kind: &str,
    group_id: &str,
    dedupe_method: &str,
    dedupe_key: &str,
) -> String {
    format!(
        "local_source_item_{}",
        hash_parts(&[
            source_kind.to_string(),
            group_id.to_string(),
            dedupe_method.to_string(),
            dedupe_key.to_string(),
        ])
    )
}

fn hash_parts(parts: &[String]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"v1");
    for part in parts {
        hasher.update(b"\0");
        hasher.update(part.as_bytes());
    }
    hex_lower(&hasher.finalize())
}

fn stable_text_hash(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    hex_lower(&hasher.finalize())
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn normalize_id(value: &str) -> String {
    value.trim().to_string()
}

fn normalize_link(value: &str) -> String {
    value.trim().to_string()
}

fn normalize_text(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(value: &str, max_chars: usize) -> (String, bool) {
    let mut truncated = false;
    let mut output = String::new();
    for (index, ch) in value.chars().enumerate() {
        if index >= max_chars {
            truncated = true;
            break;
        }
        output.push(ch);
    }
    (output, truncated)
}

fn truncate_utf8_bytes(value: &str, max_bytes: usize) -> (String, bool) {
    if value.len() <= max_bytes {
        return (value.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    (value[..end].to_string(), true)
}

fn bool_to_int(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

#[allow(dead_code)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum SourceHistoryReportAiFilter {
    #[default]
    All,
    Reviewed,
    Strong,
    Maybe,
    StrongMaybe,
    Weak,
    Reject,
    Unreviewed,
    Failed,
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub(crate) struct SourceHistoryReportFilter {
    pub ai_filter: SourceHistoryReportAiFilter,
    pub profile_id: Option<String>,
    pub source_kind: Option<String>,
    pub group_id: Option<String>,
    pub keyword: Option<String>,
    pub from_ms: Option<u64>,
    pub to_ms: Option<u64>,
    pub limit: usize,
    pub offset: usize,
}

impl Default for SourceHistoryReportFilter {
    fn default() -> Self {
        Self {
            ai_filter: SourceHistoryReportAiFilter::All,
            profile_id: None,
            source_kind: None,
            group_id: None,
            keyword: None,
            from_ms: None,
            to_ms: None,
            limit: REPORT_DEFAULT_LIMIT,
            offset: 0,
        }
    }
}

#[allow(dead_code)]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SourceHistoryReportSummary {
    pub all: u64,
    pub reviewed: u64,
    pub strong: u64,
    pub maybe: u64,
    pub weak: u64,
    pub reject: u64,
    pub unreviewed: u64,
    pub failed: u64,
}

#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SourceHistoryReportRow {
    pub source_item_id: String,
    pub source_kind: String,
    pub group_id: String,
    pub slot: Option<u8>,
    pub text: Option<String>,
    pub link: Option<String>,
    pub matched_keyword: Option<String>,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub seen_count: u64,
    pub ai_review_id: Option<String>,
    pub ai_status: Option<String>,
    pub ai_decision: Option<String>,
    pub ai_score: Option<u8>,
    pub ai_confidence: Option<String>,
    pub ai_reason: Option<String>,
    pub ai_profile_id: Option<String>,
    pub ai_provider_id: Option<String>,
    pub ai_model_id: Option<String>,
    pub ai_prompt_version: Option<String>,
    pub ai_reviewed_at_ms: Option<u64>,
}

#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SourceHistoryReportResult {
    pub summary: SourceHistoryReportSummary,
    pub rows: Vec<SourceHistoryReportRow>,
    pub has_more: bool,
}

#[allow(dead_code)]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SourceHistoryDeleteResult {
    pub deleted_count: u64,
}

#[derive(Clone, Debug)]
pub(crate) struct SourceHistoryCandidateReviewIntentFilter {
    pub profile_id: Option<String>,
    pub limit: usize,
}

impl Default for SourceHistoryCandidateReviewIntentFilter {
    fn default() -> Self {
        Self {
            profile_id: None,
            limit: CANDIDATE_REVIEW_INTENT_LIMIT_DEFAULT,
        }
    }
}

#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SourceHistoryCandidateReviewIntentRecord {
    pub intent_id: String,
    pub intent_hash: String,
    pub profile_id: String,
    pub intent_text: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub prompt_version: String,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub use_count: u64,
}

#[derive(Clone, Debug)]
pub(crate) struct SourceHistoryCandidateReviewIntentUpsert {
    pub profile_id: String,
    pub intent_text: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub prompt_version: String,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
    pub now_ms: u64,
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub(crate) struct SourceHistoryAiReviewUpsert {
    pub candidate_key: String,
    pub local_source_item_id: Option<String>,
    pub source_kind: String,
    pub group_id: String,
    pub profile_id: String,
    pub intent_hash: String,
    pub provider_id: String,
    pub model_id: String,
    pub prompt_version: String,
    pub generation_key: String,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
    pub status: String,
    pub decision: Option<String>,
    pub score: Option<i64>,
    pub confidence: Option<String>,
    pub reason: Option<String>,
    pub matched_facts: Value,
    pub missing_info: Value,
    pub risk_flags: Value,
    pub vertical_fields: Value,
    pub reviewed_at_ms: Option<u64>,
    pub now_ms: u64,
}

struct SanitizedAiReviewUpsert {
    review_id: String,
    review_key: String,
    candidate_key: String,
    local_source_item_id: Option<String>,
    source_kind: String,
    group_id: String,
    profile_id: String,
    intent_hash: String,
    provider_id: String,
    model_id: String,
    prompt_version: String,
    generation_key: String,
    strictness: Option<String>,
    review_preset_id: Option<String>,
    status: String,
    decision: Option<String>,
    score: Option<i64>,
    confidence: Option<String>,
    reason: Option<String>,
    matched_facts_json: String,
    missing_info_json: String,
    risk_flags_json: String,
    vertical_fields_json: String,
    reviewed_at_ms: Option<i64>,
    now_ms: i64,
}

#[allow(dead_code)]
pub(crate) fn source_history_ai_review_key(
    profile_id: &str,
    intent_hash: &str,
    provider_id: &str,
    model_id: &str,
    prompt_version: &str,
    strictness: Option<&str>,
    review_preset_id: Option<&str>,
) -> String {
    let canonical = [
        "v1".to_string(),
        canonical_required_key_part("profile", profile_id),
        canonical_required_key_part("intent", intent_hash),
        canonical_required_key_part("provider", provider_id),
        canonical_required_key_part("model", model_id),
        canonical_required_key_part("prompt", prompt_version),
        canonical_optional_key_part("strictness", strictness),
        canonical_optional_key_part("preset", review_preset_id),
    ]
    .join("|");
    hash_parts(&[canonical])
}

#[allow(dead_code)]
pub(crate) fn source_history_ai_review_id(candidate_key: &str, review_key: &str) -> String {
    format!(
        "review_{}",
        hash_parts(&[format!(
            "v1|candidate:{}|review:{}",
            canonical_value(candidate_key),
            canonical_value(review_key)
        )])
    )
}

#[allow(dead_code)]
pub(crate) fn upsert_ai_review_result(
    conn: &Connection,
    input: SourceHistoryAiReviewUpsert,
) -> Result<(String, String), String> {
    let item = sanitize_ai_review_upsert(input)?;
    conn.execute(
        r#"
        INSERT INTO ai_review_results (
            review_id, review_key, candidate_key, local_source_item_id,
            source_kind, group_id, profile_id, intent_hash,
            provider_id, model_id, prompt_version, generation_key,
            strictness, review_preset_id, status, decision, score, confidence, reason,
            matched_facts_json, missing_info_json, risk_flags_json, vertical_fields_json,
            reviewed_at_ms, created_at_ms, updated_at_ms
        )
        VALUES (
            ?1, ?2, ?3, ?4,
            ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12,
            ?13, ?14, ?15, ?16, ?17, ?18, ?19,
            ?20, ?21, ?22, ?23,
            ?24, ?25, ?26
        )
        ON CONFLICT(candidate_key, review_key) DO UPDATE SET
            local_source_item_id = COALESCE(excluded.local_source_item_id, ai_review_results.local_source_item_id),
            source_kind = excluded.source_kind,
            group_id = excluded.group_id,
            profile_id = excluded.profile_id,
            intent_hash = excluded.intent_hash,
            provider_id = excluded.provider_id,
            model_id = excluded.model_id,
            prompt_version = excluded.prompt_version,
            generation_key = excluded.generation_key,
            strictness = excluded.strictness,
            review_preset_id = excluded.review_preset_id,
            status = excluded.status,
            decision = excluded.decision,
            score = excluded.score,
            confidence = excluded.confidence,
            reason = excluded.reason,
            matched_facts_json = excluded.matched_facts_json,
            missing_info_json = excluded.missing_info_json,
            risk_flags_json = excluded.risk_flags_json,
            vertical_fields_json = excluded.vertical_fields_json,
            reviewed_at_ms = COALESCE(excluded.reviewed_at_ms, ai_review_results.reviewed_at_ms),
            updated_at_ms = excluded.updated_at_ms
        "#,
        params![
            item.review_id,
            item.review_key,
            item.candidate_key,
            item.local_source_item_id,
            item.source_kind,
            item.group_id,
            item.profile_id,
            item.intent_hash,
            item.provider_id,
            item.model_id,
            item.prompt_version,
            item.generation_key,
            item.strictness,
            item.review_preset_id,
            item.status,
            item.decision,
            item.score,
            item.confidence,
            item.reason,
            item.matched_facts_json,
            item.missing_info_json,
            item.risk_flags_json,
            item.vertical_fields_json,
            item.reviewed_at_ms,
            item.now_ms,
            item.now_ms,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok((item.review_id, item.review_key))
}

#[allow(dead_code)]
pub(crate) fn query_source_history_report(
    conn: &Connection,
    filter: &SourceHistoryReportFilter,
) -> Result<SourceHistoryReportResult, String> {
    let summary = query_source_history_report_summary(conn, filter)?;
    let mut rows = query_source_history_report_rows(conn, filter)?;
    let limit = normalized_report_limit(filter);
    let has_more = rows.len() > limit;
    if has_more {
        rows.truncate(limit);
    }
    Ok(SourceHistoryReportResult {
        summary,
        rows,
        has_more,
    })
}

#[allow(dead_code)]
pub(crate) fn delete_source_history_report_matches(
    conn: &mut Connection,
    source_item_ids: Vec<String>,
    deleted_at_ms: u64,
) -> Result<SourceHistoryDeleteResult, String> {
    let ids = sanitize_source_history_delete_ids(source_item_ids)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut deleted_count = 0_u64;
    for id in ids {
        tx.execute(
            r#"
            INSERT INTO source_history_deleted_items (source_item_id, deleted_at_ms)
            SELECT id, ?2 FROM source_history_items WHERE id = ?1
            ON CONFLICT(source_item_id) DO UPDATE SET deleted_at_ms = excluded.deleted_at_ms
            "#,
            params![id, u64_to_i64_saturating(deleted_at_ms)],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM ai_review_results WHERE local_source_item_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        deleted_count += tx
            .execute(
                "DELETE FROM source_history_items WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())? as u64;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(SourceHistoryDeleteResult { deleted_count })
}

#[allow(dead_code)]
pub(crate) fn query_source_history_report_summary(
    conn: &Connection,
    filter: &SourceHistoryReportFilter,
) -> Result<SourceHistoryReportSummary, String> {
    let mut params = Vec::new();
    let latest_cte = latest_ai_review_cte(filter, &mut params);
    let source_where = source_report_where_clause(filter, &mut params);
    let sql = format!(
        r#"
        WITH {latest_cte}
        SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN ai.status = 'reviewed' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.status = 'reviewed' AND ai.decision = 'strong' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.status = 'reviewed' AND ai.decision = 'maybe' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.status = 'reviewed' AND ai.decision = 'weak' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.status = 'reviewed' AND ai.decision = 'reject' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.review_id IS NULL THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN ai.status = 'failed' THEN 1 ELSE 0 END), 0)
        FROM source_history_items s
        LEFT JOIN latest_ai_reviews ai ON ai.local_source_item_id = s.id
        {source_where}
        "#
    );
    conn.query_row(&sql, rusqlite::params_from_iter(params.iter()), |row| {
        Ok(SourceHistoryReportSummary {
            all: row.get::<_, i64>(0)? as u64,
            reviewed: row.get::<_, i64>(1)? as u64,
            strong: row.get::<_, i64>(2)? as u64,
            maybe: row.get::<_, i64>(3)? as u64,
            weak: row.get::<_, i64>(4)? as u64,
            reject: row.get::<_, i64>(5)? as u64,
            unreviewed: row.get::<_, i64>(6)? as u64,
            failed: row.get::<_, i64>(7)? as u64,
        })
    })
    .map_err(|e| e.to_string())
}

#[allow(dead_code)]
pub(crate) fn query_source_history_report_rows(
    conn: &Connection,
    filter: &SourceHistoryReportFilter,
) -> Result<Vec<SourceHistoryReportRow>, String> {
    let mut params = Vec::new();
    let latest_cte = latest_ai_review_cte(filter, &mut params);
    let source_where = source_report_where_clause(filter, &mut params);
    let ai_filter = ai_report_filter_clause(filter.ai_filter);
    params.push(SqlValue::Integer(
        (normalized_report_limit(filter) + 1) as i64,
    ));
    params.push(SqlValue::Integer(
        filter.offset.min(i64::MAX as usize) as i64
    ));
    let sql = format!(
        r#"
        WITH {latest_cte}
        SELECT
            s.id, s.source_kind, s.group_id, s.slot, s.text, s.link, s.matched_keyword,
            s.first_seen_ms, s.last_seen_ms, s.seen_count,
            ai.review_id, ai.status, ai.decision, ai.score, ai.confidence, ai.reason,
            ai.profile_id, ai.provider_id, ai.model_id, ai.prompt_version, ai.reviewed_at_ms
        FROM source_history_items s
        LEFT JOIN latest_ai_reviews ai ON ai.local_source_item_id = s.id
        {source_where}
        {ai_filter}
        {order_by}
        LIMIT ? OFFSET ?
        "#,
        order_by = report_order_clause(filter.ai_filter)
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(params.iter()), |row| {
            Ok(SourceHistoryReportRow {
                source_item_id: row.get(0)?,
                source_kind: row.get(1)?,
                group_id: row.get(2)?,
                slot: row
                    .get::<_, Option<i64>>(3)?
                    .and_then(|value| u8::try_from(value).ok()),
                text: row.get(4)?,
                link: row.get(5)?,
                matched_keyword: row.get(6)?,
                first_seen_ms: row.get::<_, i64>(7)?.max(0) as u64,
                last_seen_ms: row.get::<_, i64>(8)?.max(0) as u64,
                seen_count: row.get::<_, i64>(9)?.max(0) as u64,
                ai_review_id: row.get(10)?,
                ai_status: row.get(11)?,
                ai_decision: row.get(12)?,
                ai_score: row
                    .get::<_, Option<i64>>(13)?
                    .and_then(|value| u8::try_from(value).ok()),
                ai_confidence: row.get(14)?,
                ai_reason: row.get(15)?,
                ai_profile_id: row.get(16)?,
                ai_provider_id: row.get(17)?,
                ai_model_id: row.get(18)?,
                ai_prompt_version: row.get(19)?,
                ai_reviewed_at_ms: row
                    .get::<_, Option<i64>>(20)?
                    .map(|value| value.max(0) as u64),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[allow(dead_code)]
pub(crate) fn upsert_candidate_review_intent(
    conn: &Connection,
    input: SourceHistoryCandidateReviewIntentUpsert,
) -> Result<SourceHistoryCandidateReviewIntentRecord, String> {
    let intent_text =
        truncate_chars(input.intent_text.trim(), CANDIDATE_REVIEW_INTENT_TEXT_CHARS).0;
    if intent_text.is_empty() {
        return Err("Candidate Review intent is empty.".into());
    }
    let profile_id = normalize_required_report_metadata(
        &input.profile_id,
        AI_REVIEW_METADATA_CHARS,
        "profile_id",
    )?;
    let provider_id =
        normalize_optional_filter_value(input.provider_id.as_deref(), AI_REVIEW_METADATA_CHARS);
    let model_id =
        normalize_optional_filter_value(input.model_id.as_deref(), AI_REVIEW_METADATA_CHARS);
    let prompt_version = normalize_required_report_metadata(
        &input.prompt_version,
        AI_REVIEW_METADATA_CHARS,
        "prompt_version",
    )?;
    let strictness =
        normalize_optional_filter_value(input.strictness.as_deref(), AI_REVIEW_METADATA_CHARS);
    let review_preset_id = normalize_optional_filter_value(
        input.review_preset_id.as_deref(),
        AI_REVIEW_METADATA_CHARS,
    );
    let intent_hash = stable_text_hash(&normalize_text(&intent_text));
    let intent_id = format!(
        "candidate_review_intent_{}",
        hash_parts(&[
            profile_id.clone(),
            intent_hash.clone(),
            provider_id.clone().unwrap_or_else(|| "<null>".into()),
            model_id.clone().unwrap_or_else(|| "<null>".into()),
            prompt_version.clone(),
            strictness.clone().unwrap_or_else(|| "<null>".into()),
            review_preset_id.clone().unwrap_or_else(|| "<null>".into()),
        ])
    );
    let intent_id_for_query = intent_id.clone();
    let now_ms = u64_to_i64_saturating(input.now_ms);
    conn.execute(
        r#"
        INSERT INTO candidate_review_intents (
            intent_id, intent_hash, profile_id, intent_text,
            provider_id, model_id, prompt_version, strictness, review_preset_id,
            created_at_ms, updated_at_ms, use_count
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1)
        ON CONFLICT(intent_id) DO UPDATE SET
            intent_text = excluded.intent_text,
            provider_id = excluded.provider_id,
            model_id = excluded.model_id,
            prompt_version = excluded.prompt_version,
            strictness = excluded.strictness,
            review_preset_id = excluded.review_preset_id,
            updated_at_ms = excluded.updated_at_ms,
            use_count = candidate_review_intents.use_count + 1
        "#,
        params![
            intent_id,
            intent_hash,
            profile_id,
            intent_text,
            provider_id,
            model_id,
            prompt_version,
            strictness,
            review_preset_id,
            now_ms,
        ],
    )
    .map_err(|e| e.to_string())?;
    candidate_review_intent_by_id(conn, &intent_id_for_query)
}

#[allow(dead_code)]
pub(crate) fn list_candidate_review_intents(
    conn: &Connection,
    filter: &SourceHistoryCandidateReviewIntentFilter,
) -> Result<Vec<SourceHistoryCandidateReviewIntentRecord>, String> {
    let mut params = Vec::new();
    let mut where_clause = String::new();
    if let Some(profile_id) =
        normalize_optional_filter_value(filter.profile_id.as_deref(), AI_REVIEW_METADATA_CHARS)
    {
        where_clause = "WHERE profile_id = ?".into();
        params.push(SqlValue::Text(profile_id));
    }
    params.push(SqlValue::Integer(
        normalized_candidate_review_intent_limit(filter) as i64,
    ));
    let sql = format!(
        r#"
        SELECT intent_id, intent_hash, profile_id, intent_text,
               provider_id, model_id, prompt_version, strictness, review_preset_id,
               created_at_ms, updated_at_ms, use_count
        FROM candidate_review_intents
        {where_clause}
        ORDER BY updated_at_ms DESC, intent_id DESC
        LIMIT ?
        "#
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            rusqlite::params_from_iter(params.iter()),
            candidate_review_intent_from_row,
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

fn candidate_review_intent_by_id(
    conn: &Connection,
    intent_id: &str,
) -> Result<SourceHistoryCandidateReviewIntentRecord, String> {
    conn.query_row(
        r#"
        SELECT intent_id, intent_hash, profile_id, intent_text,
               provider_id, model_id, prompt_version, strictness, review_preset_id,
               created_at_ms, updated_at_ms, use_count
        FROM candidate_review_intents
        WHERE intent_id = ?1
        "#,
        params![intent_id],
        candidate_review_intent_from_row,
    )
    .map_err(|e| e.to_string())
}

fn candidate_review_intent_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<SourceHistoryCandidateReviewIntentRecord> {
    Ok(SourceHistoryCandidateReviewIntentRecord {
        intent_id: row.get(0)?,
        intent_hash: row.get(1)?,
        profile_id: row.get(2)?,
        intent_text: row.get(3)?,
        provider_id: row.get(4)?,
        model_id: row.get(5)?,
        prompt_version: row.get(6)?,
        strictness: row.get(7)?,
        review_preset_id: row.get(8)?,
        created_at_ms: row.get::<_, i64>(9)?.max(0) as u64,
        updated_at_ms: row.get::<_, i64>(10)?.max(0) as u64,
        use_count: row.get::<_, i64>(11)?.max(0) as u64,
    })
}

fn normalized_candidate_review_intent_limit(
    filter: &SourceHistoryCandidateReviewIntentFilter,
) -> usize {
    if filter.limit == 0 {
        CANDIDATE_REVIEW_INTENT_LIMIT_DEFAULT
    } else {
        filter.limit.min(CANDIDATE_REVIEW_INTENT_LIMIT_MAX)
    }
}

fn sanitize_ai_review_upsert(
    input: SourceHistoryAiReviewUpsert,
) -> Result<SanitizedAiReviewUpsert, String> {
    let candidate_key = normalize_required_report_metadata(
        &input.candidate_key,
        AI_REVIEW_KEY_CHARS,
        "candidate key",
    )?;
    let local_source_item_id =
        normalize_optional_report_metadata(input.local_source_item_id.as_deref(), STABLE_ID_CHARS);
    let source_kind = normalize_source_kind(&input.source_kind);
    let group_id =
        normalize_required_report_metadata(&input.group_id, AI_REVIEW_METADATA_CHARS, "group id")?;
    let profile_id = normalize_required_report_metadata(
        &input.profile_id,
        AI_REVIEW_METADATA_CHARS,
        "profile id",
    )?;
    let intent_hash = normalize_required_report_metadata(
        &input.intent_hash,
        AI_REVIEW_METADATA_CHARS,
        "intent hash",
    )?;
    let provider_id = normalize_required_report_metadata(
        &input.provider_id,
        AI_REVIEW_METADATA_CHARS,
        "provider id",
    )?;
    let model_id =
        normalize_required_report_metadata(&input.model_id, AI_REVIEW_METADATA_CHARS, "model id")?;
    let prompt_version = normalize_required_report_metadata(
        &input.prompt_version,
        AI_REVIEW_METADATA_CHARS,
        "prompt version",
    )?;
    let generation_key = normalize_required_report_metadata(
        &input.generation_key,
        AI_REVIEW_METADATA_CHARS,
        "generation key",
    )?;
    let strictness =
        normalize_optional_report_metadata(input.strictness.as_deref(), AI_REVIEW_METADATA_CHARS);
    let review_preset_id = normalize_optional_report_metadata(
        input.review_preset_id.as_deref(),
        AI_REVIEW_METADATA_CHARS,
    );
    let status = normalize_ai_review_status(&input.status)?;
    let decision = normalize_ai_review_decision_for_storage(input.decision.as_deref())?;
    let confidence = normalize_ai_review_confidence(input.confidence.as_deref())?;
    let score = validate_ai_review_score(input.score)?;
    if status == "reviewed" && (decision.is_none() || score.is_none()) {
        return Err("Reviewed AI results require decision and score.".into());
    }
    let reason =
        normalize_optional_report_metadata(input.reason.as_deref(), AI_REVIEW_REASON_CHARS);
    let review_key = source_history_ai_review_key(
        &profile_id,
        &intent_hash,
        &provider_id,
        &model_id,
        &prompt_version,
        strictness.as_deref(),
        review_preset_id.as_deref(),
    );
    let review_id = source_history_ai_review_id(&candidate_key, &review_key);
    Ok(SanitizedAiReviewUpsert {
        review_id,
        review_key,
        candidate_key,
        local_source_item_id,
        source_kind,
        group_id,
        profile_id,
        intent_hash,
        provider_id,
        model_id,
        prompt_version,
        generation_key,
        strictness,
        review_preset_id,
        status,
        decision,
        score,
        confidence,
        reason,
        matched_facts_json: sanitize_review_json_array(&input.matched_facts),
        missing_info_json: sanitize_review_json_array(&input.missing_info),
        risk_flags_json: sanitize_review_json_array(&input.risk_flags),
        vertical_fields_json: sanitize_review_json_object(&input.vertical_fields),
        reviewed_at_ms: input.reviewed_at_ms.map(u64_to_i64_saturating),
        now_ms: u64_to_i64_saturating(input.now_ms),
    })
}

fn canonical_required_key_part(label: &str, value: &str) -> String {
    format!("{label}:{}", canonical_value(value))
}

fn canonical_optional_key_part(label: &str, value: Option<&str>) -> String {
    match value {
        None => format!("{label}:<null>"),
        Some(value) => {
            let value = truncate_chars(value.trim(), AI_REVIEW_KEY_CHARS).0;
            if value.is_empty() {
                format!("{label}:<empty>")
            } else {
                format!("{label}:{}", canonical_value(&value))
            }
        }
    }
}

fn canonical_value(value: &str) -> String {
    let value = truncate_chars(value.trim(), AI_REVIEW_KEY_CHARS).0;
    format!("{}:{value}", value.len())
}

fn normalize_required_report_metadata(
    value: &str,
    max_chars: usize,
    label: &str,
) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(format!("{label} is required."));
    }
    Ok(truncate_chars(value, max_chars).0)
}

fn normalize_optional_report_metadata(value: Option<&str>, max_chars: usize) -> Option<String> {
    value.map(|value| truncate_chars(value.trim(), max_chars).0)
}

fn normalize_ai_review_status(value: &str) -> Result<String, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "reviewed" => Ok("reviewed".into()),
        "failed" => Ok("failed".into()),
        _ => Err("AI review status is invalid.".into()),
    }
}

fn normalize_ai_review_decision_for_storage(value: Option<&str>) -> Result<Option<String>, String> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        None => Ok(None),
        Some(value) if value.eq_ignore_ascii_case("strong") => Ok(Some("strong".into())),
        Some(value) if value.eq_ignore_ascii_case("maybe") => Ok(Some("maybe".into())),
        Some(value) if value.eq_ignore_ascii_case("weak") => Ok(Some("weak".into())),
        Some(value) if value.eq_ignore_ascii_case("reject") => Ok(Some("reject".into())),
        Some(_) => Err("AI review decision is invalid.".into()),
    }
}

fn normalize_ai_review_confidence(value: Option<&str>) -> Result<Option<String>, String> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        None => Ok(None),
        Some(value) if value.eq_ignore_ascii_case("high") => Ok(Some("high".into())),
        Some(value) if value.eq_ignore_ascii_case("medium") => Ok(Some("medium".into())),
        Some(value) if value.eq_ignore_ascii_case("low") => Ok(Some("low".into())),
        Some(_) => Err("AI review confidence is invalid.".into()),
    }
}

fn validate_ai_review_score(value: Option<i64>) -> Result<Option<i64>, String> {
    match value {
        None => Ok(None),
        Some(value) if (0..=100).contains(&value) => Ok(Some(value)),
        Some(_) => Err("AI review score is invalid.".into()),
    }
}

fn sanitize_review_json_array(value: &Value) -> String {
    let sanitized = match value {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .take(AI_REVIEW_JSON_MAX_ITEMS)
                .filter_map(|item| sanitize_review_json_value(item, 0))
                .collect(),
        ),
        _ => Value::Array(Vec::new()),
    };
    serialize_bounded_review_json(sanitized, "[]")
}

fn sanitize_review_json_object(value: &Value) -> String {
    let sanitized = match value {
        Value::Object(object) => {
            let mut next = Map::new();
            for (key, value) in object.iter().take(AI_REVIEW_JSON_MAX_KEYS) {
                let key = truncate_chars(key.trim(), AI_REVIEW_METADATA_CHARS).0;
                if key.is_empty() {
                    continue;
                }
                if let Some(value) = sanitize_review_json_value(value, 0) {
                    next.insert(key, value);
                }
            }
            Value::Object(next)
        }
        _ => Value::Object(Map::new()),
    };
    serialize_bounded_review_json(sanitized, "{}")
}

fn sanitize_review_json_value(value: &Value, depth: usize) -> Option<Value> {
    if depth >= AI_REVIEW_JSON_MAX_DEPTH {
        return None;
    }
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => Some(value.clone()),
        Value::String(text) => Some(Value::String(
            truncate_chars(text.trim(), AI_REVIEW_JSON_STRING_CHARS).0,
        )),
        Value::Array(items) => Some(Value::Array(
            items
                .iter()
                .take(AI_REVIEW_JSON_MAX_ITEMS)
                .filter_map(|item| sanitize_review_json_value(item, depth + 1))
                .collect(),
        )),
        Value::Object(object) => {
            let mut next = Map::new();
            for (key, value) in object.iter().take(AI_REVIEW_JSON_MAX_KEYS) {
                let key = truncate_chars(key.trim(), AI_REVIEW_METADATA_CHARS).0;
                if key.is_empty() {
                    continue;
                }
                if let Some(value) = sanitize_review_json_value(value, depth + 1) {
                    next.insert(key, value);
                }
            }
            Some(Value::Object(next))
        }
    }
}

fn serialize_bounded_review_json(value: Value, fallback: &str) -> String {
    match serde_json::to_string(&value) {
        Ok(serialized) if serialized.len() <= AI_REVIEW_JSON_BYTES => serialized,
        _ => fallback.to_string(),
    }
}

fn latest_ai_review_cte(filter: &SourceHistoryReportFilter, params: &mut Vec<SqlValue>) -> String {
    let profile_clause =
        normalize_optional_filter_value(filter.profile_id.as_deref(), AI_REVIEW_METADATA_CHARS)
            .map(|profile_id| {
                params.push(SqlValue::Text(profile_id));
                " AND profile_id = ?"
            })
            .unwrap_or("");
    format!(
        r#"
        latest_ai_reviews AS (
            SELECT *
            FROM (
                SELECT
                    ai.*,
                    ROW_NUMBER() OVER (
                        PARTITION BY ai.local_source_item_id
                        ORDER BY
                            COALESCE(ai.reviewed_at_ms, ai.updated_at_ms) DESC,
                            ai.updated_at_ms DESC,
                            ai.created_at_ms DESC,
                            ai.review_id DESC
                    ) AS ai_rank
                FROM ai_review_results ai
                WHERE ai.local_source_item_id IS NOT NULL{profile_clause}
            )
            WHERE ai_rank = 1
        )
        "#
    )
}

fn source_report_where_clause(
    filter: &SourceHistoryReportFilter,
    params: &mut Vec<SqlValue>,
) -> String {
    let mut clauses = vec!["1 = 1".to_string()];
    if let Some(source_kind) = normalize_optional_filter_value(filter.source_kind.as_deref(), 32) {
        clauses.push("s.source_kind = ?".into());
        params.push(SqlValue::Text(normalize_source_kind(&source_kind)));
    }
    if let Some(group_id) =
        normalize_optional_filter_value(filter.group_id.as_deref(), AI_REVIEW_METADATA_CHARS)
    {
        clauses.push("s.group_id = ?".into());
        params.push(SqlValue::Text(group_id));
    }
    if let Some(keyword) = normalize_optional_filter_value(filter.keyword.as_deref(), KEYWORD_CHARS)
    {
        clauses.push("s.matched_keyword = ?".into());
        params.push(SqlValue::Text(keyword));
    }
    if let Some(from_ms) = filter.from_ms {
        clauses.push("s.last_seen_ms >= ?".into());
        params.push(SqlValue::Integer(u64_to_i64_saturating(from_ms)));
    }
    if let Some(to_ms) = filter.to_ms {
        clauses.push("s.last_seen_ms <= ?".into());
        params.push(SqlValue::Integer(u64_to_i64_saturating(to_ms)));
    }
    format!("WHERE {}", clauses.join(" AND "))
}

fn ai_report_filter_clause(filter: SourceHistoryReportAiFilter) -> &'static str {
    match filter {
        SourceHistoryReportAiFilter::All => "",
        SourceHistoryReportAiFilter::Reviewed => "AND ai.status = 'reviewed'",
        SourceHistoryReportAiFilter::Strong => {
            "AND ai.status = 'reviewed' AND ai.decision = 'strong'"
        }
        SourceHistoryReportAiFilter::Maybe => {
            "AND ai.status = 'reviewed' AND ai.decision = 'maybe'"
        }
        SourceHistoryReportAiFilter::StrongMaybe => {
            "AND ai.status = 'reviewed' AND ai.decision IN ('strong', 'maybe')"
        }
        SourceHistoryReportAiFilter::Weak => "AND ai.status = 'reviewed' AND ai.decision = 'weak'",
        SourceHistoryReportAiFilter::Reject => {
            "AND ai.status = 'reviewed' AND ai.decision = 'reject'"
        }
        SourceHistoryReportAiFilter::Unreviewed => "AND ai.review_id IS NULL",
        SourceHistoryReportAiFilter::Failed => "AND ai.status = 'failed'",
    }
}

fn report_order_clause(filter: SourceHistoryReportAiFilter) -> &'static str {
    match filter {
        SourceHistoryReportAiFilter::All
        | SourceHistoryReportAiFilter::Reviewed
        | SourceHistoryReportAiFilter::Strong
        | SourceHistoryReportAiFilter::Maybe
        | SourceHistoryReportAiFilter::StrongMaybe
        | SourceHistoryReportAiFilter::Weak
        | SourceHistoryReportAiFilter::Reject => {
            r#"
            ORDER BY
                CASE
                    WHEN ai.status = 'reviewed' AND ai.decision = 'strong' THEN 0
                    WHEN ai.status = 'reviewed' AND ai.decision = 'maybe' THEN 1
                    WHEN ai.review_id IS NULL THEN 2
                    WHEN ai.status = 'reviewed' AND ai.decision = 'weak' THEN 3
                    WHEN ai.status = 'reviewed' AND ai.decision = 'reject' THEN 4
                    WHEN ai.status = 'failed' THEN 5
                    ELSE 6
                END ASC,
                ai.score DESC,
                s.last_seen_ms DESC,
                s.id DESC
            "#
        }
        _ => "ORDER BY s.last_seen_ms DESC, s.id DESC",
    }
}

fn normalized_report_limit(filter: &SourceHistoryReportFilter) -> usize {
    if filter.limit == 0 {
        REPORT_DEFAULT_LIMIT
    } else {
        filter.limit.min(REPORT_MAX_LIMIT)
    }
}

fn sanitize_source_history_delete_ids(source_item_ids: Vec<String>) -> Result<Vec<String>, String> {
    if source_item_ids.len() > DELETE_REPORT_MAX_IDS {
        return Err(format!(
            "Select {DELETE_REPORT_MAX_IDS} or fewer saved matches to delete."
        ));
    }
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for value in source_item_ids {
        let id = value.trim().to_string();
        if id.is_empty() {
            continue;
        }
        if !is_safe_source_item_id(&id) {
            return Err("Saved match id is invalid.".into());
        }
        if seen.insert(id.clone()) {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return Err("Select at least one saved match to delete.".into());
    }
    Ok(ids)
}

fn is_safe_source_item_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= SOURCE_ITEM_ID_CHARS
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b':'))
}

fn normalize_optional_filter_value(value: Option<&str>, max_chars: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| truncate_chars(value, max_chars).0)
}

fn u64_to_i64_saturating(value: u64) -> i64 {
    value.min(i64::MAX as u64) as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::OptionalExtension;
    use std::fs;

    fn temp_db_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "source-history-test-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join("source-history.sqlite")
    }

    fn open_test_db(name: &str) -> (PathBuf, Connection) {
        let path = temp_db_path(name);
        let conn = open_or_init(&path).unwrap();
        (path, conn)
    }

    fn ingest_recent(
        conn: &mut Connection,
        source_kind: &str,
        raw_group_id: &str,
        recent_matches: Value,
    ) -> usize {
        let batch = SourceHistoryIngestBatch::from_recent_matches(
            source_kind,
            raw_group_id,
            Some(7),
            &recent_matches,
        )
        .unwrap();
        ingest_batch(conn, batch).unwrap()
    }

    fn table_columns(conn: &Connection, table: &str) -> Vec<(String, String)> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        stmt.query_map([], |row| Ok((row.get(1)?, row.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    fn insert_source_item(
        conn: &Connection,
        id: &str,
        source_kind: &str,
        group_id: &str,
        text: &str,
        keyword: &str,
        last_seen_ms: u64,
    ) {
        conn.execute(
            r#"
            INSERT INTO source_history_items (
                id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                first_seen_ms, last_seen_ms, seen_count,
                text, text_truncated, link, link_truncated,
                matched_keyword, matched_keyword_truncated,
                raw_item_json, raw_item_json_truncated
            )
            VALUES (?1, ?2, ?3, 7, ?1, 'source_item_id',
                1, ?4, 3, ?5, 0, ?6, 0, ?7, 0, NULL, 0)
            "#,
            params![
                id,
                source_kind,
                group_id,
                last_seen_ms as i64,
                text,
                format!("https://example.test/{id}"),
                keyword,
            ],
        )
        .unwrap();
    }

    fn review_upsert(
        local_source_item_id: Option<&str>,
        candidate_key: &str,
        profile_id: &str,
        intent_hash: &str,
        prompt_version: &str,
        status: &str,
        decision: Option<&str>,
        score: Option<i64>,
        now_ms: u64,
    ) -> SourceHistoryAiReviewUpsert {
        SourceHistoryAiReviewUpsert {
            candidate_key: candidate_key.into(),
            local_source_item_id: local_source_item_id.map(str::to_string),
            source_kind: "telegram".into(),
            group_id: "g1".into(),
            profile_id: profile_id.into(),
            intent_hash: intent_hash.into(),
            provider_id: "provider_1".into(),
            model_id: "model_1".into(),
            prompt_version: prompt_version.into(),
            generation_key: format!("generation_{intent_hash}_{prompt_version}"),
            strictness: None,
            review_preset_id: None,
            status: status.into(),
            decision: decision.map(str::to_string),
            score,
            confidence: (status == "reviewed").then(|| "high".into()),
            reason: Some(format!("{decision:?} reason")),
            matched_facts: serde_json::json!([
                {
                    "field": "rentOrPrice",
                    "value": "$4000",
                    "evidence": "Listed as $4000"
                }
            ]),
            missing_info: serde_json::json!(["deposit"]),
            risk_flags: serde_json::json!([]),
            vertical_fields: serde_json::json!({"housingArrangement": "entire_apartment"}),
            reviewed_at_ms: (status == "reviewed").then_some(now_ms),
            now_ms,
        }
    }

    fn sample_batch() -> SourceHistoryIngestBatch {
        SourceHistoryIngestBatch {
            source_kind: "telegram".into(),
            raw_group_id: "g_local".into(),
            slot: Some(1),
            observed_at_ms: 1,
            items: vec![SourceHistoryIngestItem {
                observed_at_ms: 1,
                stable_id: Some("1".into()),
                dedupe_link: None,
                text: Some("hello".into()),
                text_truncated: false,
                link: None,
                link_truncated: false,
                matched_keyword: None,
                matched_keyword_truncated: false,
                raw_item_json: None,
                raw_item_json_truncated: false,
            }],
        }
    }

    #[test]
    fn schema_initializes_idempotently_with_delete_journal() {
        let (path, conn) = open_test_db("schema");
        drop(conn);
        let conn = open_or_init(&path).unwrap();
        let user_version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(user_version, SCHEMA_VERSION);
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_ascii_lowercase(), "delete");
        let busy_timeout_ms: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(busy_timeout_ms, BUSY_TIMEOUT.as_millis() as i64);
        assert!(!path.with_extension("sqlite-wal").exists());
        let ai_table: String = conn
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_review_results'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(ai_table, "ai_review_results");
        let index_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name LIKE 'ai_review_results_%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(index_count >= 4);
    }

    #[test]
    fn old_db_migrates_ai_review_table_without_source_history_ai_columns() {
        let path = temp_db_path("old-db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE source_history_items (
                    id TEXT PRIMARY KEY,
                    source_kind TEXT NOT NULL,
                    group_id TEXT NOT NULL,
                    slot INTEGER,
                    dedupe_key TEXT NOT NULL,
                    dedupe_method TEXT NOT NULL,
                    first_seen_ms INTEGER NOT NULL,
                    last_seen_ms INTEGER NOT NULL,
                    seen_count INTEGER NOT NULL,
                    text TEXT,
                    text_truncated INTEGER NOT NULL DEFAULT 0,
                    link TEXT,
                    link_truncated INTEGER NOT NULL DEFAULT 0,
                    matched_keyword TEXT,
                    matched_keyword_truncated INTEGER NOT NULL DEFAULT 0,
                    raw_item_json TEXT,
                    raw_item_json_truncated INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(source_kind, group_id, dedupe_method, dedupe_key)
                );
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
        }

        let conn = open_or_init(&path).unwrap();
        let source_id_type = table_columns(&conn, "source_history_items")
            .into_iter()
            .find(|(name, _)| name == "id")
            .unwrap()
            .1;
        let local_source_type = table_columns(&conn, "ai_review_results")
            .into_iter()
            .find(|(name, _)| name == "local_source_item_id")
            .unwrap()
            .1;
        assert_eq!(source_id_type.to_ascii_uppercase(), "TEXT");
        assert_eq!(
            local_source_type.to_ascii_uppercase(),
            source_id_type.to_ascii_uppercase()
        );

        let source_columns: Vec<String> = table_columns(&conn, "source_history_items")
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert!(!source_columns.iter().any(|name| name.starts_with("ai_")));
        assert!(!source_columns.iter().any(|name| name.contains("review")));
        let user_version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(user_version, SCHEMA_VERSION);
    }

    #[test]
    fn old_db_missing_matched_keyword_repairs_and_report_query_works() {
        let path = temp_db_path("old-db-missing-matched-keyword");
        let now = now_ms() as i64;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE source_history_items (
                    id TEXT PRIMARY KEY,
                    source_kind TEXT NOT NULL,
                    group_id TEXT NOT NULL,
                    slot INTEGER,
                    dedupe_key TEXT NOT NULL,
                    dedupe_method TEXT NOT NULL,
                    first_seen_ms INTEGER NOT NULL,
                    last_seen_ms INTEGER NOT NULL,
                    seen_count INTEGER NOT NULL,
                    text TEXT,
                    text_truncated INTEGER NOT NULL DEFAULT 0,
                    link TEXT,
                    link_truncated INTEGER NOT NULL DEFAULT 0,
                    raw_item_json TEXT,
                    raw_item_json_truncated INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(source_kind, group_id, dedupe_method, dedupe_key)
                );
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
            conn.execute(
                r#"
                INSERT INTO source_history_items (
                    id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                    first_seen_ms, last_seen_ms, seen_count,
                    text, text_truncated, link, link_truncated,
                    raw_item_json, raw_item_json_truncated
                ) VALUES (
                    'legacy_1', 'legacy_source', 'g1', 1, 'dedupe_1', 'source_item_id',
                    ?1, ?2, 2,
                    'Legacy saved match', 0, 'https://example.test/legacy', 0,
                    '{"id":"legacy"}', 0
                )
                "#,
                params![now.saturating_sub(1_000), now],
            )
            .unwrap();
        }

        let conn = open_or_init(&path).unwrap();
        let source_columns: Vec<String> = table_columns(&conn, "source_history_items")
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert!(source_columns.iter().any(|name| name == "matched_keyword"));
        assert!(source_columns
            .iter()
            .any(|name| name == "matched_keyword_truncated"));
        assert!(!source_columns.iter().any(|name| name.starts_with("ai_")));
        assert!(!source_columns.iter().any(|name| name.contains("review")));

        let report =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(report.summary.all, 1);
        assert_eq!(report.rows.len(), 1);
        assert_eq!(report.rows[0].source_item_id, "legacy_1");
        assert_eq!(report.rows[0].source_kind, "legacy_source");
        assert_eq!(report.rows[0].group_id, "g1");
        assert_eq!(report.rows[0].text.as_deref(), Some("Legacy saved match"));
        assert_eq!(
            report.rows[0].link.as_deref(),
            Some("https://example.test/legacy")
        );
        assert_eq!(report.rows[0].seen_count, 2);
        assert_eq!(report.rows[0].matched_keyword, None);

        migrate(&conn).unwrap();
        let repaired_columns = table_columns(&conn, "source_history_items");
        let matched_keyword_count = repaired_columns
            .iter()
            .filter(|(name, _)| name == "matched_keyword")
            .count();
        assert_eq!(matched_keyword_count, 1);
        let row: (String, String, String, String, i64) = conn
            .query_row(
                "SELECT source_kind, group_id, text, link, seen_count FROM source_history_items WHERE id = 'legacy_1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (
                "legacy_source".into(),
                "g1".into(),
                "Legacy saved match".into(),
                "https://example.test/legacy".into(),
                2,
            )
        );
    }

    #[test]
    fn old_db_with_legacy_dedupe_unique_index_ingests_after_repair() {
        let path = temp_db_path("old-db-legacy-dedupe-index");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE source_history_items (
                    id TEXT PRIMARY KEY,
                    source_kind TEXT NOT NULL,
                    group_id TEXT NOT NULL,
                    slot INTEGER,
                    dedupe_key TEXT NOT NULL,
                    dedupe_method TEXT NOT NULL,
                    first_seen_ms INTEGER NOT NULL,
                    last_seen_ms INTEGER NOT NULL,
                    seen_count INTEGER NOT NULL,
                    text TEXT,
                    link TEXT,
                    raw_item_json TEXT,
                    raw_item_json_truncated INTEGER NOT NULL DEFAULT 0,
                    text_truncated INTEGER NOT NULL DEFAULT 0,
                    link_truncated INTEGER NOT NULL DEFAULT 0,
                    matched_keyword TEXT,
                    matched_keyword_truncated INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(source_kind, group_id, dedupe_key)
                );
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
        }

        let mut conn = open_or_init(&path).unwrap();
        let index_sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'source_history_items_dedupe_method_key_idx'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(index_sql.contains("dedupe_method"));

        ingest_recent(
            &mut conn,
            "telegram",
            "g1",
            serde_json::json!([
                {
                    "id": "post_legacy_1",
                    "keyword": "apartment",
                    "text": "Legacy DB apartment",
                    "link": "https://example.test/post_legacy_1"
                }
            ]),
        );
        let report =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(report.summary.all, 1);
        assert_eq!(report.rows[0].text.as_deref(), Some("Legacy DB apartment"));
    }

    #[test]
    fn existing_db_with_matched_keyword_remains_unchanged_after_repair() {
        let path = temp_db_path("existing-db-matched-keyword");
        let now = now_ms() as i64;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE source_history_items (
                    id TEXT PRIMARY KEY,
                    source_kind TEXT NOT NULL,
                    group_id TEXT NOT NULL,
                    slot INTEGER,
                    dedupe_key TEXT NOT NULL,
                    dedupe_method TEXT NOT NULL,
                    first_seen_ms INTEGER NOT NULL,
                    last_seen_ms INTEGER NOT NULL,
                    seen_count INTEGER NOT NULL,
                    text TEXT,
                    text_truncated INTEGER NOT NULL DEFAULT 0,
                    link TEXT,
                    link_truncated INTEGER NOT NULL DEFAULT 0,
                    matched_keyword TEXT,
                    matched_keyword_truncated INTEGER NOT NULL DEFAULT 0,
                    raw_item_json TEXT,
                    raw_item_json_truncated INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(source_kind, group_id, dedupe_method, dedupe_key)
                );
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
            conn.execute(
                r#"
                INSERT INTO source_history_items (
                    id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                    first_seen_ms, last_seen_ms, seen_count,
                    text, text_truncated, link, link_truncated,
                    matched_keyword, matched_keyword_truncated,
                    raw_item_json, raw_item_json_truncated
                ) VALUES (
                    'existing_1', 'legacy_source', 'g1', 1, 'dedupe_1', 'source_item_id',
                    ?1, ?2, 3,
                    'Existing saved match', 0, 'https://example.test/existing', 0,
                    'rent', 0, '{"id":"existing"}', 0
                )
                "#,
                params![now.saturating_sub(1_000), now],
            )
            .unwrap();
        }

        let conn = open_or_init(&path).unwrap();
        migrate(&conn).unwrap();
        let columns = table_columns(&conn, "source_history_items");
        let matched_keyword_count = columns
            .iter()
            .filter(|(name, _)| name == "matched_keyword")
            .count();
        assert_eq!(matched_keyword_count, 1);
        let report = query_source_history_report(
            &conn,
            &SourceHistoryReportFilter {
                keyword: Some("rent".into()),
                ..SourceHistoryReportFilter::default()
            },
        )
        .unwrap();
        assert_eq!(report.summary.all, 1);
        assert_eq!(report.rows.len(), 1);
        assert_eq!(report.rows[0].source_item_id, "existing_1");
        assert_eq!(report.rows[0].matched_keyword.as_deref(), Some("rent"));
        assert_eq!(report.rows[0].text.as_deref(), Some("Existing saved match"));
        assert_eq!(
            report.rows[0].link.as_deref(),
            Some("https://example.test/existing")
        );
        assert_eq!(report.rows[0].seen_count, 3);
    }

    #[cfg(unix)]
    #[test]
    fn db_file_is_user_only_on_unix() {
        use std::os::unix::fs::PermissionsExt;

        let (path, _conn) = open_test_db("mode");
        let mode = fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn submit_ingest_drops_when_pending_failed_or_full() {
        let batch = sample_batch();
        let (pending, pending_rx) = SourceHistoryManager::for_test(STATE_PENDING, 1);
        assert!(!pending.submit_ingest(batch.clone()));
        assert!(pending_rx.try_recv().is_err());

        let (failed, failed_rx) = SourceHistoryManager::for_test(STATE_FAILED, 1);
        assert!(!failed.submit_ingest(batch.clone()));
        assert!(failed_rx.try_recv().is_err());

        let (ready, ready_rx) = SourceHistoryManager::for_test(STATE_READY, 1);
        assert!(ready.submit_ingest(batch.clone()));
        assert!(!ready.submit_ingest(batch));
        assert!(matches!(
            ready_rx.try_recv().unwrap(),
            WorkerMessage::Ingest(_)
        ));
    }

    #[test]
    fn submit_ai_review_result_uses_existing_worker_queue_gate() {
        let result = review_upsert(
            Some("source_1"),
            "candidate_1",
            "profile_default",
            "intent",
            "candidateReview.v1",
            "reviewed",
            Some("strong"),
            Some(90),
            100,
        );
        let (pending, pending_rx) = SourceHistoryManager::for_test(STATE_PENDING, 1);
        assert!(!pending.submit_ai_review_result(result.clone()));
        assert!(pending_rx.try_recv().is_err());

        let (ready, ready_rx) = SourceHistoryManager::for_test(STATE_READY, 1);
        assert!(ready.submit_ai_review_result(result));
        assert!(matches!(
            ready_rx.try_recv().unwrap(),
            WorkerMessage::AiReviewResult(_)
        ));
    }

    #[test]
    fn candidate_review_intents_route_through_existing_worker() {
        let path = temp_db_path("manager-intents");
        let manager = SourceHistoryManager::start(path);
        for _ in 0..50 {
            if manager
                .list_candidate_review_intents(SourceHistoryCandidateReviewIntentFilter::default())
                .is_ok()
            {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }

        let saved = manager
            .save_candidate_review_intent(SourceHistoryCandidateReviewIntentUpsert {
                profile_id: "profile_default".into(),
                intent_text: "find apartments under 5000".into(),
                provider_id: Some("provider_1".into()),
                model_id: Some("model_1".into()),
                prompt_version: "candidateReview.v1".into(),
                strictness: None,
                review_preset_id: None,
                now_ms: 100,
            })
            .unwrap();
        assert_eq!(saved.intent_text, "find apartments under 5000");
        let records = manager
            .list_candidate_review_intents(SourceHistoryCandidateReviewIntentFilter {
                profile_id: Some("profile_default".into()),
                limit: 10,
            })
            .unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].intent_text, "find apartments under 5000");
    }

    #[test]
    fn manager_query_report_matches_routes_through_existing_worker() {
        let path = temp_db_path("manager-query");
        let manager = SourceHistoryManager::start(path);
        for _ in 0..50 {
            if manager
                .query_report_matches(SourceHistoryReportFilter::default())
                .is_ok()
            {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        let batch = SourceHistoryIngestBatch::from_recent_matches(
            "telegram",
            "g1",
            Some(1),
            &serde_json::json!([
                {
                    "id": "post_1",
                    "text": "Apartment available",
                    "keyword": "rent",
                    "link": "https://example.test/post_1"
                }
            ]),
        )
        .unwrap();
        assert!(manager.submit_ingest(batch));
        let report = manager
            .query_report_matches(SourceHistoryReportFilter::default())
            .unwrap();
        assert_eq!(report.summary.all, 1);
        assert_eq!(report.rows.len(), 1);
        assert_eq!(report.rows[0].text.as_deref(), Some("Apartment available"));
    }

    #[test]
    fn startup_init_failure_leaves_manager_failed_and_dropping() {
        let dir = std::env::temp_dir().join(format!(
            "source-history-test-blocked-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::write(&dir, b"not a directory").unwrap();
        let manager = SourceHistoryManager::start(dir.join("source-history.sqlite"));
        for _ in 0..50 {
            if manager.state.load(Ordering::Relaxed) == STATE_FAILED {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(manager.state.load(Ordering::Relaxed), STATE_FAILED);
        assert!(!manager.submit_ingest(sample_batch()));
    }

    #[test]
    fn telegram_items_store_expected_fields() {
        let (_path, mut conn) = open_test_db("shapes");
        let inserted = ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                {
                    "id": 42,
                    "at": "2026-06-12T18:00:00Z",
                    "keyword": "rent",
                    "text": "Apartment available",
                    "link": "https://t.me/example/42",
                    "ownerLink": "https://t.me/owner",
                    "sender": 123,
                    "time": "2026-06-12T18:00:00Z",
                    "media": true,
                    "mode": "live"
                }
            ]),
        );
        assert_eq!(inserted, 1);
        let row: (String, String, Option<String>, Option<String>, Option<String>, i64) = conn
            .query_row(
                "SELECT source_kind, group_id, text, link, matched_keyword, slot FROM source_history_items",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0, "telegram");
        assert_eq!(row.1, "g_local");
        assert_eq!(row.2.as_deref(), Some("Apartment available"));
        assert_eq!(row.3.as_deref(), Some("https://t.me/example/42"));
        assert_eq!(row.4.as_deref(), Some("rent"));
        assert_eq!(row.5, 7);
    }

    #[test]
    fn duplicate_stable_items_upsert_and_increment_seen_count() {
        let (_path, mut conn) = open_test_db("duplicates");
        let item = serde_json::json!([{ "id": "same", "text": "first" }]);
        assert_eq!(
            ingest_recent(&mut conn, "telegram", "g_local", item.clone()),
            1
        );
        assert_eq!(ingest_recent(&mut conn, "telegram", "g_local", item), 1);
        let row: (i64, i64, String) = conn
            .query_row(
                "SELECT COUNT(*), MAX(seen_count), MAX(dedupe_method) FROM source_history_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.0, 1);
        assert_eq!(row.1, 2);
        assert_eq!(row.2, "source_item_id");
    }

    fn source_history_count_seen_link(conn: &Connection) -> (i64, i64, Option<String>) {
        conn.query_row(
            "SELECT COUNT(*), COALESCE(MAX(seen_count), 0), MAX(link) FROM source_history_items",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
    }

    #[test]
    fn stable_id_heartbeats_update_one_saved_row() {
        let (_path, mut conn) = open_test_db("stable-heartbeats");
        for index in 0..50 {
            assert_eq!(
                ingest_recent(
                    &mut conn,
                    "telegram",
                    "g_telegram",
                    serde_json::json!([{
                        "id": "message_stable_41",
                        "keyword": "rent",
                        "text": "Apartment for rent in Tel Aviv with monthly price listed.",
                        "link": format!("https://t.me/example/{}", index),
                        "at": 1_780_000_000_000_u64 + index
                    }]),
                ),
                1
            );
        }
        let row = source_history_count_seen_link(&conn);
        assert_eq!(row.0, 1);
        assert_eq!(row.1, 50);
        assert_eq!(row.2.as_deref(), Some("https://t.me/example/49"));
    }

    #[test]
    fn later_linked_stable_item_repairs_missing_link() {
        let (_path, mut conn) = open_test_db("link-repair");
        assert_eq!(
            ingest_recent(
                &mut conn,
                "telegram",
                "g_telegram",
                serde_json::json!([{ "id": "tg-1", "text": "Apartment available", "link": "" }]),
            ),
            1
        );
        assert_eq!(
            ingest_recent(
                &mut conn,
                "telegram",
                "g_telegram",
                serde_json::json!([{
                    "id": "tg-1",
                    "text": "Apartment available",
                    "link": "https://t.me/example/1"
                }]),
            ),
            1
        );
        let row: (i64, i64, Option<String>) = conn
            .query_row(
                "SELECT COUNT(*), MAX(seen_count), MAX(link) FROM source_history_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.0, 1);
        assert_eq!(row.1, 2);
        assert_eq!(row.2.as_deref(), Some("https://t.me/example/1"));
        let report =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(report.rows.len(), 1);
        assert_eq!(
            report.rows[0].link.as_deref(),
            Some("https://t.me/example/1")
        );
    }

    #[test]
    fn later_linkless_or_empty_stable_item_preserves_existing_link() {
        let (_path, mut conn) = open_test_db("link-preserve");
        assert_eq!(
            ingest_recent(
                &mut conn,
                "telegram",
                "g_telegram",
                serde_json::json!([{
                    "id": "tg-1",
                    "text": "Apartment available",
                    "link": "https://t.me/example/1"
                }]),
            ),
            1
        );
        assert_eq!(
            ingest_recent(
                &mut conn,
                "telegram",
                "g_telegram",
                serde_json::json!([{ "id": "tg-1", "text": "Apartment available" }]),
            ),
            1
        );
        assert_eq!(
            ingest_recent(
                &mut conn,
                "telegram",
                "g_telegram",
                serde_json::json!([{ "id": "tg-1", "text": "Apartment available", "link": "" }]),
            ),
            1
        );
        let row: (i64, i64, Option<String>) = conn
            .query_row(
                "SELECT COUNT(*), MAX(seen_count), MAX(link) FROM source_history_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.0, 1);
        assert_eq!(row.1, 3);
        assert_eq!(row.2.as_deref(), Some("https://t.me/example/1"));
        let report =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(report.rows.len(), 1);
        assert_eq!(
            report.rows[0].link.as_deref(),
            Some("https://t.me/example/1")
        );
    }

    #[test]
    fn dedupe_uniqueness_includes_method_and_hashes_inputs() {
        let (_path, mut conn) = open_test_db("dedupe-method");
        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                { "id": "same", "text": "from id" },
                { "link": "same", "text": "from link" }
            ]),
        );
        let rows: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT dedupe_method, dedupe_key FROM source_history_items ORDER BY dedupe_method",
                )
                .unwrap();
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].1, rows[1].1);
        assert_ne!(rows[0].1, "same");
    }

    #[test]
    fn hash_parts_uses_versioned_delimiters() {
        let mut hasher = Sha256::new();
        hasher.update(b"v1\0a\0bc");
        assert_eq!(
            hash_parts(&["a".into(), "bc".into()]),
            hex_lower(&hasher.finalize())
        );
        assert_ne!(
            hash_parts(&["a".into(), "bc".into()]),
            hash_parts(&["ab".into(), "c".into()])
        );
    }

    #[test]
    fn sqlite_worker_error_sanitizer_uses_technical_categories_only() {
        let constraint = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE),
            Some("UNIQUE constraint failed: source_history_items.source_kind".into()),
        );
        let schema = rusqlite::Error::InvalidColumnName("matched_keyword".into());
        let validation =
            "AI review status is invalid. https://example.test/codex_smoke access_token=secret";
        let generic =
            "database write failed for raw post text, groupName, groupUrl, and provider payload";

        assert_eq!(sanitized_sqlite_error(&constraint), "sqlite_constraint");
        assert_eq!(sanitized_sqlite_error(&schema), "sqlite_schema");
        assert_eq!(
            sanitized_source_history_error_message(validation),
            "invalid_ai_review"
        );
        assert_eq!(sanitized_source_history_error_message(generic), "unknown");
    }

    #[test]
    fn ai_review_canonical_keys_are_stable_versioned_and_null_safe() {
        let key = source_history_ai_review_key(
            "profile_default",
            "intent_a",
            "provider",
            "model",
            "candidateReview.v1",
            None,
            None,
        );
        assert_eq!(
            key,
            source_history_ai_review_key(
                "profile_default",
                "intent_a",
                "provider",
                "model",
                "candidateReview.v1",
                None,
                None,
            )
        );
        assert_ne!(
            key,
            source_history_ai_review_key(
                "profile_default",
                "intent_b",
                "provider",
                "model",
                "candidateReview.v1",
                None,
                None,
            )
        );
        assert_ne!(
            key,
            source_history_ai_review_key(
                "profile_default",
                "intent_a",
                "provider",
                "model",
                "candidateReview.v2",
                None,
                None,
            )
        );
        assert_ne!(
            source_history_ai_review_key(
                "profile_default",
                "intent_a",
                "provider",
                "model",
                "candidateReview.v1",
                None,
                None,
            ),
            source_history_ai_review_key(
                "profile_default",
                "intent_a",
                "provider",
                "model",
                "candidateReview.v1",
                Some(""),
                Some(""),
            )
        );
        assert_eq!(
            source_history_ai_review_id("candidate_a", &key),
            source_history_ai_review_id("candidate_a", &key)
        );
        assert_ne!(
            source_history_ai_review_id("candidate_a", &key),
            source_history_ai_review_id("candidate_b", &key)
        );
    }

    #[test]
    fn candidate_review_intents_upsert_list_and_filter_from_sql() {
        let (_path, conn) = open_test_db("candidate-review-intents");
        let mut first = SourceHistoryCandidateReviewIntentUpsert {
            profile_id: " profile_default ".into(),
            intent_text: " find apartments under 5000 ".into(),
            provider_id: Some(" provider_a ".into()),
            model_id: Some(" model_a ".into()),
            prompt_version: "candidateReview.v1".into(),
            strictness: None,
            review_preset_id: None,
            now_ms: 100,
        };
        let first_record = upsert_candidate_review_intent(&conn, first.clone()).unwrap();
        assert_eq!(first_record.profile_id, "profile_default");
        assert_eq!(first_record.intent_text, "find apartments under 5000");
        assert_eq!(first_record.provider_id.as_deref(), Some("provider_a"));
        assert_eq!(first_record.model_id.as_deref(), Some("model_a"));
        assert_eq!(first_record.use_count, 1);

        first.now_ms = 300;
        let updated = upsert_candidate_review_intent(&conn, first).unwrap();
        assert_eq!(updated.intent_id, first_record.intent_id);
        assert_eq!(updated.created_at_ms, 100);
        assert_eq!(updated.updated_at_ms, 300);
        assert_eq!(updated.use_count, 2);

        upsert_candidate_review_intent(
            &conn,
            SourceHistoryCandidateReviewIntentUpsert {
                profile_id: "apartment_profile".into(),
                intent_text: "whole apartment only".into(),
                provider_id: None,
                model_id: None,
                prompt_version: "candidateReview.v1".into(),
                strictness: Some("strict".into()),
                review_preset_id: Some("rental".into()),
                now_ms: 200,
            },
        )
        .unwrap();
        upsert_candidate_review_intent(
            &conn,
            SourceHistoryCandidateReviewIntentUpsert {
                profile_id: "profile_default".into(),
                intent_text: "x".repeat(CANDIDATE_REVIEW_INTENT_TEXT_CHARS + 10),
                provider_id: None,
                model_id: None,
                prompt_version: "candidateReview.v1".into(),
                strictness: None,
                review_preset_id: None,
                now_ms: 400,
            },
        )
        .unwrap();

        let default_intents = list_candidate_review_intents(
            &conn,
            &SourceHistoryCandidateReviewIntentFilter {
                profile_id: Some("profile_default".into()),
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(default_intents.len(), 2);
        assert_eq!(
            default_intents[0].intent_text.chars().count(),
            CANDIDATE_REVIEW_INTENT_TEXT_CHARS
        );
        assert_eq!(default_intents[1].intent_id, first_record.intent_id);

        let limited = list_candidate_review_intents(
            &conn,
            &SourceHistoryCandidateReviewIntentFilter {
                profile_id: None,
                limit: 1,
            },
        )
        .unwrap();
        assert_eq!(limited.len(), 1);
        assert!(upsert_candidate_review_intent(
            &conn,
            SourceHistoryCandidateReviewIntentUpsert {
                profile_id: "profile_default".into(),
                intent_text: "   ".into(),
                provider_id: None,
                model_id: None,
                prompt_version: "candidateReview.v1".into(),
                strictness: None,
                review_preset_id: None,
                now_ms: 500,
            },
        )
        .is_err());
    }

    #[test]
    fn candidate_review_intents_preserve_multilingual_text() {
        let (_path, conn) = open_test_db("candidate-review-intents-multilingual");
        let intents = [
            "ვეძებ ბინას საბურთალოზე 700 ლარამდე",
            "ищу 2-комнатную квартиру без агента",
            "busco piso amueblado cerca del metro",
            "أبحث عن شقة قريبة من المترو",
            "מחפש דירה ללא תיווך",
            "東京で駅近の部屋を探しています",
        ];

        for (index, intent_text) in intents.iter().enumerate() {
            let record = upsert_candidate_review_intent(
                &conn,
                SourceHistoryCandidateReviewIntentUpsert {
                    profile_id: "profile_default".into(),
                    intent_text: format!("  {intent_text}  "),
                    provider_id: None,
                    model_id: None,
                    prompt_version: "candidateReview.v1".into(),
                    strictness: None,
                    review_preset_id: None,
                    now_ms: 100 + index as u64,
                },
            )
            .unwrap();
            assert_eq!(record.intent_text, *intent_text);
            assert!(!record.intent_hash.is_empty());
        }

        let records = list_candidate_review_intents(
            &conn,
            &SourceHistoryCandidateReviewIntentFilter {
                profile_id: Some("profile_default".into()),
                limit: 20,
            },
        )
        .unwrap();
        let saved_text = records
            .iter()
            .map(|record| record.intent_text.as_str())
            .collect::<Vec<_>>();

        for intent_text in intents {
            assert!(saved_text.contains(&intent_text));
        }
    }

    #[test]
    fn ai_review_upsert_validates_normalizes_and_preserves_timestamps() {
        let (_path, conn) = open_test_db("ai-review-upsert");
        let mut invalid = review_upsert(
            Some("source_1"),
            "candidate_1",
            "profile_default",
            "intent_a",
            "candidateReview.v1",
            "reviewed",
            Some("strong"),
            Some(101),
            100,
        );
        assert!(upsert_ai_review_result(&conn, invalid.clone()).is_err());
        invalid.score = Some(90);
        invalid.decision = Some("great".into());
        assert!(upsert_ai_review_result(&conn, invalid.clone()).is_err());
        invalid.decision = Some("strong".into());
        invalid.confidence = Some("certain".into());
        assert!(upsert_ai_review_result(&conn, invalid.clone()).is_err());
        invalid.confidence = Some("high".into());
        invalid.status = "done".into();
        assert!(upsert_ai_review_result(&conn, invalid).is_err());

        let mut first = review_upsert(
            Some("source_1"),
            "candidate_1",
            &format!(" {} ", "p".repeat(AI_REVIEW_METADATA_CHARS + 20)),
            "intent_a",
            "candidateReview.v1",
            "reviewed",
            Some("strong"),
            Some(90),
            100,
        );
        first.reviewed_at_ms = Some(90);
        let (review_id, review_key) = upsert_ai_review_result(&conn, first).unwrap();
        let mut second = review_upsert(
            None,
            "candidate_1",
            &"p".repeat(AI_REVIEW_METADATA_CHARS + 20),
            "intent_a",
            "candidateReview.v1",
            "reviewed",
            Some("maybe"),
            Some(70),
            200,
        );
        second.reviewed_at_ms = None;
        let (updated_id, updated_key) = upsert_ai_review_result(&conn, second).unwrap();
        assert_eq!(updated_id, review_id);
        assert_eq!(updated_key, review_key);

        let row: (
            String,
            String,
            i64,
            i64,
            i64,
            Option<String>,
            i64,
            Option<String>,
        ) = conn
            .query_row(
                r#"
                SELECT review_id, review_key, created_at_ms, updated_at_ms, reviewed_at_ms,
                       decision, score, local_source_item_id
                FROM ai_review_results
                "#,
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0, review_id);
        assert_eq!(row.1, review_key);
        assert_eq!(row.2, 100);
        assert_eq!(row.3, 200);
        assert_eq!(row.4, 90);
        assert_eq!(row.5.as_deref(), Some("maybe"));
        assert_eq!(row.6, 70);
        assert_eq!(row.7.as_deref(), Some("source_1"));

        let profile_len: i64 = conn
            .query_row(
                "SELECT length(profile_id) FROM ai_review_results",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(profile_len as usize, AI_REVIEW_METADATA_CHARS);

        let mut third = review_upsert(
            Some("source_1"),
            "candidate_1",
            &"p".repeat(AI_REVIEW_METADATA_CHARS + 20),
            "intent_a",
            "candidateReview.v1",
            "reviewed",
            Some("weak"),
            Some(40),
            300,
        );
        third.reviewed_at_ms = Some(250);
        upsert_ai_review_result(&conn, third).unwrap();
        let times: (i64, i64, i64) = conn
            .query_row(
                "SELECT created_at_ms, updated_at_ms, reviewed_at_ms FROM ai_review_results",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(times, (100, 300, 250));
    }

    #[test]
    fn ai_review_failed_nullable_local_source_and_json_are_stored_safely() {
        let (_path, conn) = open_test_db("ai-review-json");
        let mut input = review_upsert(
            None,
            "candidate_json",
            "profile_default",
            "intent_json",
            "candidateReview.v1",
            "failed",
            None,
            None,
            100,
        );
        input.confidence = None;
        input.matched_facts = serde_json::json!((0..(AI_REVIEW_JSON_MAX_ITEMS + 10))
            .map(|index| serde_json::json!({
                "field": "x".repeat(AI_REVIEW_JSON_STRING_CHARS + index + 5),
                "value": "value",
                "evidence": "evidence"
            }))
            .collect::<Vec<_>>());
        input.missing_info = serde_json::json!(["m".repeat(AI_REVIEW_JSON_STRING_CHARS + 5)]);
        input.vertical_fields = serde_json::json!((0..(AI_REVIEW_JSON_MAX_KEYS + 10))
            .map(|index| (
                format!("k{index}"),
                serde_json::json!("v".repeat(AI_REVIEW_JSON_STRING_CHARS + 5))
            ))
            .collect::<serde_json::Map<_, _>>());
        upsert_ai_review_result(&conn, input).unwrap();
        let row: (String, Option<String>, Option<i64>, String, String, String) = conn
            .query_row(
                r#"
                SELECT status, local_source_item_id, reviewed_at_ms,
                       matched_facts_json, missing_info_json, vertical_fields_json
                FROM ai_review_results
                "#,
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0, "failed");
        assert_eq!(row.1, None);
        assert_eq!(row.2, None);
        let facts: Value = serde_json::from_str(&row.3).unwrap();
        let missing: Value = serde_json::from_str(&row.4).unwrap();
        let vertical: Value = serde_json::from_str(&row.5).unwrap();
        assert_eq!(facts.as_array().unwrap().len(), AI_REVIEW_JSON_MAX_ITEMS);
        assert_eq!(
            facts[0]["field"].as_str().unwrap().chars().count(),
            AI_REVIEW_JSON_STRING_CHARS
        );
        assert_eq!(
            missing[0].as_str().unwrap().chars().count(),
            AI_REVIEW_JSON_STRING_CHARS
        );
        assert!(vertical.as_object().unwrap().len() <= AI_REVIEW_JSON_MAX_KEYS);
    }

    #[test]
    fn source_and_group_ids_normalize_for_indexed_partition() {
        assert_eq!(normalize_source_kind(" Telegram "), "telegram");
        assert_eq!(normalize_source_kind("bad/source"), "unknown");
        assert_eq!(partition_group_id("g_local-1"), "g_local-1");
        let url_group = partition_group_id("https://web.telegram.org/k/#@baraholka");
        assert!(url_group.starts_with("group_"));
        assert_eq!(url_group.len(), "group_".len() + 64);
        assert_eq!(
            partition_group_id(&"g".repeat(100)),
            format!("group_{}", hash_parts(&["g".repeat(100)]))
        );
    }

    #[test]
    fn malformed_and_empty_items_are_skipped() {
        let batch = SourceHistoryIngestBatch::from_recent_matches(
            "telegram",
            "g_local",
            Some(1),
            &serde_json::json!([
                null,
                "bad",
                { "keyword": "rent" },
                { "text": "" },
                { "text": "useful" }
            ]),
        )
        .unwrap();
        assert_eq!(batch.items.len(), 1);
        assert_eq!(batch.items[0].text.as_deref(), Some("useful"));
    }

    #[test]
    fn caps_and_post_intent_stripping_apply_before_storage() {
        let (_path, mut conn) = open_test_db("caps");
        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                {
                    "id": "capped",
                    "keyword": "k".repeat(KEYWORD_CHARS + 1),
                    "text": "t".repeat(TEXT_CHARS + 1),
                    "link": format!("https://example.invalid/{}", "l".repeat(LINK_CHARS + 1)),
                    "post_intent": {"label": "offer"},
                    "media": [
                        {
                            "postIntent": {"label": "request"},
                            "caption": "m".repeat(GENERIC_RAW_STRING_CHARS)
                        },
                        { "caption": "n".repeat(GENERIC_RAW_STRING_CHARS) },
                        { "caption": "o".repeat(GENERIC_RAW_STRING_CHARS) }
                    ]
                }
            ]),
        );
        let row: (String, i64, String, i64, String, i64, String, i64) = conn
            .query_row(
                r#"
                SELECT text, text_truncated, link, link_truncated,
                       matched_keyword, matched_keyword_truncated,
                       raw_item_json, raw_item_json_truncated
                FROM source_history_items
                "#,
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row.0.chars().count(), TEXT_CHARS);
        assert_eq!(row.1, 1);
        assert_eq!(row.2.chars().count(), LINK_CHARS);
        assert_eq!(row.3, 1);
        assert_eq!(row.4.chars().count(), KEYWORD_CHARS);
        assert_eq!(row.5, 1);
        assert!(!row.6.contains("post_intent"));
        assert!(!row.6.contains("postIntent"));
        assert_eq!(row.7, 1);
        assert!(row.6.len() <= RAW_JSON_BYTES);
    }

    #[test]
    fn extension_text_truncation_metadata_is_preserved() {
        let (_path, mut conn) = open_test_db("extension-text-truncation");
        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                {
                    "id": "long-message",
                    "keyword": "apartment",
                    "text": "A long Telegram apartment listing",
                    "textTruncated": true,
                    "textOriginalLength": 16000,
                    "textLimit": 12000
                }
            ]),
        );
        let row: (String, i64, String) = conn
            .query_row(
                r#"
                SELECT text, text_truncated, raw_item_json
                FROM source_history_items
                "#,
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.0, "A long Telegram apartment listing");
        assert_eq!(row.1, 1);
        assert!(row.2.contains("textTruncated"));
        assert!(row.2.contains("textOriginalLength"));
        assert!(row.2.contains("textLimit"));
    }

    #[test]
    fn compacted_long_recent_matches_all_ingest_as_rows() {
        let (_path, mut conn) = open_test_db("long-matches-all-rows");
        let matches: Vec<_> = (0..8)
            .map(|index| {
                serde_json::json!({
                    "id": format!("long-message-{index}"),
                    "keyword": "apartment",
                    "text": format!("{} {}", "Long Telegram apartment listing ".repeat(40), index),
                    "textTruncated": true,
                    "textOriginalLength": 16000 + index,
                    "textLimit": if index < 2 { 12000 } else { 800 },
                    "at": 1_780_000_000_000_u64 + index
                })
            })
            .collect();
        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::Value::Array(matches),
        );
        let row: (i64, i64, i64) = conn
            .query_row(
                r#"
                SELECT COUNT(*),
                       COALESCE(SUM(text_truncated), 0),
                       COUNT(DISTINCT id)
                FROM source_history_items
                "#,
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.0, 8);
        assert_eq!(row.1, 8);
        assert_eq!(row.2, 8);
    }

    #[test]
    fn metadata_only_overflow_rows_keep_identity_and_later_repair_text() {
        let (_path, mut conn) = open_test_db("overflow-identity-repair");
        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                {
                    "id": "overflow-message-1",
                    "keyword": "rent",
                    "text": "",
                    "textTruncated": true,
                    "textOriginalLength": 16000,
                    "textLimit": 0,
                    "at": 1_780_000_000_000_u64
                },
                {
                    "id": "overflow-message-2",
                    "keyword": "rent",
                    "text": "",
                    "textTruncated": true,
                    "textOriginalLength": 14000,
                    "textLimit": 0,
                    "at": 1_780_000_000_001_u64
                }
            ]),
        );
        let row: (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(text_truncated), 0) FROM source_history_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(row.0, 2);
        assert_eq!(row.1, 2);

        ingest_recent(
            &mut conn,
            "telegram",
            "g_local",
            serde_json::json!([
                {
                    "id": "overflow-message-1",
                    "keyword": "rent",
                    "text": "Fuller Telegram rental listing body arrived later.",
                    "textTruncated": false,
                    "textOriginalLength": 48,
                    "textLimit": 12000,
                    "link": "https://t.me/example/42",
                    "at": 1_780_000_000_500_u64
                }
            ]),
        );
        let total_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM source_history_items", [], |row| {
                row.get(0)
            })
            .unwrap();
        let repaired: (String, i64, Option<String>, i64) = conn
            .query_row(
                r#"
                SELECT text, text_truncated, link, seen_count
                FROM source_history_items
                WHERE link IS NOT NULL
                "#,
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(total_count, 2);
        assert_eq!(
            repaired.0,
            "Fuller Telegram rental listing body arrived later."
        );
        assert_eq!(repaired.1, 0);
        assert_eq!(repaired.2.as_deref(), Some("https://t.me/example/42"));
        assert_eq!(repaired.3, 2);
    }

    #[test]
    fn observed_time_metadata_is_carried_safely() {
        let (_path, mut conn) = open_test_db("observed-time-metadata");
        ingest_recent(
            &mut conn,
            "telegram",
            "telegram_group",
            serde_json::json!([
                {
                    "id": "message_1",
                    "keyword": "rent",
                    "text": "Telegram apartment rental post with enough meaningful body text to save locally.",
                    "link": "",
                    "at": "2026-01-01T00:00:00Z",
                    "observed_at_ms": 1_800_000_000_000u64,
                    "unsafe_url_like_token": "https://example.test/private"
                }
            ]),
        );
        let row: (i64, String) = conn
            .query_row(
                "SELECT first_seen_ms, raw_item_json FROM source_history_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(row.0, 1_800_000_000_000i64);
        assert!(!row.1.contains("unsafe_url_like_token"));
        assert!(!row.1.contains("example.test/private"));
    }

    #[test]
    fn report_queries_are_source_history_first_and_filter_ai_results() {
        let (_path, conn) = open_test_db("report-filters");
        insert_source_item(
            &conn,
            "s_strong",
            "telegram",
            "g1",
            "Strong text",
            "rent",
            100,
        );
        insert_source_item(
            &conn,
            "s_unreviewed",
            "telegram",
            "g1",
            "Unreviewed text",
            "rent",
            200,
        );
        insert_source_item(
            &conn,
            "s_maybe",
            "telegram",
            "g1",
            "Maybe text",
            "rent",
            300,
        );
        insert_source_item(&conn, "s_weak", "telegram", "g1", "Weak text", "desk", 400);
        insert_source_item(
            &conn,
            "s_reject",
            "telegram",
            "g1",
            "Reject text",
            "rent",
            500,
        );
        insert_source_item(
            &conn,
            "s_failed",
            "telegram",
            "g1",
            "Failed text",
            "rent",
            600,
        );
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_strong"),
                "c_strong",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(95),
                110,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_maybe"),
                "c_maybe",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("maybe"),
                Some(70),
                310,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_weak"),
                "c_weak",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("weak"),
                Some(40),
                410,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_reject"),
                "c_reject",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("reject"),
                Some(10),
                510,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_failed"),
                "c_failed",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "failed",
                None,
                None,
                610,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("missing_source"),
                "c_orphan",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(99),
                999,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                None,
                "c_unjoinable",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(98),
                998,
            ),
        )
        .unwrap();

        let all =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(all.rows.len(), 6);
        assert!(!all.has_more);
        assert_eq!(
            all.summary,
            SourceHistoryReportSummary {
                all: 6,
                reviewed: 4,
                strong: 1,
                maybe: 1,
                weak: 1,
                reject: 1,
                unreviewed: 1,
                failed: 1,
            }
        );
        let unreviewed = all
            .rows
            .iter()
            .find(|row| row.source_item_id == "s_unreviewed")
            .unwrap();
        assert_eq!(unreviewed.ai_status, None);
        assert_eq!(unreviewed.text.as_deref(), Some("Unreviewed text"));
        assert_eq!(
            unreviewed.link.as_deref(),
            Some("https://example.test/s_unreviewed")
        );
        assert_eq!(unreviewed.seen_count, 3);

        let mut filter = SourceHistoryReportFilter::default();
        filter.ai_filter = SourceHistoryReportAiFilter::Strong;
        let strong = query_source_history_report(&conn, &filter).unwrap();
        assert_eq!(strong.rows.len(), 1);
        assert_eq!(strong.rows[0].source_item_id, "s_strong");
        assert_eq!(strong.summary.all, 6);
        assert_eq!(strong.summary.strong, 1);

        filter.ai_filter = SourceHistoryReportAiFilter::Maybe;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .len(),
            1
        );
        filter.ai_filter = SourceHistoryReportAiFilter::StrongMaybe;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .len(),
            2
        );
        filter.ai_filter = SourceHistoryReportAiFilter::Weak;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .len(),
            1
        );
        filter.ai_filter = SourceHistoryReportAiFilter::Reject;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .len(),
            1
        );
        filter.ai_filter = SourceHistoryReportAiFilter::Reviewed;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .len(),
            4
        );
        filter.ai_filter = SourceHistoryReportAiFilter::Unreviewed;
        assert_eq!(
            query_source_history_report(&conn, &filter).unwrap().rows[0].source_item_id,
            "s_unreviewed"
        );
        filter.ai_filter = SourceHistoryReportAiFilter::Failed;
        assert_eq!(
            query_source_history_report(&conn, &filter).unwrap().rows[0].source_item_id,
            "s_failed"
        );

        let date_filter = SourceHistoryReportFilter {
            from_ms: Some(250),
            to_ms: Some(450),
            ..SourceHistoryReportFilter::default()
        };
        let date_report = query_source_history_report(&conn, &date_filter).unwrap();
        assert_eq!(
            date_report
                .rows
                .iter()
                .map(|row| row.source_item_id.as_str())
                .collect::<Vec<_>>(),
            vec!["s_maybe", "s_weak"]
        );
        assert_eq!(date_report.summary.all, 2);

        let keyword_report = query_source_history_report(
            &conn,
            &SourceHistoryReportFilter {
                keyword: Some("desk".into()),
                ..SourceHistoryReportFilter::default()
            },
        )
        .unwrap();
        assert_eq!(keyword_report.summary.all, 1);
        assert_eq!(keyword_report.rows[0].source_item_id, "s_weak");

        let limited = query_source_history_report(
            &conn,
            &SourceHistoryReportFilter {
                limit: 2,
                ..SourceHistoryReportFilter::default()
            },
        )
        .unwrap();
        assert_eq!(limited.rows.len(), 2);
        assert!(limited.has_more);
    }

    #[test]
    fn delete_report_matches_removes_rows_reviews_and_blocks_reingest() {
        let (_path, mut conn) = open_test_db("delete-report-matches");
        let recent_match = serde_json::json!([
            {
                "id": "post_delete",
                "text": "No fee apartment near subway",
                "keyword": "rent",
                "link": "https://example.test/post_delete",
                "at": 1000
            }
        ]);
        assert_eq!(
            ingest_recent(&mut conn, "telegram", "g1", recent_match.clone()),
            1
        );
        let source_item_id: String = conn
            .query_row("SELECT id FROM source_history_items", [], |row| row.get(0))
            .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some(&source_item_id),
                "candidate_delete",
                "profile_default",
                "intent_delete",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(92),
                1_500,
            ),
        )
        .unwrap();

        let result =
            delete_source_history_report_matches(&mut conn, vec![source_item_id.clone()], 2_000)
                .unwrap();
        assert_eq!(result.deleted_count, 1);
        let source_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM source_history_items", [], |row| {
                row.get(0)
            })
            .unwrap();
        let review_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM ai_review_results", [], |row| {
                row.get(0)
            })
            .unwrap();
        let tombstone_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM source_history_deleted_items WHERE source_item_id = ?1",
                params![source_item_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(source_count, 0);
        assert_eq!(review_count, 0);
        assert_eq!(tombstone_count, 1);

        assert_eq!(ingest_recent(&mut conn, "telegram", "g1", recent_match), 0);
        let source_count_after_reingest: i64 = conn
            .query_row("SELECT COUNT(*) FROM source_history_items", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(source_count_after_reingest, 0);
    }

    #[test]
    fn report_ai_review_filters_order_by_decision_score_then_newest() {
        let (_path, conn) = open_test_db("report-ai-order");
        for (id, text, last_seen) in [
            ("s_strong_high", "Strong high", 100),
            ("s_strong_low", "Strong low", 900),
            ("s_maybe_high", "Maybe high", 800),
            ("s_maybe_low", "Maybe low", 700),
            ("s_unreviewed", "Unreviewed", 1_200),
            ("s_weak", "Weak", 1_000),
            ("s_reject", "Reject", 1_100),
            ("s_failed", "Failed", 1_300),
        ] {
            insert_source_item(&conn, id, "telegram", "g1", text, "rent", last_seen);
        }
        for (source_id, candidate_id, decision, score, now_ms) in [
            ("s_strong_high", "c_strong_high", "strong", 95, 110),
            ("s_strong_low", "c_strong_low", "strong", 80, 910),
            ("s_maybe_high", "c_maybe_high", "maybe", 74, 810),
            ("s_maybe_low", "c_maybe_low", "maybe", 60, 710),
            ("s_weak", "c_weak", "weak", 45, 1_010),
            ("s_reject", "c_reject", "reject", 12, 1_110),
        ] {
            upsert_ai_review_result(
                &conn,
                review_upsert(
                    Some(source_id),
                    candidate_id,
                    "profile_default",
                    "intent",
                    "candidateReview.v1",
                    "reviewed",
                    Some(decision),
                    Some(score),
                    now_ms,
                ),
            )
            .unwrap();
        }
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_failed"),
                "c_failed",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "failed",
                None,
                None,
                1_310,
            ),
        )
        .unwrap();

        let mut filter = SourceHistoryReportFilter {
            ai_filter: SourceHistoryReportAiFilter::All,
            ..SourceHistoryReportFilter::default()
        };
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .iter()
                .map(|row| row.source_item_id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "s_strong_high",
                "s_strong_low",
                "s_maybe_high",
                "s_maybe_low",
                "s_unreviewed",
                "s_weak",
                "s_reject",
                "s_failed",
            ]
        );

        filter.ai_filter = SourceHistoryReportAiFilter::Reviewed;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .iter()
                .map(|row| row.source_item_id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "s_strong_high",
                "s_strong_low",
                "s_maybe_high",
                "s_maybe_low",
                "s_weak",
                "s_reject",
            ]
        );

        filter.ai_filter = SourceHistoryReportAiFilter::StrongMaybe;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .iter()
                .map(|row| row.source_item_id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "s_strong_high",
                "s_strong_low",
                "s_maybe_high",
                "s_maybe_low",
            ]
        );

        filter.ai_filter = SourceHistoryReportAiFilter::Strong;
        assert_eq!(
            query_source_history_report(&conn, &filter)
                .unwrap()
                .rows
                .iter()
                .map(|row| (row.source_item_id.as_str(), row.ai_score))
                .collect::<Vec<_>>(),
            vec![("s_strong_high", Some(95)), ("s_strong_low", Some(80)),]
        );
    }

    #[test]
    fn report_uses_one_latest_ai_result_per_source_row() {
        let (_path, conn) = open_test_db("report-latest");
        insert_source_item(
            &conn,
            "s_latest",
            "telegram",
            "g1",
            "Latest text",
            "rent",
            100,
        );
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_latest"),
                "c_latest",
                "profile_default",
                "intent_old",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(91),
                100,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_latest"),
                "c_latest",
                "profile_default",
                "intent_new",
                "candidateReview.v2",
                "reviewed",
                Some("weak"),
                Some(35),
                200,
            ),
        )
        .unwrap();

        let report =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(report.rows.len(), 1);
        assert_eq!(report.rows[0].ai_decision.as_deref(), Some("weak"));
        assert_eq!(report.rows[0].ai_score, Some(35));
        assert_eq!(report.summary.weak, 1);
        assert_eq!(report.summary.strong, 0);
    }

    #[test]
    fn report_profile_filter_uses_profile_specific_latest_result() {
        let (_path, conn) = open_test_db("report-profiles");
        insert_source_item(
            &conn,
            "s_profile",
            "telegram",
            "g1",
            "Profile text",
            "rent",
            100,
        );
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_profile"),
                "c_profile",
                "profile_default",
                "intent_default",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(92),
                100,
            ),
        )
        .unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                Some("s_profile"),
                "c_profile",
                "apartment_profile",
                "intent_apartment",
                "candidateReview.v1",
                "reviewed",
                Some("maybe"),
                Some(65),
                200,
            ),
        )
        .unwrap();

        let all =
            query_source_history_report(&conn, &SourceHistoryReportFilter::default()).unwrap();
        assert_eq!(
            all.rows[0].ai_profile_id.as_deref(),
            Some("apartment_profile")
        );
        assert_eq!(all.rows[0].ai_decision.as_deref(), Some("maybe"));

        let default_profile = query_source_history_report(
            &conn,
            &SourceHistoryReportFilter {
                profile_id: Some("profile_default".into()),
                ..SourceHistoryReportFilter::default()
            },
        )
        .unwrap();
        assert_eq!(
            default_profile.rows[0].ai_profile_id.as_deref(),
            Some("profile_default")
        );
        assert_eq!(
            default_profile.rows[0].ai_decision.as_deref(),
            Some("strong")
        );
        assert_eq!(default_profile.summary.strong, 1);

        let missing_profile = query_source_history_report(
            &conn,
            &SourceHistoryReportFilter {
                profile_id: Some("other_profile".into()),
                ..SourceHistoryReportFilter::default()
            },
        )
        .unwrap();
        assert_eq!(missing_profile.rows.len(), 1);
        assert_eq!(missing_profile.rows[0].ai_status, None);
        assert_eq!(missing_profile.summary.unreviewed, 1);
    }

    #[test]
    fn cleanup_enforces_retention_and_row_limit() {
        let (_path, conn) = open_test_db("cleanup");
        let now = 2_000_000_000_000_u64;
        conn.execute(
            r#"
            INSERT INTO source_history_items (
                id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                first_seen_ms, last_seen_ms, seen_count,
                text, text_truncated, link, link_truncated,
                matched_keyword, matched_keyword_truncated,
                raw_item_json, raw_item_json_truncated
            )
            VALUES (?1, 'telegram', 'g_local', NULL, ?1, 'source_item_id',
                ?2, ?2, 1, NULL, 0, NULL, 0, NULL, 0, NULL, 0)
            "#,
            params!["old", now.saturating_sub(RETENTION_MS + 1) as i64],
        )
        .unwrap();
        for i in 0..5 {
            conn.execute(
                r#"
                INSERT INTO source_history_items (
                    id, source_kind, group_id, slot, dedupe_key, dedupe_method,
                    first_seen_ms, last_seen_ms, seen_count,
                    text, text_truncated, link, link_truncated,
                    matched_keyword, matched_keyword_truncated,
                    raw_item_json, raw_item_json_truncated
                )
                VALUES (?1, 'telegram', 'g_local', NULL, ?1, 'source_item_id',
                    ?2, ?2, 1, NULL, 0, NULL, 0, NULL, 0, NULL, 0)
                "#,
                params![format!("new-{i}"), (now + i as u64) as i64],
            )
            .unwrap();
        }
        cleanup_with_max_rows(&conn, now, 3).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM source_history_items", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 3);
        let old_exists: Option<String> = conn
            .query_row(
                "SELECT id FROM source_history_items WHERE id = 'old'",
                [],
                |row| row.get(0),
            )
            .optional()
            .unwrap();
        assert!(old_exists.is_none());
    }

    #[test]
    fn recent_matches_input_is_not_mutated_and_ai_learning_is_not_created() {
        let path = temp_db_path("no-ai-learning");
        let dir = path.parent().unwrap().to_path_buf();
        let mut conn = open_or_init(&path).unwrap();
        let recent_matches = serde_json::json!([{ "id": "1", "text": "hello" }]);
        let before = recent_matches.clone();
        let batch = SourceHistoryIngestBatch::from_recent_matches(
            "telegram",
            "g_local",
            Some(1),
            &recent_matches,
        )
        .unwrap();
        ingest_batch(&mut conn, batch).unwrap();
        upsert_ai_review_result(
            &conn,
            review_upsert(
                None,
                "candidate_no_learning",
                "profile_default",
                "intent",
                "candidateReview.v1",
                "reviewed",
                Some("strong"),
                Some(90),
                100,
            ),
        )
        .unwrap();
        assert_eq!(recent_matches, before);
        assert!(!dir.join("ai-learning.json").exists());
    }
}
