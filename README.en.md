# Lyric Card Maker

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=flat-square&logo=opensourceinitiative&logoColor=white)](./LICENSE.MIT)
[![GitHub Pages](https://img.shields.io/badge/Web%20App-GitHub%20Pages-434343?style=flat-square&logo=githubpages&logoColor=white)](https://dovahkiinyuzuko.github.io/lyric-card-maker/)

[日本語](./README.md) | English

A browser-based web app that loads timed lyrics (`.lrc`), lets you preview and customize a vertical scrolling lyric card along the edge of the screen, and exports it as video or editor assets. No installation is required—open the page in your browser to start.

- **Open Web App**: https://dovahkiinyuzuko.github.io/lyric-card-maker/

## What It Does

- Turns timed lyrics (`.lrc`) into a vertically scrolling lyric card that highlights the currently sung line.
- Lets you load a local background image and audio track in the browser to preview timing against your actual footage.
- Exports transparent WebM video, black-background WebM video, subtitle files (`.srt` / `.exo`), and a standalone faded band PNG for video editors.

## How to Use

1. **Enter Lyrics**
   - Paste `[00:08.50]Lyrics` text into the "Lyrics Input" box, or drag and drop an `.lrc` / `.txt` file.
   - Click "Load Sample" if you want to try the animation right away.
   - Detailed LRC tag syntax is available anytime from the "Format Help" button inside the app.

2. **Preview**
   - Press "Play" (or `Space`) to check the scroll motion. Use the seek bar or click any row in "Lyric Flow" to jump directly to that line.
   - Switch between "Stage", "Transparency", and "Background Image" in the toolbar, or click "Sync Audio" to play alongside your local audio track.

3. **Adjust Style & Layout**
   - Under "Style & Layout", choose the card side (Left / Right), text alignment, frame size (including 1920×1080, 1080×1920, or 640×1080 Lyric Band Only), and font.
   - Under "Fine Tuning", use the sliders to adjust band darkness and width, font size, line spacing, active line height, edge margin, scroll smoothness, and hold duration for the last line in real time.

4. **Save & Export**

| Export Format | Best For |
| :--- | :--- |
| **Save with Alpha (`.webm`)** | Overlaying the scrolling lyric card directly onto footage in a video editor |
| **Save with Black BG (`.webm`)** | Screen/add blending or standalone lyric videos |
| **YMM4 (`.srt`)** | Importing timed subtitles into editors such as YMM4 to adjust fonts or timing later |
| **AviUtl (`.exo`)** | Importing directly into an AviUtl timeline as editable text objects |
| **Band Only (`.png`)** | Exporting only the faded dark edge band to combine with your editor's native text |

To make video export lighter and faster, switch Frame Size to "640 × 1080 (Lyric Band Only)".

## For Developers

For local setup, architecture details, and test commands, see [docs/DEVELOPMENT.en.md](./docs/DEVELOPMENT.en.md).

## LICENSE

[MIT](./LICENSE.MIT)

Third-Party → [NOTICE.md](./NOTICE.md)
