use crate::bindings::BindingKey;
use crate::model::{Binding, MidiControl, MidiMode, Profile};
use std::collections::HashMap;
use std::ops::Deref;

impl From<&BindingKey> for MidiControl {
    fn from(key: &BindingKey) -> Self {
        Self {
            channel: key.channel,
            controller: key.controller,
            msg_type: key.msg_type.clone(),
        }
    }
}

/// Immutable active-profile state with precomputed MIDI lookup tables.
///
/// Runtime readers clone an `Arc<ProfileSnapshot>`, avoiding a deep profile
/// clone for every MIDI event or feedback refresh. Writers build and publish a
/// fresh snapshot only after a profile mutation succeeds.
#[derive(Debug)]
pub(crate) struct ProfileSnapshot {
    profile: Profile,
    exact_bindings: HashMap<BindingKey, usize>,
    fallback_bindings: HashMap<MidiControl, Option<usize>>,
    allow_single_device_fallback: bool,
    pub(crate) feedback_needs: crate::audio::target_state::FeedbackSyncNeeds,
}

impl ProfileSnapshot {
    pub(crate) fn new(profile: Profile) -> Self {
        let mut exact_bindings = HashMap::with_capacity(profile.bindings.len());
        let mut fallback_bindings = HashMap::with_capacity(profile.bindings.len());
        for (index, binding) in profile.bindings.iter().enumerate() {
            exact_bindings
                .entry(BindingKey::from_binding(binding))
                .or_insert(index);
            fallback_bindings
                .entry(binding.control.clone())
                .and_modify(|candidate| *candidate = None)
                .or_insert(Some(index));
        }
        Self {
            allow_single_device_fallback: crate::midi_reconciliation::allows_single_device_fallback(
                &profile,
            ),
            feedback_needs: crate::audio::target_state::feedback_sync_needs(&profile),
            profile,
            exact_bindings,
            fallback_bindings,
        }
    }

    pub(crate) fn profile(&self) -> &Profile {
        &self.profile
    }

    /// Relative controls, buttons, and modifier inputs carry ordered events.
    /// Absolute positions can safely retain latest-value queue coalescing.
    pub(crate) fn requires_ordered_input(&self, key: &BindingKey) -> bool {
        self.profile.bindings.iter().any(|binding| {
            binding
                .modifier_controls()
                .any(|(_, control, _)| BindingKey::from_aux(control) == *key)
        }) || self
            .find_binding(key, true)
            .is_some_and(|binding| binding.mode == MidiMode::Relative || binding.is_button_binding())
    }

    pub(crate) fn find_binding(
        &self,
        key: &BindingKey,
        allow_stale_device_fallback: bool,
    ) -> Option<&Binding> {
        if let Some(index) = self.exact_bindings.get(key) {
            return self.profile.bindings.get(*index);
        }
        if !allow_stale_device_fallback || !self.allow_single_device_fallback {
            return None;
        }
        let index = self
            .fallback_bindings
            .get(&MidiControl::from(key))?
            .as_ref()?;
        self.profile.bindings.get(*index)
    }
}

impl Deref for ProfileSnapshot {
    type Target = Profile;

    fn deref(&self) -> &Self::Target {
        &self.profile
    }
}
