/**
 * @fileoverview Counts the work regular expressions do, so that a test can tell
 * a pattern whose cost grows with a text's length from one whose cost grows with
 * its square, on any machine and without a clock. While {@link countSteps} runs
 * something, every pattern it uses, whoever wrote it, is also matched by the
 * plain backtracking matcher below, which counts a step for each character
 * looked at and each repetition given back. The result comes from the runtime's
 * own matcher.
 *
 * ```ts
 * const steps = (length: number) => countSteps(() => parseEmail('.'.repeat(length)));
 * expect((await steps(400)) / (await steps(200))).toBeLessThan(2.5);
 * ```
 * @module tests/services/directory/regex-steps
 */

type Next = (at: number) => boolean;
/** Matches from `at` and hands each place it can end to `next`, until one is taken. */
type Matcher = (text: string, at: number, next: Next) => boolean;
type CharacterTest = (character: string | undefined) => boolean;

/** How often an item may repeat. */
interface Quantifier {
  isLazy: boolean;
  least: number;
  most: number;
}

const { exec } = RegExp.prototype;

let steps = 0;

/** Tests one character with the runtime's own matcher, so that no class is spelled out here. */
function characterTest(source: string, flags: string): CharacterTest {
  const pattern = new RegExp(`^${source}$`, flags.replace(/[gy]/g, ''));
  const known = new Map<string, boolean>();
  return (character) => {
    if (character === undefined) return false;
    let isMatch = known.get(character);
    if (isMatch === undefined) {
      isMatch = exec.call(pattern, character) !== null;
      known.set(character, isMatch);
    }
    return isMatch;
  };
}

/** Compiles the syntax this server's patterns use, and refuses any other rather than miscount it. */
class Compiler {
  readonly #flags: string;
  readonly #source: string;
  #at = 0;

  constructor({ flags, source }: RegExp) {
    this.#flags = flags;
    this.#source = source;
  }

  compile(): Matcher {
    const matcher = this.#alternatives();
    if (this.#at < this.#source.length) throw this.#unsupported();
    return matcher;
  }

  #unsupported(): Error {
    return new Error(`Can't count the steps of /${this.#source}/ from ${this.#at} on.`);
  }

  /** Takes what `pattern` finds at the current position. */
  #take(pattern: RegExp): string | undefined {
    const sticky = new RegExp(pattern.source, 'y');
    sticky.lastIndex = this.#at;
    const found = exec.call(sticky, this.#source)?.[0];
    this.#at += found?.length ?? 0;
    return found;
  }

  #alternatives(): Matcher {
    const options = [this.#sequence()];
    while (this.#take(/\|/)) options.push(this.#sequence());
    return (text, at, next) => options.some((option) => option(text, at, next));
  }

  #sequence(): Matcher {
    const items: Matcher[] = [];
    while (this.#at < this.#source.length && !'|)'.includes(this.#source[this.#at] as string)) {
      items.push(this.#item());
    }
    const from =
      (index: number, text: string, next: Next): Next =>
      (at) =>
        index === items.length
          ? next(at)
          : (items[index] as Matcher)(text, at, from(index + 1, text, next));
    return (text, at, next) => from(0, text, next)(at);
  }

  #item(): Matcher {
    if (this.#take(/\^/)) return (_text, at, next) => at === 0 && next(at);
    if (this.#take(/\$/)) return (text, at, next) => at === text.length && next(at);
    if (this.#take(/\\b/)) {
      const isWord = characterTest('\\w', '');
      return (text, at, next) => isWord(text[at - 1]) !== isWord(text[at]) && next(at);
    }
    const around = this.#take(/\(\?<?[=!]/);
    if (around) return this.#lookaround(around);
    if (this.#take(/\((?:\?:)?(?!\?)/)) {
      const group = this.#alternatives();
      this.#close();
      return repeatGroup(group, this.#quantifier());
    }
    return repeatCharacter(this.#character(), this.#quantifier());
  }

  #close(): void {
    if (!this.#take(/\)/)) throw this.#unsupported();
  }

  #lookaround(opening: string): Matcher {
    const isWanted = opening.endsWith('=');
    if (opening.includes('<')) {
      const test = this.#character();
      this.#close();
      return (text, at, next) => {
        steps++;
        return test(text[at - 1]) === isWanted && next(at);
      };
    }
    const body = this.#alternatives();
    this.#close();
    return (text, at, next) => body(text, at, () => true) === isWanted && next(at);
  }

  #character(): CharacterTest {
    const source = this.#take(
      /\[(?:\\.|[^\]\\])*\]|\\(?:p\{[^}]*\}|u\{[^}]*\}|u[\da-fA-F]{4}|[^\dBbkpu])|[^\\()[\]{}*+?^$|]/,
    );
    if (source === undefined) throw this.#unsupported();
    return characterTest(source, this.#flags);
  }

  #quantifier(): Quantifier {
    const written = this.#take(/[*+?]|\{\d+(?:,\d*)?\}/);
    const isLazy = written !== undefined && this.#take(/\?/) !== undefined;
    if (written === undefined) return { isLazy, least: 1, most: 1 };
    if (written === '*') return { isLazy, least: 0, most: Infinity };
    if (written === '+') return { isLazy, least: 1, most: Infinity };
    if (written === '?') return { isLazy, least: 0, most: 1 };
    const [least = '', most = least] = written.slice(1, -1).split(',');
    return { isLazy, least: Number(least), most: most === '' ? Infinity : Number(most) };
  }
}

