const BOOK_CHAPTERS = window.FLASHCARD_CHAPTERS || [];
const APP_VERSION = "12";

let HSK3_CHAPTERS = null;
let hsk3LoadPromise = null;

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
  curriculum: "flashcards.curriculum",
  hskLevel: "flashcards.hskLevel",
  hskHandwriting: "flashcards.hskHandwriting",
  cardType: "flashcards.cardType",
  promptMode: "flashcards.promptMode",
  scratchpad: "flashcards.scratchpad",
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

function isHsk3Track() {
  return appState.curriculum === "hsk3";
}

function getActiveChapters() {
  if (isHsk3Track()) {
    return HSK3_CHAPTERS || [];
  }
  return BOOK_CHAPTERS;
}

function unpackHsk3Raw(rawUnits) {
  return (rawUnits || []).map((u) => ({
    number: u.number,
    level: u.level,
    levelLabel: u.levelLabel,
    unitInLevel: u.unitInLevel,
    unitsInLevel: u.unitsInLevel,
    characters: (u.characters || []).map((t) => ({
      english: t[0],
      chinese: t[1],
      pinyin: t[2],
      handwritten: t[3] === 1,
    })),
    compounds: (u.compounds || []).map((t) => ({
      english: t[0],
      chinese: t[1],
      pinyin: t[2],
    })),
  }));
}

function ensureHsk3Loaded() {
  if (HSK3_CHAPTERS) return Promise.resolve(HSK3_CHAPTERS);
  if (window.FLASHCARD_HSK3_RAW) {
    HSK3_CHAPTERS = unpackHsk3Raw(window.FLASHCARD_HSK3_RAW);
    return Promise.resolve(HSK3_CHAPTERS);
  }
  if (hsk3LoadPromise) return hsk3LoadPromise;

  hsk3LoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `./hsk3.js?v=${APP_VERSION}`;
    script.async = true;
    script.onload = () => {
      if (window.FLASHCARD_HSK3_RAW) {
        HSK3_CHAPTERS = unpackHsk3Raw(window.FLASHCARD_HSK3_RAW);
        resolve(HSK3_CHAPTERS);
      } else {
        hsk3LoadPromise = null;
        reject(new Error("HSK 3.0 data failed to initialize"));
      }
    };
    script.onerror = () => {
      hsk3LoadPromise = null;
      reject(new Error("Failed to load HSK 3.0 syllabus"));
    };
    document.head.appendChild(script);
  });

  return hsk3LoadPromise;
}

/**
 * Return the list of card objects for a chapter/unit filtered by cardType (and
 * optional HSK 3.0 official handwriting list filter).
 * Book keys stay "<chapter>:<char|comp>:<chinese>:<pinyin>" to preserve saved memory;
 * HSK 3.0 keys are prefixed with "hsk3:".
 */
