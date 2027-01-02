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

- **Chinese handwriting fonts (`fonts/wenkai-gb-subset.woff2`, `fonts/wenkai-gb-hsk3-ext.woff2`):** Webfont subsets generated from [LXGW WenKai GB](https://github.com/lxgw/LxgwWenKaiGB) (v1.530, derived from [Klee](https://github.com/fontworks-fonts/Klee) by Fontworks Inc.) covering all 800 Book characters and all 3,088 official HSK 3.0 characters. Licensed under the **SIL Open Font License 1.1** (see [`fonts/OFL.txt`](./fonts/OFL.txt)). Renamed (`WenKai GB Subset` / `WenKai GB HSK3`) to comply with Reserved Font Name requirements; this project is not affiliated with or endorsed by the original font authors.
- **Latin & UI fonts (`Fraunces`, `Plus Jakarta Sans`):** Loaded via [Google Fonts](https://fonts.google.com/) under the **SIL Open Font License 1.1**.
- **Vocabulary & dictionary data (`chapters.js`, `hsk3.js`):**
  - Book track chapter sequence and character keywords follow *Learning Chinese Characters* by Alison & Laurence Matthews (Tuttle Publishing) via the author-approved AnkiWeb shared deck (`128251318`).
  - HSK 3.0 (Levels 1–9) character, official handwriting, and word lists are derived from [itsyujay/hsk3-vocabulary](https://github.com/itsyujay/hsk3-vocabulary) (2025/2026 CLEC HSK 3.0 syllabus), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes made: grouped into study units by HSK level and stroke order, and trimmed parenthetical spoilers from English prompts.
  - Compound glosses (Book track) and bound character definitions (HSK 3.0 track) are derived and filtered from [CC-CEDICT](https://cc-cedict.org/wiki/) (MDBG) and [Wiktionary](https://en.wiktionary.org/), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Changes made: filtered and trimmed to concise flashcard glosses.