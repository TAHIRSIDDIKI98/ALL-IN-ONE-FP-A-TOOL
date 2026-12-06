# `desktop-win/` — Windows desktop compute core (`WI-0096B`)

C# **`.NET 9`** implementation of the desktop money/GL compute contract, mirroring
`core/money`, `core/montecarlo` and the GL streaming rules that the TypeScript server already
satisfies.

## Projects

| Project | Purpose |
| --- | --- |
| `OneFPA.Compute` | `decimal` money engine, streaming OpenXML GL reader/writer, NDJSON bridge (`Program.cs`). |
| `OneFPA.Compute.Tests` | xUnit suite asserting parity against `fixtures/oracles/desktop/desktop_parity_oracle.json`. |
| `OneFPA.Host` | WinForms + WebView2 shell (`net9.0-windows`): DPAPI vault, single-instance guard, loopback token, Node sidecar supervisor (`WI-0097A`). |
| `OneFPA.Host.Tests` | xUnit suite for the host security contract (loopback-only origins, CSPRNG token, DPAPI at-rest, single instance). |

## Parity contract

1. **No floats for money.** Every monetary value is `System.Decimal` — 128-bit, exact. There is no
   `double`/`float` in `DecimalEngine.cs` or `GlStreamReader.cs`, and the bridge emits every number
   as a canonical decimal *string* so a JavaScript caller never re-enters binary floating point.
2. **Half-up rounding** (`MidpointRounding.AwayFromZero`) matches the server's `ROUND_HALF_UP`.
3. **Largest-remainder allocation** with an ascending-index tie-break reproduces
   `allocationParityVectors` exactly, including negative contra splits, and the parts always sum
   back to the total (zero drift).
4. **Account codes are strings end-to-end**, so `01000` keeps its leading zero through import,
   export and the bridge.
5. **Streaming**: the GL reader walks row-by-row over the sheet part and the writer appends rows with
   `OpenXmlWriter`-style `SheetData` appends, so a large ledger never has to be fully materialised.

## Run

```powershell
dotnet build desktop-win/OneFPA.Desktop.sln -c Release
dotnet test  desktop-win/OneFPA.Desktop.sln -c Release
```

## Bridge protocol

One JSON request per line on stdin, one JSON response per line on stdout:

```json
{"id":"1","op":"allocate","total":"100.00","scale":2,"weights":["1","1","1"],"currency":"USD"}
{"id":"1","ok":true,"allocated":["33.34","33.33","33.33"],"sum":"100.00"}
```

Operations: `round`, `allocate`, `read_gl`, `write_gl`. Errors return
`{"ok":false,"error":"CODE: message"}` and never terminate the process.

## Build status in this sandbox

No .NET SDK is installed in the CI sandbox, so this project is **`EXISTS_UNVERIFIED`** at the
compile level. What *is* verified from Node:

- `server/compute/desktopOracle.test.ts` re-implements the same parity rules in TypeScript and
  asserts they reproduce every `allocationParityVectors` and `openXmlGlStreamingCase` expectation,
  so the *behaviour* the C# must match is pinned;
- the same test statically asserts the C# sources keep the invariants above (no `double`/`float`
  money, `decimal`-typed totals, `MidpointRounding.AwayFromZero`, string account codes).

A Windows CI runner with `dotnet test` is an OWNER gate (`WI-0098-OWN`).

## Host shell (`WI-0097A`)

`OneFPA.Host` is the only window of the desktop edition: a thin WebView2 frame around the local Node
sidecar. It contains no business logic.

Boot order: **single-instance lock → workspace layout → DPAPI token → sidecar → window**.

| Rule | Where | Why |
| --- | --- | --- |
| Token is 32 CSPRNG bytes, lowercase 64-hex | `LoopbackSecurity.GenerateDesktopToken` | 256-bit entropy, never a GUID or timestamp. |
| Token is attached **only** to `http://127.0.0.1:<port>/…` | `LoopbackSecurity.IsLoopbackOrigin` + `MainWindow.HeadersForRequest` | Rejects `localhost`, LAN hosts, remote origins, `https`, wrong ports — the credential cannot leak off the machine. |
| Navigation is confined to the loopback origin | `MainWindow.NavigationStarting` | A packaged build must never become an embedded browser. |
| Secrets at rest are DPAPI ciphertext, `CurrentUser` scope | `DpapiSecretVault` | Another Windows user on the same box cannot read them; plaintext is never written. |
| One instance per data directory | `SingleInstanceGuard` (`Local\OneFPA_<sha256(dataDir)>`) | Two sidecars on one PGLite store would corrupt it. |
| Token travels in the environment, not argv | `NodeSidecarSupervisor.StartAsync` | It never appears in a process listing. |
| Shutdown is requested, then enforced | `ONEFPA_SHUTDOWN` on stdin → 5 s wait → `Kill(entireProcessTree)` | Windows signal delivery is unreliable; the store must be flushed first. |

The matching server side (`WI-0095A`/`WI-0097A`): `server/index.ts` binds `127.0.0.1`, prints
`ONEFPA_READY_URL=http://127.0.0.1:<port>`, flushes and exits on `ONEFPA_SHUTDOWN`, and
`createDesktopTokenMiddleware` trades `X-OneFPA-Desktop-Token` for a session so an offline install
needs no Firebase credentials. Both paths are covered by `server/desktop.test.ts`.
