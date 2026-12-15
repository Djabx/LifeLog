//! Attached files: the rows travel through the sync, the contents through `/blobs`.

mod common;

use axum::http::StatusCode;
use common::*;
use lifelog_server::config::{parse_size, AttachmentsConfig, Size};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn attachment(id: &str, event_id: &str, content: &[u8]) -> Value {
    json!({
        "id": id, "event_id": event_id, "kind": "trace", "name": "run.gpx", "mime": "application/gpx+xml",
        "size": content.len(), "sha256": sha(content), "thumb": null,
        "created_at": "2026-11-25T08:30:00.000Z", "updated_at": "1795600000003-0000-dev1", "device_id": "dev1"
    })
}

async fn arrange(c: &Client) {
    let data = json!({ "changes": {
        "tile": [tile("t1", "Course", "1795600000000-0000-dev1")],
        "event": [event("e1", "t1", "1795600000001-0000-dev1"), event("e2", "t1", "1795600000001-0000-dev1")],
    }});
    let (s, _, _) = c.req("POST", "/api/v1/changes", Some(data), None).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn rows_sync_and_erasing_the_entry_erases_the_file() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        arrange(&c).await;
        let content = b"<gpx/>";
        let push = json!({ "changes": { "attachment": [attachment("a1", "e1", content), attachment("a2", "e2", content)] }});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 2, "{url}");

        let (put, _, _) = c
            .raw(
                "PUT",
                &format!("/api/v1/blobs/{}", sha(content)),
                content.to_vec(),
                &[],
            )
            .await;
        assert_eq!(put, StatusCode::CREATED, "{url}");

        // The other devices get the rows.
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        assert_eq!(
            v["changes"]["attachment"].as_array().unwrap().len(),
            2,
            "{url}"
        );

        // Erasing one entry drops its row only: the other row still refers to the content.
        let purge = json!({ "changes": { "purge": [{"id": "e1", "tbl": "event", "updated_at": "1795600000010-0000-dev1", "device_id": "dev1"}] }});
        c.req("POST", "/api/v1/changes", Some(purge), None).await;
        let (s, _, bytes) = c
            .raw(
                "GET",
                &format!("/api/v1/blobs/{}", sha(content)),
                vec![],
                &[],
            )
            .await;
        assert_eq!(
            (s, bytes.as_slice()),
            (StatusCode::OK, &content[..]),
            "{url}"
        );

        // Erasing the attachment itself, the last reference: the content goes.
        let purge = json!({ "changes": { "purge": [{"id": "a2", "tbl": "attachment", "updated_at": "1795600000011-0000-dev1", "device_id": "dev1"}] }});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        let (s, _, _) = c
            .raw(
                "GET",
                &format!("/api/v1/blobs/{}", sha(content)),
                vec![],
                &[],
            )
            .await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{url}");
        assert_eq!(
            state.db.blobs_used(&me_id(&c).await).await.unwrap(),
            0,
            "{url}"
        );

        // An erased attachment does not come back, and a row for an erased entry is ignored.
        let again = json!({ "changes": { "attachment": [attachment("a2", "e2", content), attachment("a3", "e1", content)] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(again), None).await;
        assert_eq!(v["summary"]["ignored"], 2, "{url}");
    }
}

