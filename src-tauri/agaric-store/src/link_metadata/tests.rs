//! Unit tests for `link_metadata`: HTML parsing, URL helpers, and DB ops.

use super::html_parser::{detect_auth_required, parse_description, parse_favicon, parse_title};
use super::html_parser::{
    extract_domain, extract_meta_refresh_url, extract_origin, resolve_url, truncate_str,
};
use super::{
    AppError, LinkMetadata, MAX_BODY_SIZE, cleanup_stale, fetch_metadata, get_cached,
    is_blocked_ip, read_body_limited, upsert,
};
use crate::db::now_ms;
use crate::test_support::test_pool;

// ======================================================================
// parse_title tests
// ======================================================================

#[test]
fn parse_title_from_title_tag() {
    let html = "<html><head><title>Hello World</title></head></html>";
    assert_eq!(
        parse_title(html),
        Some("Hello World".to_string()),
        "should extract title from <title> tag"
    );
}

#[test]
fn parse_title_from_og_title() {
    let html = r#"<html><head><meta property="og:title" content="OG Title"></head></html>"#;
    assert_eq!(
        parse_title(html),
        Some("OG Title".to_string()),
        "should extract title from og:title meta"
    );
}

#[test]
fn parse_title_og_title_preferred_over_title_tag() {
    let html = r#"<html><head>
        <title>Tag Title</title>
        <meta property="og:title" content="OG Title">
    </head></html>"#;
    assert_eq!(
        parse_title(html),
        Some("OG Title".to_string()),
        "og:title should be preferred over <title> tag"
    );
}

#[test]
fn parse_title_missing_returns_none() {
    let html = "<html><head></head><body>No title</body></html>";
    assert_eq!(
        parse_title(html),
        None,
        "should return None when no title found"
    );
}

#[test]
fn parse_title_empty_returns_none() {
    let html = "<html><head><title>   </title></head></html>";
    assert_eq!(
        parse_title(html),
        None,
        "should return None for whitespace-only title"
    );
}

#[test]
fn parse_title_trims_whitespace() {
    let html = "<html><head><title>  Spaced  </title></head></html>";
    assert_eq!(
        parse_title(html),
        Some("Spaced".to_string()),
        "should trim whitespace from title"
    );
}

#[test]
fn parse_title_truncates_to_500_chars() {
    let long_title = "a".repeat(600);
    let html = format!("<html><head><title>{long_title}</title></head></html>");
    let result = parse_title(&html).unwrap();
    assert_eq!(result.len(), 500, "should truncate title to 500 chars");
}

#[test]
fn parse_title_decodes_html_entities() {
    let html = "<html><head><title>Tom &amp; Jerry</title></head></html>";
    assert_eq!(
        parse_title(html),
        Some("Tom & Jerry".to_string()),
        "should decode HTML entities in title"
    );
}

/// I-Search-16: regression test pinning the current over-decoding of
/// chained / double-escaped HTML entities.
///
/// The input `Tom &amp;lt; Jerry` is the HTML encoding of the literal
/// four-character text `Tom &lt; Jerry` (i.e. the user wants the
/// literal `&lt;` to render). A correct single-pass decoder would
/// produce `Tom &lt; Jerry`. Our chained `replace` pipeline first
/// rewrites `&amp;` → `&`, producing `Tom &lt; Jerry`, then re-scans
/// and rewrites `&lt;` → `<`, collapsing the result to `Tom < Jerry`.
///
/// This test fails the moment we land a single-pass decoder
/// (`html-escape` / `htmlescape` crate or a hand-rolled scanner), at
/// which point the assertion should be updated to expect the correct
/// `Tom &lt; Jerry`. See `decode_html_entities`'s docstring and
/// I-Search-16.
#[test]
fn parse_title_chained_entity_known_limitation() {
    let html = "<html><head><title>Tom &amp;lt; Jerry</title></head></html>";
    assert_eq!(
        parse_title(html),
        Some("Tom < Jerry".to_string()),
        "current chained-replace decoder over-decodes `&amp;lt;` to `<`; \
         a single-pass decoder would yield `Tom &lt; Jerry` (I-Search-16)"
    );
}

// ======================================================================
// parse_favicon tests
// ======================================================================

#[test]
fn parse_favicon_from_link_rel_icon() {
    let html = r#"<html><head><link rel="icon" href="/img/favicon.png"></head></html>"#;
    assert_eq!(
        parse_favicon(html, "https://example.com/page"),
        Some("https://example.com/img/favicon.png".to_string()),
        "should extract favicon from link rel icon"
    );
}

#[test]
fn parse_favicon_from_shortcut_icon() {
    let html = r#"<html><head><link rel="shortcut icon" href="/favicon.ico"></head></html>"#;
    assert_eq!(
        parse_favicon(html, "https://example.com/page"),
        Some("https://example.com/favicon.ico".to_string()),
        "should extract favicon from shortcut icon"
    );
}

#[test]
fn parse_favicon_absolute_url() {
    let html =
        r#"<html><head><link rel="icon" href="https://cdn.example.com/icon.png"></head></html>"#;
    assert_eq!(
        parse_favicon(html, "https://example.com/page"),
        Some("https://cdn.example.com/icon.png".to_string()),
        "should keep absolute favicon URL unchanged"
    );
}

#[test]
fn parse_favicon_relative_url_resolution() {
    let html = r#"<html><head><link rel="icon" href="images/icon.png"></head></html>"#;
    assert_eq!(
        parse_favicon(html, "https://example.com/path/page"),
        Some("https://example.com/path/images/icon.png".to_string()),
        "should resolve relative favicon URL against base"
    );
}

#[test]
fn parse_favicon_fallback_to_favicon_ico() {
    let html = "<html><head></head></html>";
    assert_eq!(
        parse_favicon(html, "https://example.com/page"),
        Some("https://example.com/favicon.ico".to_string()),
        "should fall back to /favicon.ico when no link tag found"
    );
}

#[test]
fn parse_favicon_protocol_relative() {
    let html = r#"<html><head><link rel="icon" href="//cdn.example.com/icon.png"></head></html>"#;
    assert_eq!(
        parse_favicon(html, "https://example.com/page"),
        Some("https://cdn.example.com/icon.png".to_string()),
        "should resolve protocol-relative favicon URL"
    );
}

// ======================================================================
// parse_description tests
// ======================================================================

#[test]
fn parse_description_from_meta_name() {
    let html = r#"<html><head><meta name="description" content="A nice page"></head></html>"#;
    assert_eq!(
        parse_description(html),
        Some("A nice page".to_string()),
        "should extract description from meta name"
    );
}

#[test]
fn parse_description_from_og_description() {
    let html = r#"<html><head><meta property="og:description" content="OG desc"></head></html>"#;
    assert_eq!(
        parse_description(html),
        Some("OG desc".to_string()),
        "should extract description from og:description"
    );
}

#[test]
fn parse_description_og_preferred_over_meta_name() {
    let html = r#"<html><head>
        <meta name="description" content="Plain desc">
        <meta property="og:description" content="OG desc">
    </head></html>"#;
    assert_eq!(
        parse_description(html),
        Some("OG desc".to_string()),
        "og:description should be preferred over meta name"
    );
}

#[test]
fn parse_description_missing_returns_none() {
    let html = "<html><head></head></html>";
    assert_eq!(
        parse_description(html),
        None,
        "should return None when no description found"
    );
}

