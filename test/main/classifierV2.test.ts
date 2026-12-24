import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifySample,
  ensureTaxonomyV2,
  reclassifySamplesSync,
  classifySampleByIdSync,
  doesRuleMatch,
  TAXONOMY_V2_MIGRATION_KEY,
} from '../../electron/main/services/classifier';
import { CAT, TAXONOMY_V2_RULES, MIDI_CATEGORY_IDS } from '../../shared/constants/taxonomy';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const rules = TAXONOMY_V2_RULES.map((r, i) => ({ id: i + 1, ...r }));

const openDbs: any[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    try { db.close(); } catch { /* ignore */ }
  }
});

describe('classifier v2 pure engine', () => {
  it('avoids classic keyword false positives (open, organ, hat/that, arp/sharp, key, rise)', () => {
    // Bare "open" must never trigger Open Hat.
    expect(classifySample('(86) Open.wav', 'D:/Guitar/Emo/Open.wav', rules, { duration: 1.2 }).primary).not.toBe(CAT.OPEN_HAT);
    expect(classifySample('001 Open C - CHILLGUITARS.wav', 'D:/Guitar/001 Open C.wav', rules, { duration: 9, bpm: 120 }).primary).toBe(CAT.GUITAR);
    // "organ" must not match "organic".
    expect(classifySample('Organic Texture.wav', 'D:/Pack/Organic Texture.wav', rules).primary).not.toBe(CAT.ORGAN);
    // "hat" must not match "that".
    expect(classifySample('That Thing Vox.wav', 'D:/Vocal/That Thing Vox.wav', rules).primary).toBe(CAT.VOCAL);
    // "arp" must not match "sharp".
    expect(classifySample('Sharp Clap 01.wav', 'D:/Drums/Sharp Clap 01.wav', rules).primary).toBe(CAT.CLAP);
    // "key" alone must not force Piano.
    expect(classifySample('KEY (108).wav', 'D:/Kit/One Shots/KEY (108).wav', rules, { duration: 0.8, key: 'Cmin' }).primary).toBe(CAT.ONE_SHOT);
    // "rise" inside "sunrise" must not hit Riser; piano keyword wins.
    expect(classifySample('Sunrise Piano 90bpm.wav', 'D:/Loops/Sunrise Piano.wav', rules, { duration: 10 }).primary).toBe(CAT.PIANO);
  });

  it('handles compound types, abbreviations and "no kick" negation', () => {
    expect(classifySample('010 Drums - No Kick 140bpm D Minor.wav', 'D:/Kit/010.wav', rules).primary).toBe(CAT.TOP_LOOP);
    expect(classifySample('BLA_EMBR_Dazzling_CLHat.wav', 'D:/Pack/CLHat.wav', rules).primary).toBe(CAT.HIHAT);
    expect(classifySample('BLA_EMBR_Zyrium_OPHat.wav', 'D:/Pack/OPHat.wav', rules).primary).toBe(CAT.OPEN_HAT);
    expect(classifySample('✦SHADOWS✦ [OH] - ALIEN.wav', 'D:/Kit/OH/1.wav', rules).primary).toBe(CAT.OPEN_HAT);
    expect(classifySample('DubstepRiddim_Hihat_Open_03.wav', 'D:/Kit/1.wav', rules).primary).toBe(CAT.OPEN_HAT);
    expect(classifySample('openhighhat2.mp3', 'D:/Nujabes/1.mp3', rules).primary).toBe(CAT.OPEN_HAT);
    // "808 Mafia" is a producer tag on a hat -> Hi-Hat, not 808.
    expect(classifySample('808 Mafia Hi-hat.wav', 'D:/Hi-Hats/1.wav', rules).primary).toBe(CAT.HIHAT);
    // Drum codes attached to digits.
    expect(classifySample('BD01.wav', 'D:/Kit/BD01.wav', rules).primary).toBe(CAT.KICK);
    expect(classifySample('SD02.wav', 'D:/Kit/SD02.wav', rules).primary).toBe(CAT.SNARE);
  });

  it('matches folders inside segments with prefixes/decorative unicode and respects depth', () => {
    expect(classifySample('1.wav', 'D:/Samples/BNYX Multi Kit/BNYX_808/1.wav', rules, { duration: 1 }).primary).toBe(CAT.BASS_808);
    // Specific PERCS subfolder beats generic ONE-SHOT ancestor folder.
    expect(classifySample('FM_01.WAV', 'D:/Kit/ULTIMATE DnB ONE-SHOT COLLECTION/PERCS/FM_01.WAV', rules, { duration: 0.5 }).primary).toBe(CAT.PERCUSSION);
    // Decorative LOOPS folder + long duration fallback.
    const r = classifySample('109.wav', 'D:/Kit/✦✧•.·¨༺LOOPS༻¨·.•✧✦/109.wav', rules, { duration: 14, bpm: 140 });
    expect([CAT.LOOP, CAT.INSTRUMENT_LOOP]).toContain(r.primary);
    // Chinese pack folder "吉他" classifies unnamed melodic stems as Guitar.
    expect(classifySample('amore 97bpm Amin.wav', 'D:/BaiduNetdiskDownload/emo吉他采样包/Emo伤感吉他/Pack/amore 97bpm Amin.wav', rules, { duration: 13.5, bpm: 97, key: 'Amin' }).primary).toBe(CAT.GUITAR);
    // (FX Tail) bracket modifier must NOT get bracket-tag bonus and must not steal from Guitar folder.
    expect(classifySample('002 C Minor Lick 120bpm (FX Tail).wav', 'D:/emo吉他采样包/Guitar Licks 120bpm - Audio - 4 Bar - FX Tail/002.wav', rules, { duration: 12, bpm: 120 }).primary).toBe(CAT.GUITAR);
    // Drum breaks & fills.
    expect(classifySample('DNB_BREAK_01.wav', 'D:/Kit/DNB BREAKS/01.wav', rules, { duration: 2.8 }).primary).toBe(CAT.DRUM_LOOP);
    expect(classifySample('Drum Fill 1 - 150 BPM.wav', 'D:/Kit/Drum Fills/f.wav', rules, { duration: 2 }).primary).toBe(CAT.DRUM_LOOP);
    // DJ scratch kits inside Fx folder.
    expect(classifySample('100SP01.wav', 'D:/Kit/lo-fi kits/Fx/Vinyl Scratch Kits/100 bpm scratch kit/100SP01.wav', rules, { duration: 1 }).primary).toBe(CAT.FX);
  });

  it('partitions all MIDI files into MIDI categories and never into instrument/hat buckets', () => {
    expect(classifySample('C Major.mid', 'D:/Kit/scales/C Major.mid', rules).primary).toBe(CAT.MIDI_SCALE);
    expect(classifySample('Black Lotus - Minor Chords.mid', 'D:/MIDI/Chords/1.mid', rules).primary).toBe(CAT.MIDI_CHORD);
    expect(classifySample('!Clap MIDI 8 Bar.mid', 'D:/Kit/Claps/!Clap MIDI 8 Bar.mid', rules).primary).toBe(CAT.MIDI_DRUM);
    expect(MIDI_CATEGORY_IDS.has(classifySample('001 Open C - CHILLGUITARS.mid', 'D:/Guitar/1.mid', rules).primary)).toBe(true);
    expect(MIDI_CATEGORY_IDS.has(classifySample('adabra.mid', 'D:/Kit/CSs/adabra.mid', rules).primary)).toBe(true);
    // Audio never lands in MIDI categories even if folder mentions midi chords.
    expect(MIDI_CATEGORY_IDS.has(classifySample('guitar chord loop.wav', 'D:/midi chords/guitar chord loop.wav', rules).primary)).toBe(false);
  });

  it('keeps secondary tags free of generic Loop/FX spam', () => {
    const res = classifySample('Deep Guitar Loop 120bpm.wav', 'D:/Loops/Guitar Loop.wav', rules, { duration: 10, bpm: 120 });
    expect(res.secondary).not.toContain(CAT.LOOP);
    expect(res.secondary).not.toContain(CAT.FX);
  });

  it('single-rule matcher doesRuleMatch agrees with boundary rules', () => {
    expect(doesRuleMatch({ id: 1, name: 't - keyword', pattern: 'hat', ruleType: 'keyword', targetCategoryId: 4, priority: 190, isActive: true }, 'hi-hat 01.wav')).toBe(true);
    expect(doesRuleMatch({ id: 1, name: 't - keyword', pattern: 'hat', ruleType: 'keyword', targetCategoryId: 4, priority: 190, isActive: true }, 'that.wav')).toBe(false);
    expect(doesRuleMatch({ id: 1, name: 't - folder', pattern: '808', ruleType: 'folder', targetCategoryId: 6, priority: 225, isActive: true }, '1.wav', 'D:/BNYX_808/1.wav')).toBe(true);
    const midiDrumRule = { id: 2, name: 't - keyword', pattern: 'hat', ruleType: 'keyword' as const, targetCategoryId: CAT.MIDI_DRUM, priority: 210, isActive: true };
    expect(doesRuleMatch(midiDrumRule, 'Open Hat 02.wav')).toBe(false);
    expect(doesRuleMatch(midiDrumRule, 'Open Hat 02.mid')).toBe(true);
  });
});

