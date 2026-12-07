use super::*;

impl MidiManager {
    pub(super) fn open_output_connection(
        output_device_id: &str,
        expected_output_device_name: Option<&str>,
    ) -> Result<(MidiOutputConnection, String)> {
        let midi_out = MidiOutput::new("WolfMIDI")?;
        let (output_port, output_port_name) =
            resolve_output_port(&midi_out, output_device_id, expected_output_device_name)?;
        let output_connection = midi_out
            .connect(&output_port, "wolfmidi-output")
            .map_err(|e| anyhow!("Failed to connect to output: {}", e))?;
        Ok((output_connection, output_port_name))
    }

    pub(super) fn ensure_output_connected(
        &mut self,
        output_device_id: &str,
        expected_output_device_name: Option<&str>,
    ) -> Result<()> {
        let expected_output_device_name = clean_expected_device_name(expected_output_device_name)
            .or_else(|| {
                self.output_routes
                    .get(output_device_id)
                    .and_then(|route| clean_expected_device_name(Some(&route.output_device_name)))
            });
        if let Some(route) = self.output_routes.get_mut(output_device_id) {
            if device_name_mismatch(
                expected_output_device_name.as_deref(),
                Some(&route.output_device_name),
            ) {
                route.output_connection = None;
                route.connection_suspect = true;
            }
            if route.output_connection.is_some() && !route.connection_suspect {
                if let Some(expected_name) = expected_output_device_name.as_deref() {
                    match current_output_port_name(output_device_id) {
                        Ok(actual_name) => {
                            if actual_name != expected_name {
                                log_route_device_mismatch(
                                    "output",
                                    output_device_id,
                                    expected_name,
                                    Some(&actual_name),
                                );
                                route.connection_suspect = true;
                                route.connection_suspect_reason =
                                    Some("output_name_mismatch".to_string());
                                return Err(anyhow!(
                                    "MIDI output device id {} now resolves to '{}' instead of '{}'",
                                    output_device_id,
                                    actual_name,
                                    expected_name
                                ));
                            }
                            route.output_device_name = actual_name;
                        }
                        Err(err) => {
                            log_route_device_mismatch(
                                "output",
                                output_device_id,
                                expected_name,
                                None,
                            );
                            route.connection_suspect = true;
                            route.connection_suspect_reason =
                                Some("output_port_missing".to_string());
                            return Err(err);
                        }
                    }
                }
                Self::clear_output_suspect(route);
                route.reconnect_failures = 0;
                return Ok(());
            }
        }
        // Release a failed handle before opening the same Windows MIDI port again.
        self.force_output_reconnect(output_device_id);
        let (output_connection, output_port_name) =
            Self::open_output_connection(output_device_id, expected_output_device_name.as_deref())?;
        if let Some(expected_name) = expected_output_device_name.as_deref() {
            if output_port_name != expected_name {
                log_route_device_mismatch(
                    "output",
                    output_device_id,
                    expected_name,
                    Some(&output_port_name),
                );
                return Err(anyhow!(
                    "MIDI output device id {} now resolves to '{}' instead of '{}'",
                    output_device_id,
                    output_port_name,
                    expected_name
                ));
            }
        }
        self.feedback_revision = self.feedback_revision.wrapping_add(1);
        match self.output_routes.get_mut(output_device_id) {
            Some(route) => {
                if route.output_device_name != output_port_name {
                    route.feedback = OutputFeedback::default();
                }
                route.feedback.invalidate(None);
                route.output_connection = Some(output_connection);
                route.output_device_name = output_port_name.clone();
                route.reconnect_failures = 0;
                Self::clear_output_suspect(route);
            }
            None => {
                self.output_routes.insert(
                    output_device_id.to_string(),
                    MidiOutputRoute {
                        feedback: OutputFeedback::default(),
                        output_connection: Some(output_connection),
                        output_device_name: output_port_name.clone(),
                        last_reconnect_attempt: None,
                        last_reconnect_skipped_log: None,
                        reconnect_failures: 0,
                        connection_suspect: false,
                        connection_suspect_reason: None,
                    },
                );
            }
        }
        run_logger::info(
            "midi",
            "output_connected",
            &format!(
                "output_device_id={} output_device_name={}",
                output_device_id, output_port_name
            ),
        );
        Ok(())
    }

    pub(super) fn force_output_reconnect(&mut self, output_device_id: &str) {
        if let Some(route) = self.output_routes.get_mut(output_device_id) {
            route.output_connection = None;
            route.last_reconnect_skipped_log = None;
        }
    }

    pub(super) fn output_expected_name(&self, output_device_id: &str) -> Option<String> {
        self.output_routes
            .get(output_device_id)
            .and_then(|route| clean_expected_device_name(Some(&route.output_device_name)))
    }

