# Visual-editor activation review

Date: 2026-12-09

Scope: activation-code capture, fragment cleanup, session exchange, failure
handling, URL reporting, and navigation detection. This report records findings;
it does not implement fixes or add regression tests.

## Expected lifecycle and current implementation

1. The administration frontend creates a session and opens the returned
   `editorUrl` through a full page navigation.
2. `Initialize()` captures the code synchronously, before asynchronous website
   configuration, by calling `consumeVisualEditorCode()`.
3. `consumeVisualEditorCode()` reads the current URL's hash, extracts
   `wt-editor-code`, and removes recognized occurrences with
   `history.replaceState(window.history.state, '', url.href)`.
4. `VisualEditor.activate()` calls `VisualEditorService.exchange()`, which
   submits `{ code }` to the session-exchange endpoint once.
5. The exchange's `finally` consumes a fragment restored while the request was
   pending, on success or failure. A different restored code rejects activation.
6. The service validates the session response before assigning its in-memory
   editor credentials. The widget initializes translation and editor controls.

Capture precedes cleanup; cleanup deliberately precedes successful exchange.
Keeping a consumed one-time credential visible is neither required nor desirable.
There is no `pushState`, `location.replace`, or page navigation in the consumer.
Assigning `url.hash` changes the local URL object, not `window.location.hash`.

Source references:

- [Initialize](index.ts#L932): initial capture and cleanup at lines 932-960;
  activation at lines 1009-1012; analytics/navigation setup at lines 1066-1068.
- [consumeVisualEditorCode](src/js/services/VisualEditorService.ts#L17):
  extraction and cleanup at lines 17-35.
- [VisualEditorService.exchange](src/js/services/VisualEditorService.ts#L54):
  one-use exchange and pending-fragment cleanup at lines 54-70; response
  validation at lines 71-92.
- [VisualEditor.activate](src/js/lib/VisualEditor.ts#L69):
  activation and exclusion loading at lines 69-86.

## Findings

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | MEDIUM | `src/js/lib/PageVisitAnalytics.ts`; `src/js/services/WebsiteService.ts` | 31-37; 78-89, 111-125 | A host-restored editor fragment can enter analytics payloads and the exclusion request's `uri` query parameter. | 9/10 |
| 2 | LOW | `src/js/lib/NavigationObserver.ts`; `index.ts` | 56-67; 876-877 | Restoring only the editor fragment can be treated as page navigation and terminate editing. | 9/10 |

### 1. Post-exchange restoration can reach URL-reporting sinks

Cleanup runs initially and at exchange completion, not continuously. If a host
SPA restores the credential afterward, full `window.location.href` can be read
by analytics or passed to the exclusion API as `uri`.

- [PageVisitAnalytics](src/js/lib/PageVisitAnalytics.ts#L31) reads the full URL.
- [WebsiteService](src/js/services/WebsiteService.ts#L111) sends analytics
  `{ uri, language }`.
- [AsyncTranslator](src/js/lib/AsyncTranslator.ts#L162) supplies the full page URL
  for exclusion loading.
- [WebsiteService.getSegmentExclusions](src/js/services/WebsiteService.ts#L78)
  serializes that URL as a query parameter.

An in-memory review reproduction using the exchange and analytics implementations
confirmed that a code restored after exchange appears in the analytics `uri`.
This is a conditional credential-disclosure risk; no authentication bypass was
demonstrated, and backend single-use enforcement was not reviewed.

Recommendation: strip recognized editor credentials at URL-reporting boundaries,
independently of activation timing, while preserving unrelated URL components.

### 2. Credential-only restoration can end a valid session

The initial consumer and exchange-finally cleanup occur before the widget creates
its navigation observer. Therefore normal initial cleanup does not itself explain
the reported "The page changed. Open a new editor session for this page." message.

After initialization, the observer compares pathname, query, and fragment and
wraps host history calls. A host restoring only `wt-editor-code` can trigger the
route callback and terminate editing even though the page is otherwise unchanged.
Other genuine host query/fragment changes can produce the same message.

An in-memory reproduction confirmed that initial cleanup before observer setup
produces no callback, while host restoration after setup does produce a callback.
The screenshot alone cannot establish which host update occurred.

Recommendation: compare credential-free route identities and securely clean
restored credentials without suppressing genuine page navigation.

## Failure and retry behavior

- Exchange is marked used before the request. The same service instance cannot
  redeem a code again, including after failure.
- Activation failure displays a generic editor error rather than the exchange
  error body or credentials. Obtain and open a newly created session to retry.
- Recognized credentials are removed before the request and again in its
  `finally`, even when exchange fails.
- Invalid session responses, unsupported languages, and mismatched pages reject
  activation before credentials are assigned.
- Closing or expiring the session clears in-memory editor credentials and cancels
  pending requests. Normal widget credentials are not an editor fallback.

References: [VisualEditorService](src/js/services/VisualEditorService.ts#L54),
[VisualEditor failure handling](src/js/lib/VisualEditor.ts#L83),
[VisualEditor error display](src/js/lib/VisualEditor.ts#L654), and
[credential cleanup](src/js/services/VisualEditorService.ts#L198).

## Input behavior and regression-test gaps

| Input | Current behavior |
|-------|------------------|
| Missing code | Returns `null`; editor activation is not attempted. |
| Empty `wt-editor-code=` | Removes the parameter, returns an empty string, and attempts exchange. |
| Bare `wt-editor-code` without `=` | Not recognized or removed. |
| Duplicate parameters | Removes all recognized occurrences and exchanges the first value. |
| Empty first duplicate, valid second | Attempts the empty first value; removes the second too. |
| Encoded `%2B` | Decodes to a literal plus sign. |
| Raw `+` | Decodes to a space through `URLSearchParams`. |
| Malformed percent encoding or UTF-8 | Tolerant decoding; the resulting value is submitted to the backend. |
| Encoded parameter name | Not recognized by the literal-name regex. |
| Code placed in the normal query | Not consumed; editor activation is not attempted. |
| Expired code | Submitted once; validity is determined by the backend. |
| Unrelated hash parameters | Intended to remain intact during recognized-code cleanup. |

These input cases are not demonstrated authorization bypasses. Add focused tests
for successful and failed activation, cleanup ordering, all cases above, unrelated
hash/router fragments, post-exchange restoration at URL sinks, and navigation
observer/editor interaction. Backend code format and expiry rules should guide
any stricter validation; do not invent an incompatible format.

## Security guarantees and limits

- No direct code/token logging or localStorage/sessionStorage persistence was
  found in the widget activation flow.
- Selection events do not explicitly include editor codes or tokens.
- Standards-compliant browser referrers omit fragments. This does not protect
  fragments explicitly copied into analytics bodies or request query parameters.
- `replaceState` replaces the current entry and preserves existing history state;
  it does not erase other entries, host-copied state, or browser recovery records.
- Host scripts can observe the fragment before widget initialization, restore it,
  copy it into storage or telemetry, or intercept requests. The widget cannot
  guarantee the behavior of those scripts.
- Backend request-body logging, backend expiry/single-use enforcement, and actual
  deployed browser/network behavior were not verified.

## Verification

Executed locally:

```powershell
& .\node_modules\.bin\jest.cmd --runInBand --no-cache --runTestsByPath src\js\services\VisualEditorService.test.ts src\js\lib\VisualEditor.test.ts src\js\services\WebsiteService.test.ts src\js\lib\NavigationObserver.test.ts
```

Result: 4 suites passed; 167 tests passed.

Existing tests passing does not resolve the findings or establish coverage of
every input case. No source changes or new tests were made as part of the selected
report-only follow-up.
