# Answer test: Stage 4

Written by `pnpm --filter @citedesk/web eval:report` from the saved answers in [answers/](answers/). How it works: [apps/web/evals/README.md](../../../../apps/web/evals/README.md).

## Tuning questions

Used to compare models and choose settings, so these numbers look better than a new question would.

| Model | Asked | Right | Wrong fact | Cut short | Wrongly refused | Section not found | Correctly refused | Unknown figures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemma 4 26B, thinking off | 20 | 17 of 18 (94%) | 1 | 0 | 0 | 0 | 2 of 2 (100%) | 0 |
| Gemma 4 26B, thinking on | 19 | 15 of 17 (88%) | 1 | 0 | 1 | 0 | 2 of 2 (100%) | 0 |
| GLM-4.7-Flash, thinking off | 20 | 17 of 18 (94%) | 1 | 0 | 0 | 0 | 2 of 2 (100%) | 0 |

## Cost and speed

The first word is measured on the server, from the question's arrival to the first checked sentence. The test asks four questions at a time and waits up to four times longer than the app, which gives up on a model after 12 seconds without a word and asks the backup. Cloudflare counts thinking as tokens written.

| Model | Questions | Neurons per question | Neurons per answer | Tokens written | List price per 1,000 questions | First word p50 | First word p95 | First word after 12 s | Failed calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemma 4 26B, thinking off | tuning | 14.2 | 14.3 | 41 | $0.16 | 1.3 s | 1.9 s | 0 | 0 |
| Gemma 4 26B, thinking on | tuning | 38.6 | 38.0 | 939 | $0.42 | 13.2 s | 41.2 s | 10 | 7 |
| GLM-4.7-Flash, thinking off | tuning | 9.2 | 9.4 | 48 | $0.10 | 29.3 s | 48.9 s | 11 | 1 |
