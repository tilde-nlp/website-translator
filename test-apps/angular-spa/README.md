# Website Translator Angular SPA Lab

Manual integration harness for SPA routing, dynamic DOM updates, delayed content, attribute mutation, iframes, and open Shadow DOM. Existing static test pages remain separate under `pages/`.

## Run locally

From the repository root, start the widget development server:

```powershell
npm start
```

In another terminal, start the Angular application:

```powershell
npm --prefix test-apps/angular-spa start
```

Open `http://localhost:4200`. Angular proxies `/dist/widget.js` to the widget server at `http://localhost:8030`, so local widget changes can be tested without copying its implementation into this app.

The lab initializes the widget in `single-batch` mode with page title, meta description, Open Graph, Twitter, and regular route content. Selecting a target language reproduces mixed SEO and DOM discovery in one logical page translation.

## Reproduce the mixed SEO batch failure

1. Start the widget and Angular application as described above.
2. Open `http://localhost:4200/home`.
3. Open browser developer tools and filter Network requests by `translate/batch`.
4. Select `Latviešu` from the widget language menu.

Without the batch-separation fix, the request contains one `texts` document with `meta.seo` set to `false`. Its classifications include `PAGE_TITLE`, `META_DESCRIPTION`, `OG_TITLE`, `OG_DESCRIPTION`, `TWITTER_TITLE`, and `TWITTER_DESCRIPTION`, followed by regular DOM classifications. The local backend rejects this payload with HTTP 400.

## Widget configuration

Edit `src/app/widget/widget.config.ts` to change the website ID, API URL, or widget script URL. Widget loading and initialization are centralized in `src/app/widget/widget-bootstrap.service.ts`.

The app serves a mock API v3 configuration for website `92b699ff-f4c9-4ba5-b841-d73115862778`. It uses English as the source and exposes every other EU official language plus Russian. Translation and token requests are sent directly to `https://localhost:44367/translate/website/92b699ff-f4c9-4ba5-b841-d73115862778`.

## Validate

```powershell
npm --prefix test-apps/angular-spa run build
```

The fixed panel displays the current Angular route, query string, component instance ID, component age, and dynamic item count. It also provides browser back/forward actions, query and route parameter navigation, and a repeated route lifecycle sequence.
