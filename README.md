<div align="center">
   <a href="https://translate.tilde.com/">
    <img width="200" height="200" src="https://tilde.ai/wp-content/uploads/2024/05/Tilde_logo_1080.png">
  </a>
</div>

<br/>

# Website Translator

[![Publish Beta Package](https://github.com/tilde-nlp/website-translator/actions/workflows/publish-beta.yml/badge.svg)](https://github.com/tilde-nlp/website-translator/actions/workflows/publish-beta.yml)

Quickly scale up from one language to a dozen!
No coding, manual translation, or duplicated webpages! Simply select the target languages and  Website Translator will instantly translate the content. For quality control, you can review and edit translations with a visual editor.

Versions `8.x` are currently published under the npm `beta` dist-tag. See the [changelog](changelog.md) for release details.

```bash
npm install @tilde-nlp/website-translator@beta
```

This installs the version currently assigned to npm's `beta` dist-tag. The tag is updated to the newest beta build after each successful beta publication. For reproducible installations, pin a full version such as `8.2.0-beta.42`.

# Usage

Include a reference to the Website Translator

```HTML
<script src="/dist/widget.js"></script>
```


## Integrate using the default language selector
Default language selector can be displayed as a dropdown or a list of buttons that can be styled by css to further match your style.  It will load the available languages automatically and start translation on making a selection.

```HTML
<html lang="en">
<head>
   <!-- Enter the correct source code path -->
   <script src="/dist/widget.js"></script>
</head>
<body>
   <div class="website-translator"></div>
   <!-- This will be translated  -->
   <p>This will be translated</p>

   <!-- This will not be translated  -->
   <p translate="no">This will not be translated</p>

   <!-- This will not be translated  -->
   <p lang='ja'>これを訳して</p>
</body>
<footer>
   <script>
      // Configure

      // Change XXXXXXXXXXX to your Client-ID
      WebsiteTranslator.Options.api.clientId = "XXXXXXXXXXX";

      // Change backend url 
      WebsiteTranslator.Options.api.url = "https://example.com"

      WebsiteTranslator.Options.ui.toolbarPosition = "top";

      // Display the language selector as a dropdown:
      //    menu - "menu"
      //    list of buttons - "list"
      WebsiteTranslator.Options.ui.layout = "menu";

      // Display UI in the language your visitors are translating into:
      //    target language - "target",
      //    the original language - "source"
      WebsiteTranslator.Options.ui.translate = "target";

      WebsiteTranslator.Initialize()
   </script>
</footer>
</html>
```

## Configure dynamic content discovery

`single-batch` and `word-count` modes wait for an inactivity window before completing dynamic content discovery. The window restarts whenever another discovery pass runs and defaults to 5000 ms.

Set `dynamicContentDiscoveryDelayMs` before initialization to accommodate the website's loading behaviour:

```HTML
<script>
   WebsiteTranslator.Options.translation.mode = "single-batch";
   WebsiteTranslator.Options.translation.dynamicContentDiscoveryDelayMs = 10000;
   WebsiteTranslator.Initialize();
</script>
```

The same setting applies when `mode` is `"word-count"`. Set it to `0` to complete discovery immediately after the initial pass. Invalid or negative values use the 5000 ms default.

## Configure language URL persistence

By default, language changes preserve the existing behaviour: the widget stores the selected language in the `lang` query parameter and creates a browser history entry.

The `lang` parameter also gives each translated language a distinct URL that search engines can discover. The widget uses these URLs when localizing links and generating canonical and `hreflang` metadata. Use `"push"` or `"replace"` when translated variants should remain discoverable through `?lang=...` URLs.

SPAs can update the parameter without adding history entries, or leave routing entirely to the host application:

```HTML
<script>
   // Use "replace" to keep ?lang=lv without creating a history entry.
   WebsiteTranslator.Options.translation.languageUrlMode = "replace";

   // Use "none" to prevent the widget from reading or writing ?lang and from adding it to links.
   WebsiteTranslator.Options.translation.languageUrlMode = "none";
</script>
```

Use `"none"` only when the host application owns language routing or translated pages should not be indexed separately. When using `"none"` for indexable translated pages, the host application must provide stable localized URLs and the corresponding canonical and `hreflang` metadata. Otherwise, search engines may not discover or correctly associate translated variants.

## SPA route translation lifecycle

The widget applies the same route lifecycle to `history.pushState`, `history.replaceState`, browser back/forward navigation, and hash-based navigation:

1. Invalidate queued, delayed, and in-flight work from the previous route.
2. Restore translated DOM that remains connected and remove detached translation state.
3. Reset route-specific discovery and processing state.
4. Prepare the current DOM for translation and restart dynamic content observation.
5. Translate content rendered immediately or discovered later by the SPA.

Route navigation uses a **restore and reprocess** policy. The widget does not preserve translated markup on elements that survive navigation because the host framework may reuse or mutate those elements as part of rendering the new route. Restoring source markup first gives the framework and the next discovery pass a consistent DOM.

Translation strings are cached by source content, item type, attribute, and target language. Route changes retain this cache, so unchanged content can be reapplied without another translation API request. Explicit language changes start a fresh translation execution and clear the cache. Source-language and third-party-language routes only invalidate and restore widget state; they do not start widget translation observation.

## Persistent text exclusions

Exclusions are stored by the backend for a website, page, and target language, independently of visual-editor session expiry. They do not require HTML changes. Existing HTML-class and `translate="no"` exclusions still take precedence during DOM discovery.

Before each translated page execution (including SPA navigation and language changes), the widget reads `GET /translate/website/{websiteId}/segment-exclusions` with `uri` set to the full page URL and a lowercase `language`. It reuses the widget token with `translate:batch` scope and the existing `X-Origin` header. The backend defines page identity (origin and path, ignoring query and fragment). If this read fails, translation does not start: the widget reports the error rather than treating the exclusions as empty. Word-count-only processing is unchanged.

**Matching is backend-authoritative.** The widget does not compute or compare text hashes, normalize source text for exclusion matching, or filter requests approximately. Until a widget-authenticated batch exclusion-decision endpoint is available, all eligible texts are submitted to the ordinary translation API. The backend returns excluded texts unchanged with `segmentId: 0`, or `sid="0"` in tagged responses. The widget leaves these original DOM ranges and attributes untouched and does not expose them as editable persisted segments or store them in the translation cache. Tag numbering and response-to-source mapping remain unchanged.

When a page/language scope has any exclusions, the widget bypasses **all translation-cache reads for that scope**, not only individual entries. This conservative fallback lets the backend decide which texts match, including case and whitespace variants and dynamically discovered content. Existing accepted cache entries remain stored. Scopes without exclusions retain their normal cache behavior.

In the visual editor, select a persisted segment and use **Exclude source text**. The widget sends the exact source text from segment details, never the edited or rendered translation. The **Excluded texts** list remains available without a selected segment; **Include text again** removes an exclusion using its saved source text. Management calls use the editor bearer token:

- `GET /translate/website/{websiteId}/visual-editor/segment-exclusions`
- `POST` and `DELETE` on the same route, with `{ "texts": ["original source"] }`, accepting `204 No Content`.

No page, language, or hash overrides are sent. Requests support 1–100 nonblank source texts, with read/edit permissions enforced by the backend. Unsaved edits prompt for Save/Discard/Cancel before actions that restart translation.

Only after a successful management write does the widget clear its editor selection and restart the full page translation. This restores all occurrences, invalidates in-flight translation responses, reloads exclusions, and reprocesses eligible content under normal DOM discovery rules. Inclusion resumes normal translation, including accepted cache reuse when no exclusions remain. Loading and write failures are visible; failed writes do not change local exclusions or restart translation. If a write is acknowledged but refresh fails, **Refresh exclusions** retries reads and page translation without repeating the write. Closing or changing the session prevents late editor responses from changing the list; navigation/language changes similarly invalidate pending widget exclusion reads.

**Deferred capability:** pre-request filtering of matching excluded texts requires the planned authoritative batch-decision API, returning one decision per input in order. No approximation is implemented in its absence. Backend persistence, permissions, and normalization remain backend responsibilities.

## Visual editor: highlight and select translated text

The visual editor is opt-in through an API-created session. Ordinary visitors do not get editor controls or editor requests.

An administration UI or API client creates a session with an administration token using `POST /translate/website/{websiteId}/visual-editor/sessions` and `{ "pageUrl": "...", "targetLanguage": "lv" }`. Open the returned `editorUrl` on the registered website origin. **Never send the administration token to the website or widget.**

On `Initialize()`, the widget removes `wt-editor-code` from the fragment with `history.replaceState`, preserving unrelated fragment parameters and browser history state. It exchanges the code once at `POST /translate/visual-editor/sessions/exchange`. Both routes use the configured website translation service base, including `api.websiteTranslationUrl` when set. The editor access token stays in memory, separate from ordinary widget tokens. The browser supplies `Origin`; editor requests do not use the widget's `X-Origin` header.

If an SPA router restores the initial fragment during that request, the widget removes the code again before validating the session page. Real route changes still invalidate activation. Open an editor link in a new tab or perform a full page load: changing only the fragment on an already initialized page does not activate the editor.

After initialization, the navigation observer also removes restored `wt-editor-code` parameters with `history.replaceState`, preserving host history state and unrelated fragment parameters. Credential-only restoration does not count as navigation, end an active editor session, or exchange the code again. Changes to the actual path, query, or remaining fragment still end editing and restart the normal route lifecycle.

The widget translates into the session's target language through the existing translation pipeline. The editor inspector then supports:

- Blue hover outlines around translated text ranges, including multiline text.
- Click-to-select with a persistent amber outline. In editor mode, selecting translated link text does not follow the link.
- Keyboard focus with Tab, selection with Enter/Space, and clearing with Escape.
- Source text, accepted translation, draft translation, and workflow status loaded by the **source segment ID**, not by rendered text.
- An editable translation field with immediate, editor-only page preview and an explicit **Save and confirm** button.
- Open shadow-root and same-origin iframe text using the same translation wrappers. Attribute-only and invisible SEO records are not directly selectable in this step.

After translation, the editor loads segment-list pages starting with `from=0&count=100`. The API returns `{ segments, hasMore, nextFrom }`. While `hasMore` is true, the widget requests `nextFrom` with the same count, even after an empty or partial page. Only `hasMore: false` ends pagination, with `nextFrom: null`. Records retain provider order and are deduplicated by source `segmentId`, keeping the first occurrence. Closing or changing the editing session cancels pending requests and prevents stale results from updating the inspector. Every click still requests `/visual-editor/segments/{segmentId}` directly, so newly translated segments can be selected independently of the list. Cached route translations preserve segment IDs.

Drag the inspector's **Visual editor** title button to move it away from page content. The button also supports arrow keys (10 pixels per press, or 1 pixel with Shift). The inspector stays inside the viewport when moved, expanded, or resized. **Collapse** hides its contents while keeping the session and selected segment; **Expand** restores them. Collapsing does not end the session or stop segment selection.

Clicking outside a selectable segment clears the selection, its outline, and the inspector details. Clicking inside the inspector preserves the selection. With unsaved edits, selecting another segment, clearing selection, or closing first offers **Save, confirm, and continue**, **Discard and continue**, and **Cancel**. A failed save keeps the current selection and text. Clearing selection also prevents pending detail responses from restoring the previous segment.

The edit field starts from the existing draft, otherwise the accepted translation. Existing drafts are previewed while selected. Previewing changes only the selected text range: it preserves existing inline elements, event handlers, source IDs, and accepted translation/cache data. Plain text is never inserted as executable HTML. For segments containing internal `<g>` or `<x>` markers, preserve their IDs and nesting; invalid markup is shown as an error instead of being applied. **Discard changes** returns to the saved draft preview, or to the accepted page content if there is no draft.

If the host application replaces the inline structure while editing, previewing and saving are disabled. The widget keeps the edits for copying and warns to reload rather than overwriting new host components during restoration.

**Save and confirm** calls `POST /translate/website/{websiteId}/visual-editor/segments/{sourceSegmentId}/confirmed` with `{ "text": "..." }` and the editor bearer token with `visual-editor:edit` scope. The browser supplies `Origin`; no administration or ordinary widget token is substituted. Text must be non-blank and no longer than 5,000 characters. Page and target language are session-scoped and are not sent in the body. The backend saves and immediately confirms the translation, returning **204 No Content**. The widget does not parse a response payload: it refetches source-segment details for the accepted translation, confirmed status, and validation issues. Existing drafts and unconfirmed translations can be confirmed without changing their text. Saving is serialized and the field is temporarily disabled while the save and refresh are pending.

Save failures retain the unsaved field and preview, including HTTP 400, 404, 409, and 429 responses; error bodies are not assumed to have a fixed shape. HTTP 401/403 ends the editor session and keeps unsaved text available for copying. No client version checks or automatic write retries are used. If the write succeeds but detail refresh fails or does not yet report a confirmed accepted translation, **Refresh details** retries only the read, not the write. Acknowledged confirmations clear the widget's translation cache. The selected range and its translation record retain the confirmed text when selection is cleared or the editor closes; later unsaved edits can still be discarded back to that confirmed text.

While the editor is active, it follows newly inserted same-origin iframes and iframe document loads independently of translation completion, including frames inside existing open shadow roots or other same-origin frames. Replaced or detached documents lose their editor listeners; ending the session disconnects discovery and removes the iframe load listeners.

The document emits `wt-editor-segment-selected` after selection details load and after confirmed-translation details are refreshed, with `{ websiteId, targetLanguage, segment }`, where `segment` is the details response. Clearing selection emits the same event with `detail: null`. Tokens and authorization codes are never included in these events.

Closing the inspector, changing language, navigating to another route, or expiration ends editing and clears its credentials and outlines. Expired/unauthorized sessions require a newly created session; the widget does not redeem a code repeatedly or fall back to regular widget credentials for editor reads. Network failures are shown in the inspector; clicking a segment again retries its details request.

Leaving the selection or ending the session restores the last confirmed page content, or the original page content if nothing was confirmed in that selection. A full page unload warns about unsaved edits. Forced exits, such as expiration, authorization failure, navigation, or removal/retranslation of edited content, keep unsaved text in a read-only field so it can be copied before closing. Pending writes and reads are cancelled; late responses cannot reapply a preview or reactivate a closed session.

Saves are **immediately confirmed**, not stored as unpublished drafts. The regular anonymous widget uses accepted translations from the backend. The old draft-save endpoint is not used. Separate review and translation-memory synchronization controls are not exposed by this widget.

Implementation is split between `VisualEditor` (session, selection, highlights, and document lifecycle), `VisualEditorService` (API access), and `VisualEditorPanel` (inspector rendering, dragging, collapse, and viewport positioning). Shared DOM-root discovery returns document elements and open shadow roots, including same-origin iframe roots, without relying on cross-realm `instanceof` checks.

# Browser support

<!--
Browser support comes from [tsconfig.json] -> target (ES6)
https://www.w3schools.com/js/js_versions.asp
-->

| <img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/edge/edge_48x48.png" alt="Edge" width="24px" height="24px" /></br>Edge | <img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/firefox/firefox_48x48.png" alt="Firefox" width="24px" height="24px" /></br>Firefox | <img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/chrome/chrome_48x48.png" alt="Chrome" width="24px" height="24px" /></br>Chrome | <img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/safari/safari_48x48.png" alt="Safari" width="24px" height="24px" /></br>Safari | <img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/opera/opera_48x48.png" alt="Opera" width="24px" height="24px" /></br>Opera |
| --------- | --------- | --- | --- | --- |
| 14+ | 52+ | 51+ | 10+ | 38+ |

Edge Legacy and Internet Explorer browsers are not supported.
