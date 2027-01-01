//! Vault files: percent-decoding, resolving and matching a referenced path, inline code spans and
//! attachment MIME types.

use super::*;

/// A single referenced sibling file carried over IPC for an attachment-aware
/// import (#1925).
///
/// The frontend (PR 2) pre-scans the picked Logseq/Obsidian vault, collects ONLY
/// the files actually referenced by the markdown being imported (image embeds,
/// `assets/...` refs, etc.), and sends the `{ path, bytes }` pairs alongside the
/// markdown `content`, the bytes as [`VaultBytes`] gives them. The backend
/// matches each in-content attachment ref against this list, ingests the matched
/// bytes as a fresh attachment owned by the referencing block (a repeated ref
/// within one block ingests once; cross-block/cross-page asset dedup is deferred
/// to #1993), and rewrites the ref to the canonical `attachment:<id>` form.
///
/// `path` is the file's path RELATIVE to the vault root (the browser
/// `webkitRelativePath` minus the top folder, or whatever the FE chooses), using
/// `/` separators — e.g. `assets/diagram.png` or `images/screenshots/a.png`.
/// It is matched against an in-content ref read from the note's folder, then
/// from the vault root, then by basename (see `match_vault_file`).
///
/// This is an IPC **input**, so it needs `Deserialize` (unlike the
/// backend→frontend [`ImportProgressUpdate`], which is `Serialize`-only).
#[derive(Debug, Clone, Deserialize, Type)]
pub struct VaultFile {
    /// Vault-root-relative path, `/`-separated (e.g. `assets/img.png`).
    pub path: String,
    pub bytes: VaultBytes,
}

/// How a [`VaultFile`]'s bytes come. A file left out is sent all the same, so
/// a ref to it is matched and warned of rather than taken for a file of its
/// name elsewhere.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(untagged)]
pub enum VaultBytes {
    /// In the call itself.
    Sent(Base64Bytes),
    /// On disk, as the `file` of the picked `folder` the app listed. They never
    /// pass the webview, which on a phone runs out of memory on a few of them.
    Listed { folder: String, file: String },
    /// Not at all, for the reason `left_out` tells the user.
    LeftOut { left_out: String },
}

impl VaultBytes {
    /// The bytes here, none for a file whose bytes are not. An import reads its
    /// `Listed` files before it asks, so none of theirs go missing here.
    pub fn held(&self) -> &[u8] {
        match self {
            Self::Sent(bytes) => bytes,
            Self::Listed { .. } | Self::LeftOut { .. } => &[],
        }
    }
}

impl From<Vec<u8>> for VaultBytes {
    fn from(bytes: Vec<u8>) -> Self {
        Self::Sent(bytes.into())
    }
}

/// `%XX` escapes decoded to their bytes, read as UTF-8; anything else, and a
/// malformed escape, stays as written.
pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .filter(|h| bytes[i] == b'%' && h.iter().all(u8::is_ascii_hexdigit));
        if let Some(byte) =
            hex.and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok())
        {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The parts of a page title's path, a folder each but the last. The slashes
/// of an address (`https://…`) separate none, as in the frontend's `pathParts`.
pub fn title_parts(title: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut from = 0;
    for (at, _) in title.match_indices('/') {
        let (before, after) = title.split_at(at);
        if before.ends_with(":/") || (before.ends_with(':') && after.starts_with("//")) {
            continue;
        }
        parts.push(before.split_at(from).1);
        from = at + 1;
    }
    parts.push(title.split_at(from).1);
    parts
}

/// The folder a page titled `title` is in, `""` at the top.
pub fn title_folder(title: &str) -> &str {
    let own_name = title_parts(title).pop().unwrap_or_default();
    let folder = title.strip_suffix(own_name).unwrap_or_default();
    folder.strip_suffix('/').unwrap_or_default()
}

/// The `/`-separated `path` read from the folder `dir`, both relative to the
/// vault root: empty and `.` segments dropped and each `..` climbing one
/// folder. `None` when a `..` would climb above the vault root. `dir` is the
/// folder of a page title, so an address in it is one folder ([`title_parts`]).
pub fn resolve_vault_path(dir: &str, path: &str) -> Option<String> {
    let mut segments: Vec<&str> = Vec::new();
    for segment in title_parts(dir).into_iter().chain(path.split('/')) {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            _ => segments.push(segment),
        }
    }
    Some(segments.join("/"))
}