describe('taxonomy v2 migration on SQLite', () => {
  function makeCleanLegacyDb(): any {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    openDbs.push(db);
    db.exec(`
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        parent_id INTEGER REFERENCES categories(id),
        is_system INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE classification_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        pattern TEXT NOT NULL,
        rule_type TEXT NOT NULL,
        target_category_id INTEGER NOT NULL REFERENCES categories(id),
        priority INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE samples (
        id INTEGER PRIMARY KEY,
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_type TEXT NOT NULL DEFAULT 'audio',
        duration REAL NOT NULL DEFAULT 0,
        bpm REAL,
        key TEXT,
        category_id INTEGER REFERENCES categories(id)
      );
      CREATE TABLE sample_categories (
        sample_id INTEGER NOT NULL,
        category_id INTEGER NOT NULL REFERENCES categories(id),
        is_primary INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (sample_id, category_id)
      );
    `);
    const insRoot = db.prepare('INSERT INTO categories (id, name, parent_id, is_system, sort_order) VALUES (?, ?, NULL, 1, ?)');
    for (const [id, name] of [[100, 'Drums'], [101, 'Bass'], [102, 'Synths'], [103, 'Instruments'], [104, 'Loops'], [105, 'Vocal & FX'], [106, 'Uncategorized']] as const) {
      insRoot.run(id, name, id === 106 ? 99 : 1);
    }
    const insLeaf = db.prepare('INSERT INTO categories (id, name, parent_id, is_system, sort_order) VALUES (?, ?, ?, 1, 1)');
    for (const [id, name, parent] of [[1, 'Kick', 100], [2, 'Snare', 100], [6, '808 Bass', 101], [33, 'Bass Guitar', 103], [43, 'Vocal Loop', 104], [18, 'One Shot', 105]] as const) {
      insLeaf.run(id, name, parent);
    }
    // Legacy built-in rule naming suffixes should be replaced; custom rule preserved.
    const insRule = db.prepare('INSERT INTO classification_rules (name, pattern, rule_type, target_category_id, priority, is_active) VALUES (?, ?, ?, ?, ?, 1)');
    insRule.run('Kick - keyword', 'kick', 'keyword', 1, 150);
    insRule.run('Open Hat - keyword', 'open', 'keyword', 1, 150); // legacy buggy rule pointing to 1 for test
    insRule.run('My Custom Rule', 'specialz', 'keyword', 1, 500);
    insRule.run('My Custom Kick - keyword', 'myspecialkick', 'keyword', 1, 500);
    return db;
  }

  it('migrates schema, categories, rules and samples atomically and idempotently with FK ON', () => {
    const db = makeCleanLegacyDb();
    const insSample = db.prepare('INSERT INTO samples (id, file_name, file_path, file_type, duration, bpm, key, category_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insSample.run(1, 'Tom 01.wav', 'D:/Kit/Toms/Tom 01.wav', 'audio', 0.5, null, null, 106);
    insSample.run(2, 'kick loop.wav', 'D:/Kit/Kicks/kick loop.wav', 'audio', 0.6, 140, null, null); // NULL category like watcher rows
    insSample.run(3, 'Open Hat 02.wav', 'D:/Kit/Hats/Open Hat 02.wav', 'audio', 0.8, null, null, 1);
    insSample.run(4, 'chords.mid', 'D:/MIDI/chords.mid', 'midi', 8, null, null, 33);

    const res = ensureTaxonomyV2(db);
    expect(res.migrated).toBe(true);
    expect(db.prepare('SELECT name FROM categories WHERE id = 105').get().name).toBe('Vocals');
    expect(db.prepare('SELECT parent_id FROM categories WHERE id = 33').get().parent_id).toBe(101); // Bass Guitar under Bass
    expect(db.prepare('SELECT parent_id FROM categories WHERE id = 43').get().parent_id).toBe(105); // Vocal Loop under Vocals
    expect(db.prepare('SELECT parent_id FROM categories WHERE id = 18').get().parent_id).toBe(107); // One Shot under Effects
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 1').get().category_id).toBe(CAT.TOM);
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 2').get().category_id).toBe(CAT.KICK);
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 3').get().category_id).toBe(CAT.OPEN_HAT);
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 4').get().category_id).toBe(CAT.MIDI_CHORD);

    // Built-in rules replaced (legacy pattern 'open' gone); user custom rule preserved.
    const ruleNames = db.prepare('SELECT name FROM classification_rules').all().map((r: any) => r.name);
    expect(ruleNames).toContain('My Custom Rule');
    expect(ruleNames).toContain('My Custom Kick - keyword');
    expect(db.prepare("SELECT COUNT(*) c FROM classification_rules WHERE pattern = 'open'").get().c).toBe(0);
    expect(db.prepare("SELECT pattern FROM classification_rules WHERE name = '[Built-in] Open Hat - keyword'").get().pattern).toContain('open hat');

    // sample_categories primary rows match samples.category_id.
    const mismatch = db.prepare('SELECT COUNT(*) c FROM samples s LEFT JOIN sample_categories sc ON sc.sample_id = s.id AND sc.is_primary = 1 WHERE sc.category_id IS NOT NULL AND sc.category_id != s.category_id').get().c;
    expect(mismatch).toBe(0);
    expect(db.prepare('SELECT COUNT(*) c FROM samples WHERE category_id IS NULL').get().c).toBe(0);

    // Second run is a no-op and preserves custom edits.
    const second = ensureTaxonomyV2(db);
    expect(second.migrated).toBe(false);
    expect(db.prepare('SELECT COUNT(*) c FROM migrations WHERE name = ?').get(TAXONOMY_V2_MIGRATION_KEY).c).toBe(1);
  });

  it('respects manual category_locked assignments and honors explicit re-classify', () => {
    const db = makeCleanLegacyDb();
    ensureTaxonomyV2(db);
    db.prepare("INSERT INTO samples (id, file_name, file_path, file_type, duration, category_id) VALUES (10, 'Kick.wav', 'D:/Kicks/Kick.wav', 'audio', 0.5, 1)").run();

    // User manually assigns Kick sample to Snare -> locked.
    db.prepare('UPDATE samples SET category_id = 2, category_locked = 1 WHERE id = 10').run();
    reclassifySamplesSync(db, { respectLocked: true });
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 10').get().category_id).toBe(2);
    expect(db.prepare('SELECT category_id FROM sample_categories WHERE sample_id = 10 AND is_primary = 1').get().category_id).toBe(2);

    // Explicit single-sample classify overrides and clears the manual lock.
    const cid = classifySampleByIdSync(db, 10);
    expect(cid).toBe(1);
    expect(db.prepare('SELECT category_id FROM samples WHERE id = 10').get().category_id).toBe(1);
    expect(db.prepare('SELECT category_locked FROM samples WHERE id = 10').get().category_locked).toBe(0);
  });
});
