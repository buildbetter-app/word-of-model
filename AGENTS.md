# AGENTS.md

Instructions for coding agents working in this repository.

## Working here

- `docs/spec.md` governs behavior. Change it in the same pull request as the code it describes.
- Before you propose a change, run `pnpm typecheck`, `pnpm check:strings`, `pnpm test:parsers`, `pnpm build`, `pnpm check:bundle`, `pnpm smoke:service` and `pnpm e2e`.
- This repository is public. Do not add code, data, host names, file paths or people's names from anywhere else.

## Writing what people and agents read

These rules cover every surface a reader sees: the landing page (`packages/contract/src/landing.ts`), CLI output and help, MCP tool and parameter descriptions, `/v1/vocab`, the README and `docs/`.

Every element needs a job. It tells the reader what this is, where they are, what state something is in, or what to do next. If an element does none of those, remove it.

### Smells

1. **Decoration with no job.** Gradient or animated borders, glows, blur, parallax, background blobs. The landing page is static: no scripts, web fonts or images, and its Content Security Policy blocks them. Nothing on it moves.
2. **Eyebrows.** Small uppercase or monospace labels above headings, such as `01 // OVERVIEW`. A heading that names its section needs nothing above it. Use monospace only for text the reader types or copies: commands, URLs, ids.
3. **Leaked context.** Copy that describes how the project was built, the brief you were given, or a constraint the reader does not care about: "Built with Hono", "no mocks", "fully type-safe". This includes internal field names used as labels. Say what the reader can do and what they need in order to do it.
4. **Fake status.** `LIVE`, `ONLINE`, `VERIFIED`, pulsing dots. Show a state only when it can differ from the normal one and the reader would act on it. Service health is a link to `/v1/status`, not a badge.
5. **The default palette.** Indigo or violet accents, diagonal gradients. The page uses system colors (`Canvas`, `CanvasText`, `LinkText`), follows the reader's light or dark setting, and has no other accent.
6. **The over-corrected look.** Cream paper backgrounds, editorial serifs paired with monospace, terracotta or sage accents. Match the medium: this is reference material for developers.
7. **Boxes as structure.** Cards, cards inside cards, grids of identical bordered tiles, tabs sticking out of containers. Use headings, spacing and lists.
8. **Emoji** in headings, links, buttons, CLI output or tool descriptions.
9. **Marketing copy.** Elevate, supercharge, unleash, seamless, powerful, cutting-edge, empower, unlock; "not just X, it's Y"; several slogans in a row; a sentence that repeats the label next to it; a disabled control whose label is an instruction. Write literal sentences with concrete nouns and verbs. "Lists models, harnesses and benchmark results" beats "Unlock the power of model intelligence".

### Before you merge a change that people or agents read

| Check | Passes when |
| --- | --- |
| Job | Each element shows state or hierarchy, or leads to an action. |
| Copy | It is literal and specific, and it is about the reader's task. |
| Leakage | It contains no implementation detail, prompt wording or internal field name the reader does not need. |
| Status | Indicators appear only for states that vary and matter. |
| Structure | Headings, spacing and lists carry the layout, not containers. |
| Icons | There are none unless they carry meaning a word cannot. Never emoji. |

If an element exists only to show that someone knew how to make it, delete it.

Adapted from [LLM UI Smells](https://gist.github.com/birep/bb865b2799d3f86d55fde62d7911afbb).
