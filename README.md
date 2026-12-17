# HexKit

A Chrome and Edge Manifest V3 extension for quality-of-life improvements on Colonist.io.

## Features

### Main Floating Panel (HexKitOverlay)
- **Draggable & Movable**: Drag the panel header to position it anywhere on screen
- **Persistent Position**: Panel position (panelX, panelY) saved to `chrome.storage.sync`
- **Minimize/Expand**: Corner button (—/□) in panel header to collapse/expand content
- **Reset Position**: Button in settings to restore default top-right position
- **Minimized State**: Persists across sessions via `panelMinimized` setting
- **Theme-Aware**: Matches Colonist's light/dark theme via CSS variables
- **Shadow DOM**: Style isolation prevents conflicts with Colonist UI

### Integrated Chat Panel (IntegratedChatPanel)
- **Replaces Colonist Chat UI**: Mounts inside Colonist's chat container, hides virtual scroller and input
- **Chat/Dice Tab Switching**: Toggle between chat messages and dice statistics
- **Chat Message Sync**: MutationObserver watches `[data-index]` items in virtual scroller/container
- **Periodic Re-sync**: 2-second interval catches lazy-loaded virtualized messages
- **Dice Statistics**: Table, Bars, Numbers, and Bell Curve (horizontal) views
- **Horizontal Bell Curve**: X-axis = dice sums (2-12), Y-axis = observed/expected counts with color-coded deviation
- **Player Luck**: End-game per-player roll summaries with z-score classification

### Dice Tracking
- **Event Parsing**: Text regex + `img[alt^="dice_"]` for image-based rolls
- **2d6 Distribution**: `[1,2,3,4,5,6,5,4,3,2,1]/36`, mean 7, variance 35/6
- **Z-Score Classification**: ±1 threshold, minimum 3 rolls for player status
- **Views**: Table, Horizontal Bars, Numbers, Horizontal Bell Curve
- **Deviation Indicators**: Green (above), Yellow (average), Red (below)

### Fullscreen Control
- **Native Fullscreen API**: Browser-level fullscreen on user gesture
- **Override Colonist Button**: Optional setting to intercept Colonist's fullscreen button (capture phase)
- **Fail-Safe**: Only activates when `overrideFullscreenButton` setting is enabled
- **Preserves Member Popup**: Default behavior shows Colonist's "no ads become member" popup

### Auto-Reject Trades (Disabled by Default)
- **Conservative Policy**: Only rejects when requested resources are unavailable (fail-closed)
- **No Auto-Accept**: Never clicks accept, only rejects when criteria met
- **Expanded Selectors**: Matches `tradeContainer`, `tradeOffer`, `trade-offer`, `gameTradeOffers`, `tradeDialog`
- **High Confidence Required**: Needs parsed trade, inventory, and reject button

## Development

```bash
npm install
npm run check
```

The production extension is written to `dist/`. In Chrome or Edge, open the extensions page, enable **Developer mode**, and choose **Load unpacked** with the `dist/` directory.

## Project Structure

```
src/
├── content/
│   ├── index.ts                 # Main entry point, coordinates all features
│   ├── dom-discovery.ts         # Finds dice history, chat container, game end signals
│   └── ui/
│       └── overlay.ts           # HexKitOverlay & IntegratedChatPanel (main UI)
├── features/
│   ├── dice/
│   │   ├── tracker.ts           # DiceTracker with MutationObserver
│   │   ├── parser.ts            # Parses roll text and dice images
│   │   ├── types.ts             # DiceStats, DiceStatus, PlayerLuck types
│   │   └── policy.ts            # Z-score classification logic
│   ├── trades/
│   │   ├── observer.ts          # TradeObserver watches for trade elements
│   │   ├── parser.ts            # Parses trade DOM (requested/offered/inventory)
│   │   ├── types.ts             # TradeOffer, ResourceMap types
│   │   └── policy.ts            # Auto-reject evaluation logic
│   └── fullscreen/
│       └── controller.ts        # FullscreenController using native API
├── shared/
│   └── settings.ts              # Settings schema, storage, sanitization
├── options/
│   ├── main.ts                  # Options page UI
│   └── styles.css               # Options page styles
├── icons/                       # Extension icons (16, 32, 48, 128)
└── background/
    └── index.ts                 # Service worker (minimal)
```

## Settings Schema