/** Written without recursion, since a run of one character can be long. */
function repeatCharacter(test: CharacterTest, { isLazy, least, most }: Quantifier): Matcher {
  return (text, at, next) => {
    let count = 0;
    const takesOneMore = () => {
      steps++;
      if (count >= most || !test(text[at + count])) return false;
      count++;
      return true;
    };
    while (count < (isLazy ? least : most) && takesOneMore());
    if (isLazy) {
      if (count < least) return false;
      while (!next(at + count)) if (!takesOneMore()) return false;
      return true;
    }
    for (; count >= least; count--) {
      steps++;
      if (next(at + count)) return true;
    }
    return false;
  };
}

function repeatGroup(group: Matcher, { isLazy, least, most }: Quantifier): Matcher {
  return (text, start, next) => {
    const from = (at: number, count: number): boolean => {
      const again = () =>
        count < most &&
        group(text, at, (to) => (to !== at || count < least) && from(to, count + 1));
      const onward = () => count >= least && next(at);
      return isLazy ? onward() || again() : again() || onward();
    };
    return from(start, 0);
  };
}

/**
 * The framework's test for a heading's closing `#`. It takes one character and
 * ends in `$`, and both runtimes try such a pattern only at the end of the text.
 */
const TRIED_AT_THE_END = String(/(?<=[ \t]#*)#$/);

const compiled = new Map<string, Matcher>();

function follow(pattern: RegExp, text: string): void {
  const key = String(pattern);
  if (key === TRIED_AT_THE_END) {
    steps += text.length;
    return;
  }
  let matcher = compiled.get(key);
  if (!matcher) {
    matcher = new Compiler(pattern).compile();
    compiled.set(key, matcher);
  }
  const { global, lastIndex, sticky } = pattern;
  const first = global || sticky ? lastIndex : 0;
  for (let start = first; start <= text.length; start++) {
    steps++;
    if (matcher(text, start, () => true) || sticky) return;
  }
}

/** Steps taken by every pattern used until `run`, and what it returns, is done. */
export async function countSteps(run: () => unknown): Promise<number> {
  steps = 0;
  /** Set while the matcher below works, whose own patterns don't count. */
  let isFollowing = false;
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    if (!isFollowing) {
      isFollowing = true;
      try {
        follow(this, text);
      } finally {
        isFollowing = false;
      }
    }
    return exec.call(this, text);
  };
  try {
    await run();
  } finally {
    RegExp.prototype.exec = exec;
  }
  return steps;
}

/**
 * How many times more steps `run` takes for twice the length: about 2 when the
 * cost grows with the length, 4 with its square, 8 with its cube.
 */
export async function growthOf(run: (length: number) => unknown, length = 300): Promise<number> {
  const single = await countSteps(() => run(length));
  return (await countSteps(() => run(2 * length))) / single;
}
