const CHAPTERS = window.FLASHCARD_CHAPTERS || [];

/**
 * Exponential decay per chapter back in Test mode.
 * Chapter N has weight 1.0, Chapter N-1 has 0.55, Chapter N-2 has 0.55^2, etc.
 * Weighting by chapter (rather than per-word) ensures a larger earlier chapter
 * never overwhelms a smaller current chapter.
 */
const TEST_CHAPTER_DECAY = 0.55;

/**
 * Return a new Fisher-Yates shuffled copy of `items`.
 * Optionally avoids placing `avoidFirst` at index 0 so back-to-back repeats
 * do not occur across a reshuffle boundary.
 */
function shuffleDeck(items, avoidFirst = null) {
  const deck = [...items];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  if (avoidFirst !== null && deck.length > 1 && deck[0] === avoidFirst) {
    const swapIdx = 1 + Math.floor(Math.random() * (deck.length - 1));
    [deck[0], deck[swapIdx]] = [deck[swapIdx], deck[0]];
  }

  return deck;
}

const appState = {
  view: "menu", // "menu" | "study"
  mode: "focus", // "focus" | "test"
  chapterNumber: 1,

  // Focus mode state
  focusDeck: [],
  focusIndex: 0,
  focusRound: 1,

  // Test mode (endless weighted sampling) state
  testChapters: [], // [{ number, words, weight, bag, lastWord }]
  testTotalWords: 0,
  testHistory: [], // [{ word, chapterNumber }]
  testIndex: 0,
  testSeenKeys: new Set(),
  testAllSeenAnnounced: false,
};

// DOM references
const menuViewEl = document.getElementById("menu-view");
const studyViewEl = document.getElementById("study-view");
const menuSummaryEl = document.getElementById("menu-summary");
const chapterFilterEl = document.getElementById("chapter-filter");
const chapterListEl = document.getElementById("chapter-list");

const menuBtn = document.getElementById("menu-btn");
const modeBadgeEl = document.getElementById("mode-badge");
const sessionTitleEl = document.getElementById("session-title");
const roundBadgeEl = document.getElementById("round-badge");
const progressTextEl = document.getElementById("progress-text");
const progressFillEl = document.getElementById("progress-fill");
const progressTrackEl = document.getElementById("progress-track");

const cardEl = document.getElementById("flashcard");
const cardChapterEl = document.getElementById("card-chapter");
const wordEl = document.getElementById("card-word");
const statusBannerEl = document.getElementById("status-banner");
const nextBtn = document.getElementById("next-btn");
const prevBtn = document.getElementById("prev-btn");
const shuffleBtn = document.getElementById("shuffle-btn");
const shuffleBtnLabelEl = document.getElementById("shuffle-btn-label");

let transitionTimer = null;
let statusTimer = null;

function clearStatus() {
  window.clearTimeout(statusTimer);
  statusBannerEl.classList.remove("is-visible");
}

function showStatus(message) {
  window.clearTimeout(statusTimer);
  statusBannerEl.textContent = message;
  statusBannerEl.classList.add("is-visible");
  statusTimer = window.setTimeout(() => {
    statusBannerEl.classList.remove("is-visible");
  }, 2400);
}

function getChapterByNumber(chapterNumber) {
  return CHAPTERS.find((ch) => ch.number === chapterNumber) || CHAPTERS[0];
}

/* ==========================================================================
   Menu rendering
   ========================================================================== */

function formatPreviewWord(word) {
  return word.replace(/\n+/g, " / ");
}

