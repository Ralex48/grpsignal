use std::sync::{Mutex, OnceLock};

static PENDING_DEEP_LINKS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn pending_deep_links() -> &'static Mutex<Vec<String>> {
    PENDING_DEEP_LINKS.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn urls_from_args<I>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = String>,
{
    args.into_iter()
        .filter(|arg| arg.starts_with("grpsignal://") || arg.starts_with("grpsignal:activate"))
        .collect()
}

pub fn push_pending(urls: &[String]) {
    if urls.is_empty() {
        return;
    }
    if let Ok(mut pending) = pending_deep_links().lock() {
        for url in urls {
            if !pending.contains(url) {
                pending.push(url.clone());
            }
        }
    }
}

pub fn activation_url_from_ticket(ticket: &str) -> Option<String> {
    let ticket = ticket.trim();
    let valid_chars = ticket
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-');
    if ticket.starts_with("gst_") && (24..=140).contains(&ticket.len()) && valid_chars {
        Some(format!("grpsignal://activate?ticket={ticket}"))
    } else {
        None
    }
}

pub fn take_pending() -> Vec<String> {
    pending_deep_links()
        .lock()
        .map(|mut pending| std::mem::take(&mut *pending))
        .unwrap_or_default()
}
