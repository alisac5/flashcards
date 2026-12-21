const CHAPTERS = window.FLASHCARD_CHAPTERS || [];

/**
 * Power-law chapter decay in Test mode: w(d) = 1 / (1 + d)^1.2
 * where d = N - c is how many chapters back chapter c is from selected chapter N.
 * Keeps newer chapters dominant while preserving a long tail for older chapters
 * all the way to Chapter 40.
 */
const TEST_POWER_EXPONENT = 1.2;

/**
 * Persistent per-card boost parameters (saved in localStorage).
 * Each Test More tap adds +1.0 (capped at 4.0); each clean pass (in Test or Focus)
 * cools down by -0.5 so a single boost clears completely after the 2nd clean pass.
 */
const BOOST_STEP = 1.0;
const BOOST_MAX = 4.0;
const BOOST_COOLDOWN = 0.5;

const STORAGE_KEYS = {
  cardType: "flashcards.cardType",
  promptMode: "flashcards.promptMode",
  memory: "flashcards.memory.v1",
};

const FIELD_META = {
  english: { label: "English", revealLabel: "Reveal English", shownLabel: "English" },
  chinese: { label: "Character", revealLabel: "Reveal Character", shownLabel: "Character" },
  pinyin: { label: "Pinyin", revealLabel: "Reveal Pinyin", shownLabel: "Pinyin" },
};

/**
 * Given the active prompt field, return the two other fields to offer as Reveal buttons.
 */
function getRevealFields(promptMode) {
  if (promptMode === "chinese") return ["english", "pinyin"];
  if (promptMode === "pinyin") return ["chinese", "english"];
  return ["chinese", "pinyin"];
}

function loadPreference(key, allowed, fallback) {
  try {
    const saved = window.localStorage.getItem(key);
    return allowed.includes(saved) ? saved : fallback;
  } catch {
    return fallback;
  }
}

function savePreference(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (e.g. private browsing)
  }
}

function nowMinutes() {
  return Math.floor(Date.now() / 60000);
}