function renderMenu(filterQuery = "") {
  const totalWords = CHAPTERS.reduce((sum, ch) => sum + ch.words.length, 0);
  menuSummaryEl.textContent = `${CHAPTERS.length} chapters · ${totalWords} words`;

  const query = filterQuery.trim().toLowerCase();
  const filtered = query
    ? CHAPTERS.filter((ch) => {
        const numStr = String(ch.number);
        const label = `chapter ${numStr}`;
        if (numStr === query || label.includes(query)) return true;
        if (/^\d+$/.test(query)) return numStr.includes(query);
        return ch.words.some((w) => w.toLowerCase().includes(query));
      })
    : CHAPTERS;

  chapterListEl.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "chapter-empty";
    empty.textContent = `No chapters matching "${filterQuery.trim()}".`;
    chapterListEl.append(empty);
    return;
  }

  filtered.forEach((chapter) => {
    const card = document.createElement("article");
    card.className = "chapter-card";

    const top = document.createElement("div");
    top.className = "chapter-card-top";

    const title = document.createElement("h2");
    title.className = "chapter-card-title";
    title.textContent = `Chapter ${chapter.number}`;

    const count = document.createElement("span");
    count.className = "chapter-card-count";
    count.textContent = `${chapter.words.length} words`;

    top.append(title, count);

    const preview = document.createElement("p");
    preview.className = "chapter-preview";
    preview.textContent = chapter.words.map(formatPreviewWord).join(", ");

    const actions = document.createElement("div");
    actions.className = "chapter-actions";

    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.id = `chapter-${chapter.number}-focus-btn`;
    focusBtn.className = "btn btn-chapter btn-chapter-focus";
    focusBtn.textContent = "Focus";
    focusBtn.addEventListener("click", () => startSession(chapter.number, "focus"));

    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.id = `chapter-${chapter.number}-test-btn`;
    testBtn.className = "btn btn-chapter btn-chapter-test";
    testBtn.textContent =
      chapter.number === 1 ? "Test" : `Test Ch 1–${chapter.number}`;
    testBtn.addEventListener("click", () => startSession(chapter.number, "test"));

    actions.append(focusBtn, testBtn);
    card.append(top, preview, actions);
    chapterListEl.append(card);
  });
}

/* ==========================================================================
   Test mode weighted sampling
   ========================================================================== */

function initTestBags(maxChapterNumber) {
  const included = CHAPTERS.filter((ch) => ch.number <= maxChapterNumber);
  const maxIndex = included.length - 1;

  appState.testChapters = included.map((ch, idx) => ({
    number: ch.number,
    words: [...ch.words],
    weight: Math.pow(TEST_CHAPTER_DECAY, maxIndex - idx),
    bag: shuffleDeck(ch.words),
    lastWord: null,
  }));

  appState.testTotalWords = included.reduce((sum, ch) => sum + ch.words.length, 0);
  appState.testHistory = [];
  appState.testIndex = 0;
  appState.testSeenKeys = new Set();
  appState.testAllSeenAnnounced = false;
}

function pickWeightedChapter() {
  const pool = appState.testChapters;
  const totalWeight = pool.reduce((sum, ch) => sum + ch.weight, 0);
  let roll = Math.random() * totalWeight;

  for (let i = 0; i < pool.length; i += 1) {
    roll -= pool[i].weight;
    if (roll <= 0) {
      return pool[i];
    }
  }

  return pool[pool.length - 1];
}

function drawNextTestCard() {
  const prevCard = appState.testHistory[appState.testHistory.length - 1] || null;
  const chapterBucket = pickWeightedChapter();

  if (chapterBucket.bag.length === 0) {
    const avoid =
      prevCard && prevCard.chapterNumber === chapterBucket.number
        ? prevCard.word
        : chapterBucket.lastWord;
    chapterBucket.bag = shuffleDeck(chapterBucket.words, avoid);
  }

  // Extra guard so we never show the exact same word back-to-back
  if (
    prevCard &&
    chapterBucket.bag.length > 1 &&
    chapterBucket.bag[0] === prevCard.word
  ) {
    const swapIdx = 1 + Math.floor(Math.random() * (chapterBucket.bag.length - 1));
    [chapterBucket.bag[0], chapterBucket.bag[swapIdx]] = [
      chapterBucket.bag[swapIdx],
      chapterBucket.bag[0],
    ];
  }

  const word = chapterBucket.bag.shift();
  chapterBucket.lastWord = word;

  const entry = { word, chapterNumber: chapterBucket.number };
  appState.testHistory.push(entry);
  appState.testSeenKeys.add(`${entry.chapterNumber}:${entry.word}`);

  return entry;
}

