# Whitezebra Consulting website

Static site for https://whitezebraconsulting.com, hosted on Netlify.

## Commands

```bash
npm install            # once
npm run build          # generates blog pages, listing, sitemap.xml, feed.xml, llms.txt and minified CSS/JS
npm run seo:check      # audits titles, descriptions, headings, schema, internal links, sitemap
```

## Blog posts and scheduling

- One JSON file per post in `src/blogs/` (copy `src/blogs/template.json`).
- The post `date` is its publish date. A post dated in the future is **scheduled**: it is not built, not linked, and not in the sitemap, RSS feed or `llms.txt` until that date.
- `.github/workflows/publish-scheduled.yml` runs every day, rebuilds, and commits to `main`, so Netlify deploys the newly due posts. Without it, a scheduled post goes live at the next deploy after its date.
- To preview what the site looks like on a future date: `PUBLISH_DATE=2027-01-12 npm run build` (then run `npm run build` again to restore today's state).
- Set `"draft": true` to keep a post hidden regardless of its date.
- Give each post a `services` list (for example `["ecommerce"]`) to add it to the "Guides" links on the services page and a service link under the post.

See `SEO-AUDIT.md` for the SEO review notes.

## Contact form

The form posts to `netlify/functions/contact.js`, which sends the enquiry through Brevo. It needs `BREVO_API_KEY` set in Netlify (see the comments in that file).