#[test]
fn parse_description_truncates_to_300_chars() {
    let long_desc = "b".repeat(400);
    let html =
        format!(r#"<html><head><meta name="description" content="{long_desc}"></head></html>"#);
    let result = parse_description(&html).unwrap();
    assert_eq!(
        result.len(),
        300,
        "should truncate description to 300 chars"
    );
}

// ======================================================================
// extract_meta_refresh_url tests (I-Search-8)
//
// Some servers wrap the redirect URL inside quotes within the `content`
// attribute (e.g. `content="0;url='https://example.com'"`). Before the
// I-Search-8 fix, the outer `trim()` left the inner quotes intact,
// which then poisoned `extract_domain` / `detect_auth_required` —
// silent false negative for auth detection. These tests pin the
// quote-stripping behaviour and the unquoted regression baseline.
// ======================================================================

/// I-Search-8: single-quoted URL inside a `content` attribute is
/// unwrapped so downstream URL parsing sees a clean URL.
#[test]
fn extract_meta_refresh_url_strips_single_quoted_url_i_search_8() {
    let html = r#"<html><head>
        <meta http-equiv="refresh" content="0;url='https://example.com'">
    </head></html>"#;
    assert_eq!(
        extract_meta_refresh_url(html),
        Some("https://example.com".to_string()),
        "single quotes around the URL must be stripped (I-Search-8)"
    );
}

/// I-Search-8: double-quoted URL inside a `content` attribute is
/// unwrapped (the outer `extract_attribute_value` already accepts the
/// single-quoted `content='...'` form, so the inner `"..."` survives
/// to the trim/strip pipeline).
#[test]
fn extract_meta_refresh_url_strips_double_quoted_url_i_search_8() {
    let html = r#"<html><head>
        <meta http-equiv='refresh' content='0;url="https://example.com"'>
    </head></html>"#;
    assert_eq!(
        extract_meta_refresh_url(html),
        Some("https://example.com".to_string()),
        "double quotes around the URL must be stripped (I-Search-8)"
    );
}

/// I-Search-8 regression: the common unquoted form must keep
/// returning the URL unchanged after the quote-stripping pass is
/// added.
#[test]
fn extract_meta_refresh_url_unchanged_for_unquoted_url_i_search_8() {
    let html = r#"<html><head>
        <meta http-equiv="refresh" content="0;url=https://example.com">
    </head></html>"#;
    assert_eq!(
        extract_meta_refresh_url(html),
        Some("https://example.com".to_string()),
        "unquoted URL must round-trip unchanged (I-Search-8 regression guard)"
    );
}

// ======================================================================
// Truncate_str tests
//
// `truncate_str` must truncate by `char` count, not byte count. The old
// implementation used `s.len() <= max_chars` (a byte comparison) and a
// byte-indexed `is_char_boundary` walk-back, which over-truncated CJK
// (3 bytes/char) and emoji (4 bytes/char) input by ~3x and ~4x
// respectively. These tests pin the new char-based contract.
// ======================================================================

#[test]
fn truncate_str_ascii_shorter_than_max() {
    // Input shorter than the limit is returned unchanged.
    assert_eq!(truncate_str("hello", 10), "hello");
}

#[test]
fn truncate_str_ascii_exact_max() {
    // Input exactly at the limit is returned unchanged (the (max+1)th
    // char does not exist, so `char_indices().nth(max_chars)` is None).
    assert_eq!(truncate_str("hello", 5), "hello");
}

#[test]
fn truncate_str_ascii_longer_than_max() {
    // ASCII: bytes == chars, so the result is exactly `max_chars` bytes.
    let out = truncate_str("hello world", 5);
    assert_eq!(out, "hello");
    assert_eq!(out.len(), 5);
    assert_eq!(out.chars().count(), 5);
}

#[test]
fn truncate_str_cjk_within_max_chars_returns_full() {
    // 5 CJK characters = 15 bytes in UTF-8. With max_chars=10, the new
    // (char-based) contract returns the full string. The old byte-based
    // implementation incorrectly trimmed it (15 > 10).
    let s = "你好世界！"; // 5 chars, 15 bytes
    assert_eq!(s.chars().count(), 5);
    assert_eq!(s.len(), 15);
    let out = truncate_str(s, 10);
    assert_eq!(out, s, "5-char CJK input must survive max_chars=10");
    assert_eq!(out.chars().count(), 5);
}

#[test]
fn truncate_str_cjk_exceeds_max_chars() {
    // 5 CJK chars truncated to 3 chars: result is 3 chars / 9 bytes,
    // and remains a valid UTF-8 slice (truncation lands on a char
    // boundary because `char_indices()` only yields boundaries).
    let s = "你好世界！"; // 5 chars
    let out = truncate_str(s, 3);
    assert_eq!(out.chars().count(), 3);
    assert_eq!(out.len(), 9, "3 CJK chars = 9 bytes");
    assert_eq!(out, "你好世");
}

#[test]
fn truncate_str_mixed_ascii_and_emoji() {
    // "Hi 👋👋👋" = 'H', 'i', ' ', '👋', '👋', '👋' (6 chars).
    // Each 👋 is U+1F44B → 4 bytes in UTF-8.
    // max_chars=4 must yield "Hi 👋" (4 chars, 3 ASCII bytes + 4 emoji
    // bytes = 7 bytes), not a mid-codepoint slice.
    let s = "Hi 👋👋👋";
    assert_eq!(s.chars().count(), 6);
    let out = truncate_str(s, 4);
    assert_eq!(out.chars().count(), 4);
    assert_eq!(out, "Hi 👋");
    // Sanity: confirm the slice is on a UTF-8 boundary (str::is_char_boundary
    // is implicit in any successful &str slice — but we check end-of-slice
    // here to make the contract explicit).
    assert!(s.is_char_boundary(out.len()));
}

#[test]
fn truncate_str_empty_string() {
    // Empty input returns empty regardless of max_chars.
    assert_eq!(truncate_str("", 10), "");
}

#[test]
fn truncate_str_zero_max_chars() {
    // max_chars=0: `char_indices().nth(0)` is the byte index of the
    // first character (0), so we slice `&s[..0]` = "".
    assert_eq!(truncate_str("hello", 0), "");
    assert_eq!(truncate_str("你好", 0), "");
}

// ======================================================================
// detect_auth_required tests
// ======================================================================

#[test]
fn detect_auth_401_status() {
    assert!(
        detect_auth_required(401, "https://example.com", "https://example.com", ""),
        "401 status should indicate auth required"
    );
}

#[test]
fn detect_auth_403_status() {
    assert!(
        detect_auth_required(403, "https://example.com", "https://example.com", ""),
        "403 status should indicate auth required"
    );
}

#[test]
fn detect_auth_redirect_different_domain_with_password() {
    let body = r#"<html><body><form><input type="password" name="pass"></form></body></html>"#;
    assert!(
        detect_auth_required(
            200,
            "https://app.example.com",
            "https://login.example.org",
            body
        ),
        "redirect to different domain with password input should indicate auth"
    );
}

#[test]
fn detect_auth_redirect_same_domain_with_password_not_auth() {
    let body = r#"<html><body><form><input type="password" name="pass"></form></body></html>"#;
    assert!(
        !detect_auth_required(200, "https://example.com", "https://example.com", body),
        "same domain with password input should NOT indicate auth"
    );
}

#[test]
fn detect_auth_small_page_meta_refresh_different_domain() {
    let body = r#"<html><head><meta http-equiv="refresh" content="0;url=https://sso.example.org/login"><title>Redirecting</title></head></html>"#;
    assert!(
        detect_auth_required(
            200,
            "https://app.example.com",
            "https://app.example.com",
            body
        ),
        "small page with meta refresh to different domain should indicate auth"
    );
}

#[test]
fn detect_auth_title_sign_in() {
    let body = "<html><head><title>Sign in to your account</title></head></html>";
    assert!(
        detect_auth_required(200, "https://example.com", "https://example.com", body),
        "title with 'Sign in' should indicate auth"
    );
}

#[test]
fn detect_auth_title_log_in() {
    let body = "<html><head><title>Log in</title></head></html>";
    assert!(
        detect_auth_required(200, "https://example.com", "https://example.com", body),
        "title with 'Log in' should indicate auth"
    );
}

#[test]
fn detect_auth_title_access_denied() {
    let body = "<html><head><title>Access Denied</title></head></html>";
    assert!(
        detect_auth_required(200, "https://example.com", "https://example.com", body),
        "title with 'Access Denied' should indicate auth"
    );
}

#[test]
fn detect_auth_normal_page_returns_false() {
    let body = "<html><head><title>My Blog Post</title></head><body><p>Content</p></body></html>";
    assert!(
        !detect_auth_required(200, "https://example.com", "https://example.com", body),
        "normal page should not indicate auth"
    );
}

// ======================================================================
// DB operations tests
// ======================================================================

#[tokio::test]
async fn upsert_and_get_cached_round_trip() {
    let (pool, _dir) = test_pool().await;

    let meta = LinkMetadata {
        url: "https://example.com".to_string(),
        title: Some("Example".to_string()),
        favicon_url: Some("https://example.com/favicon.ico".to_string()),
        description: Some("An example page".to_string()),
        fetched_at: 1_736_942_400_000, // 2025-01-15T12:00:00Z
        auth_required: false,
        not_found: false,
    };

    upsert(&pool, &meta).await.unwrap();

    let cached = get_cached(&pool, "https://example.com")
        .await
        .unwrap()
        .expect("should find cached metadata");

    assert_eq!(cached.url, "https://example.com", "URL should match");
    assert_eq!(
        cached.title.as_deref(),
        Some("Example"),
        "title should match"
    );
    assert_eq!(
        cached.favicon_url.as_deref(),
        Some("https://example.com/favicon.ico"),
        "favicon should match"
    );
    assert_eq!(
        cached.description.as_deref(),
        Some("An example page"),
        "description should match"
    );
    assert_eq!(
        cached.fetched_at, 1_736_942_400_000,
        "fetched_at should match"
    );
    assert!(!cached.auth_required, "auth_required should be false");
    assert!(!cached.not_found, "not_found should be false");
}

#[tokio::test]
async fn get_cached_returns_none_for_missing_url() {
    let (pool, _dir) = test_pool().await;

    let cached = get_cached(&pool, "https://nonexistent.example.com")
        .await
        .unwrap();

    assert!(cached.is_none(), "should return None for missing URL");
}

#[tokio::test]
async fn upsert_replaces_existing_entry() {
    let (pool, _dir) = test_pool().await;

    let meta1 = LinkMetadata {
        url: "https://example.com".to_string(),
        title: Some("Old Title".to_string()),
        favicon_url: None,
        description: None,
        fetched_at: 1_736_942_400_000, // 2025-01-15T12:00:00Z
        auth_required: false,
        not_found: false,
    };
    upsert(&pool, &meta1).await.unwrap();

    let meta2 = LinkMetadata {
        url: "https://example.com".to_string(),
        title: Some("New Title".to_string()),
        favicon_url: Some("https://example.com/icon.png".to_string()),
        description: Some("Updated description".to_string()),
        fetched_at: 1_737_028_800_000, // 2025-01-16T12:00:00Z
        auth_required: true,
        not_found: false,
    };
    upsert(&pool, &meta2).await.unwrap();

    let cached = get_cached(&pool, "https://example.com")
        .await
        .unwrap()
        .expect("should find updated metadata");

    assert_eq!(
        cached.title.as_deref(),
        Some("New Title"),
        "title should be updated"
    );
    assert!(
        cached.auth_required,
        "auth_required should be updated to true"
    );
}

#[tokio::test]
async fn cleanup_stale_removes_old_non_auth_entries() {
    let (pool, _dir) = test_pool().await;

    // Insert an old entry (60 days ago)
    let old_ts = crate::db::now_ms() - 60 * 86_400_000;
    let old_meta = LinkMetadata {
        url: "https://old.example.com".to_string(),
        title: Some("Old".to_string()),
        favicon_url: None,
        description: None,
        fetched_at: old_ts,
        auth_required: false,
        not_found: false,
    };
    upsert(&pool, &old_meta).await.unwrap();

    // Insert a fresh entry
    let fresh_meta = LinkMetadata {
        url: "https://fresh.example.com".to_string(),
        title: Some("Fresh".to_string()),
        favicon_url: None,
        description: None,
        fetched_at: now_ms(),
        auth_required: false,
        not_found: false,
    };
    upsert(&pool, &fresh_meta).await.unwrap();

    // Insert an old auth entry (should NOT be cleaned up)
    let old_auth_ts = crate::db::now_ms() - 60 * 86_400_000;
    let old_auth = LinkMetadata {
        url: "https://auth.example.com".to_string(),
        title: Some("Auth".to_string()),
        favicon_url: None,
        description: None,
        fetched_at: old_auth_ts,
        auth_required: true,
        not_found: false,
    };
    upsert(&pool, &old_auth).await.unwrap();

    let deleted = cleanup_stale(&pool, 30).await.unwrap();
    assert_eq!(deleted, 1, "should delete exactly 1 stale non-auth entry");

    // Verify which entries remain
    let old_gone = get_cached(&pool, "https://old.example.com").await.unwrap();
    assert!(old_gone.is_none(), "old non-auth entry should be deleted");

    let fresh_still = get_cached(&pool, "https://fresh.example.com")
        .await
        .unwrap();
    assert!(fresh_still.is_some(), "fresh entry should still exist");

    let auth_still = get_cached(&pool, "https://auth.example.com").await.unwrap();
    assert!(auth_still.is_some(), "old auth entry should still exist");
}

#[tokio::test]
async fn upsert_with_auth_required_true() {
    let (pool, _dir) = test_pool().await;

    let meta = LinkMetadata {
        url: "https://private.example.com".to_string(),
        title: None,
        favicon_url: None,
        description: None,
        fetched_at: 1_736_942_400_000, // 2025-01-15T12:00:00Z
        auth_required: true,
        not_found: false,
    };
    upsert(&pool, &meta).await.unwrap();

    let cached = get_cached(&pool, "https://private.example.com")
        .await
        .unwrap()
        .expect("should find auth metadata");

    assert!(cached.auth_required, "auth_required should be true");
}

// ======================================================================
// Internal helper tests
// ======================================================================

#[test]
fn extract_origin_parses_correctly() {
    assert_eq!(
        extract_origin("https://example.com/path/page"),
        Some("https://example.com".to_string()),
        "should extract origin from URL"
    );
    assert_eq!(
        extract_origin("http://localhost:3000/page"),
        Some("http://localhost:3000".to_string()),
        "should include port in origin"
    );
}

#[test]
fn extract_domain_strips_port() {
    assert_eq!(
        extract_domain("https://example.com:443/page"),
        Some("example.com".to_string()),
        "should strip port from domain"
    );
    assert_eq!(
        extract_domain("https://example.com/page"),
        Some("example.com".to_string()),
        "should extract domain without port"
    );
}

// `extract_origin` / `extract_domain` must drop `user:pwd@` so
// cached favicon URLs and tracing output never carry credentials.

#[test]
fn extract_origin_strips_userinfo() {
    assert_eq!(
        extract_origin("https://user:pwd@host.com/page"),
        Some("https://host.com".to_string()),
        "userinfo must not appear in the returned origin"
    );
}

#[test]
fn extract_domain_strips_userinfo() {
    assert_eq!(
        extract_domain("https://user:pwd@host.com/page"),
        Some("host.com".to_string()),
        "userinfo must not appear in the returned domain"
    );
}

#[test]
fn extract_origin_and_domain_split_non_ascii_userinfo_host_and_port() {
    let url = "https://usér:pä@bücher.de:8080/路径";
    assert_eq!(
        extract_origin(url),
        Some("https://bücher.de:8080".to_string())
    );
    assert_eq!(extract_domain(url), Some("bücher.de".to_string()));
}

#[test]
fn extract_origin_handles_no_userinfo() {
    assert_eq!(
        extract_origin("https://host.com/page"),
        Some("https://host.com".to_string()),
        "regression: URLs without userinfo must round-trip unchanged"
    );
}

#[test]
fn extract_domain_handles_no_userinfo() {
    assert_eq!(
        extract_domain("https://host.com/page"),
        Some("host.com".to_string()),
        "regression: URLs without userinfo must round-trip unchanged"
    );
}

#[test]
fn extract_origin_handles_at_in_path() {
    // The `@` is in the path component, not the authority — it must
    // NOT be misread as a userinfo separator.
    assert_eq!(
        extract_origin("https://host.com/path@frag"),
        Some("https://host.com".to_string()),
        "an `@` after the first `/` belongs to the path, not the userinfo"
    );
}

#[test]
fn extract_origin_handles_user_only_no_password() {
    assert_eq!(
        extract_origin("https://user@host.com/"),
        Some("https://host.com".to_string()),
        "username-only userinfo must also be stripped"
    );
}

#[test]
fn extract_origin_preserves_port_when_stripping_userinfo() {
    // Port must survive userinfo stripping, and the rfind(':') used
    // to locate the port colon must not land inside the userinfo.
    assert_eq!(
        extract_origin("https://user:pwd@host.com:8443/page"),
        Some("https://host.com:8443".to_string()),
        "port must be preserved when userinfo is stripped"
    );
}

#[test]
fn extract_domain_preserves_no_port_when_stripping_userinfo() {
    // After userinfo strip, the port-strip block must still see
    // a clean `host:port` and produce a port-free domain.
    assert_eq!(
        extract_domain("https://user:pwd@host.com:8443/page"),
        Some("host.com".to_string()),
        "userinfo + port must both be stripped from the domain"
    );
}

#[test]
fn extract_origin_handles_multiple_at_in_userinfo() {
    // RFC 3986 disallows unencoded `@` in userinfo, but some lenient
    // parsers / pasted URLs include them. `rfind('@')` must select the
    // rightmost `@` so the host is not truncated.
    assert_eq!(
        extract_origin("https://us@er:pwd@host.com/"),
        Some("https://host.com".to_string()),
        "rightmost `@` in the authority delimits userinfo from host"
    );
}

#[test]
fn extract_origin_handles_empty_userinfo() {
    assert_eq!(
        extract_origin("https://@host.com/"),
        Some("https://host.com".to_string()),
        "an empty userinfo (leading `@`) must still strip cleanly"
    );
}

#[test]
fn resolve_url_handles_all_forms() {
    assert_eq!(
        resolve_url("https://example.com/page", "https://other.com/icon.png"),
        "https://other.com/icon.png",
        "absolute URL should be unchanged"
    );
    assert_eq!(
        resolve_url("https://example.com/page", "//cdn.example.com/icon.png"),
        "https://cdn.example.com/icon.png",
        "protocol-relative should inherit scheme"
    );
    assert_eq!(
        resolve_url("https://example.com/page", "/img/icon.png"),
        "https://example.com/img/icon.png",
        "root-relative should resolve against origin"
    );
    assert_eq!(
        resolve_url("https://example.com/path/page", "icon.png"),
        "https://example.com/path/icon.png",
        "relative should resolve against base directory"
    );
    assert_eq!(
        resolve_url("https://example.com", "favicon.ico"),
        "https://example.com/favicon.ico",
        "origin-only base (no path) must not have rfind('/') land on the \
         `//` authority separator and promote the href to a hostname (#3282)"
    );
    assert_eq!(
        resolve_url("https://user:pwd@example.com/path/page", "icon.png"),
        "https://example.com/path/icon.png",
        "a base carrying `user:pwd@` must have its userinfo stripped from \
         the resolved URL regardless of which branch resolves the href"
    );
    assert_eq!(
        resolve_url("https://example.com/page", "//user:pwd@cdn.com/icon.png"),
        "https://cdn.com/icon.png",
        "userinfo introduced by the HREF (not the base) must be stripped too"
    );
    assert_eq!(
        resolve_url("https://user:pwd@[::1]:8443/page", "icon.png"),
        "https://[::1]:8443/icon.png",
        "stripping userinfo must keep an IPv6 literal host and its port intact"
    );
    assert_eq!(
        resolve_url("https://example.com/@user/page", "icon.png"),
        "https://example.com/@user/icon.png",
        "an `@` in the PATH is not userinfo and must survive the strip"
    );
}

/// #3282 — the userinfo strip must address the authority structurally,
/// never by scanning the serialized URL for `://`.
///
/// `<link rel="icon" href="…">` is attacker-controlled, and `Url::join`
/// resolves an absolute cannot-be-a-base href to itself. For such a
/// result the FIRST `://` in the string sits inside the opaque payload,
/// not after a scheme — so slicing there and running the authority-shaped
/// `strip_userinfo` over the remainder silently deletes a `user@` from a
/// `data:`/`mailto:` body. `Url::set_username` / `set_password` cannot
/// reach a payload, and return `Err` (a no-op here) for exactly these
/// schemes.
#[test]
fn resolve_url_does_not_mangle_cannot_be_a_base_payloads() {
    assert_eq!(
        resolve_url("https://example.com/", "data:text/plain,http://u@h/x"),
        "data:text/plain,http://u@h/x",
        "a `user@` inside a data: payload is not userinfo and must not be deleted"
    );
    assert_eq!(
        resolve_url(
            "https://example.com/",
            "mailto:a@b.com?u=http://user@evil.com/p"
        ),
        "mailto:a@b.com?u=http://user@evil.com/p",
        "a mailto: address and its query must survive the userinfo strip verbatim"
    );
    assert_eq!(
        resolve_url("https://example.com/", "?q=http://u@h/x"),
        "https://example.com/?q=http://u@h/x",
        "a `user@` inside the QUERY of an http URL must survive the strip"
    );
}

// ======================================================================
// Read_body_limited tests
//
// Previously, `read_body_limited` materialized the entire response body via
// `response.bytes().await?` before truncating to `MAX_BODY_SIZE`. A
// misbehaving server that streamed gigabytes of data would OOM the
// process. The streaming implementation accumulates chunks until
// `MAX_BODY_SIZE` is reached, then drops the response (closing the
// connection and aborting the rest of the download).
//
// These tests use `wiremock` (a dev-dependency) and assert the
// truncation semantics —
// they do NOT measure peak allocations directly. Asserting the returned
// body length is at most `MAX_BODY_SIZE` is sufficient evidence that the
// streaming bound holds for all reasonable inputs.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_body_limited_truncates_oversized_body() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    // 1 MiB body — almost twice MAX_BODY_SIZE (512 KiB).
    let big_body = vec![b'a'; 1024 * 1024];
    Mock::given(method("GET"))
        .and(path("/big"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(big_body))
        .mount(&server)
        .await;

    let url = format!("{}/big", server.uri());
    let response = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .expect("request must succeed");

    let body = read_body_limited(response, MAX_BODY_SIZE)
        .await
        .expect("read_body_limited must not error on oversize input");

    assert!(
        body.len() <= MAX_BODY_SIZE,
        "body must not exceed MAX_BODY_SIZE; got {} bytes (cap {})",
        body.len(),
        MAX_BODY_SIZE
    );
    // The 1 MiB body is pure ASCII 'a' (one byte per char), so byte
    // length equals char length and the truncation lands exactly at the
    // cap.
    assert_eq!(
        body.len(),
        MAX_BODY_SIZE,
        "1 MiB ASCII body should truncate to exactly MAX_BODY_SIZE"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_body_limited_returns_full_small_body() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    // 100 KiB body — well below MAX_BODY_SIZE (512 KiB).
    let small_body = vec![b'b'; 100 * 1024];
    Mock::given(method("GET"))
        .and(path("/small"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(small_body))
        .mount(&server)
        .await;

    let url = format!("{}/small", server.uri());
    let response = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .expect("request must succeed");

    let body = read_body_limited(response, MAX_BODY_SIZE)
        .await
        .expect("read_body_limited must succeed on small input");

    assert_eq!(
        body.len(),
        100 * 1024,
        "100 KiB body should round-trip in full"
    );
}

// ======================================================================
// Non-2xx short-circuit
//
// Regression: a 404 page with `<title>Page not found</title>` (or any
// other 4xx/5xx HTML body) used to be parsed as if it were the target
// page's metadata, then cached. Now `fetch_metadata` returns
// minimal metadata (no title, no description, no favicon) immediately
// when the HTTP status is non-2xx — only `auth_required` is computed
// (401/403) so the existing reauth UX keeps working. A 5xx or 429 is
// an error instead (#5290).
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_404_returns_minimal_metadata_without_parsing_body() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    // 404 with an HTML body that, before the short-circuit, would have been parsed and
    // its `<title>` cached as the target page's title.
    Mock::given(method("GET"))
        .and(path("/missing"))
        .respond_with(ResponseTemplate::new(404).set_body_string(
            "<html><head><title>Page not found</title>\
             <meta name=\"description\" content=\"This page does not exist\"></head>\
             <body>404</body></html>",
        ))
        .mount(&server)
        .await;

    let url = format!("{}/missing", server.uri());
    let meta = fetch_metadata(&url)
        .await
        .expect("fetch_metadata must not error on 404");

    assert_eq!(meta.title, None, "404 body title must NOT be parsed");
    assert_eq!(
        meta.description, None,
        "404 body description must NOT be parsed"
    );
    assert_eq!(
        meta.favicon_url, None,
        "404 body favicon must NOT be parsed"
    );
    assert!(
        !meta.auth_required,
        "404 must not set auth_required (only 401/403 do)"
    );
    // 404 must set `not_found` so the frontend can render
    // the terminal "(not found)" presentation distinct from auth /
    // transient.
    assert!(
        meta.not_found,
        "404 must set not_found so the frontend renders the 'gone' UX"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_401_marks_auth_required_without_parsing_body() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/login"))
        .respond_with(ResponseTemplate::new(401).set_body_string(
            "<html><head><title>Sign in</title></head><body>auth required</body></html>",
        ))
        .mount(&server)
        .await;

    let url = format!("{}/login", server.uri());
    let meta = fetch_metadata(&url)
        .await
        .expect("fetch_metadata must not error on 401");

    assert_eq!(
        meta.title, None,
        "401 body title must NOT be parsed (auth-card UX is driven by the flag, not the title)"
    );
    assert!(
        meta.auth_required,
        "401 must set auth_required so the reauth card surfaces"
    );
    // 401 is sign-in, NOT gone — the two flags are
    // mutually exclusive at the wire level.
    assert!(
        !meta.not_found,
        "401 must NOT set not_found (auth-required and not-found are disjoint)"
    );
}

/// #5290: a 5xx or 429 is an error, and `fetch_link_metadata_inner` stores only
/// an `Ok`, so the next hover or paste reaches the host again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_transient_status_is_an_error() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    for status in [500_u16, 503, 429] {
        Mock::given(method("GET"))
            .and(path(format!("/{status}")))
            .respond_with(
                ResponseTemplate::new(status).set_body_raw("<title>Down</title>", "text/html"),
            )
            .mount(&server)
            .await;
        let url = format!("{}/{status}", server.uri());
        let err = fetch_metadata(&url)
            .await
            .expect_err("a transient status must not become a cacheable row");
        assert!(
            matches!(&err, AppError::InvalidOperation(m) if *m == format!("HTTP {status}: {url}")),
            "HTTP {status} must fail on its status, got: {err}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_200_still_parses_body() {
    // Regression guard: the non-2xx short-circuit must NOT affect 2xx.
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ok"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(
                "<html><head><title>Real Page</title>\
                 <meta name=\"description\" content=\"Real description\"></head></html>"
                    .as_bytes()
                    .to_vec(),
                "text/html; charset=utf-8",
            ),
        )
        .mount(&server)
        .await;

    let url = format!("{}/ok", server.uri());
    let meta = fetch_metadata(&url)
        .await
        .expect("fetch_metadata must succeed on 200");

    assert_eq!(meta.title.as_deref(), Some("Real Page"));
    assert_eq!(meta.description.as_deref(), Some("Real description"));
    // A successful 2xx fetch must leave `not_found` false
    // — the flag is reserved for the wire-level 404/410 short-circuit.
    assert!(
        !meta.not_found,
        "200 must not set not_found (only 404/410 do)"
    );
}

// ======================================================================
// 410 Gone classification + cache round-trip
//
// The 404 path is already exercised by
// `fetch_metadata_404_returns_minimal_metadata_without_parsing_body`
// above; here we add coverage for 410 (the other "terminal gone"
// status) and for the cache round-trip so the flag survives a
// persist/restore cycle.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_410_sets_not_found_flag() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gone"))
        .respond_with(
            ResponseTemplate::new(410)
                .set_body_string("<html><head><title>Gone</title></head></html>"),
        )
        .mount(&server)
        .await;

    let url = format!("{}/gone", server.uri());
    let meta = fetch_metadata(&url)
        .await
        .expect("fetch_metadata must not error on 410");

    assert!(
        meta.not_found,
        "410 Gone must set not_found alongside 404 (both are terminal-gone statuses)"
    );
    assert!(
        !meta.auth_required,
        "410 must not set auth_required (only 401/403 do)"
    );
    assert_eq!(meta.title, None, "410 body title must NOT be parsed");
}

