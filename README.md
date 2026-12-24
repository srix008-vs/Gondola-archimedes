# Gondola Archimedes

**Gondola Archimedes** is an atmospheric, steampunk-alpine mechanical puzzle game built with HTML5 Canvas, CSS3, and vanilla JavaScript.

## Overview

Guide mountain water from high-altitude reservoirs to the valley basin by operating **Archimedes screw pumps**, **gondola cableways**, and **mechanical gates** while managing **wind gusts** and **cable tension**.

## Features

- **Responsive Fullscreen Canvas**: Adapts seamlessly to desktop, tablet, and mobile viewports.
- **Tactile Mechanical Controls**: Start/stop machines, reverse rotation direction, and cycle between active mechanisms.
- **Dynamic Alpine Physics**: Real-time wind direction/strength indicators and cable tension monitoring with safe-zone feedback.
- **Steampunk Alpine Aesthetic**: Brass-trimmed HUD, frosted glass overlays, and atmospheric mountain visuals.

## Controls

| Action | Keyboard | Touch / Mouse |
| :--- | :--- | :--- |
| Cycle Machines | `Tab` | `◀` / `▶` buttons |
| Rotate Counter-Clockwise | `A` / `Left Arrow` | `↺ LEFT` button |
| Start / Stop Machine | `Space` | `▶ START` / `⏹ STOP` |
| Pause Game | `P` / `Esc` | `⏸` HUD button |

## Running Locally

Open `index.html` directly in any modern web browser, or serve the directory with a local static server:

```bash
python3 -m http.server 8080
```

Then visit `http://localhost:8080`.

## Accessibility & Polish

- Full keyboard navigation with `focus-visible` outlines
- Screen-reader `aria-live` updates for water delivery progress
- `prefers-reduced-motion` support for motion-sensitive players
- Mobile-optimized touch targets and `touch-action: manipulation`