async fn me_id(c: &Client) -> String {
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    me["user"]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn erasing_a_tile_erases_the_files_of_its_entries() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        arrange(&c).await;
        let content = b"photo";
        let push = json!({ "changes": { "attachment": [attachment("a1", "e1", content)] }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        c.raw(
            "PUT",
            &format!("/api/v1/blobs/{}", sha(content)),
            content.to_vec(),
            &[],
        )
        .await;
        let purge = json!({ "changes": { "purge": [{"id": "t1", "tbl": "tile", "updated_at": "1795600000010-0000-dev1", "device_id": "dev1"}] }});
        c.req("POST", "/api/v1/changes", Some(purge), None).await;
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment WHERE user_id = $1")
            .bind(me_id(&c).await)
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{url}");
        let (s, _, _) = c
            .raw(
                "GET",
                &format!("/api/v1/blobs/{}", sha(content)),
                vec![],
                &[],
            )
            .await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{url}");
    }
}

#[tokio::test]
async fn invalid_rows_are_ignored() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        arrange(&c).await;
        let mut bad_sha = attachment("a1", "e1", b"x");
        bad_sha["sha256"] = json!("../../etc/passwd");
        let mut bad_thumb = attachment("a2", "e1", b"x");
        bad_thumb["thumb"] = json!("javascript:alert(1)");
        let mut negative = attachment("a3", "e1", b"x");
        negative["size"] = json!(-1);
        let mut no_event = attachment("a4", "e1", b"x");
        no_event["event_id"] = json!("");
        let mut good = attachment("a5", "e1", b"x");
        good["thumb"] = json!("data:image/jpeg;base64,AAAA");
        let push =
            json!({ "changes": { "attachment": [bad_sha, bad_thumb, negative, no_event, good] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(v["summary"]["ignored"], 4, "{url}");
        assert_eq!(v["summary"]["inserted"], 1, "{url}");
    }
}

#[tokio::test]
async fn blob_upload_checks_content_size_and_room() {
    let state = state_with(|f| {
        f.attachments = AttachmentsConfig {
            dir: Some(tempfile::tempdir().unwrap().keep()),
            max_per_user: Some(Size::Text("10B".into())),
        }
    })
    .await;
    let c = login(&state).await;
    let (s, _, _) = c
        .raw("PUT", "/api/v1/blobs/not-a-sha", b"x".to_vec(), &[])
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = c
        .raw(
            "PUT",
            &format!("/api/v1/blobs/{}", sha(b"other")),
            b"abc".to_vec(),
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "content must hash to its name");

    let six = b"123456";
    let (s, _, _) = c
        .raw(
            "PUT",
            &format!("/api/v1/blobs/{}", sha(six)),
            six.to_vec(),
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let (s, _, _) = c
        .raw(
            "PUT",
            &format!("/api/v1/blobs/{}", sha(six)),
            six.to_vec(),
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "same content twice: stored once");
    let seven = b"abcdefg";
    let (s, _, _) = c
        .raw(
            "PUT",
            &format!("/api/v1/blobs/{}", sha(seven)),
            seven.to_vec(),
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::INSUFFICIENT_STORAGE);

    let (_, v, _) = c.req("GET", "/api/v1/blobs", None, None).await;
    assert_eq!((v["used"].as_u64(), v["max"].as_u64()), (Some(6), Some(10)));

    let big = vec![0u8; 26 * 1024 * 1024];
    let (s, _, _) = c
        .raw("PUT", &format!("/api/v1/blobs/{}", sha(&big)), big, &[])
        .await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn blobs_are_private_and_served_by_range() {
    let state = state_with(|_| {}).await;
    let alex = login(&state).await;
    let content = b"0123456789";
    alex.raw(
        "PUT",
        &format!("/api/v1/blobs/{}", sha(content)),
        content.to_vec(),
        &[],
    )
    .await;

    let (s, h, bytes) = alex
        .raw(
            "GET",
            &format!("/api/v1/blobs/{}", sha(content)),
            vec![],
            &[("range", "bytes=2-4")],
        )
        .await;
    assert_eq!(
        (s, bytes.as_slice()),
        (StatusCode::PARTIAL_CONTENT, &b"234"[..])
    );
    assert_eq!(h["content-type"], "application/octet-stream");
    assert_eq!(h["x-content-type-options"], "nosniff");

    // Another user has not got it, nor a signed-out visitor.
    let other = login(&state).await;
    let (s, _, _) = other
        .raw(
            "GET",
            &format!("/api/v1/blobs/{}", sha(content)),
            vec![],
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = Client::anonymous(&state)
        .raw(
            "GET",
            &format!("/api/v1/blobs/{}", sha(content)),
            vec![],
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _, _) = alex
        .raw("GET", "/api/v1/blobs/..%2F..%2Fx", vec![], &[])
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // A blob row whose file has gone is a plain 404.
    std::fs::remove_dir_all(&state.config.attachments_dir).unwrap();
    let (s, _, _) = alex
        .raw(
            "GET",
            &format!("/api/v1/blobs/{}", sha(content)),
            vec![],
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[test]
fn sizes_and_defaults() {
    assert_eq!(parse_size("1GB").unwrap(), 1 << 30);
    assert_eq!(parse_size(" 500 mb ").unwrap(), 500 << 20);
    assert_eq!(parse_size("1.5G").unwrap(), 3 << 29);
    assert_eq!(parse_size("2048").unwrap(), 2048);
    assert_eq!(parse_size("2KiB").unwrap(), 2048);
    assert!(parse_size("lots").is_err());
    assert!(parse_size("5XB").is_err());

    let default = lifelog_server::config::Config::from_parts(Default::default()).unwrap();
    assert_eq!(default.attachments_max_per_user, 1 << 30);
    assert!(default.attachments_dir.ends_with("attachments"));
    let unlimited =
        lifelog_server::config::Config::from_parts(lifelog_server::config::FileConfig {
            attachments: AttachmentsConfig {
                dir: None,
                max_per_user: Some(Size::Bytes(0)),
            },
            ..Default::default()
        })
        .unwrap();
    assert_eq!(unlimited.attachments_max_per_user, 0);
}

#[tokio::test]
async fn a_file_keeps_its_own_sandbox_policy() {
    let state = state_with(|_| {}).await;
    let c = login(&state).await;
    arrange(&c).await;
    let content = b"<html><script>alert(1)</script></html>";
    let push = json!({ "changes": { "attachment": [attachment("a1", "e1", content)] }});
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let url = format!("/api/v1/blobs/{}", sha(content));
    c.raw("PUT", &url, content.to_vec(), &[]).await;
    let (s, headers, _) = c.raw("GET", &url, Vec::new(), &[]).await;
    assert_eq!(s, StatusCode::OK);
    // The app-wide policy does not replace the stricter one of an uploaded file.
    assert_eq!(headers["content-security-policy"], "sandbox");
    assert_eq!(headers["x-content-type-options"], "nosniff");
}
