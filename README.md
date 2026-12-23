# EqualVoice

**An oversight layer for AI-simplified text.** EqualVoice compares an original document (a consent form, a benefits letter, health information) with its easy-read or plain-language version and shows which facts were **lost, blurred or changed**, ranked by **harm to the reader**.

- **Critical:** risks, rights (to refuse, withdraw, appeal), deadlines, money, doses and numbers, conditions and negations, obligations, contacts.
- **Important:** the main point of the document.
- **Acceptable:** details, examples, repetition. Not shown to the editor, so real problems are not buried in noise.

Every flag links to the exact sentence in the original and states the question the reader can no longer answer ("Do I know I can stop taking part at any time?"). A human editor decides. EqualVoice never rewrites the text by itself.

## How it works

1. Split the original into atomic facts, each tied to a verbatim quote (`src/pipeline.ts`).
2. Check each fact against the simplified text: kept, blurred, lost or changed.
3. Rank by harm. Part of the decision is deterministic (`src/rules.ts`: numbers, dates, money, negations, rights and risk words), so it does not rest on a model's opinion alone.

Works with any OpenAI-compatible endpoint. The default is an open-weight Gemma model through Google AI Studio's free API; the same model runs on-premises with Ollama, so sensitive documents never have to leave the organisation.

## Evaluation (honest by design)

`eval/infolossqa.ts` runs on **InfoLossQA** (Trienes et al., ACL 2024; annotations CC BY 4.0): 1,000 human-annotated information-loss items in 104 GPT-4-simplified medical abstracts.

- **Baseline:** the same model with one plain prompt ("list what is missing, vaguer or changed"), `src/baseline.ts`.
- **Split:** first 30 documents by PMCID for development, the other 74 for the reported result. Prompts are tuned on dev only.
- **Metric:** recall of human-annotated loss items (does the method point to the evidence span in the original?), with bootstrap 95% intervals; flags per document; share of flags on annotated spans (a lower bound on precision).
- **Human reference:** two annotators per document; one annotator's items are found by the other's in 58.5% of cases on the test split. Recall numbers should be read against that.

```bash
npm test                      # unit tests, no model needed
npm run data                  # downloads InfoLossQA into data/
EV_API_KEY=... node eval/infolossqa.ts --split dev
```

Or run the `eval` workflow in GitHub Actions with the repository secret `EV_API_KEY`.

Configuration: `EV_BASE_URL`, `EV_MODEL`, `EV_API_KEY`, `EV_JSON_MODE`, `EV_NO_SYSTEM`, `EV_MIN_INTERVAL_MS`. Model responses are cached in `results/cache/` so reruns cost nothing.

## Status

Prototype for the DavosAI Global AI Innovation Challenge 2027. Private.
