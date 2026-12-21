const WORDS = [
  "one",
  "two",
  "three",
  "ten",
  "mouth",
  "sun",
  "several",
  "also",
  "not",
  "machine",
  "cup",
  "person",
  "he",
  "power",
  "woman",
  "she",
];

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

const state = {
  deck: shuffleDeck(WORDS),
  index: 0,
  round: 1,
};

const cardEl = document.getElementById("flashcard");
const wordEl = document.getElementById("card-word");
const progressTextEl = document.getElementById("progress-text");
const progressFillEl = document.getElementById("progress-fill");
const progressTrackEl = document.getElementById("progress-track");
const roundBadgeEl = document.getElementById("round-badge");
const statusBannerEl = document.getElementById("status-banner");
const nextBtn = document.getElementById("next-btn");
const prevBtn = document.getElementById("prev-btn");
const shuffleBtn = document.getElementById("shuffle-btn");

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
  }, 2200);
}

function renderCard({ animate = false, direction = "next" } = {}) {
  const word = state.deck[state.index];
  const position = state.index + 1;
  const total = state.deck.length;

  const applyContent = () => {
    wordEl.textContent = word;
    cardEl.setAttribute(
      "aria-label",
      `Flashcard ${position} of ${total}: ${word}. Tap to show the next card.`
    );
    progressTextEl.textContent = `${position} / ${total}`;
    progressFillEl.style.width = `${(position / total) * 100}%`;
    progressTrackEl.setAttribute("aria-valuenow", String(position));
    progressTrackEl.setAttribute("aria-valuemax", String(total));
    roundBadgeEl.textContent = `Round ${state.round}`;
    prevBtn.disabled = state.index === 0;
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
    // Force reflow so the enter animation restarts cleanly on rapid taps
    void cardEl.offsetWidth;
    cardEl.classList.add("is-entering");
  }, 130);
}

function goNext() {
  const currentWord = state.deck[state.index];

  if (state.index < state.deck.length - 1) {
    clearStatus();
    state.index += 1;
  } else {
    state.round += 1;
    state.deck = shuffleDeck(WORDS, currentWord);
    state.index = 0;
    showStatus(`Round ${state.round} · Deck reshuffled`);
  }

  renderCard({ animate: true, direction: "next" });
}

function goPrev() {
  if (state.index === 0) return;
  clearStatus();
  state.index -= 1;
  renderCard({ animate: true, direction: "prev" });
}

function reshuffleNow() {
  const currentWord = state.deck[state.index];
  state.deck = shuffleDeck(WORDS, currentWord);
  state.index = 0;
  showStatus("Deck shuffled");
  renderCard({ animate: true, direction: "next" });
}

nextBtn.addEventListener("click", goNext);
cardEl.addEventListener("click", goNext);
prevBtn.addEventListener("click", goPrev);
shuffleBtn.addEventListener("click", reshuffleNow);

document.addEventListener("keydown", (event) => {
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
  }
});

// Initial render
renderCard({ animate: false });
