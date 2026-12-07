use std::sync::mpsc::Receiver;

#[cfg(target_os = "windows")]
use std::sync::{
    mpsc::{sync_channel, SyncSender, TrySendError},
    OnceLock,
};

#[cfg(any(target_os = "windows", test))]
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

/// One ordered worker keeps MIDI-triggered keyboard actions off the MIDI
/// dispatcher. The bounded queue protects memory during pathological bursts.
#[cfg(target_os = "windows")]
static TRANSLATION_HOTKEY_SENDER: OnceLock<SyncSender<Vec<String>>> = OnceLock::new();

#[cfg(target_os = "windows")]
static TRANSLATION_DURATION_SENDER: OnceLock<SyncSender<DurationHoldRequest>> = OnceLock::new();

#[cfg(any(target_os = "windows", test))]
struct DurationHoldRequest {
    translation_id: String,
    keys: Vec<String>,
    duration: Duration,
}

#[cfg(any(target_os = "windows", test))]
struct ActiveDurationHold {
    keys: Vec<String>,
    signature: Vec<String>,
    deadline: Instant,
}

#[cfg(any(target_os = "windows", test))]
fn duration_chord_signature(keys: &[String]) -> Vec<String> {
    let mut signature = keys
        .iter()
        .map(|key| key.trim().to_ascii_uppercase())
        .collect::<Vec<_>>();
    signature.sort();
    signature.dedup();
    signature
}

/// Add or refresh one translation's timed hold. Repeated events extend its
/// deadline without generating extra key-down messages.
#[cfg(any(target_os = "windows", test))]
fn update_duration_holds(
    active: &mut HashMap<String, ActiveDurationHold>,
    request: DurationHoldRequest,
    now: Instant,
) -> Vec<(Vec<String>, bool)> {
    let signature = duration_chord_signature(&request.keys);
    let previous = active.remove(&request.translation_id);
    let mut changes = Vec::new();

    if let Some(previous) = previous {
        if previous.signature != signature {
            let old_still_held = active
                .values()
                .any(|hold| hold.signature == previous.signature);
            if !old_still_held {
                changes.push((previous.keys, false));
            }
            let new_already_held = active.values().any(|hold| hold.signature == signature);
            if !new_already_held {
                changes.push((request.keys.clone(), true));
            }
        }
    } else if !active.values().any(|hold| hold.signature == signature) {
        changes.push((request.keys.clone(), true));
    }

    active.insert(
        request.translation_id,
        ActiveDurationHold {
            keys: request.keys,
            signature,
            deadline: now + request.duration,
        },
    );
    changes
}

#[cfg(any(target_os = "windows", test))]
fn expire_duration_holds(
    active: &mut HashMap<String, ActiveDurationHold>,
    now: Instant,
) -> Vec<(Vec<String>, bool)> {
    let expired_ids = active
        .iter()
        .filter(|(_, hold)| hold.deadline <= now)
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    let mut expired_chords: Vec<(Vec<String>, Vec<String>)> = Vec::new();
    for id in expired_ids {
        if let Some(hold) = active.remove(&id) {
            if !expired_chords
                .iter()
                .any(|(signature, _)| *signature == hold.signature)
            {
                expired_chords.push((hold.signature, hold.keys));
            }
        }
    }

    expired_chords
        .into_iter()
        .filter_map(|(signature, keys)| {
            (!active.values().any(|hold| hold.signature == signature)).then_some((keys, false))
        })
        .collect()
}

#[cfg(any(target_os = "windows", test))]
fn release_all_duration_holds(active: &mut HashMap<String, ActiveDurationHold>) {
    let mut signatures: Vec<(Vec<String>, Vec<String>)> = Vec::new();
    for hold in active.drain().map(|(_, hold)| hold) {
        if !signatures
            .iter()
            .any(|(signature, _)| *signature == hold.signature)
        {
            signatures.push((hold.signature, hold.keys));
        }
    }
    for (_, keys) in signatures {
        crate::translation_key_input::send_translation_key_state(&keys, false);
    }
}

