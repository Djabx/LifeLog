//! CalDAV accounts (iCloud, Nextcloud…), set once in the general settings: each calendar of
//! the account can then feed a tracker. The password is kept encrypted with the server key.

use super::{fetch, Source};
use crate::db::{now, Db};
use crate::AppState;
use anyhow::{anyhow, Result};
use serde::Serialize;
use sqlx::Row as _;

/// A CalDAV account, as the app sees it (never its password).
#[derive(Debug, Clone, Serialize)]
pub struct CaldavAccount {
    pub id: String,
    pub server: String,
    pub username: String,
    /// « alex · caldav.icloud.com ».
    pub hint: String,
    pub created_at: String,
    #[serde(skip)]
    pub secret: String,
}

pub fn hint(server: &str, username: &str) -> String {
    let host = fetch::check_url(server)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    format!("{username} · {host}")
}

fn account_from(r: &sqlx::any::AnyRow) -> Result<CaldavAccount> {
    let server: String = r.try_get("server")?;
    let username: String = r.try_get("username")?;
    Ok(CaldavAccount {
        id: r.try_get("id")?,
        hint: hint(&server, &username),
        server,
        username,
        created_at: r.try_get("created_at")?,
        secret: r.try_get("secret")?,
    })
}

impl Db {
    /// Saves an account: the same server and user name again only update its password.
    pub async fn save_caldav_account(
        &self,
        user_id: &str,
        server: &str,
        username: &str,
        sealed: &str,
    ) -> Result<CaldavAccount> {
        let same = sqlx::query(
            "SELECT id FROM caldav_account WHERE user_id = $1 AND server = $2 AND username = $3",
        )
        .bind(user_id)
        .bind(server)
        .bind(username)
        .fetch_optional(&self.pool)
        .await?;
        let id = match same {
            Some(r) => {
                let id: String = r.try_get("id")?;
                sqlx::query("UPDATE caldav_account SET secret = $1 WHERE id = $2")
                    .bind(sealed)
                    .bind(&id)
                    .execute(&self.pool)
                    .await?;
                id
            }
            None => {
                let id = uuid::Uuid::now_v7().to_string();
                sqlx::query("INSERT INTO caldav_account (id, user_id, server, username, secret, created_at) VALUES ($1, $2, $3, $4, $5, $6)")
                    .bind(&id)
                    .bind(user_id)
                    .bind(server)
                    .bind(username)
                    .bind(sealed)
                    .bind(now())
                    .execute(&self.pool)
                    .await?;
                id
            }
        };
        self.caldav_account(user_id, &id)
            .await?
            .ok_or_else(|| anyhow!("CalDAV account not saved"))
    }

    pub async fn caldav_account(&self, user_id: &str, id: &str) -> Result<Option<CaldavAccount>> {
        sqlx::query("SELECT id, server, username, secret, created_at FROM caldav_account WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(account_from)
            .transpose()
    }

    pub async fn caldav_accounts(&self, user_id: &str) -> Result<Vec<CaldavAccount>> {
        sqlx::query("SELECT id, server, username, secret, created_at FROM caldav_account WHERE user_id = $1 ORDER BY created_at")
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(account_from)
            .collect()
    }

    /// Deletes an account and unlinks its calendars. The events already brought stay.
    pub async fn delete_caldav_account(&self, user_id: &str, id: &str) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM calendar_feed WHERE user_id = $1 AND account_id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let gone = sqlx::query("DELETE FROM caldav_account WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected()
            > 0;
        tx.commit().await?;
        Ok(gone)
    }

    async fn set_feed_account(&self, feed_id: &str, account_id: &str, sealed: &str) -> Result<()> {
        sqlx::query("UPDATE calendar_feed SET account_id = $1, secret = $2 WHERE id = $3")
            .bind(account_id)
            .bind(sealed)
            .bind(feed_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

impl AppState {
    /// Keeps a CalDAV account given with its password (checked by the caller), and returns
    /// the source that reads `calendar` with it.
    pub async fn caldav_account_for(&self, user_id: &str, src: &Source) -> Result<Source> {
        let Source::Caldav {
            server,
            username,
            password,
            calendar,
            name,
        } = src
        else {
            return Ok(src.clone());
        };
        let sealed = self.secrets()?.seal(password)?;
        let acc = self
            .db
            .save_caldav_account(user_id, server.trim(), username.trim(), &sealed)
            .await?;
        Ok(Source::Account {
            account: acc.id,
            calendar: calendar.clone(),
            name: name.clone(),
        })
    }
}

/// Calendars linked before accounts existed carry their password: each gets its account
/// (one per server and user name), so it shows in the general settings. Nothing is read.
pub async fn adopt(state: &AppState) -> Result<usize> {
    let mut moved = 0;
    for feed in state.db.all_feeds().await? {
        if feed.account_id.is_some() || feed.kind != "caldav" {
            continue;
        }
        let source = state.open_source(&feed.secret)?;
        let Source::Caldav { .. } = source else {
            continue;
        };
        let source = state.caldav_account_for(&feed.user_id, &source).await?;
        let sealed = state.seal_source(&source)?;
        let account = source.account_id().unwrap_or_default();
        state
            .db
            .set_feed_account(&feed.id, account, &sealed)
            .await?;
        moved += 1;
    }
    if moved > 0 {
        tracing::info!("{moved} linked calendars moved to CalDAV accounts");
    }
    Ok(moved)
}