#[tokio::test]
async fn upsert_and_get_cached_round_trip_preserves_not_found() {
    let (pool, _dir) = test_pool().await;

    let meta = LinkMetadata {
        url: "https://gone.example.com".to_string(),
        title: None,
        favicon_url: None,
        description: None,
        fetched_at: 1_736_942_400_000, // 2025-01-15T12:00:00Z
        auth_required: false,
        not_found: true,
    };
    upsert(&pool, &meta).await.unwrap();

    let cached = get_cached(&pool, "https://gone.example.com")
        .await
        .unwrap()
        .expect("should find cached not-found row");

    assert!(
        cached.not_found,
        "not_found flag must round-trip through the DB"
    );
    assert!(!cached.auth_required);
}

// ======================================================================
// #628 — redirected non-2xx must be cached under the REQUESTED url
//
// Regression: the non-2xx short-circuit in `fetch_metadata` stored
// `url: final_url` (post-redirect), while both 2xx arms store the
// requested url. The cache upsert keys on `meta.url` and `get_cached`
// looks up by the requested url, so a redirected URL ending non-2xx
// (http→https→404, expired shortener, auth wall) landed under a key
// that was never queried — the error row could never cache-hit and the
// network was re-hit on every render.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_metadata_redirect_then_404_keys_result_under_requested_url() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let server = MockServer::start().await;
    // /old → 301 → /new → 404. `final_url` is …/new; the requested url
    // is …/old. The returned metadata must carry the requested url.
    Mock::given(method("GET"))
        .and(path("/old"))
        .respond_with(ResponseTemplate::new(301).insert_header("location", "/new"))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/new"))
        .respond_with(
            ResponseTemplate::new(404)
                .set_body_string("<html><head><title>Not here</title></head></html>"),
        )
        .mount(&server)
        .await;

    let requested = format!("{}/old", server.uri());
    let meta = fetch_metadata(&requested)
        .await
        .expect("fetch_metadata must not error on redirect+404");

    assert_eq!(
        meta.url, requested,
        "non-2xx result must be keyed under the REQUESTED url, not final_url (#628)"
    );
    assert!(meta.not_found, "redirected 404 must still set not_found");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redirected_error_result_cache_hits_on_second_lookup() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let (pool, _dir) = test_pool().await;
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/moved"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", "/login"))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/login"))
        .respond_with(ResponseTemplate::new(401).set_body_string("sign in"))
        .mount(&server)
        .await;

    let requested = format!("{}/moved", server.uri());

    // Fetch + persist — exactly what `fetch_link_metadata_inner` does on
    // a cache miss.
    let meta = fetch_metadata(&requested).await.unwrap();
    assert!(
        meta.auth_required,
        "redirect→401 must set auth_required so the sign-in card renders"
    );
    upsert(&pool, &meta).await.unwrap();

    // The follow-up lookup by the REQUESTED url must hit — this is the
    // Error-state caching #628 restores.
    let cached = get_cached(&pool, &requested)
        .await
        .unwrap()
        .expect("second lookup by requested url must be a cache hit (#628)");
    assert!(cached.auth_required, "auth flag must be served from cache");
    assert_eq!(cached.url, requested);
}

