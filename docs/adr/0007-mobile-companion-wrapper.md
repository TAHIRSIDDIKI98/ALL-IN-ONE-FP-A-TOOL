# ADR-0007: Native Mobile Companion Wrapper & Secure Keystore Strategy (MOB2–MOB3)

## Context
OneFP&A requires a companion native mobile wrapper for iOS and Android to support executives and finance approvers on the go. To maintain zero-omission architectural parity and eliminate drift, the mobile client must consume `/v1/*` public OpenAPI routes directly without any separate mobile backend service.

## Decision
1. **Thin Client & API Alignment**: Use Capacitor / React Native to wrap the web asset bundle, pointing exclusively to authenticated `/v1/*` endpoints.
2. **Secure Token Storage (`MOB3`)**: Session and auth tokens must be stored strictly inside platform-native secure key/value stores (iOS Keychain or Android Keystore). Storage backends of type `localStorage`, `sessionStorage`, or plaintext files are strictly prohibited and rejected by `validateMobileTokenStorage()`.
3. **Idempotent Offline Queue**: Offline mutations are queued locally and deduplicated by `idempotencyKey` in FIFO order before sync reconciliation upon network reconnection.

## Consequences
- Guarantees secure credential handling across mobile endpoints.
- Avoids server-side duplication by leveraging existing `/v1/*` API contracts.
- Enforces constitutional compliance via automated test harnesses.
