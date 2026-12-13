//! Desktop tests replace only the MIDI driver. Production route enumeration,
//! handle opening, native input callbacks, and encoded output remain unchanged.
use anyhow::Result;
pub(super) use midir::MidiIO;
use midir::{Ignore, PortInfoError};
use serde::Deserialize;
use std::{fs, path::PathBuf, sync::Mutex, time::Instant};

#[derive(Deserialize)]
struct Inventory {
    inputs: Vec<String>,
    outputs: Vec<String>,
}

pub(super) struct Ports<const INPUT: bool>(Vec<String>);
pub(super) type MidiInput = Ports<true>;
pub(super) type MidiOutput = Ports<false>;
pub(super) type MidiInputPort = String;
pub(super) type MidiOutputPort = String;

impl<const INPUT: bool> Ports<INPUT> {
    pub(super) fn new(_: &str) -> Result<Self> {
        let path =
            PathBuf::from(std::env::var("MIDIMASTER_PERF_APP_DATA_DIR")?).join("e2e-midi.json");
        let inventory: Inventory = match fs::read(path) {
            Ok(data) => serde_json::from_slice(&data)?,
            // Workflows not exercising MIDI must never connect to operator hardware.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Inventory {
                inputs: vec!["Unpaired input".into()],
                outputs: vec!["Microsoft GS Wavetable Synth".into()],
            },
            Err(error) => return Err(error.into()),
        };
        Ok(Self(if INPUT {
            inventory.inputs
        } else {
            inventory.outputs
        }))
    }
}

impl<const INPUT: bool> MidiIO for Ports<INPUT> {
    type Port = String;

    fn ports(&self) -> Vec<String> {
        self.0.clone()
    }

    fn port_count(&self) -> usize {
        self.0.len()
    }

    fn port_name(&self, port: &String) -> Result<String, PortInfoError> {
        Ok(port.clone())
    }
}

pub(super) type MidiInputConnection<T> = Box<dyn FnMut(u64, &[u8], &mut T) + Send>;

impl MidiInput {
    pub(super) fn ignore(&mut self, _: Ignore) {}

    pub(super) fn connect(
        self,
        _: &str,
        _: &str,
        callback: impl FnMut(u64, &[u8], &mut ()) + Send + 'static,
        _: (),
    ) -> Result<MidiInputConnection<()>> {
        Ok(Box::new(callback))
    }
}

#[tauri::command]
pub(crate) fn e2e_midi_input(
    state: tauri::State<crate::AppState>,
    input_device_id: String,
    messages: Vec<Vec<u8>>,
) -> Result<(), String> {
    // Deliver a complete burst between dispatcher batches. Use the same lock
    // order as the event loop so input can't interleave with route replacement.
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "MIDI dispatch gate poisoned")?;
    let _dispatch = state
        .midi_dispatch
        .lock()
        .map_err(|_| "MIDI dispatcher lock poisoned")?;
    let mut midi = state
        .midi
        .lock()
        .map_err(|_| "MIDI manager lock poisoned")?;
    let callback = midi
        .input_routes
        .get_mut(&input_device_id)
        .and_then(|route| route.input_connection.as_mut())
        .ok_or("MIDI input is not connected")?;

    for message in messages {
        callback(0, &message, &mut ());
    }
    Ok(())
}

pub(super) struct MidiOutputConnection {
    port: String,
    opened: Instant,
}

impl MidiOutput {
    pub(super) fn connect(self, port: &str, _: &str) -> Result<MidiOutputConnection> {
        Ok(MidiOutputConnection {
            port: port.to_owned(),
            opened: Instant::now(),
        })
    }
}

type Packet = (String, u64, Vec<u8>);
static OUTPUT: Mutex<Vec<Packet>> = Mutex::new(Vec::new());
static FAIL_NEXT: Mutex<Option<Vec<u8>>> = Mutex::new(None);

impl MidiOutputConnection {
    pub(super) fn send(&mut self, bytes: &[u8]) -> Result<()> {
        let mut failure = FAIL_NEXT.lock().unwrap();
        if failure.as_deref() == Some(bytes) {
            *failure = None;
            anyhow::bail!("Simulated MIDI write failure");
        }
        OUTPUT.lock().unwrap().push((
            self.port.clone(),
            self.opened.elapsed().as_millis() as u64,
            bytes.to_vec(),
        ));
        Ok(())
    }
}

#[tauri::command]
pub(crate) fn e2e_midi_output(fail_next: Option<Vec<u8>>) -> Vec<Packet> {
    if fail_next.is_some() {
        *FAIL_NEXT.lock().unwrap() = fail_next;
    }
    std::mem::take(&mut *OUTPUT.lock().unwrap())
}