// ======================================================================
// #2661 — SSRF + IP-leak protection
//
// `fetch_metadata` fires automatically on link hover, including links in
// synced / pasted content the user never authored. Without guards it
// beacons the user's IP to an arbitrary host and can probe loopback /
// LAN / cloud-metadata services from the desktop process. These tests
// pin the `is_blocked_ip` classifier, the scheme allow-list, and the
// literal-private-IP up-front reject.
// ======================================================================

use std::net::IpAddr;

/// Parse an IP literal for the tests. Panics on a bad literal (test-only).
fn ip(s: &str) -> IpAddr {
    s.parse().expect("test IP literal must parse")
}

#[test]
fn is_blocked_ip_blocks_loopback() {
    assert!(is_blocked_ip(ip("127.0.0.1")), "127.0.0.1 loopback");
    assert!(is_blocked_ip(ip("127.255.255.254")), "127/8 loopback");
    assert!(is_blocked_ip(ip("::1")), "::1 IPv6 loopback");
}

#[test]
fn is_blocked_ip_blocks_rfc1918_private() {
    assert!(is_blocked_ip(ip("10.0.0.1")), "10/8 private");
    assert!(is_blocked_ip(ip("10.255.255.255")), "10/8 private");
    assert!(is_blocked_ip(ip("172.16.0.1")), "172.16/12 private");
    assert!(is_blocked_ip(ip("172.31.255.255")), "172.16/12 private");
    assert!(is_blocked_ip(ip("192.168.0.1")), "192.168/16 private");
    assert!(is_blocked_ip(ip("192.168.1.1")), "192.168/16 private");
}