/* ==========================================================================
   Session lifecycle & rendering
   ========================================================================== */

function showMenuView() {
  window.clearTimeout(transitionTimer);
  clearStatus();
  appState.view = "menu";
  studyViewEl.hidden = true;
  menuViewEl.hidden = false;
}

function startSession(chapterNumber, mode, { pushHistory = true } = {}) {
  window.clearTimeout(transitionTimer);
  clearStatus();

  appState.view = "study";
  appState.chapterNumber = chapterNumber;
  appState.mode = mode;

  if (mode === "focus") {
    const chapter = getChapterByNumber(chapterNumber);
    appState.focusDeck = shuffleDeck(chapter.words);
    appState.focusIndex = 0;
    appState.focusRound = 1;
    modeBadgeEl.textContent = "Focus";
    modeBadgeEl.classList.remove("mode-badge--test");
    sessionTitleEl.textContent = `Chapter ${chapter.number}`;
    shuffleBtnLabelEl.textContent = "Shuffle";
  } else {
    initTestBags(chapterNumber);
    drawNextTestCard();
    modeBadgeEl.textContent = "Test · Endless";
    modeBadgeEl.classList.add("mode-badge--test");
    sessionTitleEl.textContent =
      chapterNumber === 1 ? "Chapter 1" : `Chapters 1–${chapterNumber}`;
    shuffleBtnLabelEl.textContent = "Reshuffle";
  }

  menuViewEl.hidden = true;
  studyViewEl.hidden = false;

  if (pushHistory && window.history && window.history.pushState) {
    window.history.pushState({ view: "study", chapterNumber, mode }, "");
  }

  renderCard({ animate: false });
}

function getCurrentCard() {
  if (appState.mode === "focus") {
    return {
      word: appState.focusDeck[appState.focusIndex],
      chapterNumber: appState.chapterNumber,
    };
  }
  return appState.testHistory[appState.testIndex];
}

function renderCard({ animate = false, direction = "next" } = {}) {
  const current = getCurrentCard();
  if (!current) return;

  const applyContent = () => {
    const isMultiline = current.word.includes("\n") || current.word.length > 22;
    wordEl.textContent = current.word;
    wordEl.classList.toggle("card-word--multiline", isMultiline);
    wordEl.classList.toggle("card-word--long", !isMultiline && current.word.length > 10);
    cardChapterEl.textContent = `Chapter ${current.chapterNumber}`;

    if (appState.mode === "focus") {
      const position = appState.focusIndex + 1;
      const total = appState.focusDeck.length;

      cardEl.setAttribute(
        "aria-label",
        `Chapter ${current.chapterNumber}, card ${position} of ${total}: ${current.word}. Tap for next card.`
      );
      roundBadgeEl.textContent = `Round ${appState.focusRound}`;
      progressTextEl.textContent = `${position} / ${total}`;
      progressFillEl.style.width = `${(position / total) * 100}%`;
      progressTrackEl.setAttribute("aria-valuenow", String(position));
      progressTrackEl.setAttribute("aria-valuemax", String(total));
      prevBtn.disabled = appState.focusIndex === 0;
    } else {
      const cardNumber = appState.testIndex + 1;
      const seenCount = appState.testSeenKeys.size;
      const totalPool = appState.testTotalWords;

      cardEl.setAttribute(
        "aria-label",
        `Test card ${cardNumber}, from Chapter ${current.chapterNumber}: ${current.word}. Tap for next card.`
      );
      roundBadgeEl.textContent = `Card ${cardNumber}`;
      progressTextEl.textContent = `${seenCount} / ${totalPool} seen`;
      progressFillEl.style.width = `${(seenCount / totalPool) * 100}%`;
      progressTrackEl.setAttribute("aria-valuenow", String(seenCount));
      progressTrackEl.setAttribute("aria-valuemax", String(totalPool));
      prevBtn.disabled = appState.testIndex === 0;
    }
  };

  if (!animate) {
    applyContent();
    return;
  }

  window.clearTimeout(transitionTimer);
  cardEl.classList.remove("is-entering", "is-leaving-next", "is-leaving-prev");
  const leaveClass = direction === "prev" ? "is-leaving-prev" : "is-leaving-next";
  cardEl.classList.add(leaveClass);

  transitionTimer = window.setTimeout(() => {
    applyContent();
    cardEl.classList.remove(leaveClass);
    void cardEl.offsetWidth;
    cardEl.classList.add("is-entering");
  }, 130);
}

