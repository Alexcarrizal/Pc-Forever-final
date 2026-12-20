<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Private product cost data lives in `product_pricing` (admin-only RLS), never on `products` — products is publicly readable.
- Price math lives in `src/lib/pricing.ts` and works in integer cents to avoid float errors.
- The shared USD rate lives in private pricing settings; an authenticated invoker RPC and database triggers update USD costs and derived sale prices atomically using configured margins and cent-based rounding, so rate updates never require per-product confirmation.
- Database triggers recompute a product's sale price automatically whenever its supplier cost changes (margin from product or category, configured rounding); an explicitly entered manual price is never overwritten.
- Enforce zero supplier cost pricing through database triggers on both pricing and product writes; public availability uses sale price only, keeping supplier data private.
- The home loader catches catalog outages and returns an explicit unavailable state; keep static home content accessible without fabricating products or exposing raw provider errors.
- Catalog loaders await filter reads so outages reach the route error boundary; show a safe retry state instead of a blank suspended screen or a false empty catalog.
- Product sharing uses the public store URL and a photo-specific version; local share photos use pure-JavaScript codecs for 1200×630 JPEG renditions with original-photo fallback, because WASM import initialization can prevent the entire deployed app from loading.
- Assembly quotations use admin-only authenticated functions and RLS, snapshot tax-inclusive costs, and recompute totals server-side; snapshots preserve historical quotes without changing catalog prices.
- Assembly totals reuse catalog sale-margin math and the current private rounding setting on preview and save; saved historical totals remain unchanged until explicitly saved again.
- Customer quotation printing uses a dedicated print-only document with no supplier costs or gain breakdown; native printing avoids server PDF dependencies and supports Save as PDF.
- Assembly pickers resolve slot-to-category aliases in a browser-safe helper; derive automatic selection from loaded categories while preserving explicit filter overrides.
