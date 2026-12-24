//! Task reminders: one OS notification per task on its due
//! date, fired by a [`crate::maintenance::MaintenanceJob`] on the daemon's
//! 60 s tick.
//!
//! The tick schedules nothing ahead of time. It recomputes the answer from
//! the database — open blocks whose `due_date` is today, minus the ones this
//! device already notified — so an edited, completed, deleted or synced-in
//! task needs no bookkeeping: the next tick simply computes a different set.
//! The one thing that persists is the fired ledger, one `app_settings` row per
//! `(block, date)`, which is what makes a tick, a restart, or a DST-repeated
//! hour unable to notify twice. Everything in this module is a local
//! wall-clock decision (`chrono::Local`): a reminder is a user-facing event
//! and must follow the device's clock, not UTC.
//!
//! Delivery is **at most once**. The ledger row is written before the
//! notification is dispatched, so a notification the OS daemon drops (or a
//! process that dies between the two writes) is a reminder lost for that day,
//! never a duplicate; the agenda still shows the task as due. At-least-once
//! would need a retry against a dispatch path that, on Linux, leaves a
//! detached thread parked per attempt (`commands::notifier`), and that is how
//! a recovering daemon delivers a burst of stale copies.
//!
//! On desktop only while the process runs: a closed app fires nothing, a
//! minimised or unfocused one does. On Android the tick announces while Agaric
//! is on screen, and `AlarmManager` while it is not (#7613): each time the app
//! starts, comes to the screen or leaves it, the web layer cancels the alarms
//! that have not rung and [`hand_over`] answers with the ones to set. A task
//! due today is only handed over when Agaric leaves the screen, so one finished
//! in front of it cannot ring. A handed-over reminder gets its ledger row too,
//! holding the alarm's time instead of `'1'`; the row goes when the alarm is
//! cancelled before it rang.
//!
//! Lead offsets, a per-task `reminder` property and the catch-up digest are
//! not built.

use chrono::{DateTime, Days, Local, NaiveDate, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::SqlitePool;
use std::future::Future;
use std::pin::Pin;

use crate::commands::notifier::TaskNotification;
use crate::db::CommandTx;
use agaric_core::error::AppError;

/// `app_settings` key: `'1'` when reminders fire, anything else off.
const ENABLED_KEY: &str = "reminders.enabled";
/// `app_settings` key: the local wall-clock time, `HH:MM`, at which a task due
/// today becomes eligible.
const TIME_KEY: &str = "reminders.time";
/// Prefix of the fired-ledger keys: `reminders.fired.<BLOCK_ID>|<YYYY-MM-DD>`.
const LEDGER_PREFIX: &str = "reminders.fired.";
/// Ledger rows older than this are pruned on each fire and each hand-over.
const LEDGER_RETENTION_MS: i64 = 30 * 24 * 3600 * 1000;
/// `app_settings` key: the Android reminder channel's name, in the UI language.
const CHANNEL_NAME_KEY: &str = "reminders.channel_name";
/// `app_settings` key: a reminder's body, in the UI language.
const DUE_TODAY_KEY: &str = "reminders.due_today";
/// How far ahead [`hand_over`] looks.
const HAND_OVER_DAYS: u64 = 14;
/// How many alarms [`hand_over`] hands over at most, the nearest first.
/// Android allows an app 500.
const HAND_OVER_MAX: i64 = 100;
/// Reminder time used until the user picks one.
const DEFAULT_TIME: &str = "09:00";
/// The reminder channel's name until the frontend sends a translation.
pub const DEFAULT_CHANNEL_NAME: &str = "Reminders";
/// Longest notification title, in characters, cut at a word boundary.
const TITLE_MAX_CHARS: usize = 60;

/// The device-local reminder preferences, stored in `app_settings` so the
/// maintenance job can read them without the webview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    /// Master switch. Off by default: a fresh install never notifies until
    /// the user opts in from Settings → Tasks & reminders.
    pub enabled: bool,
    /// Local wall-clock time, `HH:MM`, at which a task due today is notified.
    pub time: String,
}

impl Default for ReminderSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            time: DEFAULT_TIME.to_string(),
        }
    }
}

/// Parse an `HH:MM` reminder time, rejecting anything else as
/// [`AppError::Validation`].
fn parse_time(value: &str) -> Result<NaiveTime, AppError> {
    NaiveTime::parse_from_str(value, "%H:%M")
        .map_err(|_| AppError::validation(format!("reminder time must be HH:MM, got {value:?}")))
}

/// Read the reminder settings; absent rows read as [`ReminderSettings::default`].
pub async fn get_settings(pool: &SqlitePool) -> Result<ReminderSettings, AppError> {
    let rows = sqlx::query!(
        "SELECT key, value FROM app_settings WHERE key IN (?, ?)",
        ENABLED_KEY,
        TIME_KEY
    )
    .fetch_all(pool)
    .await?;
    let mut settings = ReminderSettings::default();
    for row in rows {
        if row.key == ENABLED_KEY {
            settings.enabled = row.value == "1";
        } else {
            settings.time = row.value;
        }
    }
    Ok(settings)
}

