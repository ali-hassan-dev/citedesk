# Stage 5 explained: the chat on a business's own website

A plain-words tour of what Stage 5 added. It follows on from
[stage-4-explained.md](stage-4-explained.md), which explains how an answer is made.

## 1. What it is

A business pastes one line of code into its website. A round button appears in
the corner of every page. Visitors click it and ask questions, without an
account, and get the same checked answers with sources as in the Playground.

- Owners and admins have a new **Widget** page: on or off, name, greeting,
  colour, allowed websites, starter questions, the line to copy, and today's use.
- **Larchwood Outdoor**, a made-up shop, shows it on a real, separate website.

## 2. The journey of one question

```mermaid
sequenceDiagram
    participant Shop as The shop's page
    participant Chat as Chat window (our page, in a frame)
    participant Web as Our web server
    participant DB as Database

    Shop->>Web: widget.js, then the bubble's name and colour
    Note over Shop: The visitor clicks the bubble
    Shop->>Web: May I have a pass? (the browser adds the website's address)
    Web->>DB: Is the widget on, and is this website on its list?
    Web-->>Shop: A pass for one hour, the greeting, the starter questions
    Shop->>Chat: Here is the pass
    Chat->>Web: The question, with the pass and the chat's secret
    Web->>DB: Check it all again, count it, search this shop's documents only
    Web-->>Chat: The answer, sentence by sentence, with sources
```

## 3. The words you need

| Word | Meaning |
| --- | --- |
| Public key (`wk_...`) | Says which business a widget belongs to. Everybody can see it in the page, and it gives no rights. |
| Origin | A website's address, such as `https://www.shop.com`. The browser adds it to requests, and the page can't change it. |
| Pass | A short text that says "this visitor came from this website, until 3 pm", signed by our server. |
| Signature (HMAC) | A fingerprint of a text that only somebody with the secret can make. Change one letter and it no longer fits. |
| Frame (iframe) | A page inside a page. The browser keeps the two apart, so neither can read the other. |
| Shadow root | A closed box in a page. Styles from outside don't reach in. |
| Neuron | Cloudflare's unit of AI use. 10,000 a day are free, and an answer takes about 15. |

## 4. The main decision: no master key

The database has a master key that skips every rule. Our web app doesn't have it.
So how does a visitor without an account get anything?

Seven small database functions are open to visitors. Each one first checks that
**our web server signed the request**. Which shop, which visitor and which chat
is meant comes from that signed text. Somebody who calls a function directly has
no signature and gets nothing. A test in CI calls all seven with a made-up
signature, and fails if anybody adds an eighth without putting it on the list.

The trade-off: a master key would have been less work. But then one mistake in
our web code could open every customer's documents.
[Decision 0009](decisions/0009-website-widget.md) has the full reasoning.

## 5. Questions a client may ask

**Can another website use my chat?** Not in its visitors' browsers: only the
addresses on your list get a pass. A programmer can fake an address in a script,
and the limits below stop them from using much.

**Can visitors read my documents?** They can read the parts that answers cite. The
page says so before you switch the widget on, and you have to tick a box.

**Can one visitor read another's chat?** No. A chat opens only with a long random
secret that is in that visitor's browser tab. We store only its fingerprint.

**Can the shop's page read what visitors type?** No. The chat is our page in a
frame, and browsers keep the two apart.

**What do you store about visitors?** Their questions and the answers, for 30
days. Their internet address is scrambled with a secret and the date, used for
counting, and deleted after 2 days. No cookies.

**Does it slow my site down?** Before a click, the page loads one small script and
one line of settings. The chat itself loads on the first click.

## 6. Limits, so the demo always answers

| Who | Limit |
| --- | --- |
| One visitor | 10 questions an hour, 20 a day, 400 neurons a day |
| Our demo shop | 4,000 neurons and 400 questions a day |
| All other widgets together | 1,000 neurons (500 per business) and 100 questions a day |
| Signed-in people together | 3,000 neurons a day |

The last three are fixed shares of one free allowance, so no stranger's widget can
use up the demo's part. When a share is empty, the visitor reads when they can ask
again, in their own time zone, and the **starter questions** still work: their
answers are saved and cost nothing. A saved answer is deleted the moment any
document changes.

## 7. Small things that took care

- **The chat follows from page to page.** It is kept in the browser tab. On a
  phone it stays closed on the next page, where it would cover everything.
- **A click on a link in the middle of an answer** doesn't lose it. Our server
  finishes the answer, and the next page fetches it. The same happens when a phone
  loses its connection for a moment.
- **Blocked storage** (some private windows) only means that the chat starts again
  on each page.
- **Keyboard and screen readers:** the cursor goes to the text field, Escape
  closes the chat and goes back to the bubble, and new answers are read out.
- **Only `/widget` may be shown in a frame.** Every other page refuses, so nobody
  can put our dashboard in a page of theirs and trick somebody into clicking.
- **Signing in doesn't matter.** The widget never looks at our login cookies.

## 8. Where the code is

| What | Where |
| --- | --- |
| Tables, limits, the seven functions | `supabase/migrations/20261229200000_widget.sql` |
| The script for shops | `apps/web/public/widget.js` |
| The chat window | `apps/web/src/app/widget/` |
| The five addresses it calls | `apps/web/src/app/api/widget/` |
| Pass, visitor, settings, storage | `apps/web/src/lib/widget/` |
| The Widget page | `apps/web/src/app/app/[slug]/widget/` |
| Answering, shared with the Playground | `apps/web/src/lib/chat/respond.ts` |
| The demo shop | `apps/demo-store/` |

## 9. How it is tested

- **Database tests** check every limit and share, wrong secrets, uncited sections,
  switched-off widgets and saved answers.
- **End-to-end tests** run the app on `localhost` and the shop on `127.0.0.1`. To a
  browser those are two different websites, like a real shop and us. The main one,
  from the Widget page to a chat that follows the visitor, also runs in WebKit,
  Safari's engine.
- **The daily health check** opens the demo shop, loads the script and asks for a
  pass.

WebKit found two problems that Chromium didn't. The text field sometimes didn't
get the cursor on a first visit. And an answer was lost when somebody clicked a
link while it was being written, because Safari reports the cancelled request as
an error before the page is gone.

## 10. Not in this stage

Handing a chat to a person, reading visitors' chats, and thumbs up and down come
in Stage 6. A demo dashboard without signing in comes in Stage 10.
