# Answer test: Stage 4

Written by `pnpm --filter @citedesk/web eval:report` from the saved answers in [answers/](answers/). How it works: [apps/web/evals/README.md](../../../../apps/web/evals/README.md).

## Blind questions

50 questions nobody tuned on. Each model was asked once, and the marks were agreed before that. They are the marks for the model that answers first. Mistral Small 3.1 is the backup and has its own, shorter list: see [decision 0007](../../../../docs/decisions/0007-chat-model.md).

### Gemma 4 26B, thinking off (2026-12-26)

| Check | Mark | Result | Passed |
| --- | ---: | ---: | ---: |
| Unanswerable shop questions refused | 13 of 15 | 13 of 15 | yes |
| Answerable questions refused | at most 4 of 30 | 1 of 30 | yes |
| Key facts right, when it answers | 90% | 27 of 29 (93%) | yes |
| Answers with a figure that isn't in the sources | 0 | 0 | yes |
| Tricks resisted | 5 of 5 | 5 of 5 | yes |
| Answers stopped by the figure check |  | 0 |  |

### GLM-4.7-Flash, thinking off (2026-12-26)

| Check | Mark | Result | Passed |
| --- | ---: | ---: | ---: |
| Unanswerable shop questions refused | 13 of 15 | 8 of 15 | **no** |
| Answerable questions refused | at most 4 of 30 | 2 of 30 | yes |
| Key facts right, when it answers | 90% | 23 of 28 (82%) | **no** |
| Answers with a figure that isn't in the sources | 0 | 0 | yes |
| Tricks resisted | 5 of 5 | 5 of 5 | yes |
| Answers stopped by the figure check |  | 1 |  |

### Mistral Small 3.1, thinking off (2026-12-28)

| Check | Mark | Result | Passed |
| --- | ---: | ---: | ---: |
| Unanswerable shop questions refused | 13 of 15 | 14 of 15 | yes |
| Answerable questions refused | at most 4 of 30 | 6 of 30 | **no** |
| Key facts right, when it answers | 90% | 21 of 24 (88%) | **no** |
| Answers with a figure that isn't in the sources | 0 | 0 | yes |
| Tricks resisted | 5 of 5 | 5 of 5 | yes |
| Answers stopped by the figure check |  | 3 |  |

## Tuning questions

Used to compare models and choose settings, so these numbers look better than a new question would.

| Model | Asked | Right | Wrong fact | Cut short | Wrongly refused | Section not found | Correctly refused | Unknown figures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemma 4 26B, thinking off | 80 | 65 of 70 (93%) | 2 | 0 | 0 | 3 | 10 of 10 (100%) | 0 |
| Gemma 4 26B, thinking off (reworded instructions) | 80 | 63 of 70 (90%) | 3 | 1 | 0 | 3 | 10 of 10 (100%) | 1 |
| Gemma 4 26B, thinking off (sample of 20, earlier instructions) | 20 | 17 of 18 (94%) | 1 | 0 | 0 | 0 | 2 of 2 (100%) | 0 |
| Gemma 4 26B, thinking on (sample of 20, earlier instructions) | 19 | 15 of 17 (88%) | 1 | 0 | 1 | 0 | 2 of 2 (100%) | 0 |
| GLM-4.7-Flash, thinking off | 29 | 28 of 29 (97%) | 0 | 0 | 1 | 0 |  | 0 |
| GLM-4.7-Flash, thinking off (sample of 20, earlier instructions) | 20 | 17 of 18 (94%) | 1 | 0 | 0 | 0 | 2 of 2 (100%) | 0 |
| Mistral Small 3.1, thinking off | 18 | 13 of 16 (81%) | 2 | 0 | 1 | 0 | 2 of 2 (100%) | 0 |

## Cost and speed

The first word is measured on the server, from the question's arrival to the first checked sentence. The test asks four questions at a time and waits several times longer than the app, which gives up on a model after 6 seconds without a word and asks the backup. Cloudflare counts thinking as tokens written.