/// Persist the reminder settings. The time is validated as `HH:MM` so the job
/// never reads a value it cannot parse.
pub async fn set_settings(pool: &SqlitePool, settings: &ReminderSettings) -> Result<(), AppError> {
    parse_time(&settings.time)?;
    let now = crate::db::now_ms();
    let enabled = if settings.enabled { "1" } else { "0" };
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?), (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        ENABLED_KEY,
        enabled,
        now,
        TIME_KEY,
        settings.time,
        now,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// The words of a reminder notification, in the app's UI language. The
/// translations live in the frontend catalogs: the webview sends them on
/// every language change, and the maintenance job, which has no webview to
/// ask, reads them here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReminderText {
    /// Name of the Android notification channel reminders post to.
    pub channel_name: String,
    /// Body of the notification for a task due today.
    pub due_today: String,
}

impl Default for ReminderText {
    fn default() -> Self {
        Self {
            channel_name: DEFAULT_CHANNEL_NAME.to_string(),
            due_today: "Due today".to_string(),
        }
    }
}

/// Read the reminder text; absent rows read as [`ReminderText::default`].
pub async fn get_text(pool: &SqlitePool) -> Result<ReminderText, AppError> {
    let rows = sqlx::query!(
        "SELECT key, value FROM app_settings WHERE key IN (?, ?)",
        CHANNEL_NAME_KEY,
        DUE_TODAY_KEY
    )
    .fetch_all(pool)
    .await?;
    let mut text = ReminderText::default();
    for row in rows {
        if row.key == CHANNEL_NAME_KEY {
            text.channel_name = row.value;
        } else {
            text.due_today = row.value;
        }
    }
    Ok(text)
}

/// Persist the reminder text. A blank string is rejected so a notification
/// never goes out with an empty body or channel name.
pub async fn set_text(pool: &SqlitePool, text: &ReminderText) -> Result<(), AppError> {
    if text.channel_name.trim().is_empty() || text.due_today.trim().is_empty() {
        return Err(AppError::validation(
            "reminder text must not be blank".to_string(),
        ));
    }
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?), (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        CHANNEL_NAME_KEY,
        text.channel_name,
        now,
        DUE_TODAY_KEY,
        text.due_today,
        now,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// One open task due on the day being evaluated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueTask {
    pub id: String,
    pub content: Option<String>,
}

/// Open tasks due on `today` that this device has not yet notified for that
/// date. "Open" is the agenda's reading — live, and not `DONE` or
/// `CANCELLED`, nor on a template page or the journal template; a block with a
/// due date and no `todo_state` counts, because the agenda lists it too.
pub async fn due_tasks(pool: &SqlitePool, today: NaiveDate) -> Result<Vec<DueTask>, AppError> {
    let today = today.format("%Y-%m-%d").to_string();
    let rows = sqlx::query!(
        "SELECT id, content FROM blocks
         WHERE deleted_at IS NULL
           AND due_date = ?1
           AND (todo_state IS NULL OR todo_state NOT IN ('DONE', 'CANCELLED'))
           AND NOT EXISTS (
               SELECT 1 FROM block_properties tp
               WHERE tp.block_id = blocks.page_id AND tp.key IN ('template', 'journal-template')
                 AND tp.value_text = 'true'
           )
           AND NOT EXISTS (
               SELECT 1 FROM app_settings
               WHERE key = ?2 || blocks.id || '|' || ?1
           )
         ORDER BY id",
        today,
        LEDGER_PREFIX,
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| DueTask {
            id: row.id,
            content: row.content,
        })
        .collect())
}

/// Notification title for a task: its first line, cut to
/// `TITLE_MAX_CHARS` at a word boundary, or `Untitled task`.
pub fn notification_title(content: Option<&str>) -> String {
    let first_line = content
        .and_then(|c| c.lines().next())
        .map_or_default(str::trim);
    if first_line.is_empty() {
        return "Untitled task".to_string();
    }
    if first_line.chars().count() <= TITLE_MAX_CHARS {
        return first_line.to_string();
    }
    let head: String = first_line.chars().take(TITLE_MAX_CHARS).collect();
    let kept = head
        .rsplit_once(char::is_whitespace)
        .map_or(head.as_str(), |(kept, _)| kept);
    format!("{}…", kept.trim_end())
}

/// A notification dispatcher: the job hands it what would be sent, so a test
/// can capture the payloads without Tauri or an OS notification daemon.
pub type NotifyFn = dyn Fn(TaskNotification) -> Pin<Box<dyn Future<Output = Result<(), AppError>> + Send>>
    + Send
    + Sync;

