import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeEnvelopeSha256,
  evaluateThreeLayerSync,
  selectRollingBackupsToKeep,
  type WorkspaceEnvelope,
  type SyncLayerState,
  type RollingBackupSnapshotMeta,
} from './workspaceSync.js';

const oraclePath = join(process.cwd(), 'fixtures', 'oracles', 'wave11', 'wave11_sync_oracle.json');
const oracle = JSON.parse(readFileSync(oraclePath, 'utf8')) as {
  readonly manifestChecksumVectors: {
    readonly primaryEnvelope: WorkspaceEnvelope;
    readonly expectedSha256: string;
    readonly reorderedKeysEnvelope: WorkspaceEnvelope;
    readonly tamperedEnvelope: WorkspaceEnvelope;
    readonly expectedTamperedSha256: string;
  };
  readonly conflictResolutionVectors: readonly {
    readonly name: string;
    readonly baseSha256: string;
    readonly localSha256: string;
    readonly cloudSha256: string;
    readonly driveSha256: string;
    readonly auditChainValid: boolean;
    readonly expectedStatus: string;
    readonly expectedAction: string;
  }[];
  readonly rollingBackupRetentionVectors: {
    readonly snapshots: readonly RollingBackupSnapshotMeta[];
    readonly expectedRetainedIds: readonly string[];
    readonly expectedEvictedIds: readonly string[];
  };
};

describe('WI-0100A Pure 3-Layer Sync & Rolling Retention Kernel', () => {
  it('computes expected sha256 checksums for primary and reordered envelopes', () => {
    const res1 = computeEnvelopeSha256(oracle.manifestChecksumVectors.primaryEnvelope);
    expect(res1.sha256).toBe(oracle.manifestChecksumVectors.expectedSha256);

    const res2 = computeEnvelopeSha256(oracle.manifestChecksumVectors.reorderedKeysEnvelope);
    expect(res2.sha256).toBe(oracle.manifestChecksumVectors.expectedSha256);
    expect(res2.canonical).toBe(res1.canonical);

    const resTampered = computeEnvelopeSha256(oracle.manifestChecksumVectors.tamperedEnvelope);
    expect(resTampered.sha256).toBe(oracle.manifestChecksumVectors.expectedTamperedSha256);
  });

  it('evaluates all 3-layer conflict resolution vectors correctly', () => {
    for (const vector of oracle.conflictResolutionVectors) {
      const state: SyncLayerState = {
        baseSha256: vector.baseSha256,
        localSha256: vector.localSha256,
        cloudSha256: vector.cloudSha256,
        driveSha256: vector.driveSha256,
        auditChainValid: vector.auditChainValid,
      };
      const result = evaluateThreeLayerSync(state);
      expect(result.status, `Vector failed: ${vector.name}`).toBe(vector.expectedStatus);
      expect(result.action, `Vector action failed: ${vector.name}`).toBe(vector.expectedAction);
    }
  });

  it('prunes rolling backups correctly against retention vectors', () => {
    const v = oracle.rollingBackupRetentionVectors;
    const result = selectRollingBackupsToKeep(v.snapshots, 5);
    expect(result.keptIds).toEqual(v.expectedRetainedIds);
    expect(result.evictedIds).toEqual(v.expectedEvictedIds);
  });
});