#[test]
fn is_blocked_ip_blocks_link_local_and_cloud_metadata() {
    assert!(is_blocked_ip(ip("169.254.0.1")), "169.254/16 link-local");
    assert!(
        is_blocked_ip(ip("169.254.169.254")),
        "169.254.169.254 cloud-metadata endpoint MUST be blocked"
    );
    assert!(is_blocked_ip(ip("fe80::1")), "fe80::/10 IPv6 link-local");
}

#[test]
fn is_blocked_ip_blocks_ula_ipv6() {
    assert!(is_blocked_ip(ip("fc00::1")), "fc00::/7 unique-local");
    assert!(is_blocked_ip(ip("fd00::1")), "fd00::/8 unique-local");
    assert!(
        is_blocked_ip(ip("fdff:ffff::1")),
        "upper end of fc00::/7 unique-local"
    );
}

#[test]
fn is_blocked_ip_blocks_unspecified() {
    assert!(is_blocked_ip(ip("0.0.0.0")), "0.0.0.0 unspecified");
    assert!(is_blocked_ip(ip("0.1.2.3")), "0.0.0.0/8 this-network");
    assert!(is_blocked_ip(ip("::")), ":: IPv6 unspecified");
}

#[test]
fn is_blocked_ip_blocks_cgnat() {
    assert!(is_blocked_ip(ip("100.64.0.1")), "100.64/10 CGNAT");
    assert!(
        is_blocked_ip(ip("100.127.255.255")),
        "100.64/10 CGNAT upper"
    );
    // Just outside the CGNAT range: 100.63.x and 100.128.x are public.
    assert!(!is_blocked_ip(ip("100.63.255.255")), "100.63/x is public");
    assert!(!is_blocked_ip(ip("100.128.0.1")), "100.128/x is public");
}