/// Match one detected attachment `reference` against the supplied vault files,
/// returning the index of the chosen [`VaultFile`] or `None`.
///
/// `note_dir` is the folder of the note holding the ref, relative to the vault
/// root. Rule (documented, deterministic), `\` read as `/` throughout:
///   1. **Note-relative path** — the ref read from `note_dir`
///      ([`resolve_vault_path`]) equals a vault file's path, as a Markdown
///      editor resolves `![](img.png)` next to its note.
///   2. **Vault-root path** — the ref read from the vault root does
///      (`assets/img.png` from a note in `journal/`).
///   3. **Basename fallback** — the ref's final path segment equals a vault
///      file's final segment (e.g. Obsidian's `![[img.png]]` carries only the
///      basename). On multiple basename matches the FIRST in `vault_files` order
///      is chosen (deterministic) and `ambiguous` is set so the caller can warn.
///
/// A step whose `..` climbs above the vault root matches nothing.
///
/// Returns `(index, ambiguous)`. `ambiguous` is only ever `true` for the
/// basename-fallback path with >1 candidate; a path match is never ambiguous.
pub fn match_vault_file(
    reference: &str,
    note_dir: &str,
    vault_files: &[VaultFile],
) -> Option<(usize, bool)> {
    fn basename(p: &str) -> &str {
        p.rsplit('/').next().unwrap_or(p)
    }

    let want = reference.replace('\\', "/");
    let paths: Vec<String> = vault_files
        .iter()
        .map(|f| f.path.replace('\\', "/"))
        .collect();
    let at_path = |dir: &str| {
        let target = resolve_vault_path(dir, &want)?;
        paths
            .iter()
            .position(|p| resolve_vault_path("", p).is_some_and(|p| p == target))
    };
    // 1. Note-relative path, 2. vault-root path.
    if let Some(i) = at_path(note_dir).or_else(|| at_path("")) {
        return Some((i, false));
    }
    // 3. Basename fallback.
    let want_base = basename(&want);
    let candidates: Vec<usize> = paths
        .iter()
        .enumerate()
        .filter(|(_, p)| basename(p) == want_base)
        .map(|(i, _)| i)
        .collect();
    match candidates.as_slice() {
        [] => None,
        [single] => Some((*single, false)),
        [first, ..] => Some((*first, true)),
    }
}

/// Byte ranges of `content` that lie inside an inline-code span
/// (`` `...` ``). A left-to-right scan that pairs backticks: the text between
/// a backtick and the next backtick is a code span, and the backticks
/// themselves are included in the range.
///
/// This is the SINGLE definition for the whole workspace. Two
/// consumers read the same spans off the same block content during one
/// `import_markdown` call:
/// - [`detect_attachment_refs`] here in the engine, which skips attachment
///   refs that fall inside a span;
/// - the app-side inline-tag / human-page-link pre-pass in
///   `commands::pages::markdown`, which leaves a `#tag` inside `` `code` ``
///   literal rather than rewriting it to `#[ULID]`.
///
/// Two private copies would carry the caveat below, so the first fix to
/// either one would desynchronise them — within a single imported block a
/// backtick-delimited region would be code for one pass (attachments
/// skipped) and not code for the other (`#tag` rewritten), silently
/// corrupting the block. Keeping one
/// definition is what makes that failure unrepresentable, so do not re-inline
/// a local copy on either side.
///
/// Deliberately minimal: it does not implement the full CommonMark
/// backtick-run-length matching rule (a span opened by N backticks closes only
/// on a run of exactly N); single-backtick pairing is sufficient for the
/// import safety net and matches the spirit of the fenced-code (`is_code`)
/// handling. If that is ever tightened, it is tightened here, once, for both
/// consumers at the same time.
pub fn inline_code_spans(content: &str) -> Vec<(usize, usize)> {
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut open: Option<usize> = None;
    for (i, b) in content.bytes().enumerate() {
        if b == b'`' {
            match open {
                None => open = Some(i),
                Some(start) => {
                    spans.push((start, i + 1));
                    open = None;
                }
            }
        }
    }
    spans
}

/// Guess an attachment MIME type from a filename/path extension.
///
/// Covers every extension the app takes as an attachment (`ATTACHMENT_EXTENSIONS`
/// in the app crate, whose test pins the two together). Falls back to
/// `application/octet-stream` for unknown extensions — the caller then
/// skips+warns because the attachment MIME allow-list rejects it (matching the
/// `add_attachment_with_bytes_inner` validation), so an unrecognized asset
/// never silently lands with a wrong type.
pub fn guess_attachment_mime(path: &str) -> String {
    let ext = path
        .rsplit('.')
        .next()
        .filter(|e| !e.contains('/'))
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "webm" => "audio/webm",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "zip" => "application/zip",
        "tar" => "application/x-tar",
        "txt" | "md" | "markdown" | "csv" | "log" => "text/plain",
        _ => "application/octet-stream",
    }
    .to_string()
}