```typescript
type Settings = {
  // Core features
  panelEnabled: boolean;           // Show main floating panel
  diceTrackingEnabled: boolean;    // Track dice rolls
  endGameLuckEnabled: boolean;     // Show end-game player luck
  fullscreenEnabled: boolean;      // Enable fullscreen control
  overrideFullscreenButton: boolean; // Intercept Colonist's fullscreen button
  autoRejectTrades: boolean;       // Auto-reject unavailable trades
  compactMode: boolean;            // Smaller panel footprint
  
  // Dice display options
  showObservedCounts: boolean;
  showExpectedCounts: boolean;
  showDeviation: boolean;
  showPlayerLuck: boolean;
  
  // Integrated chat panel
  integratedChatPanel: boolean;    // Embed in Colonist chat UI
  
  // Panel position persistence
  panelX: number;                  // -1 = auto (default)
  panelY: number;                  // -1 = auto (default)
  panelMinimized: boolean;         // Minimized state
};
```

## Key Implementation Details

### Colonist DOM Selectors
```typescript
// Chat container discovery
container: ['[class*="chatContainer"]', '[class*="ChatContainer"]', '[class*="chat-container"]', '[data-testid*="chat"]']
virtualContainer: ['[class*="virtualContainer"]', '[class*="VirtualContainer"]']
virtualScroller: ['[class*="virtualScroller"]', '[class*="VirtualScroller"]', '[class*="virtual-scroller"]', '[data-testid*="scroller"]']
chatBottomContainer: ['[class*="chatBottomContainer"]', '[class*="ChatBottomContainer"]', '[class*="chat-bottom"]', '[data-testid*="chat-form"]']

// Trade elements
tradeContainer, tradeOffer, trade-offer, gameTradeOffers, tradeDialog, data-trade-id, data-offer-id

// Fullscreen button (img inside clickable wrapper)
fullScreenButton, FullScreenButton, fullscreen-button, data-testid*="fullscreen"
```

### Dice Parsing
- **Text**: `Rolled a 7 (4 + 3)` or `Player rolled 8`
- **Images**: `img[alt^="dice_"]` with alt like `dice_1`, `dice_6`
- **Deduplication**: By timestamp + player + total + dice combination

### Bell Curve (Horizontal) - Dataviz Compliant
- Bars ≤ 24px thick, 4px rounded data-ends anchored to baseline
- 2px surface gap between adjacent bars
- Expected = thin line marker at theoretical position
- Observed = colored fill (green/red/accent for above/below/average)
- Legend always present, direct labels for single series

### Shadow DOM Theme Variables
```css
:host([data-theme="light"]) .root.integrated {
  --colonist-bg: #fbfcff;
  --colonist-surface: #f2f5fa;
  --colonist-surface-strong: #e8edf5;
  --colonist-text: #1c2430;
  --colonist-muted: #657083;
  --colonist-border: rgba(31, 46, 68, .14);
  --colonist-accent: #5c68d9;
  --colonist-accent-soft: rgba(92, 104, 217, .14);
  --colonist-beige: #f5f0e8;
  --colonist-beige-dark: #e8e0d0;
  --colonist-red: #cf4449;
  --colonist-green: #4a9b4a;
}
:host([data-theme="dark"]) .root.integrated {
  --colonist-bg: #18202b;
  --colonist-surface: #202a38;
  --colonist-surface-strong: #293548;
  --colonist-text: #f1f5fb;
  --colonist-muted: #a7b2c2;
  --colonist-border: rgba(224, 234, 249, .14);
  --colonist-accent: #a5afff;
  --colonist-accent-soft: rgba(165, 175, 255, .16);
  --colonist-beige: #2a241e;
  --colonist-beige-dark: #352d24;
  --colonist-red: #e87474;
  --colonist-green: #6bc56b;
}
```

## Recent Fixes (Latest Commits)

### 1. Draggable Panel with Minimize/Expand (Commit: 3ed0d92)
- Added `panelX`, `panelY`, `panelMinimized` to Settings
- Panel header drag handler with viewport constraints
- Minimize button (—/□) in top-right corner
- Reset position button in settings
- Position/minimized state persists in chrome.storage.sync

### 2. Dice View Scrolling Fix (Commit: 3ed0d92)
- Fixed `.hk-dice-view-inner` with `flex: 1; overflow: auto; min-height: 0;`
- Parent `.hk-dice-view` uses `overflow: hidden; flex-direction: column;`
- Removed conflicting `max-height` from parent, added to inner scrollable area
- All view modes (table, bars, numbers, bell) now scrollable

