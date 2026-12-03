use super::{detect_attachment_refs, inline_code_spans};

#[derive(serde::Deserialize)]
struct Vectors {
    cases: Vec<Case>,
}

#[derive(serde::Deserialize)]
struct Case {
    name: String,
    input: String,
    refs: Vec<String>,
}

#[test]
fn detect_attachment_refs_matches_the_vectors() {
    let vectors: Vectors = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/attachment-refs.vectors.json"
    )))
    .expect("attachment-refs vectors must be valid JSON");
    assert!(!vectors.cases.is_empty());
    for case in &vectors.cases {
        let mut refs: Vec<String> = Vec::new();
        for found in detect_attachment_refs(&case.input, &inline_code_spans(&case.input)) {
            if !refs.contains(&found.original_ref) {
                refs.push(found.original_ref);
            }
        }
        assert_eq!(refs, case.refs, "{:?}", case.name);
    }
}