#[cfg(target_os = "windows")]
fn run_duration_hold_worker(receiver: Receiver<DurationHoldRequest>) {
    let mut active = HashMap::<String, ActiveDurationHold>::new();
    loop {
        let next_deadline = active.values().map(|hold| hold.deadline).min();
        let incoming = match next_deadline {
            Some(deadline) => match receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            {
                Ok(request) => Some(request),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    for (keys, pressed) in expire_duration_holds(&mut active, Instant::now()) {
                        crate::translation_key_input::send_translation_key_state(&keys, pressed);
                    }
                    None
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    release_all_duration_holds(&mut active);
                    break;
                }
            },
            None => match receiver.recv() {
                Ok(request) => Some(request),
                Err(_) => {
                    release_all_duration_holds(&mut active);
                    break;
                }
            },
        };

        if let Some(request) = incoming {
            let now = Instant::now();
            for (keys, pressed) in expire_duration_holds(&mut active, now) {
                crate::translation_key_input::send_translation_key_state(&keys, pressed);
            }
            for (keys, pressed) in update_duration_holds(&mut active, request, now) {
                crate::translation_key_input::send_translation_key_state(&keys, pressed);
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn send_translation_hotkey_duration(
    translation_id: &str,
    keys: &[String],
    duration_ms: u32,
) {
    let sender = TRANSLATION_DURATION_SENDER.get_or_init(|| {
        let (sender, receiver) = sync_channel::<DurationHoldRequest>(4096);
        std::thread::Builder::new()
            .name("wolf-midi-key-duration-worker".into())
            .spawn(move || run_duration_hold_worker(receiver))
            .expect("translation key duration worker should start");
        sender
    });

    if let Err(error) = sender.try_send(DurationHoldRequest {
        translation_id: translation_id.to_string(),
        keys: keys.to_vec(),
        duration: Duration::from_millis(duration_ms as u64),
    }) {
        match error {
            TrySendError::Full(_) => crate::run_logger::warn(
                "translations",
                "key_duration_queue_full",
                "timed key-hold queue is full; a key-hold refresh was skipped",
            ),
            TrySendError::Disconnected(_) => crate::run_logger::error(
                "translations",
                "key_duration_queue_disconnected",
                "timed key-hold worker is unavailable",
            ),
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn send_translation_hotkey_now(keys: &[String]) {
    crate::translation_key_input::send_translation_hotkeys_batch(&[keys.to_vec()]);
}

#[cfg(target_os = "windows")]
pub(crate) fn send_translation_key_sequence_now(steps: &[crate::model::KeySequenceStep]) {
    let chords = steps
        .iter()
        .map(|step| step.keys.clone())
        .collect::<Vec<_>>();
    crate::translation_key_input::send_translation_hotkeys_batch(&chords);
}

fn collect_ready_hotkeys(receiver: &Receiver<Vec<String>>, first: Vec<String>) -> Vec<Vec<String>> {
    let mut batch = vec![first];
    // Drain only messages already queued. There is deliberately no batching
    // timer: an isolated tap is sent immediately, while a MIDI burst becomes
    // one ordered SendInput batch whenever its events are already available.
    while let Ok(keys) = receiver.try_recv() {
        batch.push(keys);
    }
    batch
}

#[cfg(target_os = "windows")]
pub(crate) fn queue_translation_hotkey(keys: &[String]) {
    let sender = TRANSLATION_HOTKEY_SENDER.get_or_init(|| {
        let (sender, receiver) = sync_channel::<Vec<String>>(4096);
        std::thread::Builder::new()
            .name("wolf-midi-translation-keys".into())
            .spawn(move || {
                while let Ok(first) = receiver.recv() {
                    let batch = collect_ready_hotkeys(&receiver, first);
                    crate::translation_key_input::send_translation_hotkeys_batch(&batch);
                }
            })
            .expect("translation hotkey worker should start");
        sender
    });
    if let Err(error) = sender.try_send(keys.to_vec()) {
        match error {
            TrySendError::Full(_) => crate::run_logger::warn(
                "translations",
                "hotkey_queue_full",
                "translation key queue is full; a key trigger was skipped",
            ),
            TrySendError::Disconnected(_) => crate::run_logger::error(
                "translations",
                "hotkey_queue_disconnected",
                "translation key worker is unavailable",
            ),
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_translation_hotkey_now(_keys: &[String]) {}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_translation_key_sequence_now(_steps: &[crate::model::KeySequenceStep]) {}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_translation_hotkey_duration(
    _translation_id: &str,
    _keys: &[String],
    _duration_ms: u32,
) {
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn queue_translation_hotkey(_keys: &[String]) {}

#[cfg(test)]
mod tests {
    use super::collect_ready_hotkeys;
    use std::sync::mpsc::sync_channel;

    #[test]
    fn ready_key_taps_are_batched_without_reordering() {
        let (sender, receiver) = sync_channel(8);
        sender.send(vec!["LEFT".into()]).unwrap();
        sender.send(vec!["RIGHT".into()]).unwrap();
        sender.send(vec!["LEFT".into()]).unwrap();

        let first = receiver.recv().unwrap();
        let batch = collect_ready_hotkeys(&receiver, first);
        assert_eq!(
            batch,
            vec![
                vec!["LEFT".to_string()],
                vec!["RIGHT".to_string()],
                vec!["LEFT".to_string()],
            ]
        );
    }

    #[test]
    fn an_isolated_tap_is_sent_as_one_immediate_batch() {
        let (_sender, receiver) = sync_channel::<Vec<String>>(1);
        let batch = collect_ready_hotkeys(&receiver, vec!["LEFT".into()]);
        assert_eq!(batch, vec![vec!["LEFT".to_string()]]);
    }

    #[cfg(any(target_os = "windows", test))]
    #[test]
    fn repeated_duration_trigger_extends_the_same_hold_without_repressing() {
        use super::{
            expire_duration_holds, update_duration_holds, ActiveDurationHold, DurationHoldRequest,
        };
        use std::{
            collections::HashMap,
            time::{Duration, Instant},
        };
        let start = Instant::now();
        let keys = vec!["ALT".to_string(), "TAB".to_string()];
        let mut active = HashMap::<String, ActiveDurationHold>::new();
        assert_eq!(
            update_duration_holds(
                &mut active,
                DurationHoldRequest {
                    translation_id: "rule-a".into(),
                    keys: keys.clone(),
                    duration: Duration::from_millis(100),
                },
                start
            ),
            vec![(keys.clone(), true)],
        );
        assert!(update_duration_holds(
            &mut active,
            DurationHoldRequest {
                translation_id: "rule-a".into(),
                keys: keys.clone(),
                duration: Duration::from_millis(100),
            },
            start + Duration::from_millis(50)
        )
        .is_empty());
        assert!(expire_duration_holds(&mut active, start + Duration::from_millis(149)).is_empty());
        assert_eq!(
            expire_duration_holds(&mut active, start + Duration::from_millis(151)),
            vec![(keys, false)]
        );
    }

    #[cfg(any(target_os = "windows", test))]
    #[test]
    fn shared_duration_chord_releases_only_after_its_last_owner_expires() {
        use super::{
            expire_duration_holds, update_duration_holds, ActiveDurationHold, DurationHoldRequest,
        };
        use std::{
            collections::HashMap,
            time::{Duration, Instant},
        };
        let start = Instant::now();
        let keys = vec!["CTRL".to_string(), "A".to_string()];
        let mut active = HashMap::<String, ActiveDurationHold>::new();
        assert_eq!(
            update_duration_holds(
                &mut active,
                DurationHoldRequest {
                    translation_id: "rule-a".into(),
                    keys: keys.clone(),
                    duration: Duration::from_millis(100),
                },
                start
            ),
            vec![(keys.clone(), true)]
        );
        assert!(update_duration_holds(
            &mut active,
            DurationHoldRequest {
                translation_id: "rule-b".into(),
                keys: keys.clone(),
                duration: Duration::from_millis(200),
            },
            start + Duration::from_millis(25)
        )
        .is_empty());
        assert!(expire_duration_holds(&mut active, start + Duration::from_millis(101)).is_empty());
        assert_eq!(
            expire_duration_holds(&mut active, start + Duration::from_millis(226)),
            vec![(keys, false)]
        );
    }
}
