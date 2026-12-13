[![Pressure Deck • PD/16 pocket techno instrument](./banner.svg)](https://pressure-deck.benclawbot.chatgpt.site/)

# Pressure Deck

**[Play in your browser](https://pressure-deck.benclawbot.chatgpt.site/)** · A pocket techno sequencer with six synthesized voices, a mic sampler, two 16-step patterns and eight live effects.

Tap **Play** to hear the opening groove. The deck works in portrait and landscape. Switch among Pattern, Pads, Synth, Effects, Sampler, Loops and Session in either orientation. Session holds presets, copy, undo and WAV export. Playback and tempo stay available above the tabs. On a phone, the first time you tap **Play**, the deck requests fullscreen where the browser allows it. Use the corners button to switch back.

## Install on a phone or desktop

Tap **Install** on the faceplate. If your browser supports the native prompt, confirm it to add Pressure Deck as a standalone app. On iPhone or iPad, open the site in Safari, then use **Share → Add to Home Screen**. Existing recordings and patterns are not uploaded.

## Make a beat

1. **Choose a groove.** Start with **Warehouse** at 137 BPM or **Machine funk** at 128 BPM. Pick **Empty deck** to build from silence.
2. **Tap a voice, then tap its steps.** For a classic four-on-the-floor beat, put the kick on **1, 5, 9, 13**, the clap on **5, 13** and an open hat on **3, 7, 11, 15**. Add a closed hat, tom hits and an acid bass phrase.
3. **Give it movement.** Adjust **Swing** to shift the groove. Use **Accent edit** to emphasize individual hits and **Pitch** on the bass voice to change notes. **Mute**, **Solo** and **Level** act on the selected voice. **Unsolo** restores the mix, even if you’ve changed voices. **Undo** is on the Pattern screen.
4. **Make a variation.** With **A** selected, use **Copy to other bank**, switch from **A** to **B**, then change the last four steps. This replaces B and keeps A intact. During playback, bank changes land on the next bar.
5. **Shape the sound.** Sweep the cutoff to soften the highs, add drive for grit, or blend in tempo-synced delay and reverb. Hold **Hold: echo** for a burst of echoes. **Reset** in Effects returns the controls to their starting values.

## Add your own sound

Only **Record** in **Mic sampler** requests microphone access. Allow it to capture up to four seconds. Try a finger snap or a spoon against a mug. Tap **Preview**, then program the **Mic** track just like a drum. Both patterns use the same clip, saved only on this device. **Remove** deletes it from both banks. Recording requires a browser that supports microphone capture on HTTPS or localhost.

## Keep your work

The deck saves edits in the current browser on this device. Clearing site data removes that local copy. **Export WAV** renders four bars of the selected pattern with the current mute and solo settings, or eight bars when a four-bar pad is running at half speed. Any audible Mic hits are included in the WAV, so check your clip before sharing it. The WAV is audio, not an editable project.

## Run locally

Serve the static files from the repository root:

```sh
python3 -m http.server 8000 --directory dist
```

Open [localhost:8000](http://localhost:8000) and tap **Play** to start audio. No package installation or build step is required.

## Loop station

Capture the current pattern, including the effects and mic voice, into any of six loop pads. The pad plays from the next downbeat and follows tempo changes. Each pad can be replaced, muted, or cleared. Pads are stored on this device, layered over the live sequencer, and included in WAV export.

## Finger drumming

Use **Play pads** to trigger a voice live, even with the step sequencer stopped. On a keyboard, keys **1–7** play the pads and **Space** starts or stops the sequencer.

## Record a live MP3

Go to **Session → Record MP3**, then play or switch tabs as usual. The recorder captures the live master mix, including sequencer, live pad hits, effects and loop pads. It does not request microphone access; a mic clip is included when you play it as an instrument. Stop the take and tap **Save MP3** to download it. The recorder caps each take at 15 minutes, and nothing is uploaded. Save the take before reloading.

The separate [MP3 encoder](dist/vendor/NOTICE.txt) is LGPL-licensed and runs locally in a worker.

## Synth and expanded effects

- **Synth:** play the chromatic keyboard, choose an oscillator or patch, and shape its amplitude envelope, filter and glide. Enable **Write notes**, choose an acid step, then tap a key to write its pitch. **Slide** marks the selected step to glide in from the preceding note.
- **Effects:** both banks are visible in one rack. **Tone & space** holds low-pass, drive, delay and reverb; **Modulation** holds chorus, bitcrusher, auto-pan and high-pass. Drag a dial vertically or use its slider. Use a preset, change the echo rhythm, hold **Hold: echo**, or bypass the rack for an A/B check.
- **Session → Acid MIDI:** download the active bass pattern as a standard MIDI file with tempo, swing and accented notes. The MIDI file does not include the synth sound.

## Expanded loop workflow

Choose bank A or B for six total pads. Capture one, two, or four bars of the current pattern or a built-in groove. Under **Edit**, import audio to fit the indicated bars, adjust level and pan, reverse or halve its speed, or export the original pad audio as WAV. Clearing a pad offers undo until reload. Existing recorded pads remain device-local.
