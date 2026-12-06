# M4 Incident Drills & Chaos Runbook (`OPS2`)

## Overview
This runbook documents operational disaster recovery, chaos failure-injection testing, and incident response procedures for OneFP&A M4 Launch Scale.

## 1. AI Kill-Switch Drill (`RES3`)
- **Objective**: Verify that disabling AI features (`aiEnabled = false` or policy config) instantly blocks external LLM egress while core FP&A functions (GL import, trial balance, statements, planning, budgeting) remain 100% operational.
- **Action**:
  1. Set environment variable `AI_ENABLED=false` or toggle AI policy config.
  2. Invoke `/api/ai/commentary` or AI variance generation endpoint.
  3. Verify HTTP `423` or `403` with error code `LLM_EGRESS_BLOCKED`.
  4. Verify core endpoints (`/api/companies/:id/statements`, `/api/companies/:id/trial-balance`) return `200 OK`.

## 2. Database Failover & Point-in-Time Recovery (PITR) Drill
- **Objective**: Rehearse Neon / PostgreSQL restore to a specified timestamp after accidental data corruption or schema drift.
- **Action**:
  1. Verify active replication lag and snapshot backup status.
  2. Perform PITR branch restore on Neon console.
  3. Run `npx tsx scripts/schema-parity.ts` to verify schema parity.
  4. Run `npm run verify` to confirm 17/17 gates green.

## 3. JWT Secret & API Key Rotation Rehearsal (`SEC4`)
- **Objective**: Rotate active signing keys without session interruption or secret exposure.
- **Action**:
  1. Add new key ID (`kid`) to active overlap ring in `server/auth/session.ts`.
  2. Mint tokens with new active `kid`.
  3. Verify old key verifies correctly during grace period, then retire old key.
  4. Revoke compromised API keys via developer admin panel (`DELETE /api/companies/:id/developer/keys/:keyId`).