#[test]
fn is_blocked_ip_blocks_documentation_and_reserved() {
    assert!(is_blocked_ip(ip("192.0.2.1")), "192.0.2/24 TEST-NET-1");
    assert!(
        is_blocked_ip(ip("198.51.100.1")),
        "198.51.100/24 TEST-NET-2"
    );
    assert!(is_blocked_ip(ip("203.0.113.1")), "203.0.113/24 TEST-NET-3");
    assert!(is_blocked_ip(ip("240.0.0.1")), "240/4 reserved");
    assert!(
        is_blocked_ip(ip("255.255.255.255")),
        "255.255.255.255 broadcast"
    );
    assert!(is_blocked_ip(ip("198.18.0.1")), "198.18/15 benchmarking");
    assert!(is_blocked_ip(ip("192.0.0.1")), "192.0.0/24 protocol assign");
    assert!(is_blocked_ip(ip("192.88.99.1")), "192.88.99/24 6to4 relay");
    assert!(is_blocked_ip(ip("2001:db8::1")), "2001:db8::/32 doc IPv6");
    assert!(is_blocked_ip(ip("224.0.0.1")), "224/4 multicast");
    assert!(is_blocked_ip(ip("ff02::1")), "ff00::/8 IPv6 multicast");
}

#[test]
fn is_blocked_ip_blocks_ipv6_transition_ranges() {
    // 6to4 (2002::/16): embedded IPv4 is re-checked, so one wrapping a
    // private/loopback v4 is blocked...
    assert!(
        is_blocked_ip(ip("2002:7f00:1::")),
        "6to4 wrapping 127.0.0.1 must be blocked"
    );
    assert!(
        is_blocked_ip(ip("2002:c0a8:0101::")),
        "6to4 wrapping 192.168.1.1 must be blocked"
    );
    // ...but a 6to4 address wrapping a PUBLIC IPv4 is allowed (policy:
    // extract + recheck the embedded v4, block only the dangerous ones).
    assert!(
        !is_blocked_ip(ip("2002:0808:0808::")),
        "6to4 wrapping public 8.8.8.8 is allowed (embedded-v4 recheck policy)"
    );

    // NAT64 (64:ff9b::/96): embedded IPv4 is the low 32 bits, re-checked.
    assert!(
        is_blocked_ip(ip("64:ff9b::7f00:1")),
        "NAT64 wrapping 127.0.0.1 must be blocked"
    );
    assert!(
        is_blocked_ip(ip("64:ff9b::a00:1")),
        "NAT64 wrapping 10.0.0.1 must be blocked"
    );
    // NAT64 local-use prefix 64:ff9b:1::/48, same embedded-v4 rule.
    assert!(
        is_blocked_ip(ip("64:ff9b:1::a9fe:a9fe")),
        "NAT64 local-use wrapping 169.254.169.254 must be blocked"
    );
    assert!(
        !is_blocked_ip(ip("64:ff9b::808:808")),
        "NAT64 wrapping public 8.8.8.8 is allowed (embedded-v4 recheck policy)"
    );

    // Teredo (2001::/32): prefix-blocked outright (deprecated; embedded
    // encoding is fiddly), regardless of the embedded IPv4.
    assert!(
        is_blocked_ip(ip("2001::1")),
        "Teredo 2001::/32 prefix blocked"
    );
    assert!(
        is_blocked_ip(ip("2001:0:4136:e378:8000:63bf:3fff:fdd2")),
        "a realistic Teredo address is blocked by the /32 prefix"
    );
}

#[test]
fn is_blocked_ip_blocks_ipv4_mapped_bypass() {
    // A private v4 wrapped as an IPv4-mapped IPv6 address must NOT sneak
    // through as a "public" v6 address.
    assert!(
        is_blocked_ip(ip("::ffff:127.0.0.1")),
        "IPv4-mapped loopback must be blocked"
    );
    assert!(
        is_blocked_ip(ip("::ffff:169.254.169.254")),
        "IPv4-mapped cloud-metadata must be blocked"
    );
}

