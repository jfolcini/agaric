//! Why a file is listed under `failed`: the app has the words for it.

use std::io;

use serde::Serialize;
use specta::Type;

use agaric_core::error::{AppError, ValidationCode};

/// Why a file could not be written or read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FailureReason {
    /// The system lets Agaric not read or write it.
    NoAccess,
    DiskFull,
    /// Any other error of the disk, in the system's words.
    Disk {
        error: String,
    },
    NotUtf8,
    /// The file holds nothing; its page keeps its blocks.
    Empty,
    /// The space holds a page of the file's title.
    TitleTaken {
        title: String,
    },
    /// A new file in no space's folder.
    OutsideSpaces,
    /// A page's file moved out of every space's folder.
    MovedOutsideSpaces,
    /// A page's file moved into the folder of a space not mirrored.
    SpaceNotMirrored,
    /// The space a page's file moved to defines its properties differently.
    LosesProperties,
    /// So many of the folder's files changed at once that they wait for the
    /// user ([`super::MirrorState::hold_mass_change`]).
    Held,
    /// Any other refusal, with its code where the app has words for that.
    Refused {
        error: String,
        code: Option<ValidationCode>,
    },
}

impl From<io::Error> for FailureReason {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => Self::NoAccess,
            io::ErrorKind::StorageFull => Self::DiskFull,
            _ => Self::Disk {
                error: e.to_string(),
            },
        }
    }
}

impl From<AppError> for FailureReason {
    fn from(e: AppError) -> Self {
        match e {
            AppError::Io(e) => e.into(),
            e if e.validation_code() == Some(ValidationCode::UnacknowledgedPropertyLoss) => {
                Self::LosesProperties
            }
            e => Self::Refused {
                code: e.validation_code(),
                error: e.to_string(),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_app_has_words_for_is_told_apart() {
        let disk = |kind: io::ErrorKind| FailureReason::from(AppError::Io(kind.into()));
        assert_eq!(
            disk(io::ErrorKind::PermissionDenied),
            FailureReason::NoAccess
        );
        assert_eq!(
            disk(io::ErrorKind::ReadOnlyFilesystem),
            FailureReason::NoAccess
        );
        assert_eq!(disk(io::ErrorKind::StorageFull), FailureReason::DiskFull);
        assert_eq!(
            FailureReason::from(AppError::validation_coded(
                ValidationCode::UnacknowledgedPropertyLoss,
                "loses `status`"
            )),
            FailureReason::LosesProperties
        );
    }
}
