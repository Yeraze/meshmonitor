/**
 * MeshCore API Routes
 *
 * RESTful endpoints for MeshCore device interaction
 *
 * Authentication:
 * - Read-only endpoints use optionalAuth() (status, nodes, contacts, messages)
 * - Write operations require authentication (connect, disconnect, send, config)
 *
 * Thin barrel composing the 7 concern sub-routers (epic #3962 Task 4.3 —
 * mechanical split of the former ~3,900-line monolith). Mounting order
 * across sub-routers is behavior-neutral (every route's first path segment
 * belongs to exactly one group); the guard MUST run before every
 * sub-router so `res.locals.meshcoreManager` is set before any handler's
 * `managerFor()` call.
 */

import { Router } from 'express';
import { meshcoreRouteGuard, anyMeshCoreRouteGuard } from './meshcoreRouteShared.js';
import deviceRoutes from './meshcoreDeviceRoutes.js';
import contactsRoutes from './meshcoreContactsRoutes.js';
import configRoutes from './meshcoreConfigRoutes.js';
import messagingRoutes from './meshcoreMessagingRoutes.js';
import adminRoutes from './meshcoreAdminRoutes.js';
import remoteSettingsRoutes from './meshcoreRemoteSettingsRoutes.js';
import automationRoutes from './meshcoreAutomationRoutes.js';
import packetRoutes from './meshcorePacketRoutes.js';
import ingestReadRoutes from './meshcoreIngestReadRoutes.js';
import filterRoutes from './meshcoreFilterRoutes.js';
import traceRoutes from './meshcoreTraceRoutes.js';
import estimatedPositionRoutes from './meshcoreEstimatedPositionRoutes.js';
import pathLinksRoutes from './meshcorePathLinksRoutes.js';
import hopCandidatesRoutes from './meshcoreHopCandidatesRoutes.js';
import routePicksRoutes from './meshcoreRoutePicksRoutes.js';
import { perSourceCliHistoryRouter } from './meshcoreCliHistoryRoutes.js';
import positionOverrideRoutes from './meshcorePositionOverrideRoutes.js';

const router = Router({ mergeParams: true });

// DATA routes first, behind the any-MeshCore guard: valid for a device-backed
// source AND a meshcore_mqtt ingest source (#5096). Packets are data, not
// device surface — an ingest source has a packet log full of them, and mounting
// these behind the device guard is what made the #5040 Phase 2b ingest packet
// monitor unreachable.
router.use(anyMeshCoreRouteGuard);
router.use(packetRoutes);
router.use(ingestReadRoutes);
// Ignore / Block lists (#5408): data, not device surface — valid for an
// ingest source too.
router.use(filterRoutes);
// Per-hop trace SNR history (#5722): stored data, read-only.
router.use(traceRoutes);
// Estimated positions (#6260): computed on read, never stored.
router.use(estimatedPositionRoutes);
// Path links learned passively from received relay paths: stored data, read-only.
router.use(pathLinksRoutes);
// Cross-source hop names (#5909): stored data, read-only, off by default.
router.use(hopCandidatesRoutes);
router.use(routePicksRoutes);
// CLI command history (#5892): stored data, readable while disconnected.
router.use(perSourceCliHistoryRouter);
// Location override (#5842): MeshMonitor-only data, so an ingest source can
// place its observers too (#6531).
router.use(positionOverrideRoutes);

// DEVICE routes from here down. This guard refuses an ingest source, and
// everything below it is connection lifecycle, local-node status, contacts,
// config, advert and remote admin — none of which a radio-less source has.
router.use(meshcoreRouteGuard); // sets res.locals.meshcoreManager
router.use(deviceRoutes);
router.use(contactsRoutes);
router.use(configRoutes);
router.use(messagingRoutes);
router.use(adminRoutes);
router.use(remoteSettingsRoutes);
router.use(automationRoutes);

export default router;
