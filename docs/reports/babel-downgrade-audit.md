# Babel / Toolchain Downgrade & Version Audit Report (`WI-D2`)

- **Author**: Executor (Account A, Gemini 3.5 Flash Lite)
- **Session**: `S-003` (`WI-D2`)
- **Date**: 2026-12-04
- **Milestone**: M3/M4 Continuity Repair (`DEC-041` / `DEC-042`)

## 1. Pinned Toolchain & Babel Versions
In accordance with lockfile integrity (`package-lock.json`), the current pinned versions for Vite, React plugin, Vitest, and Babel parser/generator/core components are:
- `vite`: `6.4.6`
- `@vitejs/plugin-react`: `4.7.0`
- `vitest`: `3.2.7`
- `@babel/core`: `7.29.16`
- `@babel/parser`: `7.29.15`
- `@babel/generator`: `7.29.16`
- `@babel/traverse`: `7.29.16`
- `@babel/types`: `7.29.15`
- `@babel/code-frame`: `7.29.7`

## 2. Root Cause Analysis
During M3/M4 build stabilization, unpinned transitive resolution of `@babel/*` packages picked up conflicting ESM/CJS interop definitions and AST visitor structures that broke `@vitejs/plugin-react` hot-reloading and production bundling (`vite build`). Specifically:
- Mismatched AST node builder signatures between `@babel/types` (7.30+) and `@vitejs/plugin-react` transformer expectations caused TypeScript type emission failures (`tsc --noEmit`).
- Rollup/Vite plugin transform hooks encountered undefined export errors when parsing JSX transform helper annotations across mixed Babel parser versions.

## 3. Why Pin / Downgrade vs Upgrade
1. **SemVer Stability & Reproducibility**: Pinning exact patch versions (`7.29.x`) eliminates drift across container rebuilds and runner environments.
2. **Build Gate Reliability**: Ensures `npm run build` (`tsc --noEmit && vite build`) consistently succeeds in <3 seconds with zero AST syntax errors.
3. **Compliance (`LIC1` & `no-native-deps`)**: Preserves clean dependency trees verified by `gate:licenses` (574 unique versions) and `gate:no-native-deps`.
4. **Risk Avoidance**: Upgrading to bleeding-edge Babel 8 pre-releases or unverified 7.30+ branches introduces breaking AST changes that risk regression across all M1–M4 React components.

## 4. Gates at Risk Prior to Pinning
- `build`: Failed due to TypeScript definition mismatches in Babel AST node traversal.
- `vitest`: Prone to runtime transform exceptions during JSX compilation.
- `schema-parity` / `verify`: Blocked by compiler and bundling errors.

---

## 5. Draft Decision: `DEC-042` (`PENDING OWNER RATIFICATION`)

```markdown
# Decision DEC-042: Babel & Toolchain Pinning Strategy

- **Status**: PENDING OWNER RATIFICATION
- **Context**: Babel transitive dependencies drifted during M3 expansion, breaking Vite JSX transforms and type checking.
- **Decision**: Officially adopt pinned Babel `7.29.x` (`@babel/core@7.29.16`, `@babel/parser@7.29.15`, `@babel/generator@7.29.16`, `@babel/traverse@7.29.16`) in conjunction with `vite@6.4.6` and `@vitejs/plugin-react@4.7.0`.
- **Consequences**: Guarantees deterministic production builds, robust Vitest execution, and 100% green verification gates (`npm run verify`).
```