#[test]
fn is_blocked_ip_allows_public_addresses() {
    assert!(!is_blocked_ip(ip("8.8.8.8")), "8.8.8.8 is public");
    assert!(!is_blocked_ip(ip("1.1.1.1")), "1.1.1.1 is public");
    assert!(!is_blocked_ip(ip("93.184.216.34")), "example.com is public");
    assert!(
        !is_blocked_ip(ip("2606:4700:4700::1111")),
        "public IPv6 (Cloudflare) is allowed"
    );
    assert!(
        !is_blocked_ip(ip("2001:4860:4860::8888")),
        "public IPv6 (Google DNS) is allowed"
    );
    // Just outside 172.16/12 (private is 172.16-172.31); 172.32 is public.
    assert!(!is_blocked_ip(ip("172.32.0.1")), "172.32/x is public");
    assert!(!is_blocked_ip(ip("172.15.255.255")), "172.15/x is public");
}

#[tokio::test]
async fn fetch_metadata_rejects_non_http_schemes() {
    for bad in ["file:///etc/passwd", "ftp://example.com/x", "gopher://x/1"] {
        let err = fetch_metadata(bad)
            .await
            .expect_err("non-HTTP(S) scheme must be rejected before any network call");
        let msg = err.to_string();
        assert!(
            msg.contains("SSRF guard"),
            "{bad} must be rejected by the SSRF guard, got: {msg}"
        );
    }
}

#[tokio::test]
async fn fetch_metadata_rejects_literal_private_ip_hosts() {
    // NOTE: loopback (127.0.0.1 / ::1) is intentionally NOT tested here.
    // `is_blocked_ip` (unit-tested above) reports it blocked in production,
    // but the ENFORCEMENT path relaxes loopback in `#[cfg(test)]` builds so
    // the wiremock mock servers (bound on 127.0.0.1) can drive the non-SSRF
    // logic. Every other private / link-local / cloud-metadata range stays
    // enforced even in tests, which is what this test asserts.
    for bad in [
        "http://169.254.169.254/latest/meta-data/",
        "http://192.168.1.1/",
        "http://10.0.0.1/",
        "http://172.16.0.1/",
        "http://[fd00::1]/",
    ] {
        let err = fetch_metadata(bad)
            .await
            .expect_err("literal private IP host must be rejected without a live fetch");
        let msg = err.to_string();
        assert!(
            msg.contains("SSRF guard"),
            "{bad} must be rejected by the SSRF guard, got: {msg}"
        );
    }
}

/// A public-host URL must pass the up-front guard (scheme + literal-IP
/// checks). We assert the guard ACCEPTS it — we do NOT perform a live
/// fetch (no real network in the test sandbox); actual connect-time IP
/// filtering is covered by the `is_blocked_ip` unit tests.
#[test]
fn validate_url_target_accepts_public_host() {
    let ok = url::Url::parse("https://example.com/page").unwrap();
    assert!(
        super::validate_url_target(&ok).is_ok(),
        "a public https domain URL must pass the up-front SSRF guard"
    );
    // A literal public IP host also passes.
    let ok_ip = url::Url::parse("http://8.8.8.8/").unwrap();
    assert!(
        super::validate_url_target(&ok_ip).is_ok(),
        "a literal public IP host must pass the up-front SSRF guard"
    );
}

// ======================================================================
// #2958: UTF-8 offset-desync regression tests
//
// The parser used to lowercase strings with `to_lowercase()`, compute
// byte offsets on that copy, then slice back into the ORIGINAL string.
// For any char whose lowercase form has a different byte length
// (`İ` U+0130 = 2 bytes -> `i̇` = 3 bytes, `ẞ` U+1E9E, Kelvin `K`
// U+212A), the offsets desync and the slice lands mid-UTF-8-char,
// panicking. With `panic = "abort"` (no catch_unwind) and fetch firing
// automatically on link hover/paste, this was a remotely-triggerable
// whole-app crash. The fix uses byte-length-preserving
// `to_ascii_lowercase()` at every offset site. Every test below would
// have panic-aborted the whole nextest binary before the fix.
//
// Length-changing chars used: İ = "\u{0130}", ẞ = "\u{1E9E}",
// Kelvin K = "\u{212A}".
// ======================================================================

/// PoC from the report: a length-changing `İ` before `<title>` desyncs
/// `extract_title_tag`'s offsets. Must decode the title, not panic.
#[test]
fn parse_title_survives_length_changing_char_before_title_2958() {
    let html = "\u{0130}<title>\u{4E2D}x</title>";
    assert_eq!(
        parse_title(html),
        Some("\u{4E2D}x".to_string()),
        "title after a Turkish-I must be extracted without an offset panic (#2958)"
    );
}

/// `ẞ` (uppercase eszett, 3 bytes -> `ß` 2 bytes) before `<title>`.
#[test]
fn parse_title_survives_eszett_before_title_2958() {
    let html = "\u{1E9E}\u{1E9E}<title>Café \u{65E5}\u{672C}</title>";
    assert_eq!(
        parse_title(html),
        Some("Café \u{65E5}\u{672C}".to_string()),
        "title after eszett chars must be extracted without an offset panic (#2958)"
    );
}

/// A Kelvin-sign `K` (U+212A, 3 bytes -> `k` 1 byte) before an
/// `og:title` `<meta>` tag desyncs `find_first_tag`'s offsets.
#[test]
fn parse_title_survives_kelvin_before_og_meta_2958() {
    let html = r#"<html><head>
        <span>Temperature: 300\u{212A} is hot</span>
        <meta property="og:title" content="Kelvin Facts">
    </head></html>"#;
    // Embed the real Kelvin char (raw-string can't hold an escape).
    let html = html.replace("\\u{212A}", "\u{212A}");
    assert_eq!(
        parse_title(&html),
        Some("Kelvin Facts".to_string()),
        "og:title after a Kelvin sign must be extracted without an offset panic (#2958)"
    );
}

/// `extract_attribute_value` offset desync: a length-changing char in a
/// prior attribute value shifts the byte offsets used to slice the
/// original tag when locating `content`. Reached via `parse_title`'s
/// og:title path.
#[test]
fn parse_title_survives_length_changing_char_before_target_attr_2958() {
    let html = r#"<meta property="og:title" data-note="\u{0130}\u{1E9E}" content="Correct Value">"#;
    let html = html
        .replace("\\u{0130}", "\u{0130}")
        .replace("\\u{1E9E}", "\u{1E9E}");
    assert_eq!(
        parse_title(&html),
        Some("Correct Value".to_string()),
        "content attr after a length-changing prior attr value must extract without panic (#2958)"
    );
}

/// `extract_meta_refresh_url` offset desync: a length-changing char in
/// the `content` value before `url=` shifts the offset used to slice
/// the original `content` string.
#[test]
fn extract_meta_refresh_url_survives_length_changing_char_before_url_2958() {
    let html = r#"<html><head>
        <meta http-equiv="refresh" content="\u{0130}0;url=https://example.com/path">
    </head></html>"#;
    let html = html.replace("\\u{0130}", "\u{0130}");
    assert_eq!(
        extract_meta_refresh_url(&html),
        Some("https://example.com/path".to_string()),
        "meta-refresh URL after a length-changing char must extract without an offset panic (#2958)"
    );
}

/// `detect_auth_required` title-keyword path: an `İ` in the `<title>`
/// exercises the `to_ascii_lowercase()` conversion on the title while
/// still matching the ASCII "sign in" keyword.
#[test]
fn detect_auth_required_title_keyword_with_length_changing_char_2958() {
    let body = "<html><head><title>\u{0130} Sign In Required</title></head></html>";
    assert!(
        detect_auth_required(200, "https://a.com", "https://a.com", body),
        "auth title keyword must still match with a length-changing char present (#2958)"
    );
}

// ======================================================================
// #3317 — the SSRF guard must not be routable around via a system proxy
// ======================================================================