function goNext() {
  if (appState.view !== "study") return;

  if (appState.mode === "focus") {
    const chapter = getChapterByNumber(appState.chapterNumber);
    const currentWord = appState.focusDeck[appState.focusIndex];

    if (appState.focusIndex < appState.focusDeck.length - 1) {
      clearStatus();
      appState.focusIndex += 1;
    } else {
      appState.focusRound += 1;
      appState.focusDeck = shuffleDeck(chapter.words, currentWord);
      appState.focusIndex = 0;
      showStatus(`Round ${appState.focusRound} · Deck reshuffled`);
    }
  } else {
    clearStatus();
    if (appState.testIndex < appState.testHistory.length - 1) {
      appState.testIndex += 1;
    } else {
      drawNextTestCard();
      appState.testIndex = appState.testHistory.length - 1;

      if (
        !appState.testAllSeenAnnounced &&
        appState.testSeenKeys.size === appState.testTotalWords
      ) {
        appState.testAllSeenAnnounced = true;
        showStatus(`All ${appState.testTotalWords} words seen · Keep going!`);
      }
    }
  }

  renderCard({ animate: true, direction: "next" });
}

function goPrev() {
  if (appState.view !== "study") return;

  if (appState.mode === "focus") {
    if (appState.focusIndex === 0) return;
    clearStatus();
    appState.focusIndex -= 1;
  } else {
    if (appState.testIndex === 0) return;
    clearStatus();
    appState.testIndex -= 1;
  }

  renderCard({ animate: true, direction: "prev" });
}

function reshuffleNow() {
  if (appState.view !== "study") return;

  if (appState.mode === "focus") {
    const chapter = getChapterByNumber(appState.chapterNumber);
    const currentWord = appState.focusDeck[appState.focusIndex];
    appState.focusDeck = shuffleDeck(chapter.words, currentWord);
    appState.focusIndex = 0;
    showStatus("Deck shuffled");
  } else {
    const prevWord = appState.testHistory[appState.testIndex]?.word || null;
    initTestBags(appState.chapterNumber);
    // Avoid immediately repeating the word currently on screen
    appState.testChapters.forEach((ch) => {
      ch.bag = shuffleDeck(ch.words, prevWord);
    });
    drawNextTestCard();
    showStatus("Test deck reshuffled");
  }

  renderCard({ animate: true, direction: "next" });
}

/* ==========================================================================
   Event listeners
   ========================================================================== */

menuBtn.addEventListener("click", () => {
  if (window.history && window.history.state && window.history.state.view === "study") {
    window.history.back();
  } else {
    showMenuView();
  }
});

window.addEventListener("popstate", (event) => {
  const state = event.state;
  if (state && state.view === "study") {
    startSession(state.chapterNumber, state.mode, { pushHistory: false });
  } else {
    showMenuView();
  }
});

nextBtn.addEventListener("click", goNext);
cardEl.addEventListener("click", goNext);
prevBtn.addEventListener("click", goPrev);
shuffleBtn.addEventListener("click", reshuffleNow);

chapterFilterEl.addEventListener("input", (event) => {
  renderMenu(event.target.value);
});

document.addEventListener("keydown", (event) => {
  if (appState.view !== "study") return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  if (event.key === "ArrowRight") {
    event.preventDefault();
    goNext();
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    goPrev();
  } else if (event.key === " " && document.activeElement === document.body) {
    event.preventDefault();
    goNext();
  } else if (event.key === "Escape") {
    event.preventDefault();
    menuBtn.click();
  }
});

// Initialize Menu
renderMenu();
