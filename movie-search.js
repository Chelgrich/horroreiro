const EN_KEYS = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const RU_KEYS = 'ёйцукенгшщзхъфывапролджэячсмитьбю';
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const movieFields = new WeakMap();

function fold(text) {
  return String(text ?? '').normalize('NFC').toLowerCase().replaceAll('ё', 'е');
}

function getWords(text) {
  return fold(text).match(WORD) || [];
}

function swapLayout(text, from, to) {
  return Array.from(text.toLowerCase(), char => to[from.indexOf(char)] ?? char).join('');
}

function getFields(movie) {
  if (!movieFields.has(movie)) {
    const makeField = (value, priority, alias = null) => {
      const words = getWords(value);
      return { words, text: words.join(' '), priority, alias };
    };
    movieFields.set(movie, [
      makeField(movie.title, 0), makeField(movie.original_title, 0),
      makeField(movie.director, 1),
      ...(Array.isArray(movie.search_aliases) ? movie.search_aliases.map(alias => makeField(alias, 2, alias)) : []),
      makeField(movie.year, 3)
    ]);
  }
  return movieFields.get(movie);
}

function isOneEditAway(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) [a, b] = [b, a];

  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) || (
    a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  );
}

function makeTermScorer(term) {
  const cache = new Map();
  const allowTypo = term.length >= 4 && !/\p{N}/u.test(term);
  return word => {
    if (cache.has(word)) return cache.get(word);
    let score = Infinity;
    if (word === term) score = 0;
    else if (term.length >= 3 && word.startsWith(term)) score = 1;
    else if (term.length >= 4 && word.includes(term)) score = 2;
    else if (allowTypo && word.length >= 4 && isOneEditAway(term, word)) score = 3;
    cache.set(word, score);
    return score;
  };
}

function getTermsScore(scores) {
  // Allow one typo in the query so a phrase needs at least one good match per remaining word.
  if (scores.filter(score => score === 3).length > 1) return Infinity;
  return Math.max(...scores);
}

export function createMovieSearch(query, { includeYear = false } = {}) {
  const raw = String(query ?? '').trim();
  const originalWords = raw.length <= 160 ? getWords(raw) : [];
  const short = originalWords.length === 1 && originalWords[0].length < 3;
  const variants = new Map();
  const addVariant = (words, layout) => {
    const phrase = words.join(' ');
    if (!phrase || variants.has(phrase)) return;
    variants.set(phrase, { layout, words, scoreTerms: words.map(makeTermScorer) });
  };
  addVariant(originalWords, 0);
  if (originalWords.length && !short) {
    addVariant(getWords(swapLayout(raw, EN_KEYS, RU_KEYS)), 1);
    addVariant(getWords(swapLayout(raw, RU_KEYS, EN_KEYS)), 1);
  }

  const results = new WeakMap();
  function match(movie) {
    if (!raw) return null;
    if (results.has(movie)) return results.get(movie);
    let best = null;
    for (const [phrase, { layout, words, scoreTerms }] of variants) {
      const combined = words.map(() => Infinity);
      for (const field of getFields(movie)) {
        if (!field.text || (field.priority === 3 && !includeYear)) continue;
        let tier = Infinity;
        if (field.text === phrase && (!short || field.priority !== 1)) tier = 0;
        else if (!short) {
          const scores = scoreTerms.map(scoreTerm => field.words.reduce((score, word) => Math.min(score, scoreTerm(word)), Infinity));
          scores.forEach((score, i) => { combined[i] = Math.min(combined[i], score); });
          tier = field.text.startsWith(`${phrase} `) ? 1 : 2 + getTermsScore(scores);
        }
        const rank = tier * 8 + layout * 4 + field.priority;
        if (rank < (best?.rank ?? Infinity)) best = { rank, alias: field.alias, words };
      }
      // Some queries combine a title, a director or a release year.
      const rank = (3 + getTermsScore(combined)) * 8 + layout * 4;
      if (rank < (best?.rank ?? Infinity)) best = { rank, alias: null, words };
    }
    results.set(movie, best);
    return best;
  }

  return { match, short };
}

export function highlightMovieSearchText(text, words, escapeHtml) {
  const source = String(text ?? '');
  let result = '';
  let end = 0;
  for (const token of source.matchAll(WORD)) {
    const normalized = fold(token[0]);
    const term = words.find(word => word === normalized || (word.length >= 3 && normalized.startsWith(word)));
    if (!term) continue;
    const start = token.index;
    result += `${escapeHtml(source.slice(end, start))}<mark>${escapeHtml(token[0])}</mark>`;
    end = start + token[0].length;
  }
  return result + escapeHtml(source.slice(end));
}
