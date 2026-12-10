# HexKit

A Chrome and Edge Manifest V3 extension for quality-of-life improvements on Colonist.io.

## Development

```bash
npm install
npm run check
```

The production extension is written to `dist/`. In Chrome or Edge, open the extensions page, enable **Developer mode**, and choose **Load unpacked** with the `dist/` directory.

The current build provides:

- An integrated, theme-aware Shadow DOM panel and in-page settings.
- A 2d6 dice table that shows observed counts, expected counts, and above/average/below status.
- End-game/player-luck calculations based on attributed rolls, with a manual finalize fallback.
- A native browser fullscreen control that follows user-gesture restrictions.
- A disabled-by-default, fail-closed trade-rejection policy and observer.

The dice, game-end, fullscreen, and trade integrations use defensive DOM discovery. Colonist-specific selectors and event text still need validation against representative DOM snippets from a live private/friends game before the extension should be considered production-ready. If discovery is ambiguous, the extension does not click game controls.

## Manual validation

1. Build with `npm run check`.
2. Load `dist/` as an unpacked extension in Chrome or Edge.
3. Open a private/friends Colonist game and expand the `HK` button.
4. Exercise the settings, theme changes, dice history, game finalization, and fullscreen button.
5. Keep auto-reject disabled until the trade dialog and resource markup have been verified. When testing it, use an incoming trade where at least one requested quantity is unavailable.

If a feature does not discover the correct UI, capture a sanitized DOM snippet for the relevant event/history/trade element. Do not include credentials, private chat, or session tokens.

## Permissions and privacy

HexKit only requests `storage` and access to the supported Colonist.io hostnames. It is designed to parse game information locally in the page and does not include telemetry or remote code.
