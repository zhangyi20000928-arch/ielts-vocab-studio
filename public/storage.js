/**
 * LocalStorage persistence for IELTS Vocab Studio
 * Stores mastered words, review queue, daily streak, settings, and paraphrase stats.
 */

const STORAGE_KEY = 'ielts_studio_v3_state';

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const DEFAULT_STATE = {
  version: 3,
  mastered: {},      // { "0-0": timestamp }
  review: {},        // { "0-1": timestamp }
  seen: {},          // { "0-0": timestamp }
  lastPos: { ci: 0, wi: 0 },
  daily: {
    date: todayStr(),
    count: 0,
    goal: 40,
  },
  streak: {
    days: 0,
    lastActiveDate: '',
  },
  paraphrase: {
    done: {},        // { groupId: true }
    wrong: {},       // { groupId: true }
  },
  settings: {
    accent: 'UK',    // 'UK' | 'US'
    autoPlay: false, // auto pronounce on card show
    blindMode: false,// hide watercolor illustration on card front
    spellMode: false,// show optional dictation input on card
  },
};

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    const state = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      daily: { ...DEFAULT_STATE.daily, ...(parsed.daily || {}) },
      streak: { ...DEFAULT_STATE.streak, ...(parsed.streak || {}) },
      paraphrase: { ...DEFAULT_STATE.paraphrase, ...(parsed.paraphrase || {}) },
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
    };
    // Roll over daily counter if date changed
    const today = todayStr();
    if (state.daily.date !== today) {
      state.daily.date = today;
      state.daily.count = 0;
    }
    return state;
  } catch (_) {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) {}
}

export function touchActivity(state) {
  const today = todayStr();
  if (state.daily.date !== today) {
    state.daily.date = today;
    state.daily.count = 0;
  }
  if (state.streak.lastActiveDate !== today) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    if (state.streak.lastActiveDate === yStr) {
      state.streak.days = (state.streak.days || 0) + 1;
    } else {
      state.streak.days = 1;
    }
    state.streak.lastActiveDate = today;
  }
}

export function markWord(state, ci, wi, status) {
  const key = `${ci}-${wi}`;
  const now = Date.now();
  state.seen[key] = now;
  state.lastPos = { ci, wi };
  touchActivity(state);

  if (status === 'mastered') {
    const wasMastered = Boolean(state.mastered[key]);
    state.mastered[key] = now;
    delete state.review[key];
    if (!wasMastered) {
      state.daily.count += 1;
    }
  } else if (status === 'review') {
    state.review[key] = now;
    delete state.mastered[key];
  }
  saveState(state);
}

export function exportStateJSON(state) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ielts-vocab-backup-${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function importStateJSON(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data || typeof data !== 'object') throw new Error('invalid');
        const merged = {
          ...structuredClone(DEFAULT_STATE),
          ...data,
          settings: { ...DEFAULT_STATE.settings, ...(data.settings || {}) },
        };
        saveState(merged);
        resolve(merged);
      } catch (e) {
        reject(e);
      }
    };
    reader.onerror = () => reject(new Error('read_error'));
    reader.readAsText(file);
  });
}
