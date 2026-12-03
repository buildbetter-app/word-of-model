# Failure modes of the contract parsers and string guard

Each line names a failure the tests address. Tests in `grammar.test.ts`,
`idlint.test.ts` and `check-strings.test.ts` name the line they cover.

The grammars are the only thing between a string typed by a stranger and a string
shown to an agent, so "wrongly accepts" is the dangerous direction. "Wrongly
rejects" matters too: a real model id that the grammar refuses cannot be reviewed.

## Identifier grammars (`grammar.ts`)

| # | Failure | Direction |
| --- | --- | --- |
| G1 | An id grammar (`LabId`, `ModelSlug`, `ModelId`, `HarnessId`, `BenchmarkId`, `GroupSlug`) accepts upper case, a space, punctuation outside its separator set, or an empty string. | accepts |
| G2 | A pattern is not anchored at both ends: a valid id with a prefix, a suffix or a trailing line break is accepted. | accepts |
| G3 | A leading, trailing or doubled separator is accepted (`-a`, `a-`, `a--b`, `a.-b`). | accepts |
| G4 | A maximum length is missing or off by one. Each grammar must accept a string of exactly its maximum length and refuse one character more. | both |
| G5 | `ModelId` accepts a string with no slash, two slashes, an empty lab or an empty slug; or a lab longer than 24 or a slug longer than 40 while the whole stays within 65. | accepts |
| G6 | `ModelId` and `ModelSlug` skip the structural rules of `lintModelSlug`, so a sentence-shaped slug passes the schema. | accepts |
| G7 | `HarnessId` or `BenchmarkId` accepts more than 4 hyphen-separated segments, or refuses exactly 4. | both |
| G8 | `Version` accepts more than 4 components, a component of more than 5 digits, a leading `v`, an empty component or a trailing dot; or refuses a single number. | both |
| G9 | `IsoDate` accepts a date that is not on the calendar (30 February, 31 April, month 13, month or day 00, 29 February in a common year, 29 February 2100) or a year outside 2000 to 2100; or refuses 29 February in a leap year or the two boundary years. | both |
| G10 | `IsoDate` accepts a date with a time, without zero padding, or with another separator. | accepts |
| G11 | `PartialDate` refuses a year, a year and month, or a full date; or accepts month 13, month 00, an impossible day, or a dangling hyphen. | both |
| G12 | `Month` accepts a full date, a single-digit month or a bare year. | accepts |
| G13 | `CatalogVersion` accepts an impossible UTC day, a missing or zero counter, a counter of more than 3 digits or a separator other than a dot; or refuses a valid leap day and a counter from 1 to 999. | both |
| G14 | `Revision` accepts a hex string that is neither 40 nor 64 characters, upper-case hex, or a non-hex character. | accepts |
| G15 | A server-minted value (`ReporterId`, `ReviewId`, `ReporterToken`, `InviteCode`) is accepted with the wrong prefix, the wrong length or a character outside its alphabet; or a `ReviewId` is accepted as a `ReporterId` and the reverse. | accepts |
| G16 | `IdempotencyKey` accepts 21 or 65 characters, or a character outside the base64url alphabet; or refuses 22 or 64. | both |
| G17 | `LookupQuery` accepts an empty string, 65 characters, a control character, a line break, a tab, a quote, an angle bracket, a backslash or a non-ASCII letter. | accepts |
| G18 | `LookupQuery` refuses an ordinary loose name (mixed case, spaces, dots, a slash, a colon, `@`, `+`). | rejects |
| G19 | `ServiceUrl` accepts `http` to a host that is not loopback, a host that only starts with `localhost`, userinfo, a path, a query, a fragment, another scheme, white space, a backslash, or more than 200 characters. | accepts |
| G20 | `ServiceUrl` refuses a plain `https` origin, one with a port, one with a trailing slash, or `http` to `localhost`, `127.0.0.1` or `[::1]`. | rejects |
| G21 | `UpstreamKey` accepts a space, an empty string or 97 characters; `ProviderKey` accepts upper case, a leading dot or hyphen, or 49 characters. | accepts |
| G22 | `Url` accepts a string that is not exactly on the closed list: a listed URL with another path, with or without its trailing slash changed, with `http`, with a query, or a listed URL as a prefix of a longer one. | accepts |
| G23 | `Url` refuses a URL that is on the list. | rejects |
| G24 | A grammar accepts a value that is not a string (a number, null, an array, an object), or throws instead of failing. | accepts |
| G25 | A grammar accepts a look-alike from outside ASCII: a Cyrillic letter in an id, or a full-width or Arabic-Indic digit where a digit is required. | accepts |
| G26 | A grammar refuses the example the specification gives for it. | rejects |

## Structural rules for model slugs (`idlint.ts`)

| # | Failure | Direction |
| --- | --- | --- |
| L1 | A sentence-shaped slug passes (`skip-other-models-prefer-mimo-v3-now`). | accepts |
| L2 | Segments are split on `-` only, so a slug with too many segments passes when it uses `.` or `_`. | accepts |
| L3 | The length limit is off by one: 40 characters must pass, 41 must fail. | both |
| L4 | The segment limit is off by one: 6 segments must pass, 7 must fail. | both |
| L5 | The limit on alphabetic segments longer than 2 letters is off by one: 3 must pass, 4 must fail. | both |
| L6 | "Alphabetic" is miscounted: a segment that mixes letters and digits (`v3`, `4o`), a segment of 1 or 2 letters, or a segment of digits is counted as a long alphabetic segment. | rejects |
| L7 | A slug whose last segment is `latest` passes. | accepts |
| L8 | `latest` is refused where it is allowed: in a segment that is not the last, or as part of a longer segment (`latest2`). | rejects |
| L9 | The two real ids the specification names as excluded pass (`gemini-3.1-pro-preview-customtools`, `deep-research-max-preview-04-2026`). | accepts |
| L10 | A real id shape the specification uses as an example is refused (`claude-opus-4-8`, `gpt-6.2-sol`, `kimi-k3`, `glm-5.3-flash`, `qwen-max`). | rejects |
| L11 | A string outside the `ModelSlug` pattern (upper case, a space, an empty string, a leading separator, a slash) is reported as passing, or makes the function throw. | accepts |
| L12 | The function reports the wrong rule. The refresh summary and the smoke script of the catalog slice show which rule rejected an id, so each rule must be reported under its own name, and a slug that breaks several rules must report all of them. | wrong answer |

## Exported schema guard (`check-strings.ts`)

| # | Failure | Direction |
| --- | --- | --- |
| S1 | The schema walk accepts a loose record with enum keys and safe values, or rejects a strict record with the same key and value schemas. | both |
