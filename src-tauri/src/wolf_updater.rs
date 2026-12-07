//! WolfMIDI updater configuration gate.
//!
//! The endpoint and signing key are intentionally not guessed or inherited from
//! MIDIMaster. Set these in the Tauri release configuration before enabling updates.
pub const fn is_configured() -> bool {
    false
}

#[cfg(test)]
mod tests {
    #[test]
    fn updater_stays_disabled_until_wolf_feed_and_key_are_provisioned() {
        assert!(!super::is_configured());
    }
}
