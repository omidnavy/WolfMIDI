//! Minimal, allocation-bounded OSC/UDP input bridge for MIDI translations.
//!
//! Enable by setting WOLF_OSC_LISTEN_PORT to a non-zero UDP port. The listener
//! binds to loopback by default; set WOLF_OSC_BIND_ADDR explicitly to expose it
//! to a LAN. Incoming float/int OSC messages and bounded OSC bundles are
//! exposed as virtual continuous-control events.

use crate::model::{MidiEvent, MidiMessageType};
use std::net::{SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

const MAX_PACKET_BYTES: usize = 65_507;
const MAX_BUNDLE_DEPTH: usize = 4;
const MAX_BUNDLE_MESSAGES: usize = 64;
// Bound the amount of work OSC can inject into the MIDI event pipeline.
const MAX_EVENTS_PER_SECOND: usize = 4_096;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OscControl {
    pub address: String,
    pub value: f32,
}

fn padded_string(packet: &[u8], offset: &mut usize) -> Option<String> {
    let tail = packet.get(*offset..)?;
    let end = tail.iter().position(|byte| *byte == 0)?;
    let value = std::str::from_utf8(&tail[..end]).ok()?.to_owned();
    let consumed = (end + 1 + 3) & !3;
    let padded_end = (*offset).checked_add(consumed)?;
    if padded_end > packet.len() || tail[end..consumed].iter().any(|byte| *byte != 0) {
        return None;
    }
    *offset = padded_end;
    Some(value)
}

/// Decode one OSC message. Bundles are handled by `decode_packet`; malformed
/// packets and unsupported argument types are rejected safely.
pub(crate) fn decode_message(packet: &[u8]) -> Option<OscControl> {
    if packet.is_empty() || packet.len() > MAX_PACKET_BYTES || packet.starts_with(b"#bundle\0") {
        return None;
    }
    let mut offset = 0;
    let address = padded_string(packet, &mut offset)?;
    if !address.starts_with('/') || address.len() > 1024 || address.contains('\0') {
        return None;
    }
    let tags = padded_string(packet, &mut offset)?;
    let tag = tags.strip_prefix(',')?;
    let value = match tag {
        "f" => {
            let bytes: [u8; 4] = packet
                .get(offset..offset.checked_add(4)?)?
                .try_into()
                .ok()?;
            f32::from_be_bytes(bytes)
        }
        "i" => {
            let bytes: [u8; 4] = packet
                .get(offset..offset.checked_add(4)?)?
                .try_into()
                .ok()?;
            (i32::from_be_bytes(bytes) as f32 / 127.0).clamp(0.0, 1.0)
        }
        "h" => {
            let bytes: [u8; 8] = packet
                .get(offset..offset.checked_add(8)?)?
                .try_into()
                .ok()?;
            (i64::from_be_bytes(bytes) as f32 / 16383.0).clamp(0.0, 1.0)
        }
        "d" => {
            let bytes: [u8; 8] = packet
                .get(offset..offset.checked_add(8)?)?
                .try_into()
                .ok()?;
            f64::from_be_bytes(bytes) as f32
        }
        _ => return None,
    };
    let payload_size = match tag {
        "f" | "i" => 4,
        "h" | "d" => 8,
        _ => return None,
    };
    if !value.is_finite() || offset.checked_add(payload_size)? != packet.len() {
        return None;
    }
    Some(OscControl { address, value })
}

/// Decode an OSC message or bundle. Bundle timetags are accepted but events
/// are delivered immediately; future scheduling is deliberately not implied.
pub(crate) fn decode_packet(packet: &[u8]) -> Option<Vec<OscControl>> {
    fn decode(packet: &[u8], depth: usize, output: &mut Vec<OscControl>) -> Option<()> {
        if packet.len() > MAX_PACKET_BYTES {
            return None;
        }
        if !packet.starts_with(b"#bundle\0") {
            if output.len() >= MAX_BUNDLE_MESSAGES {
                return None;
            }
            output.push(decode_message(packet)?);
            return Some(());
        }
        if depth >= MAX_BUNDLE_DEPTH || packet.len() < 16 {
            return None;
        }
        // This listener is intentionally immediate-only. Reject future or
        // past timetags rather than silently firing scheduled events early.
        if packet.get(8..16)? != 1u64.to_be_bytes() {
            return None;
        }
        let mut offset = 16; // 8-byte bundle tag plus 8-byte immediate timetag
        while offset < packet.len() {
            let size_end = offset.checked_add(4)?;
            let size_bytes: [u8; 4] = packet.get(offset..size_end)?.try_into().ok()?;
            let element_size = i32::from_be_bytes(size_bytes);
            if element_size <= 0 || element_size % 4 != 0 {
                return None;
            }
            offset = size_end;
            let element_end = offset.checked_add(element_size as usize)?;
            let element = packet.get(offset..element_end)?;
            decode(element, depth + 1, output)?;
            offset = element_end;
            if output.len() > MAX_BUNDLE_MESSAGES {
                return None;
            }
        }
        Some(())
    }

    if packet.is_empty() || packet.len() > MAX_PACKET_BYTES {
        return None;
    }
    let mut controls = Vec::new();
    decode(packet, 0, &mut controls)?;
    if controls.is_empty() {
        None
    } else {
        Some(controls)
    }
}

fn controller_for_address(address: &str) -> u8 {
    if let Some(last) = address.rsplit('/').next() {
        if let Ok(value) = last.parse::<u16>() {
            if value <= 127 {
                return value as u8;
            }
        }
    }
    // Stable FNV-1a mapping for arbitrary OSC paths.
    let hash = address.bytes().fold(0x811c9dc5u32, |hash, byte| {
        (hash ^ byte as u32).wrapping_mul(0x01000193)
    });
    (hash % 128) as u8
}

pub(crate) fn to_midi_event(control: OscControl) -> MidiEvent {
    // Values are normalized by the decoder: OSC float 0..1, int 0..127,
    // and int64 0..16383.
    let normalized = control.value.clamp(0.0, 1.0);
    let value = (normalized * 127.0).round() as u8;
    MidiEvent {
        device_id: format!("osc:{}", control.address),
        channel: 0,
        controller: controller_for_address(&control.address),
        value,
        value_14: Some((normalized * 16383.0).round() as u16),
        msg_type: MidiMessageType::ControlChange,
    }
}

/// Token bucket that enforces a sustained event rate while bounding bursts.
/// The bucket starts full so an application can react immediately at startup.
#[derive(Debug, Clone)]
struct EventTokenBucket {
    tokens: f64,
}

impl EventTokenBucket {
    fn new() -> Self {
        Self {
            tokens: MAX_EVENTS_PER_SECOND as f64,
        }
    }

    fn refill(&mut self, elapsed: Duration) {
        self.tokens = (self.tokens + elapsed.as_secs_f64() * MAX_EVENTS_PER_SECOND as f64)
            .min(MAX_EVENTS_PER_SECOND as f64);
    }

    fn try_consume(&mut self, incoming_events: usize) -> bool {
        let cost = incoming_events as f64;
        if cost > self.tokens {
            return false;
        }
        self.tokens -= cost;
        true
    }
}

pub(crate) fn listen(
    bind_address: SocketAddr,
    mut should_stop: impl FnMut() -> bool,
    mut on_event: impl FnMut(MidiEvent),
) {
    let socket = match UdpSocket::bind(bind_address) {
        Ok(socket) => socket,
        Err(error) => {
            crate::run_logger::warn(
                "osc_input",
                "bind_failed",
                &format!("bind_address={} error={}", bind_address, error),
            );
            return;
        }
    };
    if let Err(error) = socket.set_read_timeout(Some(Duration::from_millis(200))) {
        crate::run_logger::warn("osc_input", "read_timeout_failed", &error.to_string());
        return;
    }
    crate::run_logger::info(
        "osc_input",
        "listening",
        &format!("local_addr={}", bind_address),
    );
    let mut buffer = [0u8; MAX_PACKET_BYTES];
    let mut token_bucket = EventTokenBucket::new();
    let mut last_refill = Instant::now();
    let mut last_rate_warning: Option<Instant> = None;
    while !should_stop() {
        match socket.recv_from(&mut buffer) {
            Ok((length, _peer)) => {
                if let Some(controls) = decode_packet(&buffer[..length]) {
                    // Refill continuously instead of resetting at fixed window
                    // boundaries, preventing nearly 2x bursts across a reset.
                    let now = Instant::now();
                    token_bucket.refill(now.duration_since(last_refill));
                    last_refill = now;
                    if !token_bucket.try_consume(controls.len()) {
                        if last_rate_warning.map_or(true, |last| {
                            now.duration_since(last) >= Duration::from_secs(1)
                        }) {
                            crate::run_logger::warn(
                                "osc_input",
                                "event_rate_limited",
                                &format!("packet_events={} available_tokens={:.0} sustained_limit_per_second={}", controls.len(), token_bucket.tokens, MAX_EVENTS_PER_SECOND),
                            );
                            last_rate_warning = Some(now);
                        }
                        continue;
                    }
                    for control in controls {
                        on_event(to_midi_event(control));
                    }
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(error) => {
                crate::run_logger::warn("osc_input", "receive_failed", &error.to_string())
            }
        }
    }
    crate::run_logger::info(
        "osc_input",
        "listener_stopped",
        &format!("local_addr={}", bind_address),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn osc_float(address: &str, value: f32) -> Vec<u8> {
        let mut packet = Vec::new();
        packet.extend_from_slice(address.as_bytes());
        packet.push(0);
        while packet.len() % 4 != 0 {
            packet.push(0);
        }
        packet.extend_from_slice(b",f\0\0");
        packet.extend_from_slice(&value.to_be_bytes());
        packet
    }

    #[test]
    fn decodes_float_and_preserves_address() {
        let decoded = decode_message(&osc_float("/fader/7", 0.5)).unwrap();
        assert_eq!(decoded.address, "/fader/7");
        assert!((decoded.value - 0.5).abs() < f32::EPSILON);
    }

    #[test]
    fn normalizes_integer_argument_ranges() {
        let mut packet = Vec::new();
        packet.extend_from_slice(b"/fader/2\0\0\0\0");
        packet.extend_from_slice(b",i\0\0");
        packet.extend_from_slice(&64i32.to_be_bytes());
        let decoded = decode_message(&packet).unwrap();
        assert!((decoded.value - (64.0 / 127.0)).abs() < 0.0001);
    }

    #[test]
    fn rejects_non_finite_and_malformed_messages() {
        assert!(decode_message(&osc_float("/fader/1", f32::NAN)).is_none());
        assert!(decode_message(b"/bad\0").is_none());
        assert!(decode_message(b"#bundle\0").is_none());
    }

    fn osc_bundle(elements: &[Vec<u8>]) -> Vec<u8> {
        let mut packet = b"#bundle\0".to_vec();
        packet.extend_from_slice(&1u64.to_be_bytes()); // immediate timetag
        for element in elements {
            packet.extend_from_slice(&(element.len() as i32).to_be_bytes());
            packet.extend_from_slice(element);
        }
        packet
    }

    #[test]
    fn decodes_bundle_messages_in_order() {
        let packet = osc_bundle(&[osc_float("/fader/1", 0.25), osc_float("/fader/2", 0.75)]);
        let decoded = decode_packet(&packet).unwrap();
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].address, "/fader/1");
        assert_eq!(decoded[1].address, "/fader/2");
    }

    #[test]
    fn rejects_trailing_data_bad_padding_and_malformed_bundle_elements() {
        let mut trailing = osc_float("/fader/1", 0.5);
        trailing.extend_from_slice(&[0, 0, 0, 0]);
        assert!(decode_message(&trailing).is_none());

        let mut bad_padding = osc_float("/x", 0.5);
        bad_padding[3] = 1;
        assert!(decode_message(&bad_padding).is_none());

        let mut bad_bundle = b"#bundle\0".to_vec();
        bad_bundle.extend_from_slice(&1u64.to_be_bytes());
        bad_bundle.extend_from_slice(&(-1i32).to_be_bytes());
        assert!(decode_packet(&bad_bundle).is_none());

        let mut unaligned_bundle = b"#bundle\0".to_vec();
        unaligned_bundle.extend_from_slice(&1u64.to_be_bytes());
        unaligned_bundle.extend_from_slice(&3i32.to_be_bytes());
        unaligned_bundle.extend_from_slice(&[1, 2, 3]);
        assert!(decode_packet(&unaligned_bundle).is_none());
    }

    #[test]
    fn rejects_non_immediate_bundle_timetags_instead_of_firing_early() {
        let mut packet = osc_bundle(&[osc_float("/fader/1", 0.5)]);
        packet[15] = 2; // non-immediate NTP timetag
        assert!(decode_packet(&packet).is_none());
    }

    #[test]
    fn token_bucket_caps_initial_burst_and_refills_at_sustained_rate() {
        let mut bucket = EventTokenBucket::new();
        assert!(bucket.try_consume(MAX_EVENTS_PER_SECOND));
        assert!(!bucket.try_consume(1));

        bucket.refill(Duration::from_millis(500));
        assert!(bucket.try_consume(MAX_EVENTS_PER_SECOND / 2));
        assert!(!bucket.try_consume(1));

        bucket.refill(Duration::from_millis(500));
        assert!(bucket.try_consume(MAX_EVENTS_PER_SECOND / 2));
        assert!(!bucket.try_consume(1));
    }

    #[test]
    fn token_bucket_never_accumulates_more_than_one_second_of_burst() {
        let mut bucket = EventTokenBucket::new();
        bucket.refill(Duration::from_secs(30));
        assert!(bucket.try_consume(MAX_EVENTS_PER_SECOND));
        assert!(!bucket.try_consume(1));
    }

    #[test]
    fn token_bucket_rejects_oversized_cost_without_integer_overflow() {
        let mut bucket = EventTokenBucket::new();
        assert!(!bucket.try_consume(usize::MAX));
        assert!(bucket.try_consume(MAX_EVENTS_PER_SECOND));
    }

    #[test]
    fn maps_address_to_distinct_virtual_device_and_14_bit_value() {
        let event = to_midi_event(OscControl {
            address: "/desk/fader/7".into(),
            value: 0.5,
        });
        assert_eq!(event.device_id, "osc:/desk/fader/7");
        assert_eq!(event.controller, 7);
        assert_eq!(event.value_14, Some(8192));
    }
}