function getChapterCards(chapter, cardType) {
  const cards = [];
  const hsk3 = isHsk3Track();
  const keyPrefix = hsk3 ? "hsk3:" : "";
  const writingOnly = hsk3 && appState.hskHandwriting === "writing";

  if (cardType === "characters" || cardType === "both") {
    (chapter.characters || []).forEach((item) => {
      if (writingOnly && !item.handwritten) return;
      cards.push({
        key: `${keyPrefix}${chapter.number}:char:${item.chinese}:${item.pinyin}`,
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
        key: `${keyPrefix}${chapter.number}:comp:${item.chinese}:${item.pinyin}`,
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
  curriculum: loadPreference(
    STORAGE_KEYS.curriculum,
    ["book", "hsk3"],
    "book"
  ),
  hskLevel: loadPreference(
    STORAGE_KEYS.hskLevel,
    ["1", "2", "3", "4", "5", "6", "7-9", "all"],
    "1"
  ),
  hskHandwriting: loadPreference(
    STORAGE_KEYS.hskHandwriting,
    ["all", "writing"],
    "all"
  ),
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
  scratchpad: loadPreference(
    STORAGE_KEYS.scratchpad,
    ["off", "on"],
    "off"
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
const menuSubtitleEl = document.getElementById("menu-subtitle");
const menuSummaryEl = document.getElementById("menu-summary");
const legendFocusDescEl = document.getElementById("legend-focus-desc");
const legendTestDescEl = document.getElementById("legend-test-desc");
const memorySummaryEl = document.getElementById("memory-summary");
const resetMemoryBtn = document.getElementById("reset-memory-btn");
const handwritingSettingRowEl = document.getElementById("handwriting-setting-row");
const hskLevelBarEl = document.getElementById("hsk-level-bar");
const chapterFilterEl = document.getElementById("chapter-filter");
const chapterListEl = document.getElementById("chapter-list");
const cardTypeButtons = document.querySelectorAll("[data-card-type]");
const promptModeButtons = document.querySelectorAll("[data-prompt-mode]");
const scratchpadButtons = document.querySelectorAll("[data-scratchpad]");
const handwritingButtons = document.querySelectorAll("[data-hw]");
const hskLevelButtons = document.querySelectorAll("[data-hsk-level]");
const curriculumButtons = document.querySelectorAll("[data-curriculum]");

const menuBtn = document.getElementById("menu-btn");
const modeBadgeEl = document.getElementById("mode-badge");
const sessionTitleEl = document.getElementById("session-title");
const roundBadgeEl = document.getElementById("round-badge");
const progressTextEl = document.getElementById("progress-text");
const progressFillEl = document.getElementById("progress-fill");
const progressTrackEl = document.getElementById("progress-track");

const deckStackEl = document.getElementById("deck-stack");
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
const cardHintEl = document.getElementById("card-hint");
const statusBannerEl = document.getElementById("status-banner");

const scratchStageEl = document.getElementById("scratch-stage");
const scratchPadEl = document.getElementById("scratch-pad");
const scratchGuideEl = document.getElementById("scratch-guide");
const scratchGhostEl = document.getElementById("scratch-ghost");
const scratchCanvasEl = document.getElementById("scratch-canvas");
const scratchUndoBtn = document.getElementById("scratch-undo-btn");
const scratchClearBtn = document.getElementById("scratch-clear-btn");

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

/* ==========================================================================
   On-card drawing scratchpad engine
   ========================================================================== */

// Reference coordinate frames matching portrait (320x390) and landscape (500x280) SVG guides
const SCRATCH_FRAMES = {
  portrait: {
    w: 320,
    h: 390,
    boxes: {
      single: { x: 24, y: 68, w: 272, h: 272 },
      double: { x: 10, y: 132, w: 300, h: 144, cellW: 144, gap: 12 },
      wide: { x: 10, y: 138, w: 300, h: 132 },
    },
  },
  landscape: {
    w: 500,
    h: 280,
    boxes: {
      single: { x: 152, y: 44, w: 196, h: 196 },
      double: { x: 38, y: 44, w: 424, h: 196, cellW: 196, gap: 32 },
      wide: { x: 16, y: 60, w: 468, h: 168 },
    },
  },
};
const SCRATCH_INK_COLOR = "#2d241e";

const appShellEl = document.querySelector(".app-shell");
const scratchCtx = scratchCanvasEl ? scratchCanvasEl.getContext("2d") : null;
const scratchState = {
  strokes: [], // Array of { anchor: string, points: Array<{ u, v }> }
  activeStroke: null,
  activePointerId: null,
  cssWidth: 0,
  cssHeight: 0,
  orientation: "portrait",
  refW: SCRATCH_FRAMES.portrait.w,
  refH: SCRATCH_FRAMES.portrait.h,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  ghostMode: "single",
  ghostText: "",
};

function isScratchpadEnabled() {
  return appState.scratchpad === "on";
}

function getScratchFrame() {
  return SCRATCH_FRAMES[scratchState.orientation] || SCRATCH_FRAMES.portrait;
}

function updateScratchTransform(cssWidth, cssHeight) {
  scratchState.cssWidth = cssWidth;
  scratchState.cssHeight = cssHeight;

  const nextOrientation = cssWidth > cssHeight * 1.15 ? "landscape" : "portrait";
  if (nextOrientation !== scratchState.orientation) {
    scratchState.orientation = nextOrientation;
    const nextFrame = getScratchFrame();
    scratchState.refW = nextFrame.w;
    scratchState.refH = nextFrame.h;
    applyScratchGuideClass();
  }

  const scale =
    Math.min(cssWidth / scratchState.refW, cssHeight / scratchState.refH) || 1;
  scratchState.scale = scale;
  scratchState.offsetX = (cssWidth - scratchState.refW * scale) / 2;
  scratchState.offsetY = (cssHeight - scratchState.refH * scale) / 2;
}

/**
 * Returns an isotropic (1:1 aspect ratio) coordinate frame { cx, cy, unit } in
 * CSS pixels for a given stroke anchor. Storing points in unit-box coordinates
 * guarantees drawings never squish or stretch when rotating portrait <-> landscape
 * and stay locked to their respective 田字格 box(es).
 */
function getAnchorTransform(anchor) {
  const { cssWidth, cssHeight, scale, offsetX, offsetY, ghostMode } = scratchState;
  const frame = getScratchFrame();

  if (anchor === "ruled") {
    return {
      cx: cssWidth / 2,
      cy: cssHeight / 2,
      unit: Math.max(40, Math.min(cssWidth, cssHeight)),
    };
  }

  if (anchor === "top-buffer") {
    const activeBox = frame.boxes[ghostMode] || frame.boxes.single;
    const boxTopCss = offsetY + activeBox.y * scale;
    const boxWidthCss = activeBox.w * scale;
    const bufH = Math.max(24, boxTopCss);
    return {
      cx: cssWidth / 2,
      cy: bufH / 2,
      unit: Math.max(24, Math.min(bufH, boxWidthCss * 0.42)),
    };
  }

  if (anchor === "double-left" || anchor === "double-right") {
    const box = frame.boxes.double;
    const cellX = anchor === "double-left" ? box.x : box.x + box.cellW + box.gap;
    return {
      cx: offsetX + (cellX + box.cellW / 2) * scale,
      cy: offsetY + (box.y + box.h / 2) * scale,
      unit: Math.max(24, box.cellW * scale),
    };
  }

  if (anchor === "wide") {
    const box = frame.boxes.wide;
    return {
      cx: offsetX + (box.x + box.w / 2) * scale,
      cy: offsetY + (box.y + box.h / 2) * scale,
      unit: Math.max(24, box.h * scale),
    };
  }

  // Default: "single" square box
  const box = frame.boxes.single;
  return {
    cx: offsetX + (box.x + box.w / 2) * scale,
    cy: offsetY + (box.y + box.h / 2) * scale,
    unit: Math.max(24, box.w * scale),
  };
}

function chooseStrokeAnchor(px, py) {
  if (appState.promptMode === "chinese") return "ruled";

  const { scale, offsetX, offsetY, ghostMode } = scratchState;
  const frame = getScratchFrame();
  const box = frame.boxes[ghostMode] || frame.boxes.single;
  const boxTopCss = offsetY + box.y * scale;

  // Scribbles clearly in the open pinyin buffer above the box(es) stay undistorted in the top buffer
  if (py < boxTopCss - 10) {
    return "top-buffer";
  }

  if (ghostMode === "double") {
    const midXCss = offsetX + (box.x + box.w / 2) * scale;
    return px < midXCss ? "double-left" : "double-right";
  }

  if (ghostMode === "wide") return "wide";
  return "single";
}

function cssToAnchor(px, py, anchor) {
  const { cx, cy, unit } = getAnchorTransform(anchor);
  return {
    u: (px - cx) / unit,
    v: (py - cy) / unit,
  };
}

function anchorToCss(pt, anchor) {
  const { cx, cy, unit } = getAnchorTransform(anchor);
  return {
    x: cx + pt.u * unit,
    y: cy + pt.v * unit,
  };
}

function getScratchLineWidth(anchor) {
  const base = Math.max(2.6, Math.min(3.8, 3.0 * scratchState.scale));
  if (anchor === "top-buffer") {
    const { unit } = getAnchorTransform("top-buffer");
    return Math.max(1.8, Math.min(base, base * (unit / 68)));
  }
  return base;
}

function applyScratchGuideClass() {
  if (!scratchGuideEl) return;
  if (appState.promptMode === "chinese") {
    scratchGuideEl.className = "scratch-guide scratch-guide--ruled";
    return;
  }
  const isWide = scratchState.orientation === "landscape";
  if (scratchState.ghostMode === "single") {
    scratchGuideEl.className = isWide
      ? "scratch-guide scratch-guide--single-wide"
      : "scratch-guide scratch-guide--single";
  } else if (scratchState.ghostMode === "double") {
    scratchGuideEl.className = isWide
      ? "scratch-guide scratch-guide--double-wide"
      : "scratch-guide scratch-guide--double";
  } else {
    scratchGuideEl.className = isWide
      ? "scratch-guide scratch-guide--wide-landscape"
      : "scratch-guide scratch-guide--wide";
  }
}

function positionScratchGhost() {
  if (!scratchGhostEl || scratchGhostEl.hidden || !scratchState.ghostText) return;
  const { scale, offsetX, offsetY, ghostMode, ghostText } = scratchState;
  const frame = getScratchFrame();
  const box = frame.boxes[ghostMode] || frame.boxes.single;

  scratchGhostEl.style.left = `${offsetX + box.x * scale}px`;
  scratchGhostEl.style.top = `${offsetY + box.y * scale}px`;
  scratchGhostEl.style.width = `${box.w * scale}px`;
  scratchGhostEl.style.height = `${box.h * scale}px`;

  if (ghostMode === "double") {
    const chars = [...ghostText];
    scratchGhostEl.style.gap = `${box.gap * scale}px`;
    scratchGhostEl.style.fontSize = `${Math.round(box.h * scale * 0.78)}px`;
    scratchGhostEl.innerHTML = "";
    chars.slice(0, 2).forEach((ch) => {
      const cell = document.createElement("span");
      cell.className = "scratch-ghost-cell";
      cell.style.width = `${box.cellW * scale}px`;
      cell.textContent = ch;
      scratchGhostEl.appendChild(cell);
    });
  } else if (ghostMode === "wide") {
    const charLen = Math.max(3, [...ghostText].length);
    const size = Math.min(box.h * 0.74, (box.w / charLen) * 0.86) * scale;
    scratchGhostEl.style.gap = "0px";
    scratchGhostEl.style.fontSize = `${Math.round(size)}px`;
    scratchGhostEl.textContent = ghostText;
  } else {
    scratchGhostEl.style.gap = "0px";
    scratchGhostEl.style.fontSize = `${Math.round(box.h * scale * 0.78)}px`;
    scratchGhostEl.textContent = ghostText;
  }
}

function drawStrokeOnCtx(stroke) {
  if (!scratchCtx || !stroke || !stroke.points || stroke.points.length === 0) return;

  const { anchor, points } = stroke;
  const lineWidth = getScratchLineWidth(anchor);
  scratchCtx.strokeStyle = SCRATCH_INK_COLOR;
  scratchCtx.fillStyle = SCRATCH_INK_COLOR;
  scratchCtx.lineWidth = lineWidth;
  scratchCtx.lineCap = "round";
  scratchCtx.lineJoin = "round";

  const p0 = anchorToCss(points[0], anchor);
  if (points.length === 1) {
    scratchCtx.beginPath();
    scratchCtx.arc(p0.x, p0.y, lineWidth / 2, 0, Math.PI * 2);
    scratchCtx.fill();
    return;
  }

  scratchCtx.beginPath();
  scratchCtx.moveTo(p0.x, p0.y);

  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = anchorToCss(points[i], anchor);
    const next = anchorToCss(points[i + 1], anchor);
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    scratchCtx.quadraticCurveTo(curr.x, curr.y, midX, midY);
  }

  const last = anchorToCss(points[points.length - 1], anchor);
  scratchCtx.lineTo(last.x, last.y);
  scratchCtx.stroke();
}

function redrawScratchCanvas() {
  if (!scratchCtx || !scratchCanvasEl) return;
  scratchCtx.clearRect(0, 0, scratchState.cssWidth, scratchState.cssHeight);
  scratchState.strokes.forEach(drawStrokeOnCtx);
  if (scratchState.activeStroke) {
    drawStrokeOnCtx(scratchState.activeStroke);
  }
}

function syncScratchButtons() {
  const hasInk =
    scratchState.strokes.length > 0 || scratchState.activeStroke !== null;
  if (scratchUndoBtn) scratchUndoBtn.disabled = !hasInk;
  if (scratchClearBtn) scratchClearBtn.disabled = !hasInk;
}

function resizeScratchCanvas() {
  if (!scratchCanvasEl || !scratchCtx || !scratchPadEl || !isScratchpadEnabled()) {
    return;
  }
  const rect = scratchPadEl.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const pixelW = Math.round(rect.width * dpr);
  const pixelH = Math.round(rect.height * dpr);

  if (scratchCanvasEl.width !== pixelW || scratchCanvasEl.height !== pixelH) {
    scratchCanvasEl.width = pixelW;
    scratchCanvasEl.height = pixelH;
  }

  scratchCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  updateScratchTransform(rect.width, rect.height);
  positionScratchGhost();
  redrawScratchCanvas();
}

function clearScratchpad() {
  scratchState.strokes = [];
  scratchState.activeStroke = null;
  scratchState.activePointerId = null;
  if (scratchCtx) {
    scratchCtx.clearRect(0, 0, scratchState.cssWidth, scratchState.cssHeight);
  }
  syncScratchButtons();
}

function undoScratchStroke() {
  if (scratchState.strokes.length === 0) return;
  scratchState.strokes.pop();
  redrawScratchCanvas();
  syncScratchButtons();
}

function applyScratchpadLayout() {
  const enabled = isScratchpadEnabled();
  const inStudyScratch = enabled && appState.view === "study";
  if (appShellEl) {
    appShellEl.classList.toggle("app-shell--scratchpad", inStudyScratch);
  }
  studyViewEl.classList.toggle("study-view--scratchpad", enabled);
  deckStackEl.classList.toggle("deck-stack--scratchpad", enabled);
  cardEl.classList.toggle("is-scratchpad", enabled);
  scratchStageEl.hidden = !enabled;
  cardHintEl.hidden = enabled;

  if (enabled) {
    cardEl.setAttribute("role", "region");
    cardEl.setAttribute("tabindex", "-1");
    window.requestAnimationFrame(resizeScratchCanvas);
  } else {
    cardEl.setAttribute("role", "button");
    cardEl.setAttribute("tabindex", "0");
    clearScratchpad();
  }
}

function updateScratchVisuals(card) {
  if (!isScratchpadEnabled() || !card) return;

  if (appState.promptMode === "chinese") {
    scratchState.ghostText = "";
    scratchGhostEl.hidden = true;
    scratchGhostEl.textContent = "";
    applyScratchGuideClass();
    return;
  }

  const charLen = [...card.chinese].length;
  if (charLen <= 1) {
    scratchState.ghostMode = "single";
  } else if (charLen === 2) {
    scratchState.ghostMode = "double";
  } else {
    scratchState.ghostMode = "wide";
  }
  applyScratchGuideClass();

  const showGhost = Boolean(appState.revealed.chinese);
  scratchState.ghostText = showGhost ? card.chinese : "";
  scratchGhostEl.hidden = !showGhost;
  if (showGhost) {
    positionScratchGhost();
  } else {
    scratchGhostEl.textContent = "";
  }
}

if (typeof ResizeObserver !== "undefined" && scratchPadEl) {
  const scratchObserver = new ResizeObserver(() => {
    if (appState.view === "study" && isScratchpadEnabled()) {
      resizeScratchCanvas();
    }
  });
  scratchObserver.observe(scratchPadEl);
}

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
  const chapters = getActiveChapters();
  return chapters.find((ch) => ch.number === chapterNumber) || chapters[0];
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

  scratchpadButtons.forEach((btn) => {
    const active = btn.dataset.scratchpad === appState.scratchpad;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });

  handwritingButtons.forEach((btn) => {
    const active = btn.dataset.hw === appState.hskHandwriting;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });

  hskLevelButtons.forEach((btn) => {
    const active = btn.dataset.hskLevel === appState.hskLevel;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  curriculumButtons.forEach((btn) => {
    const active = btn.dataset.curriculum === appState.curriculum;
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
  const writingOnly = isHsk3Track() && appState.hskHandwriting === "writing";
  const charCount = writingOnly
    ? (chapter.characters || []).filter((c) => c.handwritten).length
    : (chapter.characters || []).length;
  const compCount = (chapter.compounds || []).length;

  if (cardType === "characters") return `${charCount} chars`;
  if (cardType === "compounds") {
    return compCount === 1 ? "1 compound" : `${compCount} compounds`;
  }
  if (compCount === 0) return `${charCount} chars`;
  return `${charCount} chars · ${compCount} comp`;
}

function formatChapterCardTitle(chapter) {
  if (isHsk3Track()) {
    return `${chapter.levelLabel} · Unit ${chapter.unitInLevel}`;
  }
  return `Chapter ${chapter.number}`;
}

function renderMenu(filterQuery = chapterFilterEl.value) {
  syncPreferenceButtons();
  renderMemoryBar();

  const hsk3 = isHsk3Track();
  if (menuSubtitleEl) {
    menuSubtitleEl.textContent = hsk3
      ? "HSK 3.0 Syllabus · Levels 1–9"
      : "Learning Chinese Characters";
  }
  if (legendFocusDescEl) {
    legendFocusDescEl.textContent = hsk3
      ? "Shuffles one unit in rounds."
      : "Shuffles one chapter in rounds.";
  }
  if (legendTestDescEl) {
    legendTestDescEl.textContent = hsk3
      ? "Endless U1–N, favoring newer units."
      : "Endless Ch 1–N, favoring newer chapters.";
  }
  if (handwritingSettingRowEl) {
    handwritingSettingRowEl.hidden = !hsk3 || appState.cardType === "compounds";
  }
  chapterFilterEl.placeholder = hsk3
    ? "Search HSK #, word, 汉字, pinyin…"
    : "Search chapter #, word, 汉字, pinyin…";

  if (hsk3 && !HSK3_CHAPTERS) {
    if (hskLevelBarEl) hskLevelBarEl.hidden = false;
    menuSummaryEl.textContent = "Loading HSK 3.0…";
    chapterListEl.innerHTML = "";
    const loading = document.createElement("p");
    loading.className = "chapter-empty";
    loading.textContent = "Loading HSK 3.0 (Levels 1–9) syllabus…";
    chapterListEl.append(loading);

    ensureHsk3Loaded()
      .then(() => {
        if (isHsk3Track() && appState.view === "menu") {
          renderMenu();
        }
      })
      .catch(() => {
        if (isHsk3Track() && appState.view === "menu") {
          menuSummaryEl.textContent = "HSK 3.0 unavailable offline";
          chapterListEl.innerHTML = "";
          const err = document.createElement("p");
          err.className = "chapter-empty";
          err.textContent = "Could not load HSK 3.0 data. Check connection and try again.";
          chapterListEl.append(err);
        }
      });
    return;
  }

  const chapters = getActiveChapters();
  const totalMatching = chapters.reduce(
    (sum, ch) => sum + getChapterCards(ch, appState.cardType).length,
    0
  );
  const unitLabel =
    appState.cardType === "characters"
      ? "characters"
      : appState.cardType === "compounds"
        ? "compounds"
        : "cards";
  menuSummaryEl.textContent = hsk3
    ? `HSK 1–9 · ${totalMatching.toLocaleString()} ${unitLabel}`
    : `${chapters.length} chapters · ${totalMatching.toLocaleString()} ${unitLabel}`;

  const query = filterQuery.trim().toLowerCase();
  const queryNoTones = stripToneMarks(query);

  if (hskLevelBarEl) {
    hskLevelBarEl.hidden = !hsk3 || Boolean(query);
  }

  let filtered;
  if (query) {
    filtered = chapters.filter((ch) => {
      const numStr = String(ch.number);
      const label = hsk3
        ? `${ch.levelLabel.toLowerCase()} unit ${ch.unitInLevel} u${numStr}`
        : `chapter ${numStr}`;
      if (numStr === query || label.includes(query)) return true;
      if (/^\d+$/.test(query)) {
        return hsk3
          ? ch.level.includes(query) || String(ch.unitInLevel) === query || numStr === query
          : numStr.includes(query);
      }

      const cards = getChapterCards(ch, appState.cardType);
      return cards.some(
        (card) =>
          card.english.toLowerCase().includes(query) ||
          card.chinese.includes(filterQuery.trim()) ||
          stripToneMarks(card.pinyin).includes(queryNoTones)
      );
    });
  } else if (hsk3 && appState.hskLevel !== "all") {
    filtered = chapters.filter((ch) => ch.level === appState.hskLevel);
  } else {
    filtered = chapters;
  }

  chapterListEl.innerHTML = "";

  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "chapter-empty";
    empty.textContent = hsk3
      ? `No HSK 3.0 units matching "${filterQuery.trim()}".`
      : `No chapters matching "${filterQuery.trim()}".`;
    chapterListEl.append(empty);
    return;
  }

  let cumulativeCount = 0;
  const cumulativeByChapter = new Map();
  chapters.forEach((ch) => {
    cumulativeCount += getChapterCards(ch, appState.cardType).length;
    cumulativeByChapter.set(ch.number, cumulativeCount);
  });

  // Cap large search results so mobile typing stays smooth across 124 HSK units
  const MAX_SEARCH_CARDS = 40;
  const visible =
    query && filtered.length > MAX_SEARCH_CARDS
      ? filtered.slice(0, MAX_SEARCH_CARDS)
      : filtered;

  visible.forEach((chapter) => {
    const chapterCards = getChapterCards(chapter, appState.cardType);
    const upToCount = cumulativeByChapter.get(chapter.number) || 0;

    const card = document.createElement("article");
    card.className = "chapter-card";

    const top = document.createElement("div");
    top.className = "chapter-card-top";

    const title = document.createElement("h2");
    title.className = "chapter-card-title";
    title.textContent = formatChapterCardTitle(chapter);

    const count = document.createElement("span");
    count.className = "chapter-card-count";
    count.textContent = formatChapterCountBadge(chapter, appState.cardType);

    top.append(title, count);

    const preview = document.createElement("p");
    preview.className =
      appState.promptMode === "chinese"
        ? "chapter-preview chapter-preview--cjk"
        : "chapter-preview";
    if (appState.promptMode === "chinese") {
      preview.lang = "zh-Hans";
    }
    preview.textContent =
      chapterCards.length > 0
        ? chapterCards
            .slice(0, 12)
            .map((c) => formatPreviewValue(c, appState.promptMode))
            .join(appState.promptMode === "chinese" ? " · " : ", ")
        : hsk3
          ? "No matching cards in this unit"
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
    testBtn.textContent = hsk3
      ? chapter.number === 1
        ? "Test"
        : `Test U1–${chapter.number}`
      : chapter.number === 1
        ? "Test"
        : `Test Ch 1–${chapter.number}`;
    testBtn.disabled = upToCount === 0;
    testBtn.addEventListener("click", () => startSession(chapter.number, "test"));

    actions.append(focusBtn, testBtn);
    card.append(top, preview, actions);
    chapterListEl.append(card);
  });

  if (visible.length < filtered.length) {
    const note = document.createElement("p");
    note.className = "chapter-list-note";
    note.textContent = `Showing first ${visible.length} of ${filtered.length} matching units — refine search to narrow down.`;
    chapterListEl.append(note);
  }
}

/* ==========================================================================
   Test mode: Power-law weighting + Staleness bags + Persistent Boost pool
   ========================================================================== */

function initTestBags(maxChapterNumber) {
  const included = getActiveChapters()
    .filter((ch) => ch.number <= maxChapterNumber)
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
  if (appShellEl) {
    appShellEl.classList.remove("app-shell--scratchpad");
  }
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
  clearScratchpad();

  appState.view = "study";
  appState.chapterNumber = chapterNumber;
  appState.mode = mode;

  const compactTitle = isScratchpadEnabled();
  const hsk3 = isHsk3Track();
  studyViewEl.classList.toggle("study-view--test", mode === "test");

  if (mode === "focus") {
    const chapter = getChapterByNumber(chapterNumber);
    if (!chapter) return;
    const cards = getChapterCards(chapter, appState.cardType);
    if (cards.length === 0) return;

    appState.focusDeck = shuffleDeck(cards);
    appState.focusIndex = 0;
    appState.focusRound = 1;
    appState.focusGraduatedIndices = new Set();
    recordCardSeen(appState.focusDeck[0].key);

    modeBadgeEl.textContent = `Focus · ${getCardTypeTag()}`;
    modeBadgeEl.classList.remove("mode-badge--test");
    if (hsk3) {
      sessionTitleEl.textContent = compactTitle
        ? `${chapter.levelLabel} · U${chapter.unitInLevel}`
        : `${chapter.levelLabel} · Unit ${chapter.unitInLevel}`;
    } else {
      sessionTitleEl.textContent = compactTitle
        ? `Ch ${chapter.number}`
        : `Chapter ${chapter.number}`;
    }
    secondaryRowEl.classList.remove("secondary-row--test");
    boostBtn.hidden = true;
    prevBtnLabelEl.textContent = "Previous";
    shuffleBtnLabelEl.textContent = "Shuffle";
  } else {
    initTestBags(chapterNumber);
    if (appState.testTotalCards === 0) return;

    const maxChapter = getChapterByNumber(chapterNumber);
    drawNextTestCard();
    modeBadgeEl.textContent = `Test · ${getCardTypeTag()}`;
    modeBadgeEl.classList.add("mode-badge--test");
    if (hsk3 && maxChapter) {
      const levelRange =
        maxChapter.level === "1" ? "HSK 1" : `HSK 1–${maxChapter.level === "7-9" ? "9" : maxChapter.level}`;
      sessionTitleEl.textContent = compactTitle
        ? chapterNumber === 1
          ? "HSK 1 · U1"
          : `${levelRange} · U1–${chapterNumber}`
        : chapterNumber === 1
          ? "HSK 1 · Unit 1"
          : `${levelRange} · Units 1–${chapterNumber}`;
    } else {
      sessionTitleEl.textContent = compactTitle
        ? chapterNumber === 1
          ? "Ch 1"
          : `Ch 1–${chapterNumber}`
        : chapterNumber === 1
          ? "Chapter 1"
          : `Chapters 1–${chapterNumber}`;
    }
    secondaryRowEl.classList.add("secondary-row--test");
    boostBtn.hidden = false;
    prevBtnLabelEl.textContent = "Prev";
    shuffleBtnLabelEl.textContent = "Shuffle";
  }

  menuViewEl.hidden = true;
  studyViewEl.hidden = false;
  applyScratchpadLayout();

  if (pushHistory && window.history && window.history.pushState) {
    window.history.pushState(
      {
        view: "study",
        curriculum: appState.curriculum,
        hskHandwriting: appState.hskHandwriting,
        chapterNumber,
        mode,
        cardType: appState.cardType,
        promptMode: appState.promptMode,
        scratchpad: appState.scratchpad,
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
    if (field1 === "chinese") {
      revealSlot1ValueEl.lang = "zh-Hans";
    } else {
      revealSlot1ValueEl.removeAttribute("lang");
    }
  }

  revealSlot2El.hidden = !show2;
  if (show2) {
    revealSlot2LabelEl.textContent = FIELD_META[field2].label;
    revealSlot2ValueEl.textContent = card[field2];
    revealSlot2ValueEl.className = `reveal-item-value reveal-item-value--${field2}`;
    if (field2 === "chinese") {
      revealSlot2ValueEl.lang = "zh-Hans";
    } else {
      revealSlot2ValueEl.removeAttribute("lang");
    }
  }

  if (isScratchpadEnabled()) {
    updateScratchVisuals(card);
    window.requestAnimationFrame(resizeScratchCanvas);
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
    const scratchOn = isScratchpadEnabled();

    wordEl.textContent = promptText;
    wordEl.className = "card-word";

    if (promptMode === "chinese") {
      wordEl.classList.add("card-word--chinese");
      wordEl.lang = "zh-Hans";
      if (promptText.length >= 3) {
        wordEl.classList.add("card-word--long");
      }
    } else if (promptMode === "pinyin") {
      wordEl.removeAttribute("lang");
      wordEl.classList.add("card-word--pinyin");
      if (promptText.length > 12) {
        wordEl.classList.add("card-word--long");
      }
    } else {
      wordEl.removeAttribute("lang");
      const isMultiline = promptText.includes("\n") || promptText.length > 22;
      if (isMultiline) {
        wordEl.classList.add("card-word--multiline");
      } else if (promptText.length > 10) {
        wordEl.classList.add("card-word--long");
      }
    }

    const boost = getCardBoost(current.key);
    const boostLevel = formatBoostLevel(boost);
    let boostLabel = "";
    let compactBoostTag = "";
    if (boost > 1) {
      boostLabel = `Boosted ×${boostLevel}`;
      compactBoostTag = ` · ×${boostLevel}`;
    } else if (boost > BOOST_COOLDOWN) {
      boostLabel = "Boosted";
      compactBoostTag = " · ★";
    } else if (boost > 0) {
      boostLabel = "1 pass left";
      compactBoostTag = " · 1 left";
    }

    if (scratchOn) {
      cardChapterEl.hidden = true;
      cardChapterEl.textContent = "";
      cardChapterEl.classList.remove("card-chapter--boosted");
      cardEl.classList.remove("flashcard--no-header");
    } else {
      const showBadge = Boolean(boostLabel);
      cardChapterEl.hidden = !showBadge;
      cardChapterEl.textContent = boostLabel;
      cardChapterEl.classList.toggle("card-chapter--boosted", showBadge);
      cardEl.classList.toggle("flashcard--no-header", !showBadge);
    }

    renderReveals(current);
    renderBoostButton(current);

    if (appState.mode === "focus") {
      const position = appState.focusIndex + 1;
      const total = appState.focusDeck.length;

      cardEl.setAttribute(
        "aria-label",
        `Card ${position} of ${total}: ${promptText}.${scratchOn ? "" : " Tap for next card."}`
      );
      roundBadgeEl.textContent = `Round ${appState.focusRound}`;
      progressTextEl.textContent = scratchOn
        ? `${position} / ${total}${compactBoostTag}`
        : `${position} / ${total}`;
      progressTextEl.classList.toggle("is-boosted", scratchOn && boost > 0);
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
        `Test card ${cardNumber}: ${promptText}.${scratchOn ? "" : " Tap for next card."}`
      );
      roundBadgeEl.textContent = `Card ${cardNumber}`;
      progressTextEl.textContent = scratchOn
        ? `${seenCount} / ${totalPool}${compactBoostTag}`
        : `${seenCount} / ${totalPool} seen`;
      progressTextEl.classList.toggle("is-boosted", scratchOn && boost > 0);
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
  clearScratchpad();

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
    clearScratchpad();
    appState.focusIndex -= 1;
  } else {
    if (appState.testIndex === 0) return;
    clearStatus();
    resetReveals();
    clearScratchpad();
    appState.testIndex -= 1;
  }

  renderCard({ animate: true, direction: "prev" });
}

function reshuffleNow() {
  if (appState.view !== "study") return;
  resetReveals();
  clearScratchpad();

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

scratchpadButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextVal = btn.dataset.scratchpad;
    if (!nextVal || nextVal === appState.scratchpad) return;
    appState.scratchpad = nextVal;
    savePreference(STORAGE_KEYS.scratchpad, nextVal);
    syncPreferenceButtons();
  });
});

handwritingButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextHw = btn.dataset.hw;
    if (!nextHw || nextHw === appState.hskHandwriting) return;
    appState.hskHandwriting = nextHw;
    savePreference(STORAGE_KEYS.hskHandwriting, nextHw);
    renderMenu();
  });
});

hskLevelButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextLvl = btn.dataset.hskLevel;
    if (!nextLvl || nextLvl === appState.hskLevel) return;
    appState.hskLevel = nextLvl;
    savePreference(STORAGE_KEYS.hskLevel, nextLvl);
    renderMenu();
  });
});

curriculumButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextTrack = btn.dataset.curriculum;
    if (!nextTrack || nextTrack === appState.curriculum) return;
    appState.curriculum = nextTrack;
    savePreference(STORAGE_KEYS.curriculum, nextTrack);
    chapterFilterEl.value = "";
    renderMenu("");
    window.scrollTo({ top: 0, behavior: "smooth" });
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
    if (state.curriculum) appState.curriculum = state.curriculum;
    if (state.hskHandwriting) appState.hskHandwriting = state.hskHandwriting;
    if (state.cardType) appState.cardType = state.cardType;
    if (state.promptMode) appState.promptMode = state.promptMode;
    if (state.scratchpad) appState.scratchpad = state.scratchpad;
    if (isHsk3Track() && !HSK3_CHAPTERS) {
      ensureHsk3Loaded().then(() =>
        startSession(state.chapterNumber, state.mode, { pushHistory: false })
      );
    } else {
      startSession(state.chapterNumber, state.mode, { pushHistory: false });
    }
  } else {
    showMenuView();
  }
});

if (scratchCanvasEl) {
  const getCanvasPoint = (event) => {
    const rect = scratchCanvasEl.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  scratchCanvasEl.addEventListener("pointerdown", (event) => {
    if (!isScratchpadEnabled()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (scratchState.activePointerId !== null) return;

    event.preventDefault();
    event.stopPropagation();

    if (scratchState.cssWidth < 10 || scratchState.cssHeight < 10) {
      resizeScratchCanvas();
    }

    scratchState.activePointerId = event.pointerId;
    try {
      scratchCanvasEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture support
    }

    const pt = getCanvasPoint(event);
    const anchor = chooseStrokeAnchor(pt.x, pt.y);
    scratchState.activeStroke = {
      anchor,
      points: [cssToAnchor(pt.x, pt.y, anchor)],
    };
    redrawScratchCanvas();
    syncScratchButtons();
  });

  scratchCanvasEl.addEventListener("pointermove", (event) => {
    if (event.pointerId !== scratchState.activePointerId || !scratchState.activeStroke) {
      return;
    }
    event.preventDefault();

    const pt = getCanvasPoint(event);
    const { anchor, points } = scratchState.activeStroke;
    const prevPt = points[points.length - 1];
    const prevCss = anchorToCss(prevPt, anchor);
    const dx = pt.x - prevCss.x;
    const dy = pt.y - prevCss.y;

    if (dx * dx + dy * dy < 1.5) return;

    points.push(cssToAnchor(pt.x, pt.y, anchor));
    redrawScratchCanvas();
  });

  const finishStroke = (event) => {
    if (event.pointerId !== scratchState.activePointerId) return;
    if (scratchState.activeStroke && scratchState.activeStroke.points.length > 0) {
      scratchState.strokes.push(scratchState.activeStroke);
    }
    scratchState.activeStroke = null;
    scratchState.activePointerId = null;
    try {
      if (scratchCanvasEl.hasPointerCapture(event.pointerId)) {
        scratchCanvasEl.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore
    }
    redrawScratchCanvas();
    syncScratchButtons();
  };

  scratchCanvasEl.addEventListener("pointerup", finishStroke);
  scratchCanvasEl.addEventListener("pointercancel", finishStroke);
}

if (scratchUndoBtn) {
  scratchUndoBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    undoScratchStroke();
  });
}

if (scratchClearBtn) {
  scratchClearBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    clearScratchpad();
  });
}

