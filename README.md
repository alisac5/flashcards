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

## Local Preview

```bash
python3 -m http.server 8000
```

Then visit `http://localhost:8000`.