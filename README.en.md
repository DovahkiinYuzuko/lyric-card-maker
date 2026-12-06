# Lyric Card Maker

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=flat-square&logo=opensourceinitiative&logoColor=white)](./LICENSE.MIT)
![JavaScript](https://img.shields.io/badge/JavaScript-ES%20Modules-323330?style=flat-square&logo=javascript&logoColor=white)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat-square&logo=html5&logoColor=white)
![CSS](https://img.shields.io/badge/CSS-1572B6?style=flat-square&logo=css&logoColor=white)
[![GitHub Pages](https://img.shields.io/badge/Web%20App-GitHub%20Pages-434343?style=flat-square&logo=githubpages&logoColor=white)](https://dovahkiinyuzuko.github.io/lyric-card-maker/)

[日本語](./README.md) | English

A static web app that loads timed lyric files (`.lrc` / `.txt`), generates a vertical scrolling lyric card along the edge of the frame with the active line highlighted, and exports ready-to-use video or subtitle assets. No installation is required; opening the page in a desktop browser covers preview adjustment through export.

**Open the App**: https://dovahkiinyuzuko.github.io/lyric-card-maker/

![Lyric Card Maker live preview demo](./assets/demo.gif)

## Table of Contents

- [Motivation and Problem Solved](#motivation-and-problem-solved)
- [Quick Start](#quick-start)
- [Export Formats and Use Cases](#export-formats-and-use-cases)
- [Preview and Control Highlights](#preview-and-control-highlights)
- [Environment and Specification Boundaries](#environment-and-specification-boundaries)
- [Detailed Reference](#detailed-reference)
- [For Developers](#for-developers)
- [LICENSE](#license)

## Motivation and Problem Solved

This app was built to recreate the vertical scrolling lyric display seen in music players such as YouTube Music—where the currently sung line is highlighted and smoothly scrolls into the next—for lyric videos and cover videos.

Building the same layout from scratch inside a video editor requires placing a separate text object for every line, adjusting natural phrase wrapping by hand, keyframing timing and scroll transitions across all lines, and preparing a faded edge band to keep text readable over footage.

Lyric Card Maker takes timed lyric text in the browser and handles phrase wrapping, highlighted vertical scrolling, and the edge-faded dark band together. Depending on the editing workflow, you can export a transparent WebM video to drop directly onto a timeline or editable SRT / AviUtl EXO subtitle files for later fine-tuning.

## Quick Start

1. **Enter Lyrics**
   - Paste timed lyrics into the "Lyrics Input" area or drop an `.lrc` / `.txt` file (UTF-8 and Shift_JIS are detected automatically).
   - To try the motion immediately, click "Load Sample" to populate sample lyrics.
   - Open "Format Help" in the header or "LRC Guide" next to the lyrics box at any time to check supported tags.

   Example input (`[ti:]` sets the output filename base, `[offset:]` shifts all timestamps in milliseconds, and an empty timestamp line marks an instrumental break):

   ```lrc
   [ti:my_song]
   [offset:0]
   [00:08.50]First phrase goes here
   [00:13.20]Smoothly scrolls to the next line
   [00:18.00]
   [00:22.40]Highlights again after the instrumental break
   ```

   In this example, the `[00:13.20]` line ends at `00:18.00` to enter an instrumental break, and the final line remains visible until `00:26.40` (adding the default `4.0s` hold duration). Exporting produces filenames derived from `[ti:]`, such as `my_song_alpha.webm`, `my_song.srt`, and `my_song_aviutl.exo` (falling back to `lyrics` when `[ti:]` is omitted).

2. **Preview Motion and Timing**
   - Click "Play" or press `Space` to preview vertical scrolling. Clicking the seek bar or any row in "Lyric Flow" jumps immediately to the start of that line (`+0.02s`) so you can inspect its active state.
   - Switch preview backgrounds using "Stage", "Transparency", or "Background Image", and load a local audio track with "Sync Audio" to verify timing against real music.

3. **Adjust Style and Layout**
   - Under "Style & Layout", configure card side (Left / Right), text alignment (Align Left / Align Right), frame size, and font (OS standard presets, local "Font File", or "PC Fonts" on supported browsers).
   - Adjust band darkness, band width, font size, line spacing, active line height, edge margin, scroll smoothness, and hold duration in real time under "Fine Tuning" (see Detailed Reference below for full ranges and defaults).

4. **Save & Export**
   - Click the button for the format that fits your editing workflow. Controls lock during export, showing progress and a "Cancel" button.

## Export Formats and Use Cases

| Output Format | Filename Pattern | Best Suited For | Notes |
| :--- | :--- | :--- | :--- |
| **Save with Alpha (`.webm`)** | `{title}_alpha.webm` | Overlaying directly on top of footage in a video editor | 30fps silent WebM with alpha channel |
| **Save with Black BG (`.webm`)** | `{title}_black.webm` | Additive/screen blending or standalone lyric videos | 30fps silent WebM (`#000000` background) |
| **YMM4 (`.srt`)** | `{title}.srt` | Importing editable subtitles into YukkuriMovieMaker4 or similar editors | UTF-8 / CRLF, reflects preview phrase wrapping and break end times |
| **AviUtl (`.exo`)** | `{title}_aviutl.exo` | Importing text objects directly onto an AviUtl timeline for detailed editing | 30fps, `layer=1`, matches preview coordinates, font, wrapping, and fades |
| **Band Only (`.png`)** | `fade_band_{pos}_{w}x{h}.png` | Combining only the edge-faded dark band with subtitles created inside an editor | Transparent PNG at the selected resolution (exportable even with empty lyrics) |

To reduce video export load and file size, switch Frame Size to "640 × 1080 (Lyric Band Only)" and position the exported strip at the edge inside your video editor.

## Preview and Control Highlights

- **Background Switching**: Toggle between a stage-like dark gradient ("Stage"), a transparency checkerboard ("Transparency"), and a local still image ("Background Image") during preview.
- **Audio Sync**: Loading an audio file via "Sync Audio" automatically extends the timeline duration to whichever is longer (audio or lyrics) and enables synchronized playback with volume and mute controls.
- **Keyboard Shortcuts**: Outside text inputs (while modals are closed and export is not locked), press `Space` to toggle play/pause. Press `Escape` to close open menus or modals (Format Help and PC Font picker).
- **Multilingual UI**: Automatically matches browser language preferences, and supports explicit selection via URL query parameters such as `?lang=ja` or `?lang=en`.

## Environment and Specification Boundaries

### Designed Primarily for Desktop Browsers
While the page can be opened and previewed on smartphones, this application is designed primarily for **desktop PC browsers**. Handling local LRC, audio, image, and font files, running high-resolution WebM video encoding, and importing exported assets into video editing software (such as AviUtl or YMM4) are more reliable and practical on a desktop environment.

### Limitations and Workarounds

- **Exported videos do not include the preview background image or sync audio**
  - **Reason**: The exporter focuses on producing clean lyric card assets meant to be composited over original footage and audio in a video editor. Preview backgrounds and audio are kept strictly for checking readability and timing.
  - **Workaround**: Place the exported alpha or black-background WebM onto your video editor timeline together with your original video and audio tracks.
- **Video export mode automatically adapts to browser capabilities**
  - **Reason**: Offline encoding (which completes without waiting for real-time playback duration) and external library loading depend on browser features and network availability. When unavailable, the app automatically falls back to real-time recording. If real-time recording is also unsupported by the browser, video export cannot run.
  - **Workaround**: Recent Chromium-based desktop browsers (Chrome, Edge, etc.) support offline encoding. Even in environments without video export support, SRT, EXO, and Band Only PNG exports remain available.
- **AviUtl EXO has fixed boundaries for text length, timing, and font names**
  - **Text length**: Each lyric block is capped at 1024 UTF-16 code units (or 1023 at a surrogate-pair boundary to avoid splitting emoji), and excess characters are truncated.
  - **Frame rate and layer**: Output is fixed to 30fps on `layer=1`.
  - **Font name**: Because EXO headers expect CP932 encoding, font files loaded from disk and non-ASCII PC font names fall back to the OS preset font selected prior to choosing the custom font (defaulting to Yu Gothic) to prevent file corruption. Printable ASCII PC font names are written directly.
  - **Workaround**: Split long lyrics across multiple timestamps in the LRC file to avoid truncation. To preserve custom fonts in the final video, either reassign the font inside AviUtl after import or use alpha WebM export, which renders custom fonts directly.

## Detailed Reference

<details>
<summary>Supported LRC Syntax and Boundary Behavior</summary>

- **Timestamp formats**: `[mm:ss]`, `[mm:ss.x]`, `[mm:ss.xx]`, and `[mm:ss.xxx]` (both `.` and `:` are accepted as fractional separators). Multiple timestamps on a single line expand into separate entries.
- **Metadata**:
  - `[ti:Title]`: Used as the base filename for exports. Invalid filename characters (`\ / : * ? " < > |`) are replaced with `_`. Defaults to `lyrics` when omitted or empty.
  - `[offset:±ms]`: Applied to all timestamps regardless of where it appears in the file. If multiple offset tags exist, the last one takes effect; timestamps that become negative are clamped to `0`.
- **Special lines**:
  - Multiple lines sharing the exact same timestamp (at millisecond precision) are joined with newlines into a single lyric block.
  - Empty timestamp lines mark instrumental breaks and terminate the preceding lyric line cleanly.
  - Inline word tags such as `<00:12.34>` are stripped automatically.
  - Lines without timestamps are ignored. When zero valid lyric lines exist, video, SRT, and EXO exports display a notice and do not run (Band Only PNG remains exportable).

</details>

<details>
<summary>Style & Layout Parameter Ranges and Defaults</summary>

| Parameter | Default | Options / Range (Step) | Notes & Boundary Behavior |
| :--- | :--- | :--- | :--- |
| Card Side (Edge Fade) | Left | Left / Right | Switches fade direction and text anchor edge |
| Text Alignment | Align Left | Align Left / Align Right | Shared layout calculation for both Canvas and AviUtl EXO |
| Frame Size | `1920 × 1080` | `1920×1080`, `1280×720`, `1080×1920`, `640×1080`, Custom Size | Custom width/height clamped to `240`–`3840` (`step: 2`); odd numbers are incremented by `+1` to stay even |
| Font | Yu Gothic | OS presets (Yu Gothic / Yu Mincho / Meiryo / BIZ UDPGothic / BIZ UDPMincho / MS PGothic / MS PMincho / MS UI Gothic), Font File (`.ttf`/`.otf`/`.woff2`/`.woff`), PC Fonts (supported browsers only) | Applied to preview and WebM export. EXO writes presets and ASCII PC font names directly; other custom fonts fall back to the previously selected preset |
| Band Darkness | `72%` | `0%`–`95%` (`1%`) | At `0%`, band rendering is skipped |
| Band Width | `44%` | `20%`–`100%` (`1%`) | At `100%`, fills the entire frame uniformly instead of drawing a gradient |
| Font Size | `40px` | `20px`–`88px` (`1px`) | Active line scales to `1.12×` bold; line height is `1.38×` font size |
| Line Spacing | `34px` | `12px`–`80px` (`2px`) | Vertical spacing added below each wrapped lyric block |
| Active Line Height | `42%` | `20%`–`75%` (`1%`) | Places the active line center at `height × ratio` from the top edge |
| Edge Margin | `56px` | `16px`–`180px` (`2px`) | Text wrap width enforces a minimum of `140px` |
| Scroll Smoothness | `420ms` | `120ms`–`900ms` (`20ms`) | Interpolated with `easeOutCubic` (internal floor `50ms`) |
| Hold Last Line | `4.0s` | `1.0s`–`12.0s` (`0.5s`) | Controls final line display duration and total end time |

</details>

## For Developers

For local setup, module architecture, adding new language dictionaries, and running automated tests, see the [Development Guide](./docs/DEVELOPMENT.en.md).

## LICENSE

[MIT](./LICENSE.MIT)

Third-Party → [NOTICE.md](./NOTICE.md)