/// The tick body against an explicit local wall-clock `now`, so the time gate
/// and the calendar day are testable. Returns how many reminders were
/// dispatched.
pub async fn fire_due_reminders(
    pool: &SqlitePool,
    now: NaiveDateTime,
    notify: &NotifyFn,
) -> Result<usize, AppError> {
    let settings = get_settings(pool).await?;
    if !settings.enabled || now.time() < parse_time(&settings.time)? {
        return Ok(0);
    }
    let text = get_text(pool).await?;
    let today = now.date();
    let tasks = due_tasks(pool, today).await?;
    let mut fired = 0;
    for task in tasks {
        let key = ledger_key(&task.id, &today.format("%Y-%m-%d").to_string());
        let now_ms = crate::db::now_ms();
        let claimed = sqlx::query!(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)
             ON CONFLICT(key) DO NOTHING",
            key,
            now_ms
        )
        .execute(pool)
        .await?;
        // The tick and `hand_over` can both be here: whoever wrote the row announces.
        if claimed.rows_affected() == 0 {
            continue;
        }
        let notification = TaskNotification {
            title: notification_title(task.content.as_deref()),
            body: Some(text.due_today.clone()),
            block_id: Some(task.id.clone()),
            channel_name: Some(text.channel_name.clone()),
        };
        match notify(notification).await {
            Ok(()) => fired += 1,
            Err(e) => tracing::warn!(
                block_id = %task.id,
                error = %e,
                "reminder notification failed to dispatch; not retried (at most once)"
            ),
        }
    }
    if fired > 0 {
        prune_ledger(pool, crate::db::now_ms()).await?;
    }
    Ok(fired)
}

/// Drop ledger rows older than [`LEDGER_RETENTION_MS`].
async fn prune_ledger(pool: &SqlitePool, now_ms: i64) -> Result<(), AppError> {
    let cutoff = now_ms.saturating_sub(LEDGER_RETENTION_MS);
    let pattern = format!("{LEDGER_PREFIX}%");
    sqlx::query!(
        "DELETE FROM app_settings WHERE key LIKE ? AND updated_at < ?",
        pattern,
        cutoff
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// The ledger key of `id`'s reminder for the due date `date`, `YYYY-MM-DD`.
fn ledger_key(id: &str, date: &str) -> String {
    format!("{LEDGER_PREFIX}{id}|{date}")
}

/// The number Android knows a reminder by. It comes from the ledger key, so an
/// alarm still waiting can be matched to its row.
fn notification_id(ledger_key: &str) -> i32 {
    let hash = blake3::hash(ledger_key.as_bytes());
    let [a, b, c, d, ..] = *hash.as_bytes();
    i32::from_be_bytes([a, b, c, d])
}

/// When the reminder for the due date `date` is due, in epoch milliseconds.
/// The later one when the clock shows the time twice that day, so it is never
/// past while the tick still waits for it. `None` for a time the clock skips;
/// the tick has that one.
fn reminder_at(date: &str, time: NaiveTime) -> Option<i64> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .ok()?
        .and_time(time)
        .and_local_timezone(Local)
        .latest()
        .map(|at| at.timestamp_millis())
}

/// A reminder for Android to announce by itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledReminder {
    /// The number to give the notification.
    pub id: i32,
    pub title: String,
    pub body: String,
    /// When to announce it, in epoch milliseconds.
    pub at: i64,
}

/// Android's half of the reminders: take back the ones that have not rung, and
/// answer with the ones Android is to announce from now on.
///
/// `cancelled` are the numbers of the alarms the caller just cancelled, late
/// ones included: Android rings up to an hour after the asked time. One of
/// today whose time has passed is announced here at once, as the tick would;
/// one of an earlier day is not announced any more.
///
/// The rows are written before the caller sets the alarms: like a dispatch that
/// fails, an alarm that could not be set is a reminder lost, never a duplicate.
pub async fn hand_over(
    pool: &SqlitePool,
    now: DateTime<Local>,
    cancelled: &[i32],
    on_screen: bool,
    notify: &NotifyFn,
) -> Result<Vec<ScheduledReminder>, AppError> {
    let now_ms = now.timestamp_millis();
    take_back(pool, now_ms, cancelled).await?;
    fire_due_reminders(pool, now.naive_local(), notify).await?;
    prune_ledger(pool, now_ms).await?;

    let settings = get_settings(pool).await?;
    if !settings.enabled {
        return Ok(Vec::new());
    }
    let time = parse_time(&settings.time)?;
    let text = get_text(pool).await?;
    let today = now.date_naive();
    let from = if on_screen {
        today + Days::new(1)
    } else {
        today
    };
    let from = from.format("%Y-%m-%d").to_string();
    let to = (today + Days::new(HAND_OVER_DAYS))
        .format("%Y-%m-%d")
        .to_string();

    let mut tx = CommandTx::begin_immediate(pool, "reminders_hand_over").await?;
    let rows = sqlx::query!(
        r#"SELECT id, content, due_date AS "due_date!" FROM blocks
         WHERE deleted_at IS NULL
           AND due_date BETWEEN ?1 AND ?2
           AND (todo_state IS NULL OR todo_state NOT IN ('DONE', 'CANCELLED'))
           AND NOT EXISTS (
               SELECT 1 FROM block_properties tp
               WHERE tp.block_id = blocks.page_id AND tp.key IN ('template', 'journal-template')
                 AND tp.value_text = 'true'
           )
           AND NOT EXISTS (
               SELECT 1 FROM app_settings
               WHERE key = ?3 || blocks.id || '|' || blocks.due_date
           )
         ORDER BY due_date, id
         LIMIT ?4"#,
        from,
        to,
        LEDGER_PREFIX,
        HAND_OVER_MAX,
    )
    .fetch_all(&mut **tx)
    .await?;
    let mut reminders = Vec::with_capacity(rows.len());
    let mut ledger = Vec::with_capacity(rows.len());
    for row in rows {
        let Some(at) = reminder_at(&row.due_date, time) else {
            continue;
        };
        let key = ledger_key(&row.id, &row.due_date);
        reminders.push(ScheduledReminder {
            id: notification_id(&key),
            title: notification_title(row.content.as_deref()),
            body: text.due_today.clone(),
            at,
        });
        ledger.push((key, at.to_string()));
    }
    write_handed_over(&mut tx, now_ms, &ledger).await?;
    tx.commit_without_dispatch().await?;
    Ok(reminders)
}

