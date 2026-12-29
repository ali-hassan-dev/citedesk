# 0009: Let visitors in through seven signed functions, and never with a master key

- Status: accepted
- Decided in: Stage 5 (December 2026)

## Context

Until now everybody who asked a question was signed in, and the database could
check who they were. A visitor on a shop's website has no account. They still
need answers from that shop's documents, and nothing else.

The usual way is to give the web server the database's master key and let its
code decide. Then one mistake in that code opens every workspace. Our web app
has never held that key.

## Decision

### Seven functions that only trust our server's signature

Visitors reach the database through seven functions, and each one does one
thing: look, begin, search, reserve, finish, read a chat, open a source. Our
server signs every call with a secret that the database also has. The first line
of each function checks the signature, and everything it acts on (workspace,
website, visitor, chat) comes from the signed text.

A test in CI holds the seven names. It calls each one with a made-up signature
and expects a refusal. An eighth function that visitors can call turns CI red.

The cost: each new thing a visitor can do needs its own database function, which
is more work than a line of code with a master key.

### Who is asking

| Question | How we know |
| --- | --- |
| Which website? | The browser writes the page's address into the `Origin` header, and a page can't change it. The owner lists the exact addresses. |
| Is that still true? | Our server hands out a pass for one hour. The database checks the widget and the website again with every question. |
| Which visitor? | An HMAC of their address, with a server secret and the date. For IPv6 the first 64 bits, because one person can have billions of addresses. |
| Whose chat? | A random secret in the visitor's tab. We store only its hash. |

A program can send any `Origin`, so the list of websites stops other shops, not
somebody who writes a script. The limits per visitor and per day are for that.

### The chat is our page, in a frame

The shop adds one line of code. It draws the bubble in a shadow root, so the
shop's styles can't break it. The chat itself is a page of ours in a frame: the
shop's page can't read the visitor's questions, and we can't read the shop's
page. They send each other a few small messages, and both check exactly who sent
one. `/widget` is the only page of ours that may be shown in a frame.

### Starter questions with saved answers

The owner picks up to three questions and gets each answer once, through the
same checks as every other answer. Visitors see it at once, and it costs
nothing. The database removes a saved answer as soon as any document of the
workspace changes.

## What we did not choose

- **The master key in the web app.** Less code, but one bug opens every
  workspace.
- **An anonymous login for each visitor.** Supabase offers it. Every visitor
  would become a user in the database, and every existing rule for signed-in
  people would have to be checked again for them.
- **One key per website as a secret.** Anything in a shop's page can be read by
  everybody. So the key only says which widget is meant, and gives no rights.
- **Counting visitors with a cookie.** Browsers block it in frames, and deleting
  it would reset the limit.

## What to know about it

- People behind one address, such as an office, share the limit of 20 questions
  a day.
- The chat's secret lives in the tab. When it closes, the visitor can't open that
  chat again. We delete it after 30 days.