    pub(super) fn mark_output_name_mismatch(
        &mut self,
        output_device_id: &str,
        expected_name: &str,
        actual_name: Option<&str>,
    ) {
        log_route_device_mismatch("output", output_device_id, expected_name, actual_name);
        if let Some(route) = self.output_routes.get_mut(output_device_id) {
            route.connection_suspect = true;
            route.connection_suspect_reason = Some(
                if actual_name.is_some() {
                    "output_name_mismatch"
                } else {
                    "output_port_missing"
                }
                .to_string(),
            );
        }
    }
}

impl MidiManager {
    pub(crate) fn send_test_message(
        &mut self,
        output_device_id: &str,
        expected_output_device_name: &str,
        message: &[u8],
    ) -> Result<()> {
        self.ensure_output_connected(output_device_id, Some(expected_output_device_name))?;
        let route = self
            .output_routes
            .get_mut(output_device_id)
            .ok_or_else(|| anyhow!("MIDI output route is unavailable"))?;
        let connection = route
            .output_connection
            .as_mut()
            .ok_or_else(|| anyhow!("MIDI output connection is unavailable"))?;
        connection
            .send(message)
            .map_err(|error| anyhow!("MIDI output test send failed: {}", error))
    }

    /// Register an in-flight test use only when the output is not already owned
    /// by an input route or an existing translation/output connection.
    pub(crate) fn begin_test_output(&mut self, output_device_id: &str) {
        if let Some(users) = self.test_output_users.get_mut(output_device_id) {
            *users = users.saturating_add(1);
            return;
        }

        let has_active_input_route = self
            .input_routes
            .values()
            .any(|route| route.output_device_id.as_str() == output_device_id);
        if !has_active_input_route && !self.output_routes.contains_key(output_device_id) {
            self.test_output_users
                .insert(output_device_id.to_string(), 1);
        }
    }

    /// Release a test-only output after the full test sequence. If a translation
    /// used the connection in the meantime, its ownership promotion removes the
    /// test-use entry and leaves the connection managed for that translation.
    pub(crate) fn end_test_output(&mut self, output_device_id: &str) {
        let Some(users) = self.test_output_users.get_mut(output_device_id) else {
            return;
        };
        if *users > 1 {
            *users -= 1;
            return;
        }

        self.test_output_users.remove(output_device_id);
        let has_active_input_route = self
            .input_routes
            .values()
            .any(|route| route.output_device_id.as_str() == output_device_id);
        if !has_active_input_route {
            self.output_routes.remove(output_device_id);
        }
    }

    pub(crate) fn send_translation_message(
        &mut self,
        output_device_id: &str,
        message: &[u8],
    ) -> Result<()> {
        self.ensure_output_connected(output_device_id, None)?;
        let route = self
            .output_routes
            .get_mut(output_device_id)
            .ok_or_else(|| anyhow!("MIDI output route is unavailable"))?;
        let connection = route
            .output_connection
            .as_mut()
            .ok_or_else(|| anyhow!("MIDI output connection is unavailable"))?;
        let send_result = connection
            .send(message)
            .map_err(|error| anyhow!("MIDI output send failed: {}", error));
        if send_result.is_ok() {
            self.test_output_users.remove(output_device_id);
        }
        send_result
    }
}

#[cfg(test)]
mod test_output_connection_lifecycle_tests {
    use super::*;

    fn output_route() -> MidiOutputRoute {
        MidiOutputRoute {
            feedback: OutputFeedback::default(),
            output_connection: None,
            output_device_name: "Test Output".into(),
            last_reconnect_attempt: None,
            last_reconnect_skipped_log: None,
            reconnect_failures: 0,
            connection_suspect: false,
            connection_suspect_reason: None,
        }
    }

    #[test]
    fn test_output_connection_is_released_after_the_last_test_user() {
        let mut midi = MidiManager::new();
        midi.begin_test_output("test-output");
        midi.output_routes
            .insert("test-output".into(), output_route());
        midi.begin_test_output("test-output");

        assert_eq!(midi.test_output_users.get("test-output"), Some(&2));
        midi.end_test_output("test-output");
        assert!(midi.output_routes.contains_key("test-output"));
        assert_eq!(midi.test_output_users.get("test-output"), Some(&1));

        midi.end_test_output("test-output");
        assert!(!midi.output_routes.contains_key("test-output"));
        assert!(!midi.test_output_users.contains_key("test-output"));
    }

    #[test]
    fn test_output_connection_is_not_claimed_when_already_managed() {
        let mut midi = MidiManager::new();
        midi.output_routes
            .insert("translation-output".into(), output_route());

        midi.begin_test_output("translation-output");
        midi.end_test_output("translation-output");

        assert!(midi.output_routes.contains_key("translation-output"));
        assert!(!midi.test_output_users.contains_key("translation-output"));
    }
}