reveal1Btn.addEventListener("click", () => toggleRevealSlot(0));
reveal2Btn.addEventListener("click", () => toggleRevealSlot(1));
nextBtn.addEventListener("click", goNext);
cardEl.addEventListener("click", () => {
  if (!isScratchpadEnabled()) goNext();
});
cardEl.addEventListener("keydown", (event) => {
  if (isScratchpadEnabled()) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    goNext();
  }
});
prevBtn.addEventListener("click", goPrev);
boostBtn.addEventListener("click", toggleTestMore);
shuffleBtn.addEventListener("click", reshuffleNow);

chapterFilterEl.addEventListener("input", (event) => {
  renderMenu(event.target.value);
});

document.addEventListener("keydown", (event) => {
  if (appState.view !== "study") return;

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && isScratchpadEnabled()) {
    event.preventDefault();
    undoScratchStroke();
    return;
  }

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
  } else if ((event.key === "z" || event.key === "Z") && isScratchpadEnabled()) {
    event.preventDefault();
    undoScratchStroke();
  } else if ((event.key === "c" || event.key === "C") && isScratchpadEnabled()) {
    event.preventDefault();
    clearScratchpad();
  } else if (event.key === "Escape") {
    event.preventDefault();
    menuBtn.click();
  }
});

/* ==========================================================================
   Startup update check (runs once on app launch/restart)
   ========================================================================== */

