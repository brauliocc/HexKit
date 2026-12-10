# HexKit

A Chrome and Edge Manifest V3 extension for quality-of-life improvements on Colonist.io.

## Development

```bash
npm install
npm run check
```

The production extension is written to `dist/`. In Chrome or Edge, open the extensions page, enable **Developer mode**, and choose **Load unpacked** with the `dist/` directory.

The current foundation provides an integrated, theme-aware in-page panel and settings UI. Colonist-specific event discovery and dice statistics are introduced in later milestones.

## Permissions and privacy

HexKit only requests `storage` and access to the supported Colonist.io hostnames. It is designed to parse game information locally in the page and does not include telemetry or remote code.