/// Minimal HTTP stub on an ephemeral loopback port.
///
/// Returns its `host:port` and a receiver yielding one item per accepted
/// connection — the observation channel the egress guard asserts on. Every
/// connection is answered `200` so a client that reaches the stub completes
/// promptly instead of sitting on the 10 s client timeout.
fn spawn_http_stub() -> (String, std::sync::mpsc::Receiver<()>) {
    use std::io::{Read as _, Write as _};

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub listener");
    let addr = listener.local_addr().expect("stub local_addr");
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            if tx.send(()).is_err() {
                return;
            }
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(500)));
            let mut buf = [0_u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
            let _ = stream.flush();
        }
    });
    (addr.to_string(), rx)
}

/// #3317: an ambient `HTTP_PROXY` must not intercept the link-preview fetch.
///
/// A proxy replaces the connect target, so `SsrfGuardResolver` — which only
/// runs on the client's own DNS path — is never consulted and the proxy
/// dereferences the URL on the app's behalf. Structured like the sync
/// transport's DNS guards: a NEGATIVE CONTROL proves the fake proxy is
/// observable in this process (the same builder MINUS `.no_proxy()` does get
/// routed there) before the guard asserts that `shared_client` is not.
///
/// Deleting `.no_proxy()` from `shared_client` turns the guard assertion red.
///
/// Mutates process env, so it relies on nextest's per-test process isolation.
#[tokio::test]
#[allow(unsafe_code)] // `std::env::set_var` is `unsafe` on edition 2024.
async fn link_fetch_client_never_uses_the_system_proxy() {
    let (proxy_addr, proxy_hits) = spawn_http_stub();
    let (origin_addr, origin_hits) = spawn_http_stub();
    let proxy_url = format!("http://{proxy_addr}");
    // An IP-literal target keeps the request off DNS entirely, so the only
    // thing under test is whether a proxy is interposed.
    let target = format!("http://{origin_addr}/page");

    // SAFETY: single-threaded test setup, before any client is built; the
    // stub threads never read the environment. Clearing NO_PROXY stops an
    // ambient wildcard bypass (nextest sets one for the sync guards) from
    // making the negative control pass vacuously.
    unsafe {
        std::env::set_var("HTTP_PROXY", &proxy_url);
        std::env::set_var("http_proxy", &proxy_url);
        std::env::set_var("ALL_PROXY", &proxy_url);
        std::env::set_var("all_proxy", &proxy_url);
        std::env::remove_var("NO_PROXY");
        std::env::remove_var("no_proxy");
    }

    // -- Negative control: the same builder MINUS `.no_proxy()` -------------
    let unguarded = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .user_agent("Agaric/1.0")
        .build()
        .expect("control client builds");
    let _ = unguarded.get(&target).send().await;
    assert!(
        proxy_hits
            .recv_timeout(std::time::Duration::from_secs(5))
            .is_ok(),
        "NEGATIVE CONTROL FAILED: a client without `.no_proxy()` did not reach the fake \
         proxy, so the guard below is not observable and must not pass. Either reqwest \
         stopped honouring HTTP_PROXY/ALL_PROXY by default or the stub is not accepting."
    );

    // -- Guard: the production client must connect to the host in the URL ---
    let guarded = super::shared_client().expect("shared client builds");
    let response = guarded.get(&target).send().await;
    assert!(
        proxy_hits
            .recv_timeout(std::time::Duration::from_secs(2))
            .is_err(),
        "link-preview fetch was routed through the system proxy — that bypasses \
         SsrfGuardResolver entirely (#3317). Restore `.no_proxy()` in `shared_client`."
    );
    assert!(
        response.is_ok(),
        "the guarded client must reach the target host directly: {response:?}"
    );
    assert!(
        origin_hits
            .recv_timeout(std::time::Duration::from_secs(5))
            .is_ok(),
        "the guarded request never arrived at the target host"
    );
}

// ======================================================================
// #6763 — Android's bundled roots keep the platform verifier out
// ======================================================================

/// TLS stub on an ephemeral loopback port, presenting `issued` and answering
/// `200` to every client that completes the handshake.
#[cfg(target_os = "linux")]
fn spawn_tls_stub(issued: &rcgen::CertifiedKey<rcgen::KeyPair>) -> std::net::SocketAddr {
    use std::io::{Read as _, Write as _};

    let key = rustls::pki_types::PrivatePkcs8KeyDer::from(issued.signing_key.serialize_der());
    let config = rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("default protocol versions")
    .with_no_client_auth()
    .with_single_cert(vec![issued.cert.der().clone()], key.into())
    .expect("stub certificate");
    let config = std::sync::Arc::new(config);

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub listener");
    let addr = listener.local_addr().expect("stub local_addr");
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let Ok(conn) = rustls::ServerConnection::new(config.clone()) else {
                continue;
            };
            let mut tls = rustls::StreamOwned::new(conn, stream);
            let mut buf = [0_u8; 4096];
            // A client that rejects the certificate fails this read.
            if tls.read(&mut buf).is_ok() {
                let _ = tls.write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
                );
                tls.conn.send_close_notify();
                let _ = tls.flush();
            }
        }
    });
    addr
}

/// #6763: a client built with [`super::with_bundled_roots`] must not ask
/// `rustls-platform-verifier` anything, because on Android asking it panics.
///
/// The host cannot run the Android verifier, so this pins the property that
/// keeps it out: with `tls_certs_only`, reqwest trusts the given roots and never
/// the platform's. `SSL_CERT_FILE` makes the Linux platform store hold exactly
/// one throwaway certificate. The NEGATIVE CONTROL shows reqwest's default
/// verifier reads that store (the stub is trusted); the guard shows the bundled
/// roots client does not (the same stub is an unknown issuer). A reqwest update
/// that sends `tls_certs_only` through the platform verifier turns the guard red.
///
/// Linux only: the other hosts' platform verifiers ignore `SSL_CERT_FILE`.
/// Mutates process env, so it relies on nextest's per-test process isolation.
#[cfg(target_os = "linux")]
#[tokio::test]
#[allow(unsafe_code)] // `std::env::set_var` is `unsafe` on edition 2024.
async fn bundled_roots_client_never_consults_the_platform_trust_store() {
    let issued = rcgen::generate_simple_self_signed(vec!["preview.test".to_string()])
        .expect("throwaway certificate");
    let dir = tempfile::tempdir().expect("tempdir");
    let platform_store = dir.path().join("roots.pem");
    std::fs::write(&platform_store, issued.cert.pem()).expect("write platform store");
    // SAFETY: single-threaded test setup, before any client is built; the stub
    // thread never reads the environment.
    unsafe {
        std::env::set_var("SSL_CERT_FILE", &platform_store);
        std::env::remove_var("SSL_CERT_DIR");
    }

    let addr = spawn_tls_stub(&issued);
    let url = format!("https://preview.test:{}/", addr.port());
    let builder = || {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .no_proxy()
            .resolve("preview.test", addr)
    };

    // -- Negative control: the same builder MINUS the bundled roots ----------
    let platform = builder()
        .build()
        .expect("control client builds")
        .get(&url)
        .send()
        .await;
    assert!(
        platform.is_ok(),
        "NEGATIVE CONTROL FAILED: reqwest's default verifier did not trust the certificate \
         in SSL_CERT_FILE, so the guard below is not observable and must not pass: \
         {platform:?}"
    );

    // -- Guard: the Android root set trusts only what it bundles -------------
    let bundled = super::with_bundled_roots(builder())
        .build()
        .expect("reqwest accepts every bundled root")
        .get(&url)
        .send()
        .await;
    let err = bundled.expect_err(
        "the bundled-roots client trusted a certificate that only the platform store holds: \
         the platform verifier is back in its handshake, and on Android that is a panic \
         (#6763)",
    );
    assert!(
        format!("{err:?}").contains("UnknownIssuer"),
        "the stub must be refused as an unknown issuer, not for another reason: {err:?}"
    );
}
