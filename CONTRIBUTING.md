# Contributing

Bug reports, ideas and pull requests are welcome. For a bigger change, please open an issue first, so that we can agree on it before you spend time.

If a number looks wrong, open an issue with the shared link of your shape and what you expected. That is the most useful report there is.

## Change something

1. Run the site as the [README](README.md#run-it) says. You don't need any population data.
2. Make the change, and add a test if it affects counting.
3. Run `npm run check`. The same checks run on your pull request.
4. Say in the pull request what you looked at, and on which browser or phone.

## Where things are

| Folder or file | What it does |
|---|---|
| `src/main.ts` | The map, the buttons and the result box |
| `src/draw.ts`, `src/circle.ts`, `src/box.ts` | Drawing shapes |
| `src/link.ts` | Shared links |
| `src/count/` | Counting, in a background worker. `count.ts` does the adding up and `data.ts` loads the files |
| `src/result.ts`, `src/compare.ts` | The words around the number |
| `pipeline/` | Python scripts that turn census and satellite data into the site's files |
| `worker/` | Settings for publishing those files |

## What we care about

- **The number comes first.** It shows as one plain figure. How sure we are goes under Details.
- **It's right, or says why not.** Changes to counting must pass `src/count/accuracy.test.ts`, which compares with exact counts.
- **It costs nothing to run.** Everything happens in the visitor's browser, from plain files. Please don't add a server, a paid service or anything that needs a key.
- **It's private.** No accounts, cookies or analytics, and shapes never leave the browser.
- **It works on a phone,** with a slow connection, by keyboard and with a screen reader.

By contributing, you agree that your work is under the [MIT licence](LICENSE).