### 3. Chat Message Loading (Commit: 3ed0d92, 2d0895b)
- `findChatContainer()` searches virtualScroller within virtualContainer first
- `syncChatMessages()` checks both virtualScroller and virtualContainer
- Periodic sync (2s interval) catches lazy-loaded messages
- Delayed re-sync via `scheduleSync()` after mount
- Removes loading placeholder when messages found

### 4. Auto-Reject Trade Selectors (Commit: 0c152cb)
- Expanded `TRADE_SELECTORS` in parser.ts
- Added: `tradeOffer`, `trade-offer`, `gameTradeOffers`, `tradeDialog`
- Matches more Colonist trade UI variants

### 5. Fullscreen Override Fix (Commit: 9a29092)
- Uses capture-phase event listener on clickable wrapper of `<img>`
- Only activates when `overrideFullscreenButton` setting is true
- Preserves button visibility, only changes behavior
- MutationObserver watches for button to appear

### 6. Bell Curve Redesign (Commit: 9a29092)
- Horizontal layout (X=dice sum, Y=count) per dataviz spec
- Thin marks, 4px rounded data-ends, 2px surface gaps
- Expected marker as thin line, observed as colored fill
- Status colors: green (above), red (below), accent (average)

## Manual Validation Checklist

1. **Build**: `npm run check` (type-check + lint + test + build)
2. **Load**: Unpacked extension in Chrome/Edge from `dist/`
3. **Main Panel**:
   - Click HK icon → panel opens
   - Drag header → panel moves, position persists on refresh
   - Click minimize (—) → content hides, button becomes □
   - Click expand (□) → content shows, button becomes —
   - Settings → "Reset panel position" → returns to top-right
4. **Integrated Chat Panel**:
   - Settings → enable "Integrated chat panel"
   - Panel mounts inside Colonist chat, replaces virtual scroller
   - Chat tab shows messages, scrollable
   - Dice tab shows statistics, all views scrollable
   - Switch tabs → content updates
   - Minimize Colonist chat → HexKit hides, restore → shows
5. **Dice Tracking**:
   - Roll dice in game → appears in stats
   - Cycle views (table → bars → numbers → bell curve)
   - Bell curve: horizontal, colored bars, expected markers
6. **Fullscreen**:
   - Default: Colonist button shows "no ads become member" popup
   - Enable "Override fullscreen button" → Colonist button triggers native fullscreen
   - Disable → reverts to Colonist behavior
7. **Auto-Reject Trades** (keep disabled until verified):
   - Enable "Auto-reject trades"
   - Receive trade where you lack requested resources
   - Trade auto-rejected, status shows message
   - Available trades untouched

## Permissions and Privacy

HexKit only requests `storage` and access to supported Colonist.io hostnames (`colonist.io`, `www.colonist.io`). It parses game information locally in the page and does not include telemetry, remote code, or external network requests.

## Troubleshooting

### Chat not loading messages
- Check console for `[HexKit] Found chat container` and virtual scroller/container logs
- Virtual scroller may use different class names - update `COLONIST_CHAT_SELECTORS`
- Periodic sync (2s) should catch lazy-loaded messages

### Dice view not scrollable
- Verify `.hk-dice-view-inner` has `overflow: auto; min-height: 0; flex: 1;`
- Parent `.hk-dice-view` must have `overflow: hidden;`

### Fullscreen button disappears
- Check `maybeOverrideColonistFullscreen()` - only hides when setting enabled
- Button found via `img` parent wrapper - selector may need update

### Auto-reject not working
- Verify `autoRejectTrades` setting is true
- Check console for `[HexKit]` trade observer logs
- Trade selectors in parser.ts may need update for Colonist version

### Panel position not saving
- Check `chrome.storage.sync` for `panelX`, `panelY`, `panelMinimized`
- Settings subscription in content/index.ts handles updates

## Extending for New Agents

When continuing work:
1. Run `npm test` and `npm run build` to verify current state
2. Check `src/content/ui/overlay.ts` for IntegratedChatPanel and HexKitOverlay
3. Check `src/features/trades/parser.ts` for trade selectors
4. Check `src/shared/settings.ts` for settings schema
5. Colonist DOM changes frequently - always verify selectors against live game
6. Use `console.debug("[HexKit] ...")` for debugging - visible in DevTools

## Scripts

```json
{
  "dev": "vite build --watch",
  "build": "vite build && vite build --config vite.options.config.ts",
  "check": "npm run lint && npm run typecheck && npm test && npm run build",
  "lint": "eslint src tests --ext .ts",
  "typecheck": "tsc --noEmit",
  "test": "vitest run"
}
```