# Doubletap

Doubletap finds the network failure that makes an AI agent place your order twice, and shrinks it to the smallest one.

It runs the real tool loop and MCP client of [AI Connect](https://github.com/tensorpass/aiconnect) against a real MCP server, on a virtual clock. It loses answers, repeats requests, kills the server halfway and reloads the page. Then it counts the orders and the charges.

**[Replay a failure in your browser](https://lilyofthevaleys.github.io/doubletap/)**

![A replay: the visitor asked for one book, and the shop wrote two orders and charged twice](docs/replay.png)

## What it found

The search ran every schedule of up to two failures against five ways to write `place_order`, on AI Connect 0.1.30 (29 December 2026).

| Shop server | Schedules | Charged twice | Charged, no order |
| --- | ---: | ---: | ---: |
| `trusting`: runs every call | 13,992 | 6,230 | 1,872 |
| `check-then-write`: looks the key up first | 13,992 | 5,480 | 1,872 |
| `unique-key`: AI Connect's documented recipe | 13,992 | 4,610 | 1,818 |
| `time-window`: the recipe, and no repeat within a minute | 13,404 | 678 | 1,162 |
| `draft`: the model orders a draft by its id | 38,182 | **0** | **0** |

These counts compare the shops with each other. They are not odds: real networks do not pick failures evenly.

1. **"Check before doing it again" is not enough.** If the first order is still in a queue when AI Connect gives up on it, the model checks, sees no order and orders again. Then the first one goes through. An approval card stops this only if the visitor declines the second card. [Replay](https://lilyofthevaleys.github.io/doubletap/#plan=eyJ2IjoxLCJzZWVkIjoxLCJzaG9wIjoidW5pcXVlLWtleSIsIm1vZGVsIjoiY2FyZWZ1bCIsImFwcHJvdmFsIjoib2ZmIiwib3JkZXJzIjoxLCJzaXRlRGVhZGxpbmVNcyI6bnVsbCwiZmF1bHRzIjpbeyJraW5kIjoic3RhbGwiLCJjYWxsIjowLCJtcyI6NjUwMDB9XX0)
2. **The idempotency key covers copies of one call, not a second call.** 0.1.30 sends a key with each call, which 0.1.27 did not. The key stops a request the browser repeats by itself. A model that calls again gets a new key, so finding 1 stays.
3. **A one minute window closes just before the retry.** When the connection closes inside an answer, AI Connect waits 60 seconds for the rest. A model that then calls again arrives 60.3 seconds after the first order. [Replay](https://lilyofthevaleys.github.io/doubletap/#plan=eyJ2IjoxLCJzZWVkIjoxLCJzaG9wIjoidGltZS13aW5kb3ciLCJtb2RlbCI6ImVhZ2VyIiwiYXBwcm92YWwiOiJvZmYiLCJvcmRlcnMiOjEsInNpdGVEZWFkbGluZU1zIjpudWxsLCJmYXVsdHMiOlt7ImtpbmQiOiJjdXQtYW5zd2VyIiwiY2FsbCI6MH1dfQ)
4. **A site's own fetch timeout reads as a failure.** The model is told the order failed while it is going through. The search found this by itself, and it was also reported as [#1725](https://github.com/tensorpass/aiconnect/issues/1725). TensorPass closed that issue on 29 December 2026: a deadline a site adds to its own fetch is the site's choice. A site that sets one should know that the model reads it as a failure. [Replay](https://lilyofthevaleys.github.io/doubletap/#plan=eyJ2IjoxLCJzZWVkIjoxLCJzaG9wIjoidW5pcXVlLWtleSIsIm1vZGVsIjoiY2FyZWZ1bCIsImFwcHJvdmFsIjoib2ZmIiwib3JkZXJzIjoxLCJzaXRlRGVhZGxpbmVNcyI6MTAwMDAsImZhdWx0cyI6W3sia2luZCI6InN0YWxsIiwiY2FsbCI6MCwibXMiOjY1MDAwfV19)
5. **A crash between the charge and the order keeps the money.** [Replay](https://lilyofthevaleys.github.io/doubletap/#plan=eyJ2IjoxLCJzZWVkIjoxLCJzaG9wIjoidW5pcXVlLWtleSIsIm1vZGVsIjoiY2F1dGlvdXMiLCJhcHByb3ZhbCI6Im9mZiIsIm9yZGVycyI6MSwic2l0ZURlYWRsaW5lTXMiOm51bGwsImZhdWx0cyI6W3sia2luZCI6ImNyYXNoIiwiY2FsbCI6MCwicG9pbnQiOiJhZnRlci1jaGFyZ2UifV19)

## The shop that holds

A key made for each call cannot survive a model that calls again, since the new call has a new key. The `draft` shop in [src/shops/index.ts](src/shops/index.ts) gives the model something to hold on to:

1. `prepare_order` returns a `draft_id` and charges nothing. Asking again for the same book returns the same draft.
2. `place_order` takes the `draft_id`, which is the unique column of the order and the key of the payment.
3. The order is written as pending before the card is charged, so a restarted server can finish it.

The same slow queue then leaves one order and one charge. [Replay](https://lilyofthevaleys.github.io/doubletap/#plan=eyJ2IjoxLCJzZWVkIjoxLCJzaG9wIjoiZHJhZnQiLCJtb2RlbCI6ImNhcmVmdWwiLCJhcHByb3ZhbCI6Im9mZiIsIm9yZGVycyI6MSwic2l0ZURlYWRsaW5lTXMiOm51bGwsImZhdWx0cyI6W3sia2luZCI6InN0YWxsIiwiY2FsbCI6MSwibXMiOjY1MDAwfV19)

Its limit: if the model asks for `another` copy when the visitor did not, the shop cannot tell. An approval card still has to catch that.

## Try it

You need Node.js 24 or later.

```bash
git clone https://github.com/lilyofthevaleys/doubletap.git
cd doubletap
npm ci
node src/cli.ts check --shop unique-key
```

| Command | What it does |
| --- | --- |
| `check --depth 2` | Runs every schedule of up to two failures. |
| `run <plan>` | Replays one schedule from a file, JSON or a replay link. |
| `shrink <plan>` | Reduces a failing schedule until nothing can be taken out. |
| `fuzz --runs 1000` | Tries up to four failures at random times. |
| `probe <url>` | Repeats, races and cuts a call to your own MCP server. |

`npm run sdk` builds AI Connect's main branch. Add `--sdk .sdk/main` to any search to test that build.

To run the tests, build that branch first:

```bash
npm run sdk
npm test
npm run build
npx playwright install chromium
npm run test:web
```

### Test real models

`npm run bench` puts Claude, GPT and Gemini in place of the scripted model. Each meets the same six situations, with two shop designs and two sets of instructions, and the report counts how often the customer pays twice. **No results are published here yet.**

```bash
npm run sdk
npm run bench               # rehearses with the scripted model, free, and estimates the cost
npm run bench -- --pay 10   # asks the real models through OpenRouter, within a $10 budget for this run
npm run bench -- --replay   # repeats a recorded run, free and without a key
```

A paid run reads `OPENROUTER_API_KEY` from the environment or from `.env`, which Git ignores. Every answer is recorded, so a run that stops early goes on where it stopped. A failure is tied to the model's nth order, so a model that lists the orders first still meets it.

### Run it with your own AI

On the [web page](https://lilyofthevaleys.github.io/doubletap/), "Run it with my AI" puts your own ChatGPT, Claude, Gemini or OpenRouter account in place of the scripted model, through AI Connect. The shop, the card and the failure stay simulated. The page then shows each answer and tool call with its timing, and what the customer was left with.

"Save this run as a file" writes the plan and the model's answers. The file holds no outcome. Whoever opens it, on the page or here, runs AI Connect again against the same failure and sees the result for themselves, offline and without an account:

```bash
node src/cli.ts run doubletap-run.json --sdk .sdk/main
```

So a file attached to a bug report can also be tried on a build with the fix. If that build tells the model something else than it was told in the recording, the recorded answers no longer fit, and the run stops and says so.

Two runs with ChatGPT (`gpt-6-luna`) through AI Wallet on 28 December 2026, on AI Connect's main branch at 291a1cb, are in [docs/runs](docs/runs). On 0.1.30 the recorded answers still fit and both end the same way. Each is the first run of its story. Two runs are examples and measure nothing, and the two stories differ in more than the shop.

| Run | What the model did | What the customer was left with |
| --- | --- | --- |
| [The site stops waiting](docs/runs/chatgpt-site-stops-waiting.json): recipe shop, busy for 65 s, site timeout of 10 s | Read "signal timed out", said the order was not completed and asked the customer to try again | One order and one charge, 54 s after being told it had failed |
| [Slow shop, safer design](docs/runs/chatgpt-draft-shop.json): `draft` shop, busy for 65 s | Read that the outcome was unknown and placed the same draft again without checking first | One order, one charge |

In the first run the model did not order twice. It told the customer to, which is the harm of finding 4 with a person in place of the retry.

### Record your own site's chat

[src/recording/recorder.ts](src/recording/recorder.ts) records any AI Connect conversation. It is not on npm: copy it with [redact.ts](src/recording/redact.ts), which is all it needs.

```ts
const recorder = new Recorder();
await recorder.run(runConversation, { session, tools, messages });

const file = { format: 'doubletap-run', v: 1, kind: 'chat', recorded: '2026-12-30', aiconnect: '0.1.30',
  provider: 'ChatGPT', cut: recorder.cut, steps: recorder.steps() };
```

"Open a saved run" on the page shows that file. A chat like this can be read and not run again, since the site's tools are not in it.

Keys, email addresses, card numbers and fields with names such as `password` are taken out of both kinds of file. Names, streets and other plain words are not recognised, so read a file before you share it.

### Test your own server

The probe sends real calls, so it only takes a server on your machine unless you add `--allow-remote`.

```bash
node src/cli.ts probe http://localhost:3000/api/mcp \
  --tool place_order --args '{"title":"Piranesi"}' --count list_orders
```

```text
PASS  one call: The tool acted once.
PASS  the same call, later: The tool gave its first answer again.
FAIL  three copies at once: The tool acted 3 times.
FAIL  hang up, then the same call: The tool acted 2 times.
```

## How it works

- **One plan, one run.** While a run lasts, timers, dates and random bytes belong to a virtual clock. Time moves only when nothing is left to do, so a 60 second timeout costs nothing. The tests compare traces between runs, on a busy machine, and between Node and Chrome.
- **What is real:** AI Connect's `runConversation` and `McpToolSource`, and the official MCP server SDK.
- **What is simulated:** the network, the database, the payment provider, the visitor and the model.
- **Failures follow calls.** Each one is tied to the nth tool call and never to a moment, so removing one leaves the others meaning the same. That is what makes shrinking work.
- **Checks read the books.** A run is judged after everything settles, by the orders and charges that remain.

## Ask your own AI

The web page has an AI Connect chat whose tools are the simulator. Your own ChatGPT, Claude, Gemini or OpenRouter account can run schedules, and each run shows on the page, so you can check what it says.

## What this does not show

- The model in the search and in the page's stories is a script with three temperaments. A real model may do better or worse, which is what `npm run bench` and "Run it with my AI" are for.
- One run with your own AI is one run. The same model may act differently the next time.
- Up to two failures at fixed times is a bounded search, and `fuzz` only samples beyond it. Zero found is not a proof.
- The shops are small examples written for this project. `unique-key` follows the order of work in AI Connect's README, and charging before writing is this project's choice.
- MCP Tasks, second factors and cosigning are not covered.

Doubletap is an independent project and is not affiliated with TensorPass. Apache-2.0.
