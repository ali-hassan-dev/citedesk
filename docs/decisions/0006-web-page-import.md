# 0006: Import one web page at a time, and never trust its address

- Status: accepted
- Decided in: Stage 3 (December 2026)

## Context

Many businesses already have their help articles on a website. Importing a
page by its address saves them from exporting files. But it means our server
downloads an address that a stranger typed in. That address could point at
something only our server can reach: a cloud provider's metadata service, a
private network, or the server itself. The attack is called SSRF
(server-side request forgery).

The page itself can't be trusted either. It may be huge, slow, or written to
keep an HTML parser busy, and all workspaces share one small CPU allowance.

## Decision

### Scope

One page per import. Links on the page are never followed. Owners and admins
can import, and each import counts toward the same limits as an upload: 25
documents, 2,000 sections and 20 an hour per person.

### Fetching safely

Only the ingest service contacts the address. The web app checks its shape,
to answer typing mistakes at once, and the database stores it. The request
that starts a job carries a job id and never an address.

1. `http` and `https` only, on ports 80 and 443, with no user name or
   password in the address.
2. The host name is looked up once. If **any** of its addresses isn't on the
   public internet, the page is refused. That covers private, loopback,
   link-local (including 169.254.169.254), carrier-grade NAT and multicast
   addresses, and for IPv6 everything outside the public range.
3. The service connects to the address it checked, not to the name. A
   hostile DNS server can't answer "public" for the check and "private" for
   the connection (DNS rebinding). The TLS certificate still has to match the
   site's name.
4. Every redirect goes through rules 1 to 3 again, at most 3 times.
5. At most 10 seconds for everything, DNS included, and 2 MB after
   unzipping. Only `text/html`.

The address is never logged, because links can carry private tokens.

### Reading the page

selectolax (MIT licence) parses the HTML. We take the page's main part
(`<main>`, or a single `<article>`, or the body) and leave out menus,
footers, forms and scripts. Headings become section headings, as in Markdown.

Before that, the HTML is rebuilt with Python's own `html.parser`: plain tags,
three attributes, at most 512 levels of nesting (the help pages we tried go
down to 41) and at most 200,000 tags and pieces of text (they have up to
4,000 tags). Without this step, a page well under 2 MB kept the parser
busy for over a minute.

The page's title becomes the document's name, without the site's name when
the page's main heading shows where it ends, and cut at 80 characters. A page
without a title is named after its host and path.

### Refreshing

Re-index downloads the page again. The document keeps its last good version,
its title and its sections, until the new version is complete. If the
download fails, the document stays Ready and shows why the refresh failed.
The service doesn't retry a failed download by itself: a person presses
Retry, so we never keep knocking on someone else's site.

## Options considered

| Option | Why not |
| --- | --- |
| trafilatura for the main text | Well known and Apache 2.0, but it installs 13 packages, one of them (`regex`) under a licence our rule doesn't allow. On 6 public help pages our reader found 89% to 100% of the text trafilatura found, so it wasn't clearly better. |
| A list of blocked addresses | Easy to get wrong. We allow only public addresses instead, so a range nobody thought of is refused. |
| Checking the address, then letting the HTTP library connect by name | The library looks the name up again, which is the gap DNS rebinding uses. |
| Following links (a crawler) | Needs robots.txt handling, a queue per site and much more CPU. One page at a time covers a help centre of this size. |
| A headless browser, for pages built by scripts | Far too big for a free function. Those pages fail with a clear message that suggests saving them as a PDF. |

## Consequences

- Pages that need a sign-in, or whose text only appears once scripts run,
  can't be imported.
- A page that changes stays as it was until someone presses Re-index.
- A web page uses no file storage. Backups hold its text and address.
- The end-to-end tests need a page on a private address. One exact address
  can be allowed for them with `INGEST_DEV_PAGE_ORIGIN`, and the service
  refuses to start with that setting outside development.