function loadCardMemory() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.memory);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function saveCardMemory() {
  try {
    window.localStorage.setItem(STORAGE_KEYS.memory, JSON.stringify(cardMemory));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

let cardMemory = loadCardMemory();

function getCardBoost(cardKey) {
  const entry = cardMemory[cardKey];
  return entry && typeof entry.b === "number" && entry.b > 0 ? entry.b : 0;
}

function getCardLastSeen(cardKey) {
  const entry = cardMemory[cardKey];
  return entry && typeof entry.s === "number" ? entry.s : 0;
}

function recordCardSeen(cardKey) {
  const existing = cardMemory[cardKey] || {};
  cardMemory[cardKey] = {
    b: typeof existing.b === "number" ? existing.b : 0,
    s: nowMinutes(),
  };
  saveCardMemory();
}

function setCardBoost(cardKey, boostValue) {
  const clamped = Math.max(0, Math.min(BOOST_MAX, Number(boostValue.toFixed(2))));
  const existing = cardMemory[cardKey] || {};
  cardMemory[cardKey] = {
    b: clamped,
    s: typeof existing.s === "number" && existing.s > 0 ? existing.s : nowMinutes(),
  };
  saveCardMemory();
  return clamped;
}

function coolDownCard(cardKey) {
  const currentBoost = getCardBoost(cardKey);
  if (currentBoost <= 0) return 0;
  const nextBoost = setCardBoost(cardKey, currentBoost - BOOST_COOLDOWN);
  if (nextBoost <= 0 && appState.testScheduledQueue.length > 0) {
    appState.testScheduledQueue = appState.testScheduledQueue.filter(
      (item) => item.card.key !== cardKey
    );
  }
  return nextBoost;
}

function clearCardMemory() {
  cardMemory = {};
  try {
    window.localStorage.removeItem(STORAGE_KEYS.memory);
  } catch {
    // Ignore storage errors
  }
}

function stripToneMarks(text) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Return a new Fisher-Yates shuffled copy of `items`.
 * Optionally avoids placing a card matching `avoidKey` at index 0.
 */
function shuffleDeck(items, avoidKey = null) {
  const deck = [...items];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  if (avoidKey !== null && deck.length > 1 && deck[0].key === avoidKey) {
    const swapIdx = 1 + Math.floor(Math.random() * (deck.length - 1));
    [deck[0], deck[swapIdx]] = [deck[swapIdx], deck[0]];
  }

  return deck;
}

/**
 * Build a chapter bag ordered with a gentle staleness + boost bias plus random jitter.
 * Never-seen or long-unseen cards and boosted cards float earlier in the bag, while
 * preserving lively randomization (and degrading to a uniform shuffle with no history).
 */
function buildStalenessBag(cards, avoidKey = null) {
  const nowMin = nowMinutes();
  const scored = cards.map((card) => {
    const lastSeen = getCardLastSeen(card.key);
    let staleness = 1.0; // Never seen yet
    if (lastSeen > 0) {
      const hoursAgo = Math.max(0, (nowMin - lastSeen) / 60);
      staleness = Math.min(1, Math.log1p(hoursAgo / 12) / Math.log1p(28));
    }
    const boost = Math.min(2, getCardBoost(card.key));
    const score = staleness * 0.65 + boost * 0.45 + Math.random() * 1.15;
    return { card, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const bag = scored.map((entry) => entry.card);

  if (avoidKey !== null && bag.length > 1 && bag[0].key === avoidKey) {
    const swapIdx = Math.min(bag.length - 1, 1 + Math.floor(Math.random() * Math.min(3, bag.length - 1)));
    [bag[0], bag[swapIdx]] = [bag[swapIdx], bag[0]];
  }

  return bag;
}

/**
 * Return the list of card objects for a chapter filtered by cardType.
 * Keys are stable across edits: "<chapter>:<char|comp>:<chinese>:<pinyin>".
 */
function getChapterCards(chapter, cardType) {
  const cards = [];

  if (cardType === "characters" || cardType === "both") {
    (chapter.characters || []).forEach((item) => {
      cards.push({
        key: `${chapter.number}:char:${item.chinese}:${item.pinyin}`,
        english: item.english,
        chinese: item.chinese,
        pinyin: item.pinyin,
        chapterNumber: chapter.number,
        kind: "character",
      });
    });
  }

  if (cardType === "compounds" || cardType === "both") {
    (chapter.compounds || []).forEach((item) => {
      cards.push({
        key: `${chapter.number}:comp:${item.chinese}:${item.pinyin}`,
        english: item.english,
        chinese: item.chinese,
        pinyin: item.pinyin,
        chapterNumber: chapter.number,
        kind: "compound",
      });
    });
  }

  return cards;
}

const appState = {
  view: "menu", // "menu" | "study"
  mode: "focus", // "focus" | "test"
  chapterNumber: 1,

  // Menu preferences
  cardType: loadPreference(
    STORAGE_KEYS.cardType,
    ["characters", "compounds", "both"],
    "both"
  ),
  promptMode: loadPreference(
    STORAGE_KEYS.promptMode,
    ["english", "chinese", "pinyin"],
    "english"
  ),

  // Reveal toggles for the currently shown card
  revealed: {
    english: false,
    chinese: false,
    pinyin: false,
  },

  // Focus mode state
  focusDeck: [],
  focusIndex: 0,
  focusRound: 1,
  focusGraduatedIndices: new Set(),

  // Test mode (endless weighted sampling) state
  testChapters: [], // [{ number, cards, weight, bag, lastKey }]
  testScopeCards: new Map(), // cardKey -> card for all cards in Chapters 1..N
  testTotalCards: 0,
  testHistory: [], // [card]
  testIndex: 0,
  testSeenKeys: new Set(),
  testAllSeenAnnounced: false,
  testScheduledQueue: [], // [{ card, dueAt, sourceIndex }]
  testMarkedHistoryIndices: new Set(), // testIndex values marked in this session
  testMarkSnapshots: new Map(), // testIndex -> previous boost value for lossless undo
  testGraduatedIndices: new Set(), // testIndex values already cooled down
};

// DOM references
const menuViewEl = document.getElementById("menu-view");
const studyViewEl = document.getElementById("study-view");
const menuSummaryEl = document.getElementById("menu-summary");
const memorySummaryEl = document.getElementById("memory-summary");
const resetMemoryBtn = document.getElementById("reset-memory-btn");
const chapterFilterEl = document.getElementById("chapter-filter");
const chapterListEl = document.getElementById("chapter-list");
const cardTypeButtons = document.querySelectorAll("[data-card-type]");
const promptModeButtons = document.querySelectorAll("[data-prompt-mode]");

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
const cardRevealsEl = document.getElementById("card-reveals");
const revealSlot1El = document.getElementById("reveal-slot-1");
const revealSlot1LabelEl = document.getElementById("reveal-slot-1-label");
const revealSlot1ValueEl = document.getElementById("reveal-slot-1-value");
const revealSlot2El = document.getElementById("reveal-slot-2");
const revealSlot2LabelEl = document.getElementById("reveal-slot-2-label");
const revealSlot2ValueEl = document.getElementById("reveal-slot-2-value");
const statusBannerEl = document.getElementById("status-banner");

const reveal1Btn = document.getElementById("reveal-1-btn");
const reveal1LabelEl = document.getElementById("reveal-1-label");
const reveal2Btn = document.getElementById("reveal-2-btn");
const reveal2LabelEl = document.getElementById("reveal-2-label");
const nextBtn = document.getElementById("next-btn");
const secondaryRowEl = document.getElementById("secondary-row");
const prevBtn = document.getElementById("prev-btn");
const prevBtnLabelEl = document.getElementById("prev-btn-label");
const boostBtn = document.getElementById("boost-btn");
const boostBtnLabelEl = document.getElementById("boost-btn-label");
const shuffleBtn = document.getElementById("shuffle-btn");
const shuffleBtnLabelEl = document.getElementById("shuffle-btn-label");

let transitionTimer = null;
let statusTimer = null;
let resetArmedTimer = null;
let isResetArmed = false;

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

function disarmResetButton() {
  window.clearTimeout(resetArmedTimer);
  isResetArmed = false;
  resetMemoryBtn.classList.remove("is-armed");
  resetMemoryBtn.textContent = "Reset";
}

function getChapterByNumber(chapterNumber) {
  return CHAPTERS.find((ch) => ch.number === chapterNumber) || CHAPTERS[0];
}

function resetReveals() {
  appState.revealed.english = false;
  appState.revealed.chinese = false;
  appState.revealed.pinyin = false;
}

/* ==========================================================================
   Menu rendering
   ========================================================================== */

function syncPreferenceButtons() {
  cardTypeButtons.forEach((btn) => {
    const active = btn.dataset.cardType === appState.cardType;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });

  promptModeButtons.forEach((btn) => {
    const active = btn.dataset.promptMode === appState.promptMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });
}

function renderMemoryBar() {
  const entries = Object.values(cardMemory);
  const seenCount = entries.filter((e) => e && e.s > 0).length;
  const boostedCount = entries.filter((e) => e && e.b > 0).length;

  if (seenCount === 0 && boostedCount === 0) {
    memorySummaryEl.textContent = "No saved study memory yet";
    resetMemoryBtn.disabled = true;
    disarmResetButton();
    return;
  }

  const parts = [];
  if (seenCount > 0) parts.push(`${seenCount.toLocaleString()} studied`);
  if (boostedCount > 0) parts.push(`${boostedCount} boosted`);
  memorySummaryEl.textContent = `Saved: ${parts.join(" · ")}`;
  resetMemoryBtn.disabled = false;
}

function formatPreviewValue(card, promptMode) {
  return card[promptMode].replace(/\n+/g, " / ");
}

function formatChapterCountBadge(chapter, cardType) {
  const charCount = (chapter.characters || []).length;
  const compCount = (chapter.compounds || []).length;

  if (cardType === "characters") return `${charCount} chars`;
  if (cardType === "compounds") {
    return compCount === 1 ? "1 compound" : `${compCount} compounds`;
  }
  if (compCount === 0) return `${charCount} chars`;
  return `${charCount} chars · ${compCount} comp`;
}

function renderMenu(filterQuery = chapterFilterEl.value) {
  syncPreferenceButtons();
  renderMemoryBar();

  const totalMatching = CHAPTERS.reduce(
    (sum, ch) => sum + getChapterCards(ch, appState.cardType).length,
    0
  );
  const unitLabel =
    appState.cardType === "characters"
      ? "characters"
      : appState.cardType === "compounds"
        ? "compounds"
        : "cards";
  menuSummaryEl.textContent = `${CHAPTERS.length} chapters · ${totalMatching.toLocaleString()} ${unitLabel}`;

  const query = filterQuery.trim().toLowerCase();
  const queryNoTones = stripToneMarks(query);

  const filtered = query
    ? CHAPTERS.filter((ch) => {
        const numStr = String(ch.number);
        const label = `chapter ${numStr}`;
        if (numStr === query || label.includes(query)) return true;
        if (/^\d+$/.test(query)) return numStr.includes(query);

        const cards = getChapterCards(ch, appState.cardType);
        return cards.some(
          (card) =>
            card.english.toLowerCase().includes(query) ||
            card.chinese.includes(filterQuery.trim()) ||
            stripToneMarks(card.pinyin).includes(queryNoTones)
        );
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

  let cumulativeCount = 0;
  const cumulativeByChapter = new Map();
  CHAPTERS.forEach((ch) => {
    cumulativeCount += getChapterCards(ch, appState.cardType).length;
    cumulativeByChapter.set(ch.number, cumulativeCount);
  });

  filtered.forEach((chapter) => {
    const chapterCards = getChapterCards(chapter, appState.cardType);
    const upToCount = cumulativeByChapter.get(chapter.number) || 0;

    const card = document.createElement("article");
    card.className = "chapter-card";

    const top = document.createElement("div");
    top.className = "chapter-card-top";

    const title = document.createElement("h2");
    title.className = "chapter-card-title";
    title.textContent = `Chapter ${chapter.number}`;

    const count = document.createElement("span");
    count.className = "chapter-card-count";
    count.textContent = formatChapterCountBadge(chapter, appState.cardType);

    top.append(title, count);

    const preview = document.createElement("p");
    preview.className =
      appState.promptMode === "chinese"
        ? "chapter-preview chapter-preview--cjk"
        : "chapter-preview";
    preview.textContent =
      chapterCards.length > 0
        ? chapterCards
            .slice(0, 12)
            .map((c) => formatPreviewValue(c, appState.promptMode))
            .join(appState.promptMode === "chinese" ? " · " : ", ")
        : "No compounds unlocked in Chapter 1";

    const actions = document.createElement("div");
    actions.className = "chapter-actions";

    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.id = `chapter-${chapter.number}-focus-btn`;
    focusBtn.className = "btn btn-chapter btn-chapter-focus";
    focusBtn.textContent = "Focus";
    focusBtn.disabled = chapterCards.length === 0;
    focusBtn.addEventListener("click", () => startSession(chapter.number, "focus"));

    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.id = `chapter-${chapter.number}-test-btn`;
    testBtn.className = "btn btn-chapter btn-chapter-test";
    testBtn.textContent =
      chapter.number === 1 ? "Test" : `Test Ch 1–${chapter.number}`;
    testBtn.disabled = upToCount === 0;
    testBtn.addEventListener("click", () => startSession(chapter.number, "test"));

    actions.append(focusBtn, testBtn);
    card.append(top, preview, actions);
    chapterListEl.append(card);
  });
}

/* ==========================================================================
   Test mode: Power-law weighting + Staleness bags + Persistent Boost pool
   ========================================================================== */

function initTestBags(maxChapterNumber) {
  const included = CHAPTERS.filter((ch) => ch.number <= maxChapterNumber)
    .map((ch) => ({
      number: ch.number,
      cards: getChapterCards(ch, appState.cardType),
    }))
    .filter((ch) => ch.cards.length > 0);

  const scopeCards = new Map();
  included.forEach((ch) => {
    ch.cards.forEach((card) => scopeCards.set(card.key, card));
  });

  appState.testScopeCards = scopeCards;
  appState.testChapters = included.map((ch) => ({
    number: ch.number,
    cards: ch.cards,
    weight: 1 / Math.pow(1 + (maxChapterNumber - ch.number), TEST_POWER_EXPONENT),
    bag: buildStalenessBag(ch.cards),
    lastKey: null,
  }));

  appState.testTotalCards = included.reduce((sum, ch) => sum + ch.cards.length, 0);
  appState.testHistory = [];
  appState.testIndex = 0;
  appState.testSeenKeys = new Set();
  appState.testAllSeenAnnounced = false;
  appState.testScheduledQueue = [];
  appState.testMarkedHistoryIndices = new Set();
  appState.testMarkSnapshots = new Map();
  appState.testGraduatedIndices = new Set();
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

function pickBoostedCard() {
  const recentKeys = new Set(
    appState.testHistory.slice(-2).map((entry) => entry.key)
  );
  const eligible = [];
  let totalWeight = 0;

  appState.testScopeCards.forEach((card, key) => {
    const boost = getCardBoost(key);
    if (boost > 0 && !recentKeys.has(key)) {
      eligible.push({ card, weight: boost });
      totalWeight += boost;
    }
  });

  if (eligible.length === 0) return null;

  // Probability of pulling from persistently boosted cards scales smoothly (~17% to 35%)
  const boostDrawChance = Math.min(0.35, 0.12 + 0.05 * totalWeight);
  if (Math.random() >= boostDrawChance) return null;

  let roll = Math.random() * totalWeight;
  for (let i = 0; i < eligible.length; i += 1) {
    roll -= eligible[i].weight;
    if (roll <= 0) return eligible[i].card;
  }

  return eligible[eligible.length - 1].card;
}

function drawNextTestCard() {
  const prevCard = appState.testHistory[appState.testHistory.length - 1] || null;
  const nextPosition = appState.testHistory.length;

  // 1. Prioritize any due short-term retest from "Test More" (avoiding immediate repeats)
  const dueIdx = appState.testScheduledQueue.findIndex(
    (item) =>
      item.dueAt <= nextPosition &&
      (!prevCard || item.card.key !== prevCard.key || appState.testTotalCards <= 1)
  );

  let card = null;
  if (dueIdx !== -1) {
    card = appState.testScheduledQueue.splice(dueIdx, 1)[0].card;
  }

  // 2. Otherwise occasionally draw from the persistently boosted cards in scope
  if (!card) {
    card = pickBoostedCard();
  }

  // 3. Otherwise draw from power-law weighted, staleness-ordered chapter bags
  if (!card) {
    const chapterBucket = pickWeightedChapter();

    if (chapterBucket.bag.length === 0) {
      const avoid =
        prevCard && prevCard.chapterNumber === chapterBucket.number
          ? prevCard.key
          : chapterBucket.lastKey;
      chapterBucket.bag = buildStalenessBag(chapterBucket.cards, avoid);
    }

    // Extra guard so we never show the exact same card back-to-back
    if (
      prevCard &&
      chapterBucket.bag.length > 1 &&
      chapterBucket.bag[0].key === prevCard.key
    ) {
      const swapIdx = 1 + Math.floor(Math.random() * (chapterBucket.bag.length - 1));
      [chapterBucket.bag[0], chapterBucket.bag[swapIdx]] = [
        chapterBucket.bag[swapIdx],
        chapterBucket.bag[0],
      ];
    }

    card = chapterBucket.bag.shift();
    chapterBucket.lastKey = card.key;
  }

  appState.testHistory.push(card);
  appState.testSeenKeys.add(card.key);
  recordCardSeen(card.key);

  return card;
}

/* ==========================================================================
   Session lifecycle & rendering
   ========================================================================== */

function showMenuView() {
  window.clearTimeout(transitionTimer);
  clearStatus();
  disarmResetButton();
  appState.view = "menu";
  studyViewEl.hidden = true;
  menuViewEl.hidden = false;
  renderMenu();
}

function getCardTypeTag() {
  if (appState.cardType === "characters") return "Characters";
  if (appState.cardType === "compounds") return "Compounds";
  return "All";
}

function startSession(chapterNumber, mode, { pushHistory = true } = {}) {
  window.clearTimeout(transitionTimer);
  clearStatus();
  disarmResetButton();
  resetReveals();

  appState.view = "study";
  appState.chapterNumber = chapterNumber;
  appState.mode = mode;

  if (mode === "focus") {
    const chapter = getChapterByNumber(chapterNumber);
    const cards = getChapterCards(chapter, appState.cardType);
    if (cards.length === 0) return;

    appState.focusDeck = shuffleDeck(cards);
    appState.focusIndex = 0;
    appState.focusRound = 1;
    appState.focusGraduatedIndices = new Set();
    recordCardSeen(appState.focusDeck[0].key);

    modeBadgeEl.textContent = `Focus · ${getCardTypeTag()}`;
    modeBadgeEl.classList.remove("mode-badge--test");
    sessionTitleEl.textContent = `Chapter ${chapter.number}`;
    secondaryRowEl.classList.remove("secondary-row--test");
    boostBtn.hidden = true;
    prevBtnLabelEl.textContent = "Previous";
    shuffleBtnLabelEl.textContent = "Shuffle";
  } else {
    initTestBags(chapterNumber);
    if (appState.testTotalCards === 0) return;

    drawNextTestCard();
    modeBadgeEl.textContent = `Test · ${getCardTypeTag()}`;
    modeBadgeEl.classList.add("mode-badge--test");
    sessionTitleEl.textContent =
      chapterNumber === 1 ? "Chapter 1" : `Chapters 1–${chapterNumber}`;
    secondaryRowEl.classList.add("secondary-row--test");
    boostBtn.hidden = false;
    prevBtnLabelEl.textContent = "Prev";
    shuffleBtnLabelEl.textContent = "Shuffle";
  }

  menuViewEl.hidden = true;
  studyViewEl.hidden = false;

  if (pushHistory && window.history && window.history.pushState) {
    window.history.pushState(
      {
        view: "study",
        chapterNumber,
        mode,
        cardType: appState.cardType,
        promptMode: appState.promptMode,
      },
      ""
    );
  }

  renderCard({ animate: false });
}

function getCurrentCard() {
  if (appState.mode === "focus") {
    return appState.focusDeck[appState.focusIndex] || null;
  }
  return appState.testHistory[appState.testIndex] || null;
}

function renderReveals(card) {
  const [field1, field2] = getRevealFields(appState.promptMode);
  const show1 = appState.revealed[field1];
  const show2 = appState.revealed[field2];

  reveal1LabelEl.textContent = show1
    ? `Hide ${FIELD_META[field1].shownLabel}`
    : FIELD_META[field1].revealLabel;
  reveal1Btn.classList.toggle("is-revealed", show1);
  reveal1Btn.setAttribute("aria-pressed", String(show1));

  reveal2LabelEl.textContent = show2
    ? `Hide ${FIELD_META[field2].shownLabel}`
    : FIELD_META[field2].revealLabel;
  reveal2Btn.classList.toggle("is-revealed", show2);
  reveal2Btn.setAttribute("aria-pressed", String(show2));

  cardRevealsEl.hidden = !show1 && !show2;

  revealSlot1El.hidden = !show1;
  if (show1) {
    revealSlot1LabelEl.textContent = FIELD_META[field1].label;
    revealSlot1ValueEl.textContent = card[field1];
    revealSlot1ValueEl.className = `reveal-item-value reveal-item-value--${field1}`;
  }

  revealSlot2El.hidden = !show2;
  if (show2) {
    revealSlot2LabelEl.textContent = FIELD_META[field2].label;
    revealSlot2ValueEl.textContent = card[field2];
    revealSlot2ValueEl.className = `reveal-item-value reveal-item-value--${field2}`;
  }
}

function formatBoostLevel(boost) {
  return Math.ceil(boost);
}

function renderBoostButton(card) {
  if (appState.mode !== "test") return;

  const isMarkedNow = appState.testMarkedHistoryIndices.has(appState.testIndex);
  const boost = getCardBoost(card.key);
  const level = formatBoostLevel(boost);

  boostBtn.classList.toggle("is-boosted", isMarkedNow);
  boostBtn.setAttribute("aria-pressed", String(isMarkedNow));

  if (isMarkedNow) {
    boostBtnLabelEl.textContent = level > 1 ? `Retest ×${level}` : "Will Retest";
  } else {
    boostBtnLabelEl.textContent = "Test More";
  }
}

function toggleTestMore() {
  if (appState.view !== "study" || appState.mode !== "test") return;
  const current = getCurrentCard();
  if (!current) return;

  const currentIdx = appState.testIndex;
  const isMarkedNow = appState.testMarkedHistoryIndices.has(currentIdx);

  if (isMarkedNow) {
    appState.testMarkedHistoryIndices.delete(currentIdx);
    const prevBoost = appState.testMarkSnapshots.has(currentIdx)
      ? appState.testMarkSnapshots.get(currentIdx)
      : Math.max(0, getCardBoost(current.key) - BOOST_STEP);
    appState.testMarkSnapshots.delete(currentIdx);
    setCardBoost(current.key, prevBoost);

    appState.testScheduledQueue = appState.testScheduledQueue.filter(
      (item) => item.sourceIndex !== currentIdx
    );
    showStatus("Removed extra review");
  } else {
    const prevBoost = getCardBoost(current.key);
    appState.testMarkSnapshots.set(currentIdx, prevBoost);
    appState.testMarkedHistoryIndices.add(currentIdx);
    const nextBoost = setCardBoost(current.key, prevBoost + BOOST_STEP);
    const level = formatBoostLevel(nextBoost);

    // Schedule two short-term retests in the current session (tighter if marked again)
    const baseLen = appState.testHistory.length;
    const firstGap = level >= 2 ? 2 : 3;
    const secondGap = level >= 2 ? 6 : 9;
    appState.testScheduledQueue.push(
      { card: current, dueAt: baseLen + firstGap, sourceIndex: currentIdx },
      { card: current, dueAt: baseLen + secondGap, sourceIndex: currentIdx }
    );
    appState.testScheduledQueue.sort((a, b) => a.dueAt - b.dueAt);

    showStatus(
      level >= 2
        ? `Boosted ×${level} · Saved & coming back in ~${firstGap} cards`
        : `Saved to Test More · Coming back in ~${firstGap} cards`
    );
  }

  renderCard({ animate: false });
}

function renderCard({ animate = false, direction = "next" } = {}) {
  const current = getCurrentCard();
  if (!current) return;

  const applyContent = () => {
    const promptMode = appState.promptMode;
    const promptText = current[promptMode];

    wordEl.textContent = promptText;
    wordEl.className = "card-word";

    if (promptMode === "chinese") {
      wordEl.classList.add("card-word--chinese");
      if (promptText.length >= 3) {
        wordEl.classList.add("card-word--long");
      }
    } else if (promptMode === "pinyin") {
      wordEl.classList.add("card-word--pinyin");
      if (promptText.length > 12) {
        wordEl.classList.add("card-word--long");
      }
    } else {
      const isMultiline = promptText.includes("\n") || promptText.length > 22;
      if (isMultiline) {
        wordEl.classList.add("card-word--multiline");
      } else if (promptText.length > 10) {
        wordEl.classList.add("card-word--long");
      }
    }

    const kindSuffix =
      appState.cardType === "both"
        ? current.kind === "compound"
          ? " · Compound"
          : " · Character"
        : "";
    const boost = getCardBoost(current.key);
    const boostLevel = formatBoostLevel(boost);
    let boostSuffix = "";
    if (boost > 1) {
      boostSuffix = ` · Boosted ×${boostLevel}`;
    } else if (boost > BOOST_COOLDOWN) {
      boostSuffix = " · Boosted";
    } else if (boost > 0) {
      boostSuffix = " · 1 pass left";
    }
    cardChapterEl.textContent = `Chapter ${current.chapterNumber}${kindSuffix}${boostSuffix}`;
    cardChapterEl.classList.toggle("card-chapter--boosted", boost > 0);

    renderReveals(current);
    renderBoostButton(current);

    if (appState.mode === "focus") {
      const position = appState.focusIndex + 1;
      const total = appState.focusDeck.length;

      cardEl.setAttribute(
        "aria-label",
        `Chapter ${current.chapterNumber}, card ${position} of ${total}: ${promptText}. Tap for next card.`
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
      const totalPool = appState.testTotalCards;

      cardEl.setAttribute(
        "aria-label",
        `Test card ${cardNumber}, from Chapter ${current.chapterNumber}: ${promptText}. Tap for next card.`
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

function toggleRevealSlot(slotIndex) {
  if (appState.view !== "study") return;
  const current = getCurrentCard();
  if (!current) return;

  const fields = getRevealFields(appState.promptMode);
  const field = fields[slotIndex];
  if (!field) return;

  appState.revealed[field] = !appState.revealed[field];
  renderReveals(current);
}

function goNext() {
  if (appState.view !== "study") return;
  resetReveals();

  if (appState.mode === "focus") {
    const chapter = getChapterByNumber(appState.chapterNumber);
    const currentCard = appState.focusDeck[appState.focusIndex];

    if (currentCard && !appState.focusGraduatedIndices.has(appState.focusIndex)) {
      appState.focusGraduatedIndices.add(appState.focusIndex);
      coolDownCard(currentCard.key);
    }

    if (appState.focusIndex < appState.focusDeck.length - 1) {
      clearStatus();
      appState.focusIndex += 1;
    } else {
      appState.focusRound += 1;
      appState.focusDeck = shuffleDeck(
        getChapterCards(chapter, appState.cardType),
        currentCard ? currentCard.key : null
      );
      appState.focusIndex = 0;
      appState.focusGraduatedIndices = new Set();
      showStatus(`Round ${appState.focusRound} · Deck reshuffled`);
    }
    const nextCard = appState.focusDeck[appState.focusIndex];
    if (nextCard) recordCardSeen(nextCard.key);
  } else {
    // Cool down a previously boosted card if the user moved past it without tapping Test More
    const leavingIdx = appState.testIndex;
    const leavingCard = appState.testHistory[leavingIdx];
    if (
      leavingCard &&
      !appState.testMarkedHistoryIndices.has(leavingIdx) &&
      !appState.testGraduatedIndices.has(leavingIdx)
    ) {
      appState.testGraduatedIndices.add(leavingIdx);
      coolDownCard(leavingCard.key);
    }

    clearStatus();
    if (appState.testIndex < appState.testHistory.length - 1) {
      appState.testIndex += 1;
    } else {
      drawNextTestCard();
      appState.testIndex = appState.testHistory.length - 1;

      if (
        !appState.testAllSeenAnnounced &&
        appState.testSeenKeys.size === appState.testTotalCards
      ) {
        appState.testAllSeenAnnounced = true;
        showStatus(`All ${appState.testTotalCards} cards seen · Keep going!`);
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
    resetReveals();
    appState.focusIndex -= 1;
  } else {
    if (appState.testIndex === 0) return;
    clearStatus();
    resetReveals();
    appState.testIndex -= 1;
  }

  renderCard({ animate: true, direction: "prev" });
}

function reshuffleNow() {
  if (appState.view !== "study") return;
  resetReveals();

  if (appState.mode === "focus") {
    const chapter = getChapterByNumber(appState.chapterNumber);
    const currentCard = appState.focusDeck[appState.focusIndex];
    appState.focusDeck = shuffleDeck(
      getChapterCards(chapter, appState.cardType),
      currentCard ? currentCard.key : null
    );
    appState.focusIndex = 0;
    appState.focusGraduatedIndices = new Set();
    if (appState.focusDeck[0]) recordCardSeen(appState.focusDeck[0].key);
    showStatus("Deck shuffled");
  } else {
    const prevKey = appState.testHistory[appState.testIndex]?.key || null;
    initTestBags(appState.chapterNumber);
    appState.testChapters.forEach((ch) => {
      ch.bag = buildStalenessBag(ch.cards, prevKey);
    });
    drawNextTestCard();
    showStatus("Session reshuffled");
  }

  renderCard({ animate: true, direction: "next" });
}

/* ==========================================================================
   Event listeners
   ========================================================================== */

cardTypeButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextType = btn.dataset.cardType;
    if (!nextType || nextType === appState.cardType) return;
    appState.cardType = nextType;
    savePreference(STORAGE_KEYS.cardType, nextType);
    renderMenu();
  });
});

promptModeButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextPrompt = btn.dataset.promptMode;
    if (!nextPrompt || nextPrompt === appState.promptMode) return;
    appState.promptMode = nextPrompt;
    savePreference(STORAGE_KEYS.promptMode, nextPrompt);
    renderMenu();
  });
});

resetMemoryBtn.addEventListener("click", () => {
  if (resetMemoryBtn.disabled) return;

  if (!isResetArmed) {
    isResetArmed = true;
    resetMemoryBtn.classList.add("is-armed");
    resetMemoryBtn.textContent = "Confirm reset?";
    window.clearTimeout(resetArmedTimer);
    resetArmedTimer = window.setTimeout(disarmResetButton, 4000);
    return;
  }

  clearCardMemory();
  disarmResetButton();
  renderMemoryBar();
});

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
    if (state.cardType) appState.cardType = state.cardType;
    if (state.promptMode) appState.promptMode = state.promptMode;
    startSession(state.chapterNumber, state.mode, { pushHistory: false });
  } else {
    showMenuView();
  }
});

reveal1Btn.addEventListener("click", () => toggleRevealSlot(0));
reveal2Btn.addEventListener("click", () => toggleRevealSlot(1));
nextBtn.addEventListener("click", goNext);
cardEl.addEventListener("click", goNext);
prevBtn.addEventListener("click", goPrev);
boostBtn.addEventListener("click", toggleTestMore);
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
  } else if (event.key === "1") {
    event.preventDefault();
    toggleRevealSlot(0);
  } else if (event.key === "2") {
    event.preventDefault();
    toggleRevealSlot(1);
  } else if (event.key === "m" || event.key === "M") {
    event.preventDefault();
    toggleTestMore();
  } else if (event.key === "Escape") {
    event.preventDefault();
    menuBtn.click();
  }
});

// Initialize Menu
renderMenu();
