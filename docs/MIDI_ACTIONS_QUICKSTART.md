# MIDI Actions Quick Start

MIDI Actions add MIDI-to-action rules independently of the original MIDIMaster audio bindings. A single MIDI signal can have multiple rules. By default, every matching rule runs in order; a rule only stops later processing when **Stop after match** is enabled.

## Example: one fader, two arrow shortcuts

1. Open **MIDI Actions** in the left navigation.
2. Click **＋ Add MIDI action** to open the setup panel.
3. Click **Learn from my MIDI controller** and move the fader. WolfMIDI fills in the input device, channel, message type, and CC number. You can also enter the CC number manually.
4. Leave **Message type** as **Control Change (CC)**. Set **Incoming value** to **One or more exact values** and enter `0, 1`.
5. Leave **Action** as **Press a key or shortcut** and keep `LEFT` selected (or use **Record shortcut**).
6. Click **Add MIDI action**. A new rule appears in **Your MIDI actions**.
7. In the setup panel, change **Values** to `126, 127`, change the shortcut to `RIGHT`, and click **Add MIDI action** again.
8. Click **Save changes** at the top of the page.

For this value-based fader setup, select or learn the CC number and click **Create Left / Right value pair**. Each incoming message whose value matches a rule triggers that action, including repeated identical values. WolfMIDI creates both rules together:

- CC 48 value `0` or `1` → Left Arrow
- CC 48 value `126` or `127` → Right Arrow

The example is not limited to CC 48; the pair preset uses whichever CC is selected or learned. Every matching message triggers independently, including repeated values. For example, `0, 0, 0, 1, 1, 1, 126, 127, 126, 1, 0` produces eight Left presses and three Right presses.

The **Application scope** defaults to **Everywhere (global)**. You can instead target an application when it is focused, running, or not running.

## Manage your MIDI actions

Your saved rules are shown first on the page. Each rule can be enabled or disabled, learned again from a MIDI control, muted at the input, duplicated, reordered, renamed, edited, or deleted. **Move up** and **Move down** set evaluation order. Expand **Edit signal, trigger, action and application settings** to change the complete rule.

All rules that match the same signal and value run unless one has **Stop after match** enabled. Consuming an event stops later translation rules and the original audio-binding path for that event. Leave it off when the same fader should continue to control volume.

## Keep normal audio controls

MIDI Actions are separate from regular bindings. A fader can continue to control volume through its existing binding while its MIDI signal also triggers keyboard, mouse, macro, script, MIDI, or OSC actions. Continuous-value rules use the complete incoming value range; exact/list/range conditions use the raw MIDI integer.

## Mute a signal

Open **Muted MIDI signals** and add an input mute, or use **Mute input** on an existing rule. Configure the device, channel, controller/note, and message type, then save the profile. A matching enabled mute blocks that input signal before translation rules and normal audio bindings process it. Muting is different from **Stop after match**: a mute blocks every matching event, while event consumption only stops downstream processing for the event that matched a consuming rule.

## Repeated values and direction

For discrete conditions (**Exactly equals**, **One or more exact values**, ranges, greater-than and less-than), repeated identical MIDI messages each trigger the action. Keep the optional direction filter set to **Any incoming event (including repeats)**. **Changed values only** intentionally ignores consecutive identical values; **Increasing values only** and **Decreasing values only** filter by direction.

## Advanced options

Expand **Examples and advanced tools** for templates, script validation/simulation, MIDI output examples and the raw JSON editor. Most normal mappings do not require JSON editing or the simulator.
