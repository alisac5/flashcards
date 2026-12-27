# Flashcards

A lightweight, mobile-friendly static flashcards web app hosted on GitHub Pages.

## Live App

Once GitHub Pages is enabled for the `main` branch, open:

https://alisac5.github.io/flashcards/

## GitHub Pages Setup (One-Time)

1. Go to **Settings -> Pages** in this repository.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Choose **Branch: `main`** and folder **`/ (root)`**, then click **Save**.
4. Wait ~1 minute for GitHub Pages to publish, then open the URL above on your phone.

## Local Preview (or Testing a PR Before Merging)

Because this is a plain static web app with no build step, you can test any pull request branch locally on your laptop before merging:

```bash
git fetch origin
git checkout <branch-name>
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser (or simply double-click `index.html`). To preview the phone layout in Chrome or Safari, open DevTools and toggle the mobile device toolbar.

## Credits & Licenses

- **Chinese handwriting font (`fonts/wenkai-gb-subset.woff2`):** A webfont subset generated from [LXGW WenKai GB](https://github.com/lxgw/LxgwWenKaiGB) (v1.530, derived from [Klee](https://github.com/fontworks-fonts/Klee) by Fontworks Inc.) covering the 800 characters used in this app. Licensed under the **SIL Open Font License 1.1** (see [`fonts/OFL.txt`](./fonts/OFL.txt)). Renamed to `WenKai GB Subset` to comply with Reserved Font Name requirements; this project is not affiliated with or endorsed by the original font authors.
- **Latin & UI fonts (`Fraunces`, `Plus Jakarta Sans`):** Loaded via [Google Fonts](https://fonts.google.com/) under the **SIL Open Font License 1.1**.
- **Vocabulary & dictionary data (`chapters.js`):**
  - Chapter sequence and character keywords follow *Learning Chinese Characters* by Alison & Laurence Matthews (Tuttle Publishing) via the author-approved AnkiWeb shared deck (`128251318`).
  - Compound word readings and glosses are derived and filtered from [CC-CEDICT](https://cc-cedict.org/wiki/) (MDBG) and [Wiktionary](https://en.wiktionary.org/), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Changes made: filtered to HSK Level A compounds unlockable from the 800 book characters and trimmed to concise flashcard glosses.