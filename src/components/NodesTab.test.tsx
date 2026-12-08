/**
 * @vitest-environment jsdom
 *
 * NodesTab Component Tests
 *
 * Tests helper functions and basic functionality. jsdom is required even
 * for the pure `computeNeighborLinkStyle` import below because importing
 * NodesTab.tsx pulls in `leaflet`, which touches `window` at module load.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computeNeighborLinkStyle, isTracerouteRunDisabled } from './NodesTab';
import {
  getEffectivePosition,
  resolveMarkerCenterTarget,
} from '../utils/nodeHelpers';
import {
  shouldOffsetForPrecision,
  offsetWithinPrecisionCell,
} from '../utils/precisionOffset';
import type { DeviceInfo } from '../types/device';

describe('NodesTab', () => {
  // NodesTab's full map surface depends on Leaflet plus a large context stack,
  // so this pins the control wiring at the source boundary (the same strategy
  // used for the node-row contracts below). DashboardMap has the corresponding
  // runtime DOM coverage for this shared 3D behavior.
  describe('Repeaters only runs inside the shared map filter (#5891 regression)', () => {
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');

    it('passes showRepeatersOnly to passesDeviceMapFilters instead of re-checking it afterwards', () => {
      // The shared filter returns early for an aged-out aircraft BEFORE its
      // repeaters check; re-applying the check after it would hide them again
      // with "Repeaters only" + "Show aged-out" and drop the "N aged out" count.
      const filterAt = src.indexOf('const mapNodeFilter: MapNodeFilter = {');
      expect(filterAt).toBeGreaterThan(-1);
      const filterBody = src.slice(filterAt, src.indexOf('};', filterAt));
      expect(filterBody).toContain('showRepeatersOnly');
      expect(filterBody).toContain('currentNodeId');
      expect(src).not.toMatch(/showRepeatersOnly && node\.user\?\.id !== currentNodeId/);
    });
  });

  describe('2D-only map controls are gated while 3D is active (#4794)', () => {
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');

    const expectDisabledIn3D = (checkedExpression: string): void => {
      const checkedAt = src.indexOf(`checked={${checkedExpression}}`);
      expect(checkedAt, `${checkedExpression} control is missing`).toBeGreaterThan(-1);
      const inputTail = src.slice(checkedAt, src.indexOf('/>', checkedAt));
      expect(inputTail, `${checkedExpression} must be disabled in 3D`).toContain('disabled={effective3D');
    };

    it('gates every control whose layer is absent from the 3D surface', () => {
      expectDisabledIn3D('measureActive');
      expectDisabledIn3D('showWaypoints');
      expectDisabledIn3D('showLocalMarkers');
      expectDisabledIn3D('showAtakContacts');
      expectDisabledIn3D('showAccuracyRegions');
      expectDisabledIn3D('showPolarGrid');
      expectDisabledIn3D('showLegend');
      expectDisabledIn3D('layer.visible');
    });

    it('uses the 3D-unavailable tooltip and suppresses the 2D legend content', () => {
      expect(src).toContain("const unavailableIn3DTitle = effective3D ? 'Not available in 3D' : undefined;");
      expect(src).toContain('{!effective3D && showLegend && (');
    });
  });

  // #5283 maintainer review: mqtt_bridge/mqtt_broker sources have no RF path
  // — every node on them arrived over MQTT — so the RF/UDP/MQTT toggles (and
  // the saved showMqttNodes preference in particular) can only blank the map
  // there. NodesTab's full map surface depends on Leaflet plus a large
  // context stack (see the 3D describe block above for why), so this pins
  // the source-boundary wiring the same way: the filter is skipped outright
  // (not gated on the toggle values) and the three controls are hidden.
  // Runtime DOM coverage for the equivalent DashboardMap panel lives in
  // DashboardMap.test.tsx's "MQTT-only source bypasses transport filters".
  describe('RF/UDP/MQTT transport toggles are skipped and hidden on MQTT-only sources (#5283)', () => {
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');

    it('derives isMqttOnlySource from the source type and uses it to bypass the toggle values', () => {
      expect(src).toContain("const isMqttOnlySource = isMqttOnlySourceType(currentSourceType);");
      expect(src).toContain('const showMqttNodes = isMqttOnlySource ? true : rawShowMqttNodes;');
      expect(src).toContain('const showUdpNodes = isMqttOnlySource ? true : rawShowUdpNodes;');
      expect(src).toContain('const showRfNodes = isMqttOnlySource ? true : rawShowRfNodes;');
    });

    it('hides the Show RF / Show UDP / Show MQTT controls behind isMqttOnlySource', () => {
      const gateAt = src.indexOf('{!isMqttOnlySource && (');
      expect(gateAt, 'the !isMqttOnlySource gate is missing').toBeGreaterThan(-1);
      const closeAt = src.indexOf('\n                  )}', gateAt);
      const gated = src.slice(gateAt, closeAt);
      expect(gated).toContain("checked={showRfNodes}");
      expect(gated).toContain("checked={showUdpNodes}");
      expect(gated).toContain("checked={showMqttNodes}");
    });
  });

  // #4047 Phase 7 WP11 — pins NodesTab's neighbor-link adapter: the 4-tier
  // SNR→weight/opacity table (deliberately NOT the shared layer's continuous
  // snrToNeighborOpacity curve, see utils/neighborLinks.ts) and the
  // unidirectional-only arrow gate consumed by the shared NeighborLinksLayer.
  describe('computeNeighborLinkStyle', () => {
    const color = '#f5a623';

    it('applies the strong tier (weight 4, opacity 0.85) for snr > 10', () => {
      const { pathOptions } = computeNeighborLinkStyle(15, true, color);
      expect(pathOptions.weight).toBe(4);
      expect(pathOptions.opacity).toBe(0.85);
      expect(pathOptions.color).toBe(color);
    });

    it('applies the mid tier (weight 3, opacity 0.6) for 0 <= snr <= 10', () => {
      expect(computeNeighborLinkStyle(10, true, color).pathOptions).toMatchObject({ weight: 3, opacity: 0.6 });
      expect(computeNeighborLinkStyle(0, true, color).pathOptions).toMatchObject({ weight: 3, opacity: 0.6 });
    });

    it('applies the weak tier (weight 2, opacity 0.4) for snr < 0', () => {
      expect(computeNeighborLinkStyle(-5, true, color).pathOptions).toMatchObject({ weight: 2, opacity: 0.4 });
    });

    it('applies the unknown tier (weight 2, opacity 0.3) for null snr', () => {
      expect(computeNeighborLinkStyle(null, true, color).pathOptions).toMatchObject({ weight: 2, opacity: 0.3 });
    });

    it('omits dashArray and arrows for bidirectional links', () => {
      const { pathOptions, arrows } = computeNeighborLinkStyle(5, true, color);
      expect(pathOptions.dashArray).toBeUndefined();
      expect(arrows).toBeUndefined();
    });

    it('dashes the line and emits an arrow descriptor for unidirectional links', () => {
      const { pathOptions, arrows } = computeNeighborLinkStyle(5, false, color);
      expect(pathOptions.dashArray).toBe('5, 5');
      expect(arrows).toEqual({ color });
    });
  });


  // Epic #4294 Phase 2 — the map node popup's "Run Traceroute" button
  // (rendered via TracerouteBody inside a Leaflet Popup/Marker/MapContainer
  // tree that isn't practical to fully render in jsdom) must be disabled
  // whenever the source's TX is disabled, in addition to the pre-existing
  // not-connected/already-running gates. NodesTab wires this boolean via
  // isTracerouteRunDisabled(...) and sets the button's title from
  // tx_disabled.control_tooltip whenever txDisabled is true — see the
  // <TracerouteBody runDisabled=.../runDisabledReason=.../> call site.
  describe('isTracerouteRunDisabled (map popup traceroute run-button gating)', () => {
    it('is disabled when txDisabled is true, even while connected and idle', () => {
      expect(isTracerouteRunDisabled('connected', null, '!aaaaaaaa', true)).toBe(true);
    });

    it('is enabled when connected, idle, and txDisabled is false', () => {
      expect(isTracerouteRunDisabled('connected', null, '!aaaaaaaa', false)).toBe(false);
    });

    it('stays disabled for the pre-existing not-connected gate regardless of txDisabled', () => {
      expect(isTracerouteRunDisabled('disconnected', null, '!aaaaaaaa', false)).toBe(true);
    });

    it('stays disabled for the pre-existing already-running gate regardless of txDisabled', () => {
      expect(isTracerouteRunDisabled('connected', '!aaaaaaaa', '!aaaaaaaa', false)).toBe(true);
    });
  });

  // Regression for the "clicking a node pans to a random location, not the
  // node" bug: markers for low-precision/obscured nodes are rendered at an
  // in-cell OFFSET position (#4016), but the click handler used to pan to the
  // raw reported cell-center — up to half an accuracy cell (km-scale) away.
  // resolveMarkerCenterTarget must hand back the same offset position the
  // marker uses so the map pans exactly to the marker the user clicked.
  describe('resolveMarkerCenterTarget (click pans to the marker, not the raw center)', () => {
    const NODE_NUM = 0x1234abcd;
    const RAW_LAT = 40.0;
    const RAW_LNG = -74.0;
    const OBSCURED_BITS = 13; // town-level: a multi-km accuracy cell

    // Build the offset marker position exactly as NodesTab's nodePositions memo does.
    const buildMarkerPos = (): [number, number] => {
      const node = {
        nodeNum: NODE_NUM,
        user: { id: '!1234abcd' },
        position: { latitude: RAW_LAT, longitude: RAW_LNG },
        positionPrecisionBits: OBSCURED_BITS,
      } as unknown as DeviceInfo;
      const eff = getEffectivePosition(node);
      expect(shouldOffsetForPrecision(OBSCURED_BITS, node.positionIsOverride)).toBe(true);
      return offsetWithinPrecisionCell(
        eff.latitude as number,
        eff.longitude as number,
        OBSCURED_BITS,
        String(node.user?.id ?? node.nodeNum),
      );
    };

    it('returns the offset marker position, which differs materially from the raw center', () => {
      const markerPos = buildMarkerPos();
      const nodePositions = new Map<number, [number, number]>([[NODE_NUM, markerPos]]);

      const target = resolveMarkerCenterTarget(NODE_NUM, nodePositions);
      expect(target).toEqual(markerPos);

      // The whole point of the fix: this is NOT the raw reported center.
      expect(target).not.toEqual([RAW_LAT, RAW_LNG]);
      const dLat = Math.abs((target as [number, number])[0] - RAW_LAT);
      const dLng = Math.abs((target as [number, number])[1] - RAW_LNG);
      expect(dLat + dLng).toBeGreaterThan(0.001); // ~>100m of divergence at 13 bits
    });

    it('returns null when the node has no rendered marker (caller falls back to raw center)', () => {
      const nodePositions = new Map<number, [number, number]>();
      expect(resolveMarkerCenterTarget(NODE_NUM, nodePositions)).toBeNull();
    });
  });

  // Issue #4342 — "GeoJSON overlay tooltip blocks waypoint creation".
  //
  // Leaflet's bindPopup handler calls DomEvent.stop() on the layer's click
  // (leaflet/src/layer/Popup.js `_openPopup`), which sets
  // originalEvent._stopped, and Map._fireDOMEvent bails out of its target loop
  // as soon as that flag is set — BEFORE it reaches the map itself. So any
  // click landing on popup-bound overlay geometry (a GeoJSON feature, a node
  // or waypoint marker, a traceroute line, a neighbor link, an accuracy
  // region) opened that layer's popup and never reached the map 'click'
  // handler in WaypointMapEventBridge, so no waypoint was created.
  //
  // The fix makes interactive geometry click-through for the duration of
  // placement, which is a hit-testing property jsdom cannot exercise — so this
  // pins the CSS contract instead: as long as `.waypoint-placing` is on the
  // container (WaypointMapEventBridge's first effect), interactive overlay
  // geometry must not be a pointer target. Deleting that rule silently
  // reintroduces the bug.
  describe('waypoint placement mode suppresses overlay hit-testing (#4342)', () => {
    const css = readFileSync(resolve('src/components/WaypointEditorModal.css'), 'utf8');

    // Strip comments so the prose above the rule can't satisfy the assertions.
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');

    it('makes .leaflet-interactive click-through while .waypoint-placing is set', () => {
      const rule = rules.match(
        /\.leaflet-container\.waypoint-placing\s+\.leaflet-interactive\s*\{[^}]*\}/g,
      )?.find(r => /pointer-events\s*:\s*none/.test(r));

      expect(rule, 'pointer-events:none rule for .waypoint-placing .leaflet-interactive is missing').toBeDefined();
      // Leaflet's own `.leaflet-pane > svg path.leaflet-interactive` /
      // `.leaflet-marker-icon.leaflet-interactive { pointer-events: auto }`
      // rules are more specific, so the override has to be !important.
      expect(rule).toMatch(/pointer-events\s*:\s*none\s*!important/);
    });

    it('keeps the crosshair cursor rule that signals placement mode', () => {
      expect(rules).toMatch(/\.leaflet-container\.waypoint-placing[^{]*\{[^}]*cursor\s*:\s*crosshair/);
    });
  });

  // #4379 — NodesTab renders under leaflet + a stack of contexts, so the node
  // row can't be mounted here. These assertions read the source instead, which
  // is enough to pin the two structural promises the issue extracted: the
  // interactive controls are separated from the inert status icons, and the
  // route to Node Details exists on EVERY row rather than only unmessageable
  // ones.
  describe('node row separates status indicators from actions (#4379)', () => {
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');

    const strip = src.slice(
      src.indexOf('<div className="node-actions">'),
      src.indexOf('<div className="node-short">'),
    );
    const actionsAt = strip.indexOf('nodeRowStyles.actions');
    const indicatorGroup = strip.slice(strip.indexOf('nodeRowStyles.indicators'), actionsAt);
    const actionGroup = strip.slice(actionsAt);

    it('puts the unmessageable badge among the inert indicators, with no props', () => {
      // Self-closing with no props is the assertion that matters: an
      // `onOpenDetails` prop reappearing means the badge became a control
      // again, which is exactly what #4379 asked to undo.
      expect(indicatorGroup).toContain('<NodeUnmessageableBadge />');
      expect(actionGroup).not.toContain('NodeUnmessageableBadge');
    });

    it('puts the details button in the action group, away from the icon strip', () => {
      expect(actionGroup).toContain('<NodeDetailsButton');
      expect(indicatorGroup).not.toContain('NodeDetailsButton');
    });

    // #4720 — an incomplete node used to be indistinguishable from a synced one
    // unless you held nodes:write, which revealed the Copy NodeInfo action. The
    // badge states the fact for everyone; the remedy stays permission-gated.
    describe('incomplete-node badge (#4720)', () => {
      it('puts the incomplete badge among the inert indicators, with no props', () => {
        expect(indicatorGroup).toContain('<NodeIncompleteBadge />');
        expect(actionGroup).not.toContain('NodeIncompleteBadge');
      });

      it('shows the badge to read-only users — it is NOT permission-gated', () => {
        // This is the whole point of the issue. The Copy NodeInfo action below
        // shares the same `!isNodeComplete(node)` condition but adds
        // `hasPermission('nodes', 'write')`; if that guard ever creeps onto the
        // badge, read-only users go back to seeing nothing at all.
        const badgeAt = indicatorGroup.indexOf('<NodeIncompleteBadge />');
        const guard = indicatorGroup.slice(
          indicatorGroup.lastIndexOf('{', badgeAt),
          badgeAt,
        );
        expect(guard).toContain('!isNodeComplete(node)');
        expect(guard).not.toMatch(/hasPermission/);
      });

      it('leaves the Copy NodeInfo remedy permission-gated', () => {
        // The badge is a fact (ungated); copying NodeInfo mutates data and must
        // stay behind nodes:write.
        const copyAt = actionGroup.indexOf("t('nodes.copy_nodeinfo')");
        const guard = actionGroup.slice(0, copyAt);
        expect(guard).toMatch(/hasPermission\('nodes', 'write'\)/);
      });

      it('drives the badge off the shared predicate, not a local re-derivation', () => {
        // isNodeComplete already encodes two subtleties (a firmware-default
        // "Node !xxxxxxxx" longName is incomplete; a default 4-hex shortName is
        // NOT). A second, hand-rolled check here would drift from the filter and
        // from Auto-Ack's node.completeness.
        expect(src).toMatch(/import \{[^}]*isNodeComplete[^}]*\} from '\.\.\/utils\/nodeHelpers'/);
      });
    });

    it('offers Node Details on every node, not just unmessageable ones', () => {
      const detailsAt = actionGroup.indexOf('<NodeDetailsButton');
      const guard = actionGroup.slice(actionGroup.lastIndexOf('{', detailsAt), detailsAt);

      // #4333's affordance only existed on unmessageable rows. The issue asks
      // for it "consistently in the node list", so messageability must not
      // appear in this guard at all.
      expect(guard).not.toMatch(/isUnmessagable/);
      // It stays permission-gated because Node Details still lives inside the
      // Messages tab — an ungated button would strand users on a tab they
      // cannot see.
      expect(guard).toMatch(/hasPermission\('messages', 'read'\)/);
    });

    it('no longer ships a separate Send-DM button beside the details button', () => {
      // The DM button sat immediately next to NodeDetailsButton and navigated to
      // the same place. #4379 folded them into one control.
      expect(actionGroup).not.toContain("t('nodes.send_dm')");
      expect(src).not.toContain('handleDMClick');
    });

    it('keeps #4325 compose-focus alive through the merged handler', () => {
      // openDmForCompose sets pendingComposeFocus, which MessagesTab consumes to
      // focus the compose box. The removed DM button was its ONLY caller, so if
      // this branch goes away the entire chain — MessagingContext's
      // pendingComposeFocus/clearComposeFocus and MessagesTab's focus effect —
      // becomes unreachable dead code.
      const handler = src.slice(
        src.indexOf('const handleNodeDetailsClick'),
        src.indexOf('const handleCollapseNodeList'),
      );
      expect(handler).toContain('openDmForCompose(nodeId)');
      // Unmessageable nodes have no composer to focus, so they must NOT take
      // the compose path.
      expect(handler).toMatch(/if \(node\.isUnmessagable\)\s*\{\s*setSelectedDMNode\(nodeId\)/);
    });

    it('routes row double-click to details as a second path, like MeshCore', () => {
      // Single-click is already taken (select + center the map), so the row's
      // double-click is the free slot — MeshCoreNodesView does the same.
      expect(src).toMatch(/onDoubleClick=\{hasPermission\('messages', 'read'\) \? handleNodeDetailsClick\(node\)/);
    });

    it('draws a divider between the two groups, but only when both are present', () => {
      const css = readFileSync(resolve('src/components/NodeRowActions.module.css'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');

      // `:not(:empty)` is load-bearing: a node with zero status indicators
      // would otherwise render a stray leading rule.
      expect(css).toMatch(/\.indicators:not\(:empty\)\s*\+\s*\.actions\s*\{[^}]*border-left/);
    });
  });

  describe('Helper Functions', () => {
    describe('isToday', () => {
      it('should return true for today\'s date', () => {
        const today = new Date();
        const isToday = (date: Date): boolean => {
          const now = new Date();
          return date.getDate() === now.getDate() &&
            date.getMonth() === now.getMonth() &&
            date.getFullYear() === now.getFullYear();
        };

        expect(isToday(today)).toBe(true);
      });

      it('should return false for yesterday', () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);

        const isToday = (date: Date): boolean => {
          const now = new Date();
          return date.getDate() === now.getDate() &&
            date.getMonth() === now.getMonth() &&
            date.getFullYear() === now.getFullYear();
        };

        expect(isToday(yesterday)).toBe(false);
      });

      it('should return false for tomorrow', () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);

        const isToday = (date: Date): boolean => {
          const now = new Date();
          return date.getDate() === now.getDate() &&
            date.getMonth() === now.getMonth() &&
            date.getFullYear() === now.getFullYear();
        };

        expect(isToday(tomorrow)).toBe(false);
      });

      it('should handle dates from different months', () => {
        const lastMonth = new Date();
        lastMonth.setMonth(lastMonth.getMonth() - 1);

        const isToday = (date: Date): boolean => {
          const now = new Date();
          return date.getDate() === now.getDate() &&
            date.getMonth() === now.getMonth() &&
            date.getFullYear() === now.getFullYear();
        };

        expect(isToday(lastMonth)).toBe(false);
      });

      it('should handle dates from different years', () => {
        const lastYear = new Date();
        lastYear.setFullYear(lastYear.getFullYear() - 1);

        const isToday = (date: Date): boolean => {
          const now = new Date();
          return date.getDate() === now.getDate() &&
            date.getMonth() === now.getMonth() &&
            date.getFullYear() === now.getFullYear();
        };

        expect(isToday(lastYear)).toBe(false);
      });
    });
  });

  describe('Date Handling', () => {
    it('should correctly identify same day dates', () => {
      const date1 = new Date(2025, 0, 15, 10, 30);
      const date2 = new Date(2025, 0, 15, 15, 45);

      const areSameDay = (d1: Date, d2: Date): boolean => {
        return d1.getDate() === d2.getDate() &&
          d1.getMonth() === d2.getMonth() &&
          d1.getFullYear() === d2.getFullYear();
      };

      expect(areSameDay(date1, date2)).toBe(true);
    });

    it('should correctly identify different day dates', () => {
      const date1 = new Date(2025, 0, 15, 23, 59);
      const date2 = new Date(2025, 0, 16, 0, 1);

      const areSameDay = (d1: Date, d2: Date): boolean => {
        return d1.getDate() === d2.getDate() &&
          d1.getMonth() === d2.getMonth() &&
          d1.getFullYear() === d2.getFullYear();
      };

      expect(areSameDay(date1, date2)).toBe(false);
    });
  });
});

describe('map controls: attribution clearance + zoom-to-fit (#4495, #4496)', () => {
  const nodesCss = readFileSync(resolve('src/styles/nodes.css'), 'utf8');

  /** Body of a rule inside the LATER mobile override block, per this file's #3532 note. */
  function mobileOverrideRule(selector: string): string {
    // lastIndexOf, NOT indexOf: an earlier NOTE comment cross-references this
    // same phrase, and anchoring on it sliced in the BASE rule instead.
    const block = nodesCss.slice(nodesCss.lastIndexOf('Map Controls (mobile override)'));
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return block.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';
  }

  it('bounds the mobile controls panel so it cannot reach the attribution strip', () => {
    // Raising z-index cannot fix this: the attribution is inside Leaflet's
    // `.leaflet-bottom` (z-index 1000) while this panel stays at 997 to yield
    // to the Sources drawer (1099 since #5052). Geometry is the only lever.
    const rule = mobileOverrideRule('.map-controls');
    expect(rule).toMatch(/max-height:\s*calc\(/);
    // The z-index that forces the geometric approach must still be there.
    expect(rule).toMatch(/z-index:\s*997/);
  });

  it('lets a long feature list scroll inside the bounded panel', () => {
    // Base .map-controls is `overflow: hidden`, so without this the excess is
    // clipped rather than reachable.
    expect(nodesCss).toMatch(/\.map-controls \.map-controls-body \{[^}]*overflow-y:\s*auto/);
  });

  it('styles the zoom-to-fit button and gives it a disabled state', () => {
    expect(nodesCss).toMatch(/\.map-controls-fit-btn/);
    expect(nodesCss).toMatch(/\.map-controls-fit-btn:disabled \{[^}]*cursor:\s*not-allowed/);
  });

  it('wires the fit button to a counter, not a boolean', () => {
    // A boolean would fire once and never re-fit on a second tap.
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');
    expect(src).toMatch(/setFitAllRequest\(n => n \+ 1\)/);
    expect(src).toMatch(/<FitAllNodesController\s+request=\{fitAllRequest\}/);
  });

  it('uses a fit-bounds icon, not the locate-me crosshair (#4562)', () => {
    // `target` maps to Lucide Crosshair, which reads as "centre on my GPS
    // location" everywhere else in mapping UIs — the wrong promise for a
    // button that re-frames the whole mesh.
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');
    const button = src.match(/aria-label="Zoom to fit all nodes"[\s\S]{0,300}/)?.[0] ?? '';
    expect(button).toMatch(/<UiIcon name="fitBounds"/);
    expect(button).not.toMatch(/<UiIcon name="target"/);
  });

  it('fits to the OFFSET marker positions, matching the pins the user sees', () => {
    // Fitting to raw centres could leave a visible pin just outside the
    // viewport — the #4016/#4155 single-position rule.
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');
    const memo = src.match(/const fitAllPositions[\s\S]{0,400}/)?.[0] ?? '';
    expect(memo).toMatch(/nodePositions\.get\(node\.nodeNum\)/);
  });

  // #5344: NodesTab's full surface needs Leaflet plus a large context stack, so
  // pin the wiring at the source boundary. The rendered wording is covered by
  // MapAgeFilterControl.test.tsx / NodeQuickAgeFilter.test.tsx, and
  // DashboardMap.test.tsx renders the same control at runtime.
  describe('node-age window is visible in the header and the Map age filter (#5344)', () => {
    const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');
    const dashSrc = readFileSync(resolve('src/components/Dashboard/DashboardMap.tsx'), 'utf8');

    it('shows the Settings window (as the #5387 quick filter) beside the Nodes count', () => {
      expect(src).toMatch(/<h3>Nodes \([\s\S]{0,2000}\)<NodeQuickAgeFilter settingsHours=\{maxNodeAgeHours\} \/><\/h3>/);
    });

    it('caps the map by the list window, which the quick filter can override (#5387)', () => {
      expect(src).toMatch(/const listAgeHours = resolveNodeListAgeHours\(quickAgeHours, maxNodeAgeHours\);/);
      expect(src).toMatch(/effectiveMapMaxAgeHours\(mapMaxAgeHours, listAgeHours\)/);
    });

    it('renders the shared MapAgeFilterControl in BOTH Map Features panels', () => {
      expect(src).toMatch(/<MapAgeFilterControl\s+maxNodeAgeHours=\{listAgeHours\}\s+effectiveMaxAgeHours=\{effectiveMapMaxAge\}\s+onChange=\{setMapMaxAgeHours\}\s+capFromQuickFilter=\{quickAgeHours != null\}/);
      expect(dashSrc).toMatch(/<MapAgeFilterControl\s+maxNodeAgeHours=\{maxNodeAgeHours\}\s+effectiveMaxAgeHours=\{effectiveMaxAge\}\s+onChange=\{setMapMaxAgeHours\}/);
      // Neither panel may re-inline its own slider (#5177: one panel drifted).
      expect(src).not.toContain('ageFilterStops(');
      expect(dashSrc).not.toContain('ageFilterStops(');
    });
  });
});

// #6008: NodesTab's map is too heavy to render here, so pin the wiring at the
// source boundary: markers take their role inputs from the shared helper
// (unit-tested with CLIENT_BASE / TRACKER in nodeRoleMarker.test.ts, and the
// rendered glyph/badge in markerIcons.test.ts), and the legend lists them.
describe('NodesTab role markers (#6008)', () => {
  const src = readFileSync(resolve('src/components/NodesTab.tsx'), 'utf8');

  it('derives isRouter and roleCategory from markerRoleProps, not a role === 2 check', () => {
    expect(src).toContain('const { isRouter, roleCategory } = markerRoleProps(node);');
    expect(src).not.toMatch(/roleNum === 2/);
    const call = src.slice(src.indexOf('createNodeIcon({', src.indexOf('markerRoleProps(node)')));
    const args = call.slice(0, call.indexOf('})'));
    expect(args).toContain('isRouter,');
    expect(args).toContain('roleCategory,');
  });

  it('shows the role legend on the source map', () => {
    const legend = src.slice(src.indexOf('<MapLegend'), src.indexOf('/>', src.indexOf('<MapLegend')));
    expect(legend).toContain('showRoleMarkers');
  });
});
