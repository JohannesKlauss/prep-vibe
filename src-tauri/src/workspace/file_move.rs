use std::{io, path::Path};

use cap_std::fs::Dir;

#[cfg(target_os = "macos")]
pub(super) fn rename_exclusive(
    source: &Dir,
    from: &Path,
    destination: &Dir,
    to: &Path,
) -> io::Result<()> {
    use rustix::fs::{RenameFlags, renameat_with};

    // Darwin sys/stdio.h defines RENAME_NOFOLLOW_ANY and RENAME_RESOLVE_BENEATH.
    const NOFOLLOW_ANY: RenameFlags = RenameFlags::from_bits_retain(0x10);
    const RESOLVE_BENEATH: RenameFlags = RenameFlags::from_bits_retain(0x20);
    renameat_with(
        source,
        from,
        destination,
        to,
        RenameFlags::NOREPLACE | NOFOLLOW_ANY | RESOLVE_BENEATH,
    )
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn rename_exclusive(
    _source: &Dir,
    _from: &Path,
    _destination: &Dir,
    _to: &Path,
) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}