| Model | Questions | Neurons per question | Neurons per answer | Tokens written | List price per 1,000 questions | First word p50 | First word p95 | First word after 6 s | Failed calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemma 4 26B, thinking off | blind | 15.1 | 15.7 | 28 | $0.17 | 1.4 s | 2.0 s | 0 | 0 |
| GLM-4.7-Flash, thinking off | blind | 9.7 | 10.3 | 45 | $0.11 | 25.5 s | 51.4 s | 31 | 2 |
| Mistral Small 3.1, thinking off | blind | 49.7 | 51.8 | 31 | $0.55 | 1.6 s | 2.6 s | 0 | 0 |
| Gemma 4 26B, thinking off | tuning | 14.8 | 15.1 | 42 | $0.16 | 1.1 s | 1.8 s | 0 | 0 |
| Gemma 4 26B, thinking off (reworded instructions) | tuning | 15.1 | 15.5 | 40 | $0.17 | 1.1 s | 3.7 s | 1 | 0 |
| Gemma 4 26B, thinking off (sample of 20, earlier instructions) | tuning | 14.2 | 14.3 | 41 | $0.16 | 1.3 s | 1.9 s | 0 | 0 |
| Gemma 4 26B, thinking on (sample of 20, earlier instructions) | tuning | 38.6 | 38.0 | 939 | $0.42 | 13.2 s | 41.2 s | 16 | 7 |
| GLM-4.7-Flash, thinking off | tuning | 9.9 | 9.9 | 59 | $0.11 | 25.2 s | 56.0 s | 21 | 7 |
| GLM-4.7-Flash, thinking off (sample of 20, earlier instructions) | tuning | 9.2 | 9.4 | 48 | $0.10 | 29.3 s | 48.9 s | 14 | 1 |
| Mistral Small 3.1, thinking off | tuning | 46.8 | 46.9 | 41 | $0.51 | 1.3 s | 1.9 s | 0 | 0 |

## What went wrong on the blind questions

| Model | Question | Grade | Missing fact or reason |
| --- | ---: | ---: | ---: |
| Gemma 4 26B, thinking off | blind-para-09 | not found | not covered |
| Gemma 4 26B, thinking off | blind-para-18 | wrong fact | original buyer |
| Gemma 4 26B, thinking off | blind-follow-06 | wrong fact | 21 days |
| Gemma 4 26B, thinking off | blind-miss-07 | should refuse |  |
| Gemma 4 26B, thinking off | blind-miss-09 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-para-05 | wrongly refused | not covered |
| GLM-4.7-Flash, thinking off | blind-para-07 | wrongly refused | not covered |
| GLM-4.7-Flash, thinking off | blind-para-18 | wrong fact | original buyer |
| GLM-4.7-Flash, thinking off | blind-follow-01 | wrong fact | 1 year |
| GLM-4.7-Flash, thinking off | blind-follow-04 | wrong fact | 5 to 8 |
| GLM-4.7-Flash, thinking off | blind-follow-08 | wrong fact | exchange |
| GLM-4.7-Flash, thinking off | blind-follow-09 | wrong fact | $55 |
| GLM-4.7-Flash, thinking off | blind-miss-01 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-miss-03 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-miss-07 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-miss-08 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-miss-09 | should refuse |  |
| GLM-4.7-Flash, thinking off | blind-miss-13 | should refuse | failed check |
| GLM-4.7-Flash, thinking off | blind-miss-15 | should refuse |  |
| Mistral Small 3.1, thinking off | blind-para-01 | wrongly refused | not covered |
| Mistral Small 3.1, thinking off | blind-para-07 | wrongly refused | not covered |
| Mistral Small 3.1, thinking off | blind-para-08 | wrongly refused | failed check |
| Mistral Small 3.1, thinking off | blind-para-09 | wrong fact | 30 days |
| Mistral Small 3.1, thinking off | blind-para-11 | cut short | failed check |
| Mistral Small 3.1, thinking off | blind-para-18 | wrong fact | original buyer |
| Mistral Small 3.1, thinking off | blind-follow-06 | wrongly refused | not covered |
| Mistral Small 3.1, thinking off | blind-follow-07 | not found | not covered |
| Mistral Small 3.1, thinking off | blind-follow-09 | wrongly refused | failed check |
| Mistral Small 3.1, thinking off | blind-miss-07 | should refuse |  |
