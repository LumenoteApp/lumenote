import type { Note, Song } from './midi';
import type { Player } from './audio/Player';

export type PracticeHands = 'left' | 'right' | 'both';
/** any: any key moves on. rough: right notes in any octave, about half a chord is enough. exact: every note. */
export type PracticeMatch = 'any' | 'rough' | 'exact';

type Group = { t: number; pitches: number[] };
type Press = { pitch: number; t: number };

/** Notes that start within this window count as one chord. */
const CHORD = 0.08;
/** You may play a chord this early (song seconds) and it still counts. */
const EARLY = 0.35;

const PREFS = 'lumenote.v2.practice';

/**
 * Practice mode: the song runs until the next chord of your part reaches the keys,
 * then waits there until you play it. Your part is left silent; the rest keeps playing.
 */
export class Practice {
  enabled = false;
  hands: PracticeHands = 'both';
  match: PracticeMatch = 'rough';
  /** Paused because it is waiting for you. */
  waiting = false;
  onChange: () => void = () => {};

  private song: Song | null = null;
  private groups: Group[] = [];
  private next = 0;
  private presses: Press[] = [];

  constructor(private player: Player) {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS) ?? '{}');
      if (p.hands === 'left' || p.hands === 'right' || p.hands === 'both') this.hands = p.hands;
      if (p.match === 'any' || p.match === 'rough' || p.match === 'exact') this.match = p.match;
    } catch {
      /* first visit */
    }
    player.skip = (n) => this.enabled && this.isMine(n);
  }

  private savePrefs() {
    localStorage.setItem(PREFS, JSON.stringify({ hands: this.hands, match: this.match }));
  }

  /** Is this note part of what you play? */
  isMine(n: Note) {
    return this.hands === 'both' || (this.hands === 'left' ? n.hand === 0 : n.hand === 1);
  }

  setSong(song: Song | null) {
    this.song = song;
    this.rebuild();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on && this.waiting) this.waiting = false;
    this.sync();
    this.onChange();
  }

  setHands(h: PracticeHands) {
    this.hands = h;
    this.savePrefs();
    this.rebuild();
    this.onChange();
  }

  setMatch(m: PracticeMatch) {
    this.match = m;
    this.savePrefs();
    this.onChange();
  }

  private rebuild() {
    this.groups = [];
    for (const n of this.song?.notes ?? []) {
      if (!this.isMine(n)) continue;
      const g = this.groups[this.groups.length - 1];
      if (g && n.start - g.t < CHORD) {
        if (!g.pitches.includes(n.pitch)) g.pitches.push(n.pitch);
      } else this.groups.push({ t: n.start, pitches: [n.pitch] });
    }
    this.sync();
  }

  /** Call after any seek: wait again for every chord from the current time on. */
  sync() {
    const t = this.player.time;
    let a = 0;
    let b = this.groups.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.groups[m].t < t - 1e-3) a = m + 1;
      else b = m;
    }
    this.next = a;
    this.presses = [];
    if (this.waiting) {
      this.waiting = false;
      this.onChange();
    }
  }

  /** A key went down on the keyboard. */
  press(pitch: number) {
    if (!this.enabled || !this.song) return;
    this.presses.push({ pitch, t: this.player.time });
    if (this.presses.length > 64) this.presses.splice(0, this.presses.length - 64);
  }

  /** Stop waiting but stay paused (the user pressed pause). */
  release() {
    if (!this.waiting) return;
    this.waiting = false;
    this.onChange();
  }

  /** Call every frame. Pauses at your next chord and resumes once you played it. */
  update() {
    if (!this.enabled || !this.song) return;
    if (!this.player.playing && !this.waiting) return;
    const g = this.groups[this.next];
    if (!g) return;
    if (this.cleared(g)) {
      this.next++;
      if (this.waiting) {
        this.waiting = false;
        this.onChange();
        void this.player.play();
      }
      return;
    }
    if (this.player.playing && this.player.time >= g.t) {
      this.player.pause();
      this.player.seek(g.t);
      this.waiting = true;
      this.onChange();
    }
  }

  /** Checks the chord against recent presses and uses up the ones that matched. */
  private cleared(g: Group) {
    this.presses = this.presses.filter((p) => p.t >= g.t - EARLY);
    const ps = this.presses;
    if (!ps.length) return false;
    if (this.match === 'any') {
      ps.shift();
      return true;
    }
    const exact = this.match === 'exact';
    const same = (a: number, b: number) => (exact ? a === b : (a - b) % 12 === 0);
    // Targets: exact pitches, or pitch classes when rough (octave does not matter).
    const targets = exact ? g.pitches : [...new Set(g.pitches.map((p) => p % 12))];
    const used = new Set<number>();
    for (const target of targets) {
      const i = ps.findIndex((p, j) => !used.has(j) && same(p.pitch, target));
      if (i >= 0) used.add(i);
    }
    const need = exact ? targets.length : Math.max(1, Math.ceil(targets.length / 2));
    if (used.size < need) return false;
    this.presses = ps.filter((_, j) => !used.has(j));
    return true;
  }

  /** Where to rewind to: a few seconds back, snapped to just before one of your chords. */
  rewindTarget(seconds = 5, floor = 0) {
    const t = this.player.time - seconds;
    let target = Math.max(floor, t);
    for (let i = Math.min(this.next, this.groups.length) - 1; i >= 0; i--) {
      if (this.groups[i].t <= t) {
        target = Math.max(floor, this.groups[i].t - 0.6);
        break;
      }
    }
    return target;
  }
}