/// Write a ledger row for each handed-over reminder: its key and when it rings.
async fn write_handed_over(
    conn: &mut sqlx::SqliteConnection,
    now_ms: i64,
    ledger: &[(String, String)],
) -> Result<(), AppError> {
    let ledger = serde_json::to_string(ledger)?;
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?
         FROM json_each(?)",
        now_ms,
        ledger,
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Delete the ledger rows of the handed-over reminders that did not ring: the
/// `cancelled` ones, and any whose time is still to come.
async fn take_back(pool: &SqlitePool, now_ms: i64, cancelled: &[i32]) -> Result<(), AppError> {
    let pattern = format!("{LEDGER_PREFIX}%");
    let rows = sqlx::query!(
        r#"SELECT key, CAST(value AS INTEGER) AS "at!: i64" FROM app_settings
         WHERE key LIKE ? AND value <> '1'"#,
        pattern
    )
    .fetch_all(pool)
    .await?;
    let unrung: Vec<String> = rows
        .into_iter()
        .filter(|row| row.at > now_ms || cancelled.contains(&notification_id(&row.key)))
        .map(|row| row.key)
        .collect();
    let unrung = serde_json::to_string(&unrung)?;
    sqlx::query!(
        "DELETE FROM app_settings WHERE key IN (SELECT value FROM json_each(?))",
        unrung
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// The maintenance-job body: [`fire_due_reminders`] at the local wall clock.
pub async fn reminders_tick(pool: &SqlitePool, notify: &NotifyFn) -> Result<(), AppError> {
    let fired = fire_due_reminders(pool, chrono::Local::now().naive_local(), notify).await?;
    if fired > 0 {
        tracing::info!(fired, "reminders_tick dispatched due-today notifications");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tempfile::TempDir;

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        (pool, dir)
    }

    async fn insert_task(
        pool: &SqlitePool,
        id: &str,
        content: &str,
        due: &str,
        todo_state: Option<&str>,
        deleted: bool,
    ) {
        let deleted_at: Option<i64> = deleted.then_some(1);
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, due_date, todo_state, deleted_at)
             VALUES (?, 'content', ?, 1, ?, ?, ?)",
        )
        .bind(id)
        .bind(content)
        .bind(due)
        .bind(todo_state)
        .bind(deleted_at)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn enable(pool: &SqlitePool, time: &str) {
        set_settings(
            pool,
            &ReminderSettings {
                enabled: true,
                time: time.to_string(),
            },
        )
        .await
        .unwrap();
    }

    async fn ledger_count(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM app_settings WHERE key LIKE 'reminders.fired.%'",
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    type Sent = Arc<Mutex<Vec<TaskNotification>>>;
    type NotifyFuture = Pin<Box<dyn Future<Output = Result<(), AppError>> + Send>>;

    fn boxed(fut: impl Future<Output = Result<(), AppError>> + Send + 'static) -> NotifyFuture {
        Box::pin(fut)
    }

    /// A sink that records every payload and answers `Ok`.
    fn recording_sink(sent: &Sent) -> Box<NotifyFn> {
        let sent = Arc::clone(sent);
        Box::new(move |n| {
            let sent = Arc::clone(&sent);
            boxed(async move {
                sent.lock().unwrap().push(n);
                Ok(())
            })
        })
    }

    fn day(date: &str, time: &str) -> NaiveDateTime {
        NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .unwrap()
            .and_time(NaiveTime::parse_from_str(time, "%H:%M").unwrap())
    }

    const TODAY: &str = "2026-09-07";

    #[tokio::test]
    async fn due_tasks_selects_open_tasks_due_today_not_yet_notified() {
        let (pool, _dir) = test_pool().await;
        insert_task(&pool, "01OPEN", "Open TODO", TODAY, Some("TODO"), false).await;
        insert_task(&pool, "01NOSTATE", "Dated, no state", TODAY, None, false).await;
        insert_task(&pool, "01DONE", "Done", TODAY, Some("DONE"), false).await;
        insert_task(
            &pool,
            "01CANCEL",
            "Cancelled",
            TODAY,
            Some("CANCELLED"),
            false,
        )
        .await;
        insert_task(
            &pool,
            "01TOMORROW",
            "Tomorrow",
            "2026-09-08",
            Some("TODO"),
            false,
        )
        .await;
        insert_task(&pool, "01TRASHED", "Trashed", TODAY, Some("TODO"), true).await;
        insert_task(
            &pool,
            "01FIRED",
            "Already fired",
            TODAY,
            Some("TODO"),
            false,
        )
        .await;
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES ('reminders.fired.01FIRED|2026-09-07', '1', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let tasks = due_tasks(&pool, NaiveDate::parse_from_str(TODAY, "%Y-%m-%d").unwrap())
            .await
            .unwrap();
        let ids: Vec<&str> = tasks.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["01NOSTATE", "01OPEN"],
            "only live, open, due-today, not-yet-notified tasks are selected"
        );
    }

    /// One open task due on `due` on each of three pages: a template, the
    /// journal template, and one whose `template` is not `true`, an ordinary page.
    async fn insert_tasks_on_template_pages(pool: &SqlitePool, due: &str) {
        for (page, key, value) in [
            ("TPL", "template", "true"),
            ("JOURNAL", "journal-template", "true"),
            ("DAILY", "template", "Daily"),
        ] {
            let task = format!("01{page}");
            insert_task(pool, &task, page, due, Some("TODO"), false).await;
            for sql in [
                "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'p', ?1)",
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?1, ?2, ?3)",
                "UPDATE blocks SET parent_id = ?1, page_id = ?1 WHERE id = ?4",
            ] {
                sqlx::query(sql)
                    .bind(page)
                    .bind(key)
                    .bind(value)
                    .bind(&task)
                    .execute(pool)
                    .await
                    .unwrap();
            }
        }
    }

    #[tokio::test]
    async fn due_tasks_leaves_out_the_templates_tasks() {
        let (pool, _dir) = test_pool().await;
        insert_tasks_on_template_pages(&pool, TODAY).await;

        let tasks = due_tasks(&pool, NaiveDate::parse_from_str(TODAY, "%Y-%m-%d").unwrap())
            .await
            .unwrap();
        let ids: Vec<&str> = tasks.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["01DAILY"]);
    }

    #[tokio::test]
    async fn hand_over_leaves_out_the_templates_tasks() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_tasks_on_template_pages(&pool, "2026-09-08").await;
        let sink = recording_sink(&Arc::default());

        let reminders = hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&reminders), ["DAILY"]);
    }

    #[tokio::test]
    async fn fires_exactly_once_across_two_ticks() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(
            &pool,
            "01TASK",
            "Write the release notes",
            TODAY,
            Some("TODO"),
            false,
        )
        .await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let first = fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();
        let second = fire_due_reminders(&pool, day(TODAY, "09:01"), &*sink)
            .await
            .unwrap();

        assert_eq!(first, 1, "the first tick past the reminder time fires");
        assert_eq!(second, 0, "the next tick must not fire the same task again");
        assert_eq!(ledger_count(&pool).await, 1, "one ledger row per fire");
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1, "exactly one notification was dispatched");
        assert_eq!(sent[0].title, "Write the release notes");
        assert_eq!(sent[0].body.as_deref(), Some("Due today"));
        assert_eq!(sent[0].block_id.as_deref(), Some("01TASK"));
        assert_eq!(
            sent[0].channel_name.as_deref(),
            Some("Reminders"),
            "with no stored text the channel keeps its English name"
        );
    }

    #[tokio::test]
    async fn a_fire_speaks_the_stored_reminder_text() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        set_text(
            &pool,
            &ReminderText {
                channel_name: "Erinnerungen".to_string(),
                due_today: "Heute fällig".to_string(),
            },
        )
        .await
        .unwrap();
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();

        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].body.as_deref(), Some("Heute fällig"));
        assert_eq!(sent[0].channel_name.as_deref(), Some("Erinnerungen"));
    }

    #[tokio::test]
    async fn reminder_text_round_trips() {
        let (pool, _dir) = test_pool().await;
        assert_eq!(
            get_text(&pool).await.unwrap(),
            ReminderText::default(),
            "absent rows read as the English defaults"
        );

        let wanted = ReminderText {
            channel_name: "Recordatorios".to_string(),
            due_today: "Vence hoy".to_string(),
        };
        set_text(&pool, &wanted).await.unwrap();
        assert_eq!(get_text(&pool).await.unwrap(), wanted, "round trip");
    }

    #[tokio::test]
    async fn set_text_rejects_a_blank_string() {
        let (pool, _dir) = test_pool().await;
        let blank_channel = ReminderText {
            channel_name: " \n".to_string(),
            due_today: "Vence hoy".to_string(),
        };
        let blank_body = ReminderText {
            channel_name: "Recordatorios".to_string(),
            due_today: "\t".to_string(),
        };
        for text in [blank_channel, blank_body] {
            let err = set_text(&pool, &text).await.unwrap_err();
            assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
        }
        assert_eq!(
            get_text(&pool).await.unwrap(),
            ReminderText::default(),
            "a rejected write stores nothing"
        );
    }

    #[tokio::test]
    async fn does_not_fire_before_the_reminder_time() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let early = fire_due_reminders(&pool, day(TODAY, "08:59"), &*sink)
            .await
            .unwrap();
        assert_eq!(early, 0, "08:59 is before a 09:00 reminder time");
        assert_eq!(
            ledger_count(&pool).await,
            0,
            "nothing claimed before the time"
        );

        let on_time = fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();
        assert_eq!(on_time, 1, "09:00 fires");
        assert_eq!(sent.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn disabled_settings_fire_nothing() {
        let (pool, _dir) = test_pool().await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let fired = fire_due_reminders(&pool, day(TODAY, "23:00"), &*sink)
            .await
            .unwrap();
        assert_eq!(fired, 0, "reminders are off by default");
        assert_eq!(sent.lock().unwrap().len(), 0);
        assert_eq!(
            ledger_count(&pool).await,
            0,
            "a disabled job claims nothing"
        );
    }

    #[tokio::test]
    async fn a_failed_dispatch_is_not_retried() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let calls = Arc::new(Mutex::new(0usize));
        let sink: Box<NotifyFn> = {
            let calls = Arc::clone(&calls);
            Box::new(move |_| {
                *calls.lock().unwrap() += 1;
                boxed(async {
                    Err(AppError::InvalidOperation(
                        "notification daemon unresponsive".into(),
                    ))
                })
            })
        };

        let first = fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();
        let second = fire_due_reminders(&pool, day(TODAY, "09:01"), &*sink)
            .await
            .unwrap();
        assert_eq!(
            (first, second),
            (0, 0),
            "a failed dispatch counts as not fired"
        );
        assert_eq!(
            *calls.lock().unwrap(),
            1,
            "the ledger claims the task before dispatch, so the failure is not retried"
        );
    }

    #[tokio::test]
    async fn a_fire_prunes_ledger_rows_older_than_thirty_days() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let stale = crate::db::now_ms() - LEDGER_RETENTION_MS - 1;
        let fresh = crate::db::now_ms() - LEDGER_RETENTION_MS + 60_000;
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_at) VALUES
             ('reminders.fired.01OLD|2026-08-01', '1', ?),
             ('reminders.fired.01RECENT|2026-08-08', '1', ?)",
        )
        .bind(stale)
        .bind(fresh)
        .execute(&pool)
        .await
        .unwrap();
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();

        assert_eq!(
            ledger_count(&pool).await,
            2,
            "the stale row is pruned; the fresh row and today's fire remain"
        );
        let old: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM app_settings WHERE key = 'reminders.fired.01OLD|2026-08-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(old, 0, "the row older than 30 days is gone");
    }

    fn local(date: &str, time: &str) -> DateTime<Local> {
        day(date, time)
            .and_local_timezone(Local)
            .earliest()
            .unwrap()
    }

    fn titles(reminders: &[ScheduledReminder]) -> Vec<&str> {
        reminders.iter().map(|r| r.title.as_str()).collect()
    }

    fn ids(reminders: &[ScheduledReminder]) -> Vec<i32> {
        reminders.iter().map(|r| r.id).collect()
    }

    async fn set_due(pool: &SqlitePool, id: &str, due: &str) {
        sqlx::query("UPDATE blocks SET due_date = ? WHERE id = ?")
            .bind(due)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn hand_over_prunes_the_ledger_when_the_tick_announces_nothing() {
        let now = local(TODAY, "08:59");
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        sqlx::query(
            "INSERT INTO app_settings (key, value, updated_at) VALUES
             ('reminders.fired.01OLD|2026-08-01', '1', ?)",
        )
        .bind(now.timestamp_millis() - LEDGER_RETENTION_MS - 1)
        .execute(&pool)
        .await
        .unwrap();
        let sink = recording_sink(&Arc::default());

        hand_over(&pool, now, &[], false, &*sink).await.unwrap();
        assert_eq!(ledger_count(&pool).await, 0);
    }

    #[tokio::test]
    async fn hand_over_lists_the_open_tasks_of_the_next_fourteen_days() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        let todo = Some("TODO");
        insert_task(&pool, "01LAST", "In 14 days", "2026-09-21", todo, false).await;
        insert_task(&pool, "01TOMORROW", "Tomorrow", "2026-09-08", None, false).await;
        insert_task(&pool, "01TODAY", "Today", TODAY, todo, false).await;
        insert_task(&pool, "01FAR", "In 15 days", "2026-09-22", todo, false).await;
        insert_task(&pool, "01PAST", "Yesterday", "2026-09-06", todo, false).await;
        insert_task(&pool, "01DONE", "Done", "2026-09-08", Some("DONE"), false).await;
        insert_task(&pool, "01OFF", "Off", TODAY, Some("CANCELLED"), false).await;
        insert_task(&pool, "01TRASHED", "Trashed", "2026-09-08", todo, true).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let leaving = hand_over(&pool, local(TODAY, "08:59"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&leaving), ["Today", "Tomorrow", "In 14 days"]);
        assert_eq!(
            leaving.iter().map(|r| r.at).collect::<Vec<_>>(),
            [TODAY, "2026-09-08", "2026-09-21"].map(|d| local(d, "09:00").timestamp_millis())
        );
        assert!(leaving.iter().all(|r| r.body == "Due today"));

        let back = hand_over(&pool, local(TODAY, "08:59"), &ids(&leaving), true, &*sink)
            .await
            .unwrap();
        assert_eq!(
            titles(&back),
            ["Tomorrow", "In 14 days"],
            "on screen, the tick has today's"
        );
        assert_eq!(ledger_count(&pool).await, 2, "one row per reminder out");
        assert_eq!(sent.lock().unwrap().len(), 0, "nothing was due yet");
    }

    #[tokio::test]
    async fn hand_over_takes_the_nearest_hundred() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        for n in 0..100 {
            insert_task(&pool, &format!("02{n:03}"), "Near", TODAY, None, false).await;
        }
        insert_task(&pool, "01FAR", "Far", "2026-09-08", None, false).await;
        let sink = recording_sink(&Arc::default());

        let reminders = hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&reminders), ["Near"; 100]);
        let mut distinct = ids(&reminders);
        distinct.sort_unstable();
        distinct.dedup();
        assert_eq!(distinct.len(), 100, "each reminder has a number of its own");
    }

    #[tokio::test]
    async fn the_tick_does_not_repeat_a_handed_over_reminder() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let reminders = hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&reminders), ["Task"]);
        for time in ["09:00", "10:30"] {
            fire_due_reminders(&pool, day(TODAY, time), &*sink)
                .await
                .unwrap();
        }
        // It rang at the instant it was due, so it is not among the cancelled ones.
        for time in ["09:00", "11:00"] {
            let after = hand_over(&pool, local(TODAY, time), &[], false, &*sink)
                .await
                .unwrap();
            assert_eq!(titles(&after), [""; 0]);
        }
        assert_eq!(sent.lock().unwrap().len(), 0, "Android announced it");
    }

    #[tokio::test]
    async fn a_late_alarm_taken_back_is_announced_at_once_and_once() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        insert_task(&pool, "01DONE", "Finished", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let waiting = ids(&hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap());
        assert_eq!(waiting.len(), 2);
        sqlx::query("UPDATE blocks SET todo_state = 'DONE' WHERE id = '01DONE'")
            .execute(&pool)
            .await
            .unwrap();

        let opened = hand_over(&pool, local(TODAY, "09:20"), &waiting, true, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&opened), [""; 0]);
        assert_eq!(
            sent.lock().unwrap().len(),
            1,
            "at once, not at the next tick"
        );
        let left = hand_over(&pool, local(TODAY, "09:21"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&left), [""; 0]);
        fire_due_reminders(&pool, day(TODAY, "09:22"), &*sink)
            .await
            .unwrap();

        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].title, "Task");
    }

    #[tokio::test]
    async fn a_task_moved_after_it_was_handed_over_is_announced_on_its_new_date_once() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);

        let first = hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap();
        set_due(&pool, "01TASK", "2026-09-08").await;
        let second = hand_over(&pool, local(TODAY, "08:10"), &ids(&first), false, &*sink)
            .await
            .unwrap();
        assert_eq!(
            second.iter().map(|r| r.at).collect::<Vec<_>>(),
            [local("2026-09-08", "09:00").timestamp_millis()]
        );
        assert_ne!(ids(&first), ids(&second));

        for (date, time) in [(TODAY, "09:00"), ("2026-09-08", "09:00")] {
            fire_due_reminders(&pool, day(date, time), &*sink)
                .await
                .unwrap();
        }
        assert_eq!(sent.lock().unwrap().len(), 0, "Android has tomorrow's");
        assert_eq!(ledger_count(&pool).await, 1);
    }

    #[tokio::test]
    async fn a_changed_time_or_text_counts_from_the_next_hand_over() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sink = recording_sink(&Arc::default());
        let first = hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap();

        enable(&pool, "18:30").await;
        set_text(
            &pool,
            &ReminderText {
                channel_name: "Recordatorios".to_string(),
                due_today: "Vence hoy".to_string(),
            },
        )
        .await
        .unwrap();
        // No number: a row whose alarm is gone does not keep the reminder back.
        let second = hand_over(&pool, local(TODAY, "08:10"), &[], false, &*sink)
            .await
            .unwrap();
        assert_eq!(
            second,
            [ScheduledReminder {
                id: first[0].id,
                title: "Task".to_string(),
                body: "Vence hoy".to_string(),
                at: local(TODAY, "18:30").timestamp_millis(),
            }]
        );
    }

    #[tokio::test]
    async fn turned_off_reminders_are_taken_back_and_none_handed_over() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01TASK", "Task", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        let sink = recording_sink(&sent);
        let waiting = ids(&hand_over(&pool, local(TODAY, "08:00"), &[], false, &*sink)
            .await
            .unwrap());
        assert_eq!(ledger_count(&pool).await, 1);
        set_settings(&pool, &ReminderSettings::default())
            .await
            .unwrap();

        let reminders = hand_over(&pool, local(TODAY, "08:30"), &waiting, false, &*sink)
            .await
            .unwrap();
        assert_eq!(titles(&reminders), [""; 0]);
        assert_eq!(ledger_count(&pool).await, 0);
        assert_eq!(sent.lock().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn a_reminder_claimed_by_someone_else_is_not_announced() {
        let (pool, _dir) = test_pool().await;
        enable(&pool, "09:00").await;
        insert_task(&pool, "01A", "First", TODAY, Some("TODO"), false).await;
        insert_task(&pool, "01B", "Second", TODAY, Some("TODO"), false).await;
        let sent: Sent = Arc::default();
        // While the first is dispatched, another run claims the second.
        let sink: Box<NotifyFn> = {
            let (pool, sent) = (pool.clone(), Arc::clone(&sent));
            Box::new(move |n| {
                let (pool, sent) = (pool.clone(), Arc::clone(&sent));
                boxed(async move {
                    sent.lock().unwrap().push(n);
                    sqlx::query(
                        "INSERT INTO app_settings (key, value, updated_at)
                         VALUES ('reminders.fired.01B|2026-09-07', '1', 0)",
                    )
                    .execute(&pool)
                    .await
                    .unwrap();
                    Ok(())
                })
            })
        };

        let fired = fire_due_reminders(&pool, day(TODAY, "09:00"), &*sink)
            .await
            .unwrap();
        assert_eq!(fired, 1);
        assert_eq!(sent.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn settings_round_trip_and_reject_a_malformed_time() {
        let (pool, _dir) = test_pool().await;
        assert_eq!(
            get_settings(&pool).await.unwrap(),
            ReminderSettings::default(),
            "absent rows read as the defaults"
        );

        let wanted = ReminderSettings {
            enabled: true,
            time: "18:30".to_string(),
        };
        set_settings(&pool, &wanted).await.unwrap();
        assert_eq!(get_settings(&pool).await.unwrap(), wanted, "round trip");

        let off = ReminderSettings {
            enabled: false,
            time: "07:15".to_string(),
        };
        set_settings(&pool, &off).await.unwrap();
        assert_eq!(get_settings(&pool).await.unwrap(), off, "upsert overwrites");

        let err = set_settings(
            &pool,
            &ReminderSettings {
                enabled: true,
                time: "9am".to_string(),
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
        assert_eq!(
            get_settings(&pool).await.unwrap(),
            off,
            "a rejected write leaves the stored settings untouched"
        );
    }

    #[test]
    fn notification_title_uses_first_line_and_cuts_at_a_word_boundary() {
        assert_eq!(notification_title(None), "Untitled task");
        assert_eq!(notification_title(Some("   \n")), "Untitled task");
        assert_eq!(
            notification_title(Some("  Renew the domain \nsecond")),
            "Renew the domain"
        );
        let long = "Write the release notes for the September build and post them to the forum";
        assert_eq!(
            notification_title(Some(long)),
            "Write the release notes for the September build and post…"
        );
        let unbroken = "x".repeat(70);
        assert_eq!(
            notification_title(Some(&unbroken)),
            format!("{}…", "x".repeat(60))
        );
    }

    #[test]
    fn notification_title_cuts_multibyte_text_at_a_multibyte_space() {
        let words = "日本語\u{3000}".repeat(20);
        assert_eq!(
            notification_title(Some(&words)),
            format!("{}日本語…", "日本語\u{3000}".repeat(14))
        );
    }
}