const UPDATE_RELOAD_GUARD_KEY = "flashcards.reloadedVersion";

try {
  if (window.sessionStorage.getItem(UPDATE_RELOAD_GUARD_KEY) === APP_VERSION) {
    window.sessionStorage.removeItem(UPDATE_RELOAD_GUARD_KEY);
  }
} catch {
  // Ignore storage errors
}

function applyAppUpdate(targetVersion) {
  if (!targetVersion || targetVersion === APP_VERSION) return false;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("v") === targetVersion) return false;
    if (window.sessionStorage.getItem(UPDATE_RELOAD_GUARD_KEY) === targetVersion) {
      return false;
    }
    window.sessionStorage.setItem(UPDATE_RELOAD_GUARD_KEY, targetVersion);
    url.searchParams.set("v", targetVersion);
    window.location.replace(url.toString());
    return true;
  } catch {
    return false;
  }
}

async function checkForAppUpdateOnStartup() {
  if (window.location.protocol === "file:") return;
  try {
    const res = await window.fetch(`./version.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = await res.json();
    const remoteVersion =
      data && data.version !== undefined ? String(data.version).trim() : "";
    if (!remoteVersion || remoteVersion === APP_VERSION) return;

    if (appState.view === "menu") {
      applyAppUpdate(remoteVersion);
    }
  } catch {
    // Offline or transient network error — ignore silently
  }
}

// Initialize Menu and check once on startup for a newer deployed version
renderMenu();
checkForAppUpdateOnStartup();
